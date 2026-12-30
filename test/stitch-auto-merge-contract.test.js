const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')

function readRepoFile(relativePath) {
  return readFileSync(path.join(repoRoot, relativePath), 'utf8')
}

test('Stitch auto-merge workflow enforces strict security and CI guardrails', () => {
  const workflow = readRepoFile('.github/workflows/stitch-auto-merge.yml')
  const dockerWorkflow = readRepoFile('.github/workflows/docker.yml')
  const fnosWorkflow = readRepoFile('.github/workflows/fnos-fpk.yml')

  // Aligns with the exact CI workflow names in this repository.
  assert.match(dockerWorkflow, /^name: Docker Build & Push$/m)
  assert.match(fnosWorkflow, /^name: Build fnOS FPK$/m)
  assert.match(workflow, /workflow_run:[\s\S]*- Docker Build & Push/)
  assert.match(workflow, /workflow_run:[\s\S]*- Build fnOS FPK/)
  assert.match(workflow, /types:\n\s+- completed/)

  // Security: never uses pull_request_target or checks out untrusted PR head code.
  assert.doesNotMatch(workflow, /pull_request_target/)
  assert.doesNotMatch(workflow, /actions\/checkout/)

  // Security: denies permissions at top level and grants least-privilege job permissions.
  assert.match(workflow, /^permissions: \{\}$/m)
  assert.match(workflow, /contents: write/)
  assert.match(workflow, /pull-requests: write/)

  // Security: blocks fork PRs and restricts strictly to same-repo PRs on master.
  assert.match(workflow, /github\.event\.workflow_run\.event == 'pull_request'/)
  assert.match(workflow, /github\.event\.workflow_run\.conclusion == 'success'/)
  assert.match(workflow, /github\.event\.workflow_run\.head_repository\.fork == false/)
  assert.match(workflow, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/)
  assert.match(workflow, /TARGET_BASE_BRANCH: master/)
  assert.match(workflow, /\.head\.repo\.fork == false/)
  assert.match(workflow, /\.head\.repo\.full_name == \$repo/)

  // Security: restricts strictly to Stitch's GitHub App bot login.
  assert.match(workflow, /ALLOWED_AUTHOR: google-labs-stitch\[bot\]/)
  assert.match(workflow, /\.user\.login == \$author and \.user\.type == "Bot"/)

  // Safety: verifies all PR checks/workflows pass and squash-merges matching exact head SHA.
  assert.match(workflow, /\/actions\/runs\?head_sha=/)
  assert.match(workflow, /\/check-runs\?filter=latest/)
  assert.match(workflow, /gh pr merge "\$\{pr_number\}"/)
  assert.match(workflow, /--squash/)
  assert.match(workflow, /--match-head-commit "\$\{HEAD_SHA\}"/)

  // Security: avoids direct ${{ github.event.* }} interpolation inside run scripts.
  const runBlock = workflow.slice(workflow.indexOf('run: |'))
  assert.doesNotMatch(runBlock, /\$\{\{/)
})
