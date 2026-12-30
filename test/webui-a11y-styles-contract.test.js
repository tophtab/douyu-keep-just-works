const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const stylesDir = path.resolve(__dirname, '../src/docker/webui/styles')
const baseCss = fs.readFileSync(path.join(stylesDir, 'base.css'), 'utf8')
const shellCss = fs.readFileSync(path.join(stylesDir, 'shell.css'), 'utf8')
const componentsCss = fs.readFileSync(path.join(stylesDir, 'components.css'), 'utf8')

function extractBlock(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))
  assert.ok(match, `expected CSS block for ${selector}`)
  return match[1]
}

test('focus-visible rules preserve dual-ring outlines, active specificity, semantic tokens, and forced-colors', () => {
  assert.match(baseCss, /@media\s*\(\s*forced-colors\s*:\s*active\s*\)/)
  assert.match(baseCss, /HighlightText/)

  assert.doesNotMatch(shellCss, /outline\s*:\s*none/)
  const componentsWithoutCookieReset = componentsCss.replace(
    /\.cookie-input:focus,\s*\.cookie-input:focus-visible\s*\{[^}]*\}/,
    '',
  )
  assert.doesNotMatch(componentsWithoutCookieReset, /outline\s*:\s*none/)

  const tabActiveIndex = shellCss.indexOf('.tab-btn.active{')
  const themeActiveIndex = shellCss.indexOf('.theme-option.active{')
  const tabActiveFocusIndex = shellCss.indexOf('.tab-btn.active:focus-visible')
  const themeActiveFocusIndex = shellCss.indexOf('.theme-option.active:focus-visible')
  assert.ok(tabActiveIndex >= 0 && themeActiveIndex >= 0)
  assert.ok(tabActiveFocusIndex > tabActiveIndex, '.tab-btn.active:focus-visible must appear after .tab-btn.active')
  assert.ok(themeActiveFocusIndex > themeActiveIndex, '.theme-option.active:focus-visible must appear after .theme-option.active')

  const authErrorBlock = extractBlock(shellCss, '.auth-error')
  assert.match(authErrorBlock, /color\s*:\s*var\(--danger-text\)/)
  assert.match(authErrorBlock, /background\s*:\s*var\(--danger-soft\)/)
  assert.doesNotMatch(authErrorBlock, /#ff9b9b/i)

  assert.match(componentsCss, /\.btn-danger\s*\{[^}]*background\s*:\s*var\(--danger-gradient\)[^}]*color\s*:\s*var\(--on-accent\)/)
  assert.match(componentsCss, /\.cookie-input-frame:focus-within\s*\{[^}]*outline\s*:\s*2px solid var\(--focus-outline\)/)
  assert.match(componentsCss, /\.switch-input:focus-visible \+ \.switch-slider\s*\{[^}]*outline\s*:\s*2px solid var\(--focus-outline\)/)
})
