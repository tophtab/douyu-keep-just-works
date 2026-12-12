const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

test('buildLoginVk matches the Douyu login signature vector', () => {
  const { buildLoginVk } = loadTypeScriptModule('src/core/douyu-ws.ts')
  assert.equal(buildLoginVk('1700000000', 'babc123'), '4b051c1574497dc7574e7f78c30c0eed')
})

test('encodeDouyuMessage escapes @ and / and terminates with NUL', () => {
  const { encodeDouyuMessage } = loadTypeScriptModule('src/core/douyu-ws.ts')
  assert.equal(
    encodeDouyuMessage({ type: 'test', value: 'a@b/c' }),
    'type@=test/value@=a@Ab@Sc/\0',
  )
})

test('decodeDouyuMessages returns every NUL-terminated STT frame', () => {
  const { decodeDouyuMessages } = loadTypeScriptModule('src/core/douyu-ws.ts')
  const raw = Buffer.from('type@=loginres/roomgroup@=1/\0type@=blst/rid@=1/\0', 'utf8')
  assert.deepEqual(decodeDouyuMessages(raw), [
    'type@=loginres/roomgroup@=1/',
    'type@=blst/rid@=1/',
  ])
})
