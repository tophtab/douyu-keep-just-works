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
