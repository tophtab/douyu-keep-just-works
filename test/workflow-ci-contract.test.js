const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')

function readRepoFile(relativePath) {
  return readFileSync(path.join(repoRoot, relativePath), 'utf8')
}

function extractTopLevelSection(workflow, key) {
  const startPattern = new RegExp(`^${key}:\\n`, 'm')
  const startMatch = workflow.match(startPattern)
  assert.ok(startMatch, `Expected top-level "${key}:" section`)

  const startIndex = startMatch.index
  const afterStart = workflow.slice(startIndex + startMatch[0].length)
  const nextSectionMatch = afterStart.match(/^[\w-]+:/m)
  if (!nextSectionMatch) {
    return workflow.slice(startIndex)
  }

  return workflow.slice(startIndex, startIndex + startMatch[0].length + nextSectionMatch.index)
}

function extractJobBlock(workflow, jobName) {
  const startPattern = new RegExp(`^ {2}${jobName}:\\n`, 'm')
  const startMatch = workflow.match(startPattern)
  assert.ok(startMatch, `Expected job "${jobName}" to be defined`)

  const startIndex = startMatch.index
  const afterStart = workflow.slice(startIndex + startMatch[0].length)
  const nextJobMatch = afterStart.match(/^ {2}[a-z0-9_-]+:\n/m)
  if (!nextJobMatch) {
    return workflow.slice(startIndex)
  }

  return workflow.slice(startIndex, startIndex + startMatch[0].length + nextJobMatch.index)
}

test('docker.yml and fnos-fpk.yml use event-aware concurrency with distinct prefixes', () => {
  const dockerWorkflow = readRepoFile('.github/workflows/docker.yml')
  const fnosWorkflow = readRepoFile('.github/workflows/fnos-fpk.yml')

  const dockerConcurrency = extractTopLevelSection(dockerWorkflow, 'concurrency')
  assert.match(dockerConcurrency, /^ {2}group: docker-publish-\$\{\{ .*\}\}$/m)
  assert.match(dockerConcurrency, /^ {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m)

  const fnosConcurrency = extractTopLevelSection(fnosWorkflow, 'concurrency')
  assert.match(fnosConcurrency, /^ {2}group: fnos-fpk-\$\{\{ inputs\.release_tag \|\| github\.ref_name \}\}$/m)
  assert.match(fnosConcurrency, /^ {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m)
})

test('docker.yml runs validate on all PRs targeting master and gates Docker builds on changed inputs', () => {
  const dockerWorkflow = readRepoFile('.github/workflows/docker.yml')
  const onSection = extractTopLevelSection(dockerWorkflow, 'on')

  const pushMatch = onSection.match(/^ {2}push:\n([\s\S]*?)^ {2}pull_request:/m)
  assert.ok(pushMatch, 'Expected push trigger section before pull_request')
  assert.match(pushMatch[1], /'\.github\/workflows\/\*\*'/)
  assert.match(pushMatch[1], /'config\.example\.json'/)

  const prMatch = onSection.match(/^ {2}pull_request:\n([\s\S]*)$/m)
  assert.ok(prMatch, 'Expected pull_request trigger section')
  assert.match(prMatch[1], /^ {4}branches: \[master\]$/m)
  assert.doesNotMatch(prMatch[1], /^\s+paths:/m, 'pull_request must not filter paths so validate runs on every PR')

  const validateJob = extractJobBlock(dockerWorkflow, 'validate')
  assert.match(validateJob, /should_build_docker: \$\{\{ steps\.docker-changes\.outputs\.should_build_docker \}\}/)
  assert.match(validateJob, /PR_BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/)
  assert.match(validateJob, /PR_HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/)
  assert.match(validateJob, /git diff --name-only/)

  const dockerJob = extractJobBlock(dockerWorkflow, 'docker')
  assert.match(
    dockerJob,
    /^ {4}if: \(github\.event_name != 'push' \|\| github\.ref_type != 'tag'\) && \(github\.event_name != 'pull_request' \|\| needs\.validate\.outputs\.should_build_docker == 'true'\)$/m,
  )
})

test('docker.yml deduplicates type-check, runs SHA256-verified actionlint, gates PR cache-to, and smoke-tests before push', () => {
  const dockerWorkflow = readRepoFile('.github/workflows/docker.yml')
  const pkg = JSON.parse(readRepoFile('package.json'))
  const dockerfile = readRepoFile('Dockerfile')

  assert.equal(pkg.scripts['build:webui:bundle'], 'vite build')
  assert.equal(pkg.scripts['build:webui'], 'npm run type-check:webui && npm run build:webui:bundle')
  assert.equal(pkg.scripts['build:docker:emit'], 'rm -rf build/docker && npm run build:webui:bundle && tsc -p tsconfig.docker.json')
  assert.equal(pkg.scripts['build:docker'], 'rm -rf build/docker && npm run build:webui && tsc -p tsconfig.docker.json')

  const validateJob = extractJobBlock(dockerWorkflow, 'validate')
  assert.match(validateJob, /run: npm run type-check/)
  assert.match(validateJob, /run: npm run build:docker:emit/)
  assert.match(validateJob, /sha256sum -c -/)
  assert.match(validateJob, /actionlint/)

  const dockerJob = extractJobBlock(dockerWorkflow, 'docker')
  assert.match(dockerJob, /Build Docker image for smoke test[\s\S]*load: true[\s\S]*push: false[\s\S]*cache-from: type=gha,scope=docker-amd64[\s\S]*cache-to: ''/)
  assert.match(dockerJob, /Smoke test Docker container[\s\S]*\/api\/auth\/status[\s\S]*text\/html[\s\S]*\.State\.Health[\s\S]*SIGTERM/)
  assert.match(dockerJob, /Push Docker image[\s\S]*if: needs\.validate\.outputs\.push == 'true'[\s\S]*push: true[\s\S]*cache-to: type=gha,mode=max,scope=docker-amd64/)

  const releasePlatformJob = extractJobBlock(dockerWorkflow, 'release-platform')
  assert.match(releasePlatformJob, /Build Docker image for smoke test[\s\S]*load: true[\s\S]*push: false/)
  assert.match(releasePlatformJob, /Smoke test Docker container[\s\S]*\/api\/auth\/status[\s\S]*SIGTERM/)
  assert.match(releasePlatformJob, /Build and push Docker image by digest[\s\S]*push=true/)

  assert.match(dockerfile, /^COPY package\.json package-lock\.json \.\/$/m)
  assert.match(dockerfile, /FROM deps AS builder\n\nCOPY tsconfig\.docker\.json tsconfig\.webui\.json vite\.config\.ts \.\//)
  assert.match(dockerfile, /^HEALTHCHECK .*\/api\/auth\/status/ms)
  assert.doesNotMatch(dockerfile, /\b(?:curl|wget)\b/)
})
