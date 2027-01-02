const assert = require('node:assert/strict')
const { readdirSync, readFileSync } = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const workflowsDir = path.join(repoRoot, '.github', 'workflows')

const EXTERNAL_SHA_PIN_PATTERN = /^[\w.-]+\/[\w.-]+(?:\/[\w./-]+)?@[0-9a-f]{40}$/
const VERSION_COMMENT_PATTERN = /^#\s*v\d+(?:\.\d+)*\b/

function parseWorkflowUsesReferences(content) {
  const references = []
  const lines = content.split(/\r?\n/)

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim()
    const match = trimmed.match(/^(?:-\s+)?uses:\s*(\S.*)$/)
    if (!match) {
      continue
    }

    const rawValue = match[1].trim()
    const commentIndex = rawValue.indexOf('#')
    const rawRef = (commentIndex === -1 ? rawValue : rawValue.slice(0, commentIndex)).trim()
    const comment = commentIndex === -1 ? '' : rawValue.slice(commentIndex).trim()
    const unquotedRef = rawRef.replace(/^['"]|['"]$/g, '')

    references.push({
      lineNumber: index + 1,
      rawValue,
      ref: unquotedRef,
      comment,
    })
  }

  return references
}

test('all external GitHub Actions uses references are pinned to 40-character commit SHAs', () => {
  const workflowFiles = readdirSync(workflowsDir)
    .filter(file => /\.ya?ml$/i.test(file))
    .sort()

  assert.ok(workflowFiles.length > 0, 'Expected at least one workflow file under .github/workflows/')

  let externalCount = 0
  let localCount = 0

  for (const fileName of workflowFiles) {
    const content = readFileSync(path.join(workflowsDir, fileName), 'utf8')
    const references = parseWorkflowUsesReferences(content)

    for (const entry of references) {
      if (entry.ref.startsWith('./')) {
        localCount += 1
        continue
      }

      externalCount += 1
      assert.match(
        entry.ref,
        EXTERNAL_SHA_PIN_PATTERN,
        `${fileName}:${entry.lineNumber} must pin external action "${entry.ref}" to a full 40-character commit SHA`,
      )
      assert.match(
        entry.comment,
        VERSION_COMMENT_PATTERN,
        `${fileName}:${entry.lineNumber} must include a trailing version comment (e.g. "# v6.1.0") for "${entry.ref}"`,
      )
    }
  }

  assert.ok(externalCount >= 18, `Expected at least 18 pinned external action references, found ${externalCount}`)
  assert.ok(localCount >= 1, `Expected local reusable workflow reference(s) to remain allowed, found ${localCount}`)
})

function parseWorkflowJobs(content) {
  const jobs = []
  const lines = content.split(/\r?\n/)
  let inJobsSection = false
  let currentJob = null

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]

    if (!inJobsSection) {
      if (/^jobs:\s*$/.test(line)) {
        inJobsSection = true
      }
      continue
    }

    if (/^\S/.test(line) && !line.startsWith('#')) {
      break
    }

    const jobMatch = line.match(/^ {2}([\w-]+):\s*$/)
    if (jobMatch) {
      currentJob = {
        name: jobMatch[1],
        lineNumber: index + 1,
        uses: null,
        runsOn: null,
        timeoutMinutes: null,
      }
      jobs.push(currentJob)
      continue
    }

    if (!currentJob) {
      continue
    }

    const usesMatch = line.match(/^ {4}uses:\s*(\S.*)$/)
    if (usesMatch) {
      currentJob.uses = usesMatch[1].trim()
    }

    const runsOnMatch = line.match(/^ {4}runs-on:\s*(\S.*)$/)
    if (runsOnMatch) {
      currentJob.runsOn = runsOnMatch[1].trim()
    }

    const timeoutMatch = line.match(/^ {4}timeout-minutes:\s*(\S.*)$/)
    if (timeoutMatch) {
      currentJob.timeoutMinutes = timeoutMatch[1].trim()
    }
  }

  return jobs
}

test('all runner jobs across .github/workflows/*.yml declare a positive integer timeout-minutes', () => {
  const workflowFiles = readdirSync(workflowsDir)
    .filter(file => /\.ya?ml$/i.test(file))
    .sort()

  assert.ok(workflowFiles.length > 0, 'Expected at least one workflow file under .github/workflows/')

  let runnerJobCount = 0
  let reusableCallerCount = 0

  for (const fileName of workflowFiles) {
    const content = readFileSync(path.join(workflowsDir, fileName), 'utf8')
    const jobs = parseWorkflowJobs(content)

    assert.ok(jobs.length > 0, `${fileName} must declare at least one job`)

    for (const job of jobs) {
      if (job.uses) {
        reusableCallerCount += 1
        assert.equal(
          job.timeoutMinutes,
          null,
          `${fileName}:${job.lineNumber} reusable workflow caller job "${job.name}" must not declare timeout-minutes`,
        )
        continue
      }

      runnerJobCount += 1
      assert.ok(
        job.timeoutMinutes !== null,
        `${fileName}:${job.lineNumber} runner job "${job.name}" must declare timeout-minutes`,
      )
      assert.match(
        job.timeoutMinutes,
        /^[1-9]\d*$/,
        `${fileName}:${job.lineNumber} runner job "${job.name}" timeout-minutes must be a positive integer, got "${job.timeoutMinutes}"`,
      )
    }
  }

  assert.ok(runnerJobCount >= 8, `Expected at least 8 runner jobs with timeout-minutes, found ${runnerJobCount}`)
  assert.ok(reusableCallerCount >= 1, `Expected at least 1 reusable workflow caller job, found ${reusableCallerCount}`)
})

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

function parseDockerfileFromInstructions(content) {
  const instructions = []
  const definedStages = new Set()
  const lines = content.split(/\r?\n/)

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }

    const match = trimmed.match(/^FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+([\w.-]+))?$/i)
    if (!match) {
      continue
    }

    const imageRef = match[1]
    const stageAlias = match[2] || null
    const isInternalStage = definedStages.has(imageRef.toLowerCase())

    instructions.push({
      lineNumber: index + 1,
      imageRef,
      stageAlias,
      isInternalStage,
    })

    if (stageAlias) {
      definedStages.add(stageAlias.toLowerCase())
    }
  }

  return instructions
}

test('Dockerfile pins every external FROM image to a 64-character lowercase sha256 digest and aligns node:24-slim stages', () => {
  const dockerfile = readFileSync(path.join(repoRoot, 'Dockerfile'), 'utf8')
  const instructions = parseDockerfileFromInstructions(dockerfile)

  const externalFroms = instructions.filter(entry => !entry.isInternalStage)
  const internalFroms = instructions.filter(entry => entry.isInternalStage)

  assert.ok(externalFroms.length >= 2, `Expected at least 2 external FROM instructions, found ${externalFroms.length}`)
  assert.ok(internalFroms.length >= 2, `Expected internal stage aliases (production-deps, builder), found ${internalFroms.length}`)

  const node24SlimDigests = []
  for (const entry of externalFroms) {
    assert.doesNotMatch(
      entry.imageRef,
      /\$/,
      `Dockerfile:${entry.lineNumber} must not use ARG interpolation in external FROM "${entry.imageRef}"`,
    )
    const digestMatch = entry.imageRef.match(/^([^@\s]+)@sha256:([0-9a-f]{64})$/)
    assert.ok(
      digestMatch,
      `Dockerfile:${entry.lineNumber} external FROM "${entry.imageRef}" must pin a 64-character lowercase @sha256: digest`,
    )

    if (digestMatch[1] === 'node:24-slim') {
      node24SlimDigests.push(digestMatch[2])
    }
  }

  assert.equal(node24SlimDigests.length, 2, `Expected 2 node:24-slim FROM stages, found ${node24SlimDigests.length}`)
  assert.equal(
    new Set(node24SlimDigests).size,
    1,
    `All node:24-slim FROM stages in Dockerfile must share the exact same @sha256: digest, got: ${node24SlimDigests.join(', ')}`,
  )
})

test('Dependabot v2 is configured for docker, github-actions, and npm ecosystems targeting master', () => {
  const dependabot = readFileSync(path.join(repoRoot, '.github', 'dependabot.yml'), 'utf8')

  assert.match(dependabot, /^version:\s*2$/m)
  assert.match(
    dependabot,
    /-\s+package-ecosystem:\s*['"]?docker['"]?\n[\s\S]*?directory:\s*['"]?\/['"]?\n[\s\S]*?target-branch:\s*['"]?master['"]?\n[\s\S]*?interval:\s*['"]?weekly['"]?\n[\s\S]*?open-pull-requests-limit:\s*[1-9]\d*/,
  )
  assert.match(
    dependabot,
    /-\s+package-ecosystem:\s*['"]?github-actions['"]?\n[\s\S]*?directory:\s*['"]?\/['"]?\n[\s\S]*?target-branch:\s*['"]?master['"]?\n[\s\S]*?interval:\s*['"]?weekly['"]?\n[\s\S]*?open-pull-requests-limit:\s*[1-9]\d*\n[\s\S]*?groups:/,
  )
  assert.match(
    dependabot,
    /-\s+package-ecosystem:\s*['"]?npm['"]?\n[\s\S]*?directory:\s*['"]?\/['"]?\n[\s\S]*?target-branch:\s*['"]?master['"]?\n[\s\S]*?interval:\s*['"]?weekly['"]?\n[\s\S]*?open-pull-requests-limit:\s*[1-9]\d*\n[\s\S]*?groups:/,
  )
})

test('dependency-security.yml runs PR dependency review and scheduled production audit with least-privilege permissions', () => {
  const securityWorkflow = readFileSync(path.join(workflowsDir, 'dependency-security.yml'), 'utf8')
  const dockerWorkflow = readFileSync(path.join(workflowsDir, 'docker.yml'), 'utf8')

  const topPermissions = extractTopLevelSection(securityWorkflow, 'permissions')
  assert.match(topPermissions, /^ {2}contents: read$/m)
  assert.doesNotMatch(topPermissions, /:\s*write/)

  const concurrency = extractTopLevelSection(securityWorkflow, 'concurrency')
  assert.match(concurrency, /^ {2}group: dependency-security-\$\{\{ .*\}\}$/m)
  assert.match(concurrency, /^ {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}$/m)

  const onSection = extractTopLevelSection(securityWorkflow, 'on')
  assert.match(onSection, /^ {2}pull_request:\n {4}branches: \[master\]$/m)
  assert.match(onSection, /^ {2}schedule:\n {4}- cron:/m)
  assert.match(onSection, /^ {2}workflow_dispatch:/m)

  const reviewJob = extractJobBlock(securityWorkflow, 'dependency-review')
  assert.match(reviewJob, /^ {4}if: github\.event_name == 'pull_request'$/m)
  assert.match(
    reviewJob,
    /uses: actions\/dependency-review-action@[0-9a-f]{40} # v\d+\.\d+\.\d+\n\s+with:\n\s+fail-on-severity: high\n\s+fail-on-scopes: runtime/,
  )

  const auditJob = extractJobBlock(securityWorkflow, 'audit-prod')
  assert.match(auditJob, /^ {4}if: github\.event_name == 'schedule' \|\| github\.event_name == 'workflow_dispatch'$/m)
  assert.match(auditJob, /run: npm ci --ignore-scripts/)
  assert.match(auditJob, /run: npm run audit:prod/)

  // Ensure docker.yml validate job remains decoupled from npm audit.
  const dockerValidateJob = extractJobBlock(dockerWorkflow, 'validate')
  assert.doesNotMatch(dockerValidateJob, /npm (?:run audit:prod|audit)/)
})

test('strict lint, Vite/Node type-check, pre-commit hooks, and EditorConfig guardrails are configured', () => {
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
  const eslintConfig = readFileSync(path.join(repoRoot, 'eslint.config.mjs'), 'utf8')
  const tsconfigNode = JSON.parse(readFileSync(path.join(repoRoot, 'tsconfig.node.json'), 'utf8'))
  const editorConfig = readFileSync(path.join(repoRoot, '.editorconfig'), 'utf8')
  const dockerWorkflow = readFileSync(path.join(workflowsDir, 'docker.yml'), 'utf8')

  assert.match(pkg.scripts.lint, /--max-warnings 0/)
  assert.match(pkg.scripts.lint, /\bvite\.config\.ts\b/)
  assert.match(pkg.scripts['lint:fix'], /eslint --fix/)
  assert.match(pkg.scripts['lint:fix'], /\bvite\.config\.ts\b/)
  assert.equal(pkg.scripts['type-check:node'], 'tsc -p tsconfig.node.json --noEmit')
  assert.match(pkg.scripts['type-check'], /\btype-check:node\b/)
  assert.equal(pkg.scripts['audit:prod'], 'npm audit --omit=dev --audit-level=high')
  assert.equal(pkg.scripts.prepare, 'simple-git-hooks')
  assert.equal(pkg['simple-git-hooks']?.['pre-commit'], 'npx lint-staged')
  assert.ok(pkg.devDependencies['simple-git-hooks'], 'simple-git-hooks must be in devDependencies')
  assert.ok(pkg.devDependencies['lint-staged'], 'lint-staged must be in devDependencies')

  const lintStaged = pkg['lint-staged'] || {}
  assert.ok(
    Object.values(lintStaged).some(cmd => typeof cmd === 'string' && cmd.includes('eslint --max-warnings 0')),
    'lint-staged must run eslint --max-warnings 0',
  )
  assert.ok(
    Object.values(lintStaged).some(cmd => typeof cmd === 'string' && cmd.includes('npm run type-check')),
    'lint-staged must run npm run type-check on TS/Vue/tsconfig changes',
  )

  assert.doesNotMatch(eslintConfig, /src\/templates/)
  assert.equal(tsconfigNode.compilerOptions?.strict, true)
  assert.equal(tsconfigNode.compilerOptions?.noEmit, true)
  assert.ok(Array.isArray(tsconfigNode.include) && tsconfigNode.include.includes('vite.config.ts'))

  const onSection = extractTopLevelSection(dockerWorkflow, 'on')
  assert.match(onSection, /'tsconfig\.node\.json'/)
  const validateJob = extractJobBlock(dockerWorkflow, 'validate')
  assert.match(validateJob, /tsconfig\.node\.json/)

  assert.match(editorConfig, /^root = true$/m)
  assert.match(editorConfig, /^indent_style = space$/m)
  assert.match(editorConfig, /^indent_size = 2$/m)
  assert.match(editorConfig, /\[Makefile\]\nindent_style = tab/)
  assert.match(editorConfig, /\[\*\.md\]\ntrim_trailing_whitespace = false/)
})

test('release workflows attest SLSA build provenance with least-privilege permissions and workflow_call propagation', () => {
  const dockerWorkflow = readFileSync(path.join(workflowsDir, 'docker.yml'), 'utf8')
  const fnosWorkflow = readFileSync(path.join(workflowsDir, 'fnos-fpk.yml'), 'utf8')

  // Top-level permissions remain read-only in both workflows.
  for (const [name, content] of [['docker.yml', dockerWorkflow], ['fnos-fpk.yml', fnosWorkflow]]) {
    const topPermissions = extractTopLevelSection(content, 'permissions')
    assert.match(topPermissions, /^ {2}contents: read$/m, `${name} top-level permissions must keep contents: read`)
    assert.doesNotMatch(topPermissions, /id-token:\s*write/, `${name} top-level permissions must not grant id-token: write`)
    assert.doesNotMatch(topPermissions, /attestations:\s*write/, `${name} top-level permissions must not grant attestations: write`)
  }

  // Non-publishing jobs must not receive OIDC or attestation write permissions.
  for (const jobName of ['validate', 'docker', 'release-platform']) {
    const jobBlock = extractJobBlock(dockerWorkflow, jobName)
    assert.doesNotMatch(jobBlock, /id-token:\s*write/, `docker.yml job "${jobName}" must not grant id-token: write`)
    assert.doesNotMatch(jobBlock, /attestations:\s*write/, `docker.yml job "${jobName}" must not grant attestations: write`)
  }

  const validatePackageJob = extractJobBlock(fnosWorkflow, 'validate-package')
  assert.doesNotMatch(validatePackageJob, /id-token:\s*write/, 'fnos-fpk.yml job "validate-package" must not grant id-token: write')
  assert.doesNotMatch(validatePackageJob, /attestations:\s*write/, 'fnos-fpk.yml job "validate-package" must not grant attestations: write')

  // release-platform retains BuildKit provenance & SBOM metadata.
  const releasePlatformJob = extractJobBlock(dockerWorkflow, 'release-platform')
  assert.match(releasePlatformJob, /^\s+provenance: true$/m)
  assert.match(releasePlatformJob, /^\s+sbom: true$/m)

  // release-manifest declares scoped permissions, captures sha256 index digest, and attests provenance.
  const releaseManifestJob = extractJobBlock(dockerWorkflow, 'release-manifest')
  assert.match(releaseManifestJob, /permissions:\n\s+contents: read\n\s+id-token: write\n\s+attestations: write/)
  assert.match(releaseManifestJob, /docker buildx imagetools create/)
  assert.match(releaseManifestJob, /docker buildx imagetools inspect --format '\{\{\.Manifest\.Digest\}\}'/)
  assert.match(releaseManifestJob, /\^sha256:\[0-9a-f\]\{64\}\$/)
  assert.match(
    releaseManifestJob,
    /uses: actions\/attest-build-provenance@[0-9a-f]{40} # v\d+\.\d+\.\d+\n\s+with:\n\s+subject-name: index\.docker\.io\/tophtab\/douyu-keep-just-works\n\s+subject-digest: \$\{\{ steps\.manifest\.outputs\.digest \}\}/,
  )

  // fnos-fpk caller job in docker.yml propagates required write permissions to workflow_call.
  const fnosCallerJob = extractJobBlock(dockerWorkflow, 'fnos-fpk')
  assert.match(fnosCallerJob, /permissions:\n\s+contents: write\n\s+id-token: write\n\s+attestations: write/)

  // fnos-fpk.yml build job declares required permissions and attests the built .fpk package.
  const fnosBuildJob = extractJobBlock(fnosWorkflow, 'build')
  assert.match(fnosBuildJob, /permissions:\n\s+contents: write\n\s+id-token: write\n\s+attestations: write/)
  assert.match(
    fnosBuildJob,
    /Build and checksum package[\s\S]*uses: actions\/attest-build-provenance@[0-9a-f]{40} # v\d+\.\d+\.\d+\n\s+with:\n\s+subject-path: \$\{\{ steps\.package\.outputs\.package_path \}\}/,
  )
})
