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
