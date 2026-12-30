const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { loadTypeScriptModule, repoRoot } = require('./helpers/typescript-module-loader')

function createRef(value) {
  return { value }
}

function withMockBrowserEnv(initialHref, run) {
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document
  const originalCustomEvent = globalThis.CustomEvent

  const replaceStateCalls = []
  const dispatchedEvents = []
  const bodyAttributes = new Map()
  const listeners = new Map()

  globalThis.window = {
    location: { href: initialHref },
    history: {
      replaceState: (state, title, url) => {
        replaceStateCalls.push({ state, title, url })
      },
    },
  }

  globalThis.document = {
    body: {
      setAttribute: (name, value) => {
        bodyAttributes.set(name, value)
      },
    },
    dispatchEvent: (event) => {
      dispatchedEvents.push(event)
      return true
    },
    addEventListener: (name, handler) => {
      listeners.set(name, handler)
    },
    removeEventListener: (name) => {
      listeners.delete(name)
    },
  }

  if (typeof globalThis.CustomEvent !== 'function') {
    globalThis.CustomEvent = class CustomEvent {
      constructor(type, init = {}) {
        this.type = type
        this.detail = init.detail
      }
    }
  }

  const restore = () => {
    if (originalWindow === undefined) {
      delete globalThis.window
    } else {
      globalThis.window = originalWindow
    }
    if (originalDocument === undefined) {
      delete globalThis.document
    } else {
      globalThis.document = originalDocument
    }
    if (originalCustomEvent === undefined) {
      delete globalThis.CustomEvent
    } else {
      globalThis.CustomEvent = originalCustomEvent
    }
  }

  return Promise.resolve()
    .then(() => run({ replaceStateCalls, dispatchedEvents, bodyAttributes, listeners }))
    .finally(restore)
}

function loadAuthSessionModule(requestJsonImpl) {
  const mountedHooks = []
  const unmountedHooks = []
  const toasts = []

  const mod = loadTypeScriptModule('src/docker/webui/auth.ts', {
    vue: {
      onMounted: fn => mountedHooks.push(fn),
      onBeforeUnmount: fn => unmountedHooks.push(fn),
      ref: createRef,
      watch: (source, callback, options) => {
        if (options?.immediate) {
          callback(source.value)
        }
      },
    },
    './request': {
      UNAUTHORIZED_EVENT_NAME: 'dykw:unauthorized',
      requestJson: requestJsonImpl,
    },
    './toast': {
      showToast: (message, ok) => {
        toasts.push({ message, ok })
      },
    },
  })

  return {
    useAuthSession: mod.useAuthSession,
    mountedHooks,
    unmountedHooks,
    toasts,
  }
}

test('AuthShell login form specifies method="post" to prevent GET credential leaks', () => {
  const source = fs.readFileSync(
    path.join(repoRoot, 'src/docker/webui/components/AuthShell.vue'),
    'utf8',
  )
  const formMatch = source.match(/<form\s[^>]*\bid="login-form"[^>]*>/)
  assert.ok(formMatch, 'expected <form id="login-form"> in AuthShell.vue')
  assert.match(
    formMatch[0],
    /\bmethod="post"/i,
    '<form id="login-form"> must specify method="post"',
  )
})

test('useAuthSession ignores ?web-password= on mount, strips it while preserving query/hash, and allows manual login', async () => {
  await withMockBrowserEnv(
    'http://127.0.0.1:3000/?foo=bar&web-password=canary-secret-123&baz=1#section-2',
    async ({ replaceStateCalls }) => {
      const requests = []
      let protectedLoads = 0
      let protectedClears = 0

      const { useAuthSession, mountedHooks } = loadAuthSessionModule(async (url, options = {}) => {
        requests.push({ url, method: options.method || 'GET', body: options.body })
        if (url === '/api/auth/status') {
          return { authenticated: false }
        }
        if (url === '/api/auth/login') {
          const parsed = JSON.parse(options.body)
          if (parsed.password === 'manual-secret-456') {
            return { ok: true }
          }
          throw new Error('密码错误')
        }
        throw new Error(`Unexpected request: ${url}`)
      })

      const session = useAuthSession({
        clearProtectedState: () => {
          protectedClears += 1
        },
        loadProtectedData: async () => {
          protectedLoads += 1
        },
      })

      for (const hook of mountedHooks) {
        hook()
      }

      // Allow async loadAuthStatus() microtasks to settle
      await new Promise(resolve => setImmediate(resolve))

      assert.deepEqual(
        requests.map(r => `${r.method} ${r.url}`),
        ['GET /api/auth/status'],
        'mounting with ?web-password= must only check /api/auth/status and never POST /api/auth/login',
      )
      assert.equal(session.authChecked.value, true)
      assert.equal(session.authenticated.value, false)
      assert.equal(session.password.value, '')
      assert.equal(protectedLoads, 0)
      assert.equal(protectedClears, 0)

      assert.equal(replaceStateCalls.length, 1)
      assert.equal(replaceStateCalls[0].url, '/?foo=bar&baz=1#section-2')

      // Manual form login should still authenticate normally
      session.password.value = 'manual-secret-456'
      await session.submitLogin()

      assert.deepEqual(
        requests.map(r => `${r.method} ${r.url}`),
        ['GET /api/auth/status', 'POST /api/auth/login'],
      )
      assert.equal(session.authenticated.value, true)
      assert.equal(session.password.value, '')
      assert.equal(protectedLoads, 1)
    },
  )
})

test('useAuthSession restores an existing authenticated session on mount without calling replaceState when no web-password is present', async () => {
  await withMockBrowserEnv('http://127.0.0.1:3000/?tab=overview#top', async ({ replaceStateCalls }) => {
    const requests = []
    let protectedLoads = 0

    const { useAuthSession, mountedHooks } = loadAuthSessionModule(async (url, options = {}) => {
      requests.push({ url, method: options.method || 'GET' })
      if (url === '/api/auth/status') {
        return { authenticated: true }
      }
      throw new Error(`Unexpected request: ${url}`)
    })

    const session = useAuthSession({
      clearProtectedState: () => {},
      loadProtectedData: async () => {
        protectedLoads += 1
      },
    })

    for (const hook of mountedHooks) {
      hook()
    }

    await new Promise(resolve => setImmediate(resolve))

    assert.deepEqual(
      requests.map(r => `${r.method} ${r.url}`),
      ['GET /api/auth/status'],
    )
    assert.equal(replaceStateCalls.length, 0)
    assert.equal(session.authenticated.value, true)
    assert.equal(protectedLoads, 1)
  })
})
