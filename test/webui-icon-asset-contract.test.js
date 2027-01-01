const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')
const webuiDir = path.join(repoRoot, 'src/docker/webui')
const publicIconPath = path.join(webuiDir, 'public/icon.png')

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
const MAX_ICON_BYTES = 25_600
const MIN_ICON_DIMENSION = 128
const MAX_ICON_DIMENSION = 192

function hasPngChunk(buffer, chunkType) {
  let offset = 8
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii')
    if (type === chunkType) {
      return true
    }
    offset += 12 + length
  }
  return false
}

test('WebUI public icon.png stays within size and dimension budgets with transparency preserved', () => {
  const iconBytes = fs.readFileSync(publicIconPath)

  assert.ok(iconBytes.length >= 26, 'icon.png must be a valid PNG with an IHDR chunk')
  assert.ok(
    iconBytes.subarray(0, 8).equals(PNG_SIGNATURE),
    'icon.png must start with the standard PNG file signature',
  )
  assert.equal(
    iconBytes.subarray(12, 16).toString('ascii'),
    'IHDR',
    'icon.png must declare an IHDR chunk immediately after the PNG signature',
  )

  const width = iconBytes.readUInt32BE(16)
  const height = iconBytes.readUInt32BE(20)
  const colorType = iconBytes[25]

  assert.equal(width, height, `icon.png must be square, got ${width}x${height}`)
  assert.ok(
    width >= MIN_ICON_DIMENSION && width <= MAX_ICON_DIMENSION,
    `icon.png dimensions must be within ${MIN_ICON_DIMENSION}-${MAX_ICON_DIMENSION}px, got ${width}x${height}`,
  )
  assert.ok(
    iconBytes.length <= MAX_ICON_BYTES,
    `icon.png must not exceed ${MAX_ICON_BYTES} bytes (25 KiB), got ${iconBytes.length} bytes`,
  )

  const hasAlphaChannel = colorType === 4 || colorType === 6 || (colorType === 3 && hasPngChunk(iconBytes, 'tRNS'))
  assert.ok(hasAlphaChannel, `icon.png must preserve transparency (colorType=${colorType})`)
})

test('WebUI entry HTML and logo components reference /icon.png', () => {
  const indexHtml = fs.readFileSync(path.join(webuiDir, 'index.html'), 'utf8')
  const authShellVue = fs.readFileSync(path.join(webuiDir, 'components/AuthShell.vue'), 'utf8')
  const sidebarNavVue = fs.readFileSync(path.join(webuiDir, 'components/SidebarNav.vue'), 'utf8')

  assert.match(indexHtml, /<link\s+rel="icon"\s+type="image\/png"\s+href="\/icon\.png">/)
  assert.match(authShellVue, /<img\s+class="auth-logo"\s+src="\/icon\.png"/)
  assert.match(sidebarNavVue, /<img\s+class="brand-logo"\s+src="\/icon\.png"/)
})
