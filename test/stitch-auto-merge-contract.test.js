const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')

function readRepoFile(relativePath) {
  return readFileSync(path.join(repoRoot, relativePath), 'utf8')
}

function extractJobBlock(workflow, jobName) {
  const startPattern = new RegExp(`^  ${jobName}:\\n`, 'm')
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

function extractRunBlocks(workflow) {
  const blocks = []
  const lines = workflow.split(/\r?\n/)

  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^(\s*)run:\s*\|-?\s*$/)
    if (!match) {
      continue
    }

    const baseIndent = match[1].length
    const bodyLines = []

    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const line = lines[cursor]
      if (line.trim() === '') {
        bodyLines.push(line)
        continue
      }

      const lineIndent = line.match(/^(\s*)/)[1].length
      if (lineIndent <= baseIndent) {
        break
      }

      bodyLines.push(line)
      index = cursor
    }

    blocks.push(bodyLines.join('\n'))
  }

  return blocks
}

const MANDATORY_SECURITY_CONDITIONS = [
  'github.event.pull_request.head.repo != null',
  'github.event.pull_request.head.repo.fork == false',
  'github.event.pull_request.head.repo.full_name == github.repository',
  'github.event.pull_request.user.login == \'google-labs-stitch[bot]\'',
  'github.event.pull_request.base.ref == \'master\'',
]

test('Stitch auto-merge workflow enforces triggers, security isolation, and concurrency', () => {
  const workflow = readRepoFile('.github/workflows/stitch-auto-merge.yml')

  // Trigger: pull_request targeting master with required event types.
  assert.match(workflow, /^on:\n {2}pull_request:\n {4}branches: \[master\]\n {4}types: \[opened, reopened, ready_for_review, synchronize, closed\]$/m)

  // Security: denies permissions at top level.
  assert.match(workflow, /^permissions: \{\}$/m)

  // Security: never uses pull_request_target or checks out untrusted PR head code.
  assert.doesNotMatch(workflow, /pull_request_target/)
  assert.doesNotMatch(workflow, /actions\/checkout/)

  // Concurrency: grouped by PR number with cancel-in-progress enabled.
  assert.match(
    workflow,
    /^concurrency:\n {2}group: stitch-auto-merge-\$\{\{ github\.event\.pull_request\.number \}\}\n {2}cancel-in-progress: true$/m,
  )

  // Security: avoids direct ${{ ... }} interpolation inside any run script.
  const runBlocks = extractRunBlocks(workflow)
  assert.equal(runBlocks.length, 2, 'Expected exactly two multiline run blocks (auto-merge and cleanup-branch)')
  for (const runBlock of runBlocks) {
    assert.doesNotMatch(runBlock, /\$\{\{/)
  }
})

test('Stitch auto-merge job enables native squash auto-merge with strict guards', () => {
  const workflow = readRepoFile('.github/workflows/stitch-auto-merge.yml')
  const job = extractJobBlock(workflow, 'auto-merge')

  for (const condition of MANDATORY_SECURITY_CONDITIONS) {
    assert.ok(job.includes(condition), `auto-merge job must check: ${condition}`)
  }

  assert.ok(job.includes('github.event.action != \'closed\''))
  assert.ok(job.includes('!github.event.pull_request.draft'))
  assert.ok(job.includes('github.event.pull_request.auto_merge == null'))

  assert.match(job, /^ {4}runs-on: ubuntu-24\.04$/m)
  assert.match(job, /^ {4}permissions:\n {6}contents: write\n {6}pull-requests: write$/m)

  // Env-based passing of GitHub context values.
  assert.match(job, /GH_TOKEN: \$\{\{ github\.token \}\}/)
  assert.match(job, /GH_REPO: \$\{\{ github\.repository \}\}/)
  assert.match(job, /PR_NUMBER: \$\{\{ github\.event\.pull_request\.number \}\}/)
  assert.match(job, /PR_HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/)

  // Native squash auto-merge command pinned to exact head commit.
  assert.ok(
    job.includes('gh pr merge "$PR_NUMBER" --repo "$GH_REPO" --auto --squash --match-head-commit "$PR_HEAD_SHA"'),
  )
})

test('Stitch cleanup-branch job idempotently deletes merged stitch/* branches', () => {
  const workflow = readRepoFile('.github/workflows/stitch-auto-merge.yml')
  const job = extractJobBlock(workflow, 'cleanup-branch')

  for (const condition of MANDATORY_SECURITY_CONDITIONS) {
    assert.ok(job.includes(condition), `cleanup-branch job must check: ${condition}`)
  }

  assert.ok(job.includes('github.event.action == \'closed\''))
  assert.ok(job.includes('github.event.pull_request.merged == true'))
  assert.ok(job.includes('startsWith(github.event.pull_request.head.ref, \'stitch/\')'))

  assert.match(job, /^ {4}runs-on: ubuntu-24\.04$/m)
  assert.match(job, /^ {4}permissions:\n {6}contents: write$/m)
  assert.doesNotMatch(job, /pull-requests: write/)

  // Env-based passing of GitHub context values.
  assert.match(job, /GH_TOKEN: \$\{\{ github\.token \}\}/)
  assert.match(job, /GH_REPO: \$\{\{ github\.repository \}\}/)
  assert.match(job, /HEAD_REF: \$\{\{ github\.event\.pull_request\.head\.ref \}\}/)

  // Safely URL-encodes branch ref and deletes via GitHub API with 404/422 idempotency.
  assert.match(job, /ENCODED_HEAD_REF=.*@uri/)
  assert.match(job, /gh api -X DELETE "repos\/\$\{GH_REPO\}\/git\/refs\/heads\/\$\{ENCODED_HEAD_REF\}"/)
  assert.match(job, /404\|422/)
})
