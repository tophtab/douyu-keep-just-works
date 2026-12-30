const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')

function readRepoFile(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8')
}

test('PasswordToggle remains keyboard focusable and preserves button semantics', () => {
  const source = readRepoFile('src/docker/webui/components/PasswordToggle.vue')
  const buttonMatch = source.match(/<button\b[\s\S]*?>/)

  assert.ok(buttonMatch, 'PasswordToggle.vue should render a native <button> element')

  const buttonTag = buttonMatch[0]
  assert.doesNotMatch(
    buttonTag,
    /(?::|v-bind:)?tabindex\s*=\s*["']\s*-\d+\s*["']/i,
    'PasswordToggle button must not use a negative tabindex that blocks keyboard focus',
  )
  assert.match(buttonTag, /\btype="button"/, 'PasswordToggle must keep type="button" to prevent unintended form submission')
  assert.match(buttonTag, /:aria-pressed=/, 'PasswordToggle must bind aria-pressed for assistive technologies')
  assert.match(buttonTag, /:aria-label=/, 'PasswordToggle must bind aria-label')
  assert.match(buttonTag, /:title=/, 'PasswordToggle must bind title')
  assert.match(buttonTag, /:disabled=/, 'PasswordToggle must forward disabled state')
  assert.match(buttonTag, /@click="emit\('toggle'\)"/, 'PasswordToggle must emit toggle on activation')
})

test('PasswordToggle callers do not override tabindex with a negative value', () => {
  const callers = [
    { file: 'src/docker/webui/components/AuthShell.vue', expectedCount: 1 },
    { file: 'src/docker/webui/components/PushSettingsPage.vue', expectedCount: 1 },
    { file: 'src/docker/webui/components/SecurityPage.vue', expectedCount: 3 },
  ]

  for (const { file, expectedCount } of callers) {
    const source = readRepoFile(file)
    const usages = source.match(/<PasswordToggle\b[\s\S]*?\/>/g) || []
    assert.equal(usages.length, expectedCount, `${file} should mount ${expectedCount} PasswordToggle instance(s)`)

    for (const usage of usages) {
      assert.doesNotMatch(
        usage,
        /(?::|v-bind:)?tabindex\s*=\s*["']\s*-\d+\s*["']/i,
        `${file} must not pass a negative tabindex to PasswordToggle`,
      )
    }
  }
})

test('PasswordToggle keeps visible keyboard focus styling', () => {
  const css = readRepoFile('src/docker/webui/styles/components.css')
  assert.match(
    css,
    /\.auth-password-toggle:focus-visible\s*\{[^}]*outline\s*:/,
    'components.css should define a visible focus outline for .auth-password-toggle:focus-visible',
  )
})
