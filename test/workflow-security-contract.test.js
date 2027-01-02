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

test('Dependabot v2 is configured for docker and github-actions ecosystems targeting master', () => {
  const dependabot = readFileSync(path.join(repoRoot, '.github', 'dependabot.yml'), 'utf8')

  assert.match(dependabot, /^version:\s*2$/m)
  assert.match(
    dependabot,
    /-\s+package-ecosystem:\s*['"]?docker['"]?\n[\s\S]*?directory:\s*['"]?\/['"]?\n[\s\S]*?target-branch:\s*['"]?master['"]?\n[\s\S]*?interval:\s*['"]?weekly['"]?\n[\s\S]*?open-pull-requests-limit:\s*[1-9]\d*/,
  )
  assert.match(
    dependabot,
    /-\s+package-ecosystem:\s*['"]?github-actions['"]?\n[\s\S]*?directory:\s*['"]?\/['"]?\n[\s\S]*?target-branch:\s*['"]?master['"]?\n[\s\S]*?interval:\s*['"]?weekly['"]?\n[\s\S]*?open-pull-requests-limit:\s*[1-9]\d*/,
  )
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
