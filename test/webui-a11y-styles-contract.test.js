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

function parseTokens(block) {
  const tokens = {}
  for (const match of block.matchAll(/(--[\w-]+):([^;]+);/g)) {
    tokens[match[1]] = match[2].trim()
  }
  return tokens
}

function resolveColor(value, tokens, bgRgb = [255, 255, 255]) {
  let raw = value.trim()
  while (raw.startsWith('var(')) {
    const varName = raw.slice(4, -1).trim()
    raw = tokens[varName]
    assert.ok(raw, `missing CSS variable ${varName}`)
    raw = raw.trim()
  }
  if (raw.startsWith('#')) {
    let hex = raw.slice(1)
    if (hex.length === 3) {
      hex = hex.split('').map(c => c + c).join('')
    }
    return [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
    ]
  }
  const rgba = raw.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)$/)
  assert.ok(rgba, `unsupported color format: ${raw}`)
  const r = Number(rgba[1])
  const g = Number(rgba[2])
  const b = Number(rgba[3])
  const a = rgba[4] === undefined ? 1 : Number(rgba[4])
  return [
    Math.round(r * a + bgRgb[0] * (1 - a)),
    Math.round(g * a + bgRgb[1] * (1 - a)),
    Math.round(b * a + bgRgb[2] * (1 - a)),
  ]
}

function extractGradientStops(value, tokens) {
  let raw = value.trim()
  while (raw.startsWith('var(')) {
    const varName = raw.slice(4, -1).trim()
    raw = tokens[varName]
    assert.ok(raw, `missing CSS variable ${varName}`)
    raw = raw.trim()
  }
  const hexes = raw.match(/#[0-9a-f]{3,6}/gi)
  assert.ok(hexes && hexes.length >= 1, `expected color stops in ${raw}`)
  return hexes.map(hex => resolveColor(hex, tokens))
}

function relativeLuminance([r, g, b]) {
  const channel = (c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrastRatio(c1, c2) {
  const l1 = relativeLuminance(c1)
  const l2 = relativeLuminance(c2)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

test('light and dark theme text tokens meet WCAG 2.2 SC 1.4.3 (>= 4.5:1)', () => {
  const lightTokens = parseTokens(extractBlock(baseCss, ':root'))
  const darkTokens = {
    ...lightTokens,
    ...parseTokens(extractBlock(baseCss, 'body[data-theme="dark"]')),
  }

  for (const [themeName, tokens] of [['light', lightTokens], ['dark', darkTokens]]) {
    const bg = resolveColor(tokens['--bg'], tokens)
    const surface = resolveColor(tokens['--surface'], tokens, bg)
    const surfaceStrong = resolveColor(tokens['--surface-strong'], tokens, bg)
    const accentSoft = resolveColor(tokens['--accent-soft'], tokens, surface)
    const dangerSoft = resolveColor(tokens['--danger-soft'], tokens, surface)
    const pillOff = resolveColor('rgba(120,138,160,.14)', tokens, surface)
    const pillOk = resolveColor('rgba(39,178,127,.16)', tokens, surface)
    const pillWarn = resolveColor('rgba(248,184,76,.16)', tokens, surface)

    const textChecks = [
      ['--muted on --surface', resolveColor(tokens['--muted'], tokens), surface],
      ['--muted on --surface-strong (placeholder)', resolveColor(tokens['--muted'], tokens), surfaceStrong],
      ['--muted on .pill.off', resolveColor(tokens['--muted'], tokens), pillOff],
      ['--accent on --surface', resolveColor(tokens['--accent'], tokens), surface],
      ['--accent on --accent-soft', resolveColor(tokens['--accent'], tokens), accentSoft],
      ['--success on --surface', resolveColor(tokens['--success'], tokens), surface],
      ['--success on .pill.ok', resolveColor(tokens['--success'], tokens), pillOk],
      ['--warning on --surface', resolveColor(tokens['--warning'], tokens), surface],
      ['--warning on .pill.warn', resolveColor(tokens['--warning'], tokens), pillWarn],
      ['--danger on --surface', resolveColor(tokens['--danger'], tokens), surface],
      ['--danger-text on --danger-soft (.auth-error)', resolveColor(tokens['--danger-text'], tokens), dangerSoft],
    ]

    for (const [label, fg, background] of textChecks) {
      const ratio = contrastRatio(fg, background)
      assert.ok(ratio >= 4.5, `${themeName} ${label} contrast ${ratio.toFixed(2)}:1 is below 4.5:1`)
    }

    const onAccent = resolveColor(tokens['--on-accent'], tokens)
    for (const gradToken of ['--accent-gradient', '--danger-gradient']) {
      for (const stop of extractGradientStops(tokens[gradToken], tokens)) {
        const ratio = contrastRatio(onAccent, stop)
        assert.ok(ratio >= 4.5, `${themeName} --on-accent on ${gradToken} stop contrast ${ratio.toFixed(2)}:1 is below 4.5:1`)
      }
    }
  }
})

test('non-text control borders, switches, and focus indicators meet WCAG 2.2 SC 1.4.11 (>= 3.0:1)', () => {
  const lightTokens = parseTokens(extractBlock(baseCss, ':root'))
  const darkTokens = {
    ...lightTokens,
    ...parseTokens(extractBlock(baseCss, 'body[data-theme="dark"]')),
  }

  for (const [themeName, tokens] of [['light', lightTokens], ['dark', darkTokens]]) {
    const bg = resolveColor(tokens['--bg'], tokens)
    const surface = resolveColor(tokens['--surface'], tokens, bg)
    const surfaceStrong = resolveColor(tokens['--surface-strong'], tokens, bg)
    const surfaceSoft = resolveColor(tokens['--surface-soft'], tokens, bg)

    const lineStrongOnSurface = resolveColor(tokens['--line-strong'], tokens, surface)
    const lineStrongOnStrong = resolveColor(tokens['--line-strong'], tokens, surfaceStrong)
    const lineStrongOnSoft = resolveColor(tokens['--line-strong'], tokens, surfaceSoft)

    assert.ok(contrastRatio(lineStrongOnSurface, surface) >= 3.0, `${themeName} --line-strong on --surface < 3:1`)
    assert.ok(contrastRatio(lineStrongOnStrong, surfaceStrong) >= 3.0, `${themeName} --line-strong on --surface-strong < 3:1`)
    assert.ok(contrastRatio(lineStrongOnSoft, surfaceSoft) >= 3.0, `${themeName} --line-strong on --surface-soft < 3:1`)

    const switchOffBg = resolveColor(tokens['--switch-off-bg'], tokens, surface)
    const switchOffBorder = resolveColor(tokens['--switch-off-border'], tokens, surface)
    const switchOnBorder = resolveColor(tokens['--switch-on-border'], tokens, surface)
    const switchThumb = resolveColor(tokens['--switch-thumb'], tokens)

    assert.ok(contrastRatio(switchOffBg, surface) >= 3.0, `${themeName} --switch-off-bg on --surface < 3:1`)
    assert.ok(contrastRatio(switchOffBorder, surface) >= 3.0, `${themeName} --switch-off-border on --surface < 3:1`)
    assert.ok(contrastRatio(switchThumb, switchOffBg) >= 3.0, `${themeName} --switch-thumb on --switch-off-bg < 3:1`)
    assert.ok(contrastRatio(switchOnBorder, surface) >= 3.0, `${themeName} --switch-on-border on --surface < 3:1`)

    for (const stop of extractGradientStops(tokens['--switch-on-bg'], tokens)) {
      assert.ok(contrastRatio(stop, surface) >= 3.0, `${themeName} --switch-on-bg on --surface < 3:1`)
      assert.ok(contrastRatio(switchThumb, stop) >= 3.0, `${themeName} --switch-thumb on --switch-on-bg < 3:1`)
    }

    const focusOutline = resolveColor(tokens['--focus-outline'], tokens)
    const focusHalo = resolveColor(tokens['--focus-halo'], tokens)
    assert.ok(contrastRatio(focusOutline, surface) >= 3.0, `${themeName} --focus-outline on --surface < 3:1`)
    assert.ok(contrastRatio(focusOutline, surfaceStrong) >= 3.0, `${themeName} --focus-outline on --surface-strong < 3:1`)
    assert.ok(contrastRatio(focusOutline, focusHalo) >= 3.0, `${themeName} --focus-outline on --focus-halo < 3:1`)
  }
})

test('focus-visible rules preserve dual-ring outlines, active specificity, semantic tokens, placeholders, and forced-colors', () => {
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

  assert.match(componentsCss, /input::placeholder,\s*textarea::placeholder\s*\{[^}]*color\s*:\s*var\(--muted\)[^}]*opacity\s*:\s*1/)
  assert.match(componentsCss, /\.btn-danger\s*\{[^}]*background\s*:\s*var\(--danger-gradient\)[^}]*color\s*:\s*var\(--on-accent\)/)
  assert.match(componentsCss, /\.cookie-input-frame:focus-within\s*\{[^}]*outline\s*:\s*2px solid var\(--focus-outline\)/)
  assert.match(componentsCss, /\.switch-input:focus-visible \+ \.switch-slider\s*\{[^}]*outline\s*:\s*2px solid var\(--focus-outline\)/)
})
