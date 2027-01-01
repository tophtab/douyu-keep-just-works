const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { loadTypeScriptModule, repoRoot } = require('./helpers/typescript-module-loader')

test('typescript-module-loader avoids deprecated module.parent and targets ES2024', () => {
  const loaderPath = path.join(repoRoot, 'test/helpers/typescript-module-loader.js')
  const source = fs.readFileSync(loaderPath, 'utf8')

  assert.equal(source.includes('module.parent'), false)
  assert.equal(source.includes('new Module(filename)'), true)
  assert.equal(source.includes('ts.ScriptTarget.ES2024'), true)
  assert.equal(source.includes('ts.ScriptTarget.ES2022'), false)
})

test('loadTypeScriptModule loads modules without module.parent, resolves relative imports, injects mocks, and reuses cache', async () => {
  const cache = new Map()
  const dnsCalls = []
  const axiosCalls = []
  const mocks = {
    'node:dns': {
      promises: {
        lookup: async (hostname, options) => {
          dnsCalls.push({ hostname, options })
          return [{ address: '93.184.216.34', family: 4 }]
        },
      },
    },
    'axios': {
      post: async (url, body, config) => {
        axiosCalls.push({ url, body, config })
        return { data: { success: true } }
      },
    },
  }

  const first = loadTypeScriptModule('src/docker/runtime-notify.ts', mocks, cache)
  const second = loadTypeScriptModule('src/docker/runtime-notify.ts', mocks, cache)

  // Shared cache with identical mock keys returns the exact same module exports instance
  assert.equal(first, second)

  // Relative TypeScript imports (e.g. ./config-validation, ../core/errors) are resolved and cached without module.parent
  const cachedPaths = [...cache.keys()].map(key => key.split('\0')[0])
  assert.equal(cachedPaths.includes(path.normalize('src/docker/runtime-notify.ts')), true)
  assert.equal(cachedPaths.includes(path.normalize('src/docker/config-validation.ts')), true)
  assert.equal(cachedPaths.includes(path.normalize('src/core/errors.ts')), true)
  for (const loadedModule of cache.values()) {
    assert.equal(loadedModule.parent, undefined)
  }

  // Injected mocks are used when executing loaded module code
  first.setPushChannelConfig({
    enabled: true,
    baseUrl: 'https://push.example.com',
    token: 'loader-test-token',
    mode: 'text',
  })
  const result = await first.sendCard({
    title: 'Loader Regression Test',
    elements: [{ tag: 'markdown', content: 'ok' }],
    fallbackText: 'ok',
  })
  assert.deepEqual(result, { ok: true })
  assert.equal(dnsCalls.length, 1)
  assert.equal(axiosCalls.length, 1)

  // Different mock keys on the same cache create a distinct module instance
  const withDifferentMocks = loadTypeScriptModule('src/docker/runtime-notify.ts', {
    ...mocks,
    './logger': {
      scrubSensitive: text => text,
    },
  }, cache)
  assert.notEqual(withDifferentMocks, first)
})
