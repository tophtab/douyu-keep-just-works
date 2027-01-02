const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const express = require('express')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const { WebPasswordStore } = loadTypeScriptModule('src/docker/auth-password.ts')
const { createServer, parseCookieSecure, parseTrustProxy } = loadTypeScriptModule('src/docker/server.ts')
const {
  createAuthHandlers,
  MAX_LOGIN_FAILURE_ENTRIES,
  MAX_SESSIONS,
  serializeCookie,
} = loadTypeScriptModule('src/docker/server-auth.ts')

function createTempPasswordStore(initialPassword = 'test-password-123') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'douyu-auth-hardening-'))
  const filePath = path.join(dir, 'auth.json')
  const store = new WebPasswordStore({ filePath, initialPassword })
  return {
    store,
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

function createAuthTestContext(passwordStore) {
  return {
    passwordStore,
    getConfig: () => null,
    saveCookie: () => {},
    saveTaskConfig: async () => ({ config: null, fans: [] }),
    syncWithFans: async () => ({ config: null, fans: [] }),
    getStatus: () => ({
      collectGift: { running: false, lastRun: null, nextRun: null },
      keepalive: { running: false, lastRun: null, nextRun: null },
      doubleCard: { running: false, lastRun: null, nextRun: null },
      expiringGift: { running: false, lastRun: null, nextRun: null },
      yubaCheckIn: { running: false, lastRun: null, nextRun: null },
    }),
    getLogs: () => [],
    getLogsForDay: async () => [],
    listLogDays: async () => [],
    clearLogs: async () => {},
    inspectCookieSource: async () => ({}),
    startPassportQrLogin: async () => ({}),
    getPassportQrLoginStatus: () => null,
    pollPassportQrLogin: async () => ({}),
    cancelPassportQrLogin: () => null,
    retryPassportQrLoginYuba: async () => ({}),
    triggerTask: async () => {},
    fetchFans: async () => [],
    fetchFansStatusBase: async () => ({ fans: [], gift: {} }),
    fetchFansStatusDetails: async () => ({ fans: [], gift: {} }),
    fetchFansStatus: async () => ({ fans: [], gift: {} }),
    fetchYubaStatus: async () => ({ groups: [] }),
    getPushReportSnapshot: () => ({}),
    sendPushReportNow: async () => ({ ok: true }),
    sendPushTest: async () => ({ ok: true }),
  }
}

async function withServer(app, run) {
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')

  try {
    await run(`http://127.0.0.1:${address.port}`)
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error)
          return
        }
        resolve()
      })
    })
  }
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options)
  const text = await response.text()
  return {
    body: text ? JSON.parse(text) : null,
    response,
  }
}

function hasSecureAttribute(setCookieHeader) {
  assert.equal(typeof setCookieHeader, 'string')
  return /(?:^|;\s*)secure(?:\s*;|$)/i.test(setCookieHeader)
}

test('parseTrustProxy, parseCookieSecure, and serializeCookie handle expected configurations', () => {
  assert.equal(parseTrustProxy(undefined), false)
  assert.equal(parseTrustProxy(''), false)
  assert.equal(parseTrustProxy('  '), false)
  assert.equal(parseTrustProxy('false'), false)
  assert.equal(parseTrustProxy('0'), false)
  assert.equal(parseTrustProxy('true'), true)
  assert.equal(parseTrustProxy('1'), 1)
  assert.equal(parseTrustProxy('2'), 2)
  assert.equal(parseTrustProxy('loopback'), 'loopback')
  assert.equal(parseTrustProxy('127.0.0.1, ::1'), '127.0.0.1, ::1')
  assert.equal(parseTrustProxy(true), true)
  assert.equal(parseTrustProxy(false), false)
  assert.equal(parseTrustProxy(1), 1)
  assert.deepEqual(parseTrustProxy(['loopback']), ['loopback'])

  assert.equal(parseCookieSecure(undefined), undefined)
  assert.equal(parseCookieSecure(''), undefined)
  assert.equal(parseCookieSecure('auto'), undefined)
  assert.equal(parseCookieSecure('true'), true)
  assert.equal(parseCookieSecure('1'), true)
  assert.equal(parseCookieSecure('yes'), true)
  assert.equal(parseCookieSecure('on'), true)
  assert.equal(parseCookieSecure('false'), false)
  assert.equal(parseCookieSecure('0'), false)
  assert.equal(parseCookieSecure('no'), false)
  assert.equal(parseCookieSecure('off'), false)
  assert.equal(parseCookieSecure(true), true)
  assert.equal(parseCookieSecure(false), false)

  const plainCookie = serializeCookie('dykw_session', 'tok', { maxAge: 3600, sameSite: 'Strict' })
  assert.equal(plainCookie, 'dykw_session=tok; Path=/; Max-Age=3600; HttpOnly; SameSite=Strict')
  assert.equal(hasSecureAttribute(plainCookie), false)

  const secureCookie = serializeCookie('dykw_session', 'tok', { maxAge: 3600, sameSite: 'Strict', secure: true })
  assert.equal(secureCookie, 'dykw_session=tok; Path=/; Max-Age=3600; HttpOnly; SameSite=Strict; Secure')
  assert.equal(hasSecureAttribute(secureCookie), true)

  assert.equal(MAX_SESSIONS, 256)
  assert.equal(MAX_LOGIN_FAILURE_ENTRIES, 1024)
})

test('plain HTTP omits Secure and ignores spoofed X-Forwarded-* headers when trust proxy is disabled', async () => {
  const { store, cleanup } = createTempPasswordStore('test-password-123')
  try {
    const app = createServer(createAuthTestContext(store), { trustProxy: false })
    await withServer(app, async (baseUrl) => {
      // Even with a spoofed X-Forwarded-Proto: https, Secure must not be set when trust proxy is disabled
      const login = await requestJson(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-Proto': 'https',
        },
        body: JSON.stringify({ password: 'test-password-123' }),
      })
      assert.equal(login.response.status, 200)
      const setCookie = login.response.headers.get('set-cookie')
      assert.ok(setCookie)
      assert.match(setCookie, /HttpOnly/)
      assert.match(setCookie, /SameSite=Strict/)
      assert.match(setCookie, /Max-Age=2592000/)
      assert.equal(hasSecureAttribute(setCookie), false)

      const sessionCookie = setCookie.split(';')[0]
      const logout = await requestJson(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: {
          Cookie: sessionCookie,
          'X-Forwarded-Proto': 'https',
        },
      })
      assert.equal(logout.response.status, 200)
      const clearCookie = logout.response.headers.get('set-cookie')
      assert.ok(clearCookie)
      assert.match(clearCookie, /Max-Age=0/)
      assert.match(clearCookie, /HttpOnly/)
      assert.match(clearCookie, /SameSite=Strict/)
      assert.equal(hasSecureAttribute(clearCookie), false)

      // Spoofed X-Forwarded-For must not bypass login throttling when trust proxy is disabled
      for (let i = 1; i <= 5; i += 1) {
        const fail = await requestJson(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': `203.0.113.${i}`,
          },
          body: JSON.stringify({ password: 'wrong-password' }),
        })
        assert.equal(fail.response.status, 400)
      }
      const locked = await requestJson(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '203.0.113.99',
        },
        body: JSON.stringify({ password: 'test-password-123' }),
      })
      assert.equal(locked.response.status, 429)
    })
  } finally {
    cleanup()
  }
})

test('TRUST_PROXY emits Secure on login, password rotation, and logout under X-Forwarded-Proto: https', async () => {
  const { store, cleanup } = createTempPasswordStore('test-password-123')
  const prevTrustProxy = process.env.TRUST_PROXY
  const prevCookieSecure = process.env.COOKIE_SECURE
  try {
    process.env.TRUST_PROXY = '1'
    delete process.env.COOKIE_SECURE

    const app = createServer(createAuthTestContext(store))
    await withServer(app, async (baseUrl) => {
      // Plain HTTP without X-Forwarded-Proto: https still omits Secure
      const plainLogin = await requestJson(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'test-password-123' }),
      })
      assert.equal(plainLogin.response.status, 200)
      assert.equal(hasSecureAttribute(plainLogin.response.headers.get('set-cookie')), false)

      // Trusted HTTPS proxy emits Secure, HttpOnly, SameSite=Strict
      const httpsLogin = await requestJson(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-Proto': 'https',
        },
        body: JSON.stringify({ password: 'test-password-123' }),
      })
      assert.equal(httpsLogin.response.status, 200)
      const loginCookieHeader = httpsLogin.response.headers.get('set-cookie')
      assert.ok(loginCookieHeader)
      assert.equal(hasSecureAttribute(loginCookieHeader), true)
      assert.match(loginCookieHeader, /HttpOnly/)
      assert.match(loginCookieHeader, /SameSite=Strict/)
      const sessionCookie = loginCookieHeader.split(';')[0]

      // Password rotation over trusted HTTPS proxy also emits Secure
      const passwordChange = await requestJson(`${baseUrl}/api/auth/password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: sessionCookie,
          'X-Forwarded-Proto': 'https',
        },
        body: JSON.stringify({
          currentPassword: 'test-password-123',
          newPassword: 'rotated-password-456',
        }),
      })
      assert.equal(passwordChange.response.status, 200)
      const rotatedCookieHeader = passwordChange.response.headers.get('set-cookie')
      assert.ok(rotatedCookieHeader)
      assert.equal(hasSecureAttribute(rotatedCookieHeader), true)
      assert.match(rotatedCookieHeader, /HttpOnly/)
      assert.match(rotatedCookieHeader, /SameSite=Strict/)
      const rotatedSessionCookie = rotatedCookieHeader.split(';')[0]

      // Logout over trusted HTTPS proxy clears cookie with matching Secure flag
      const httpsLogout = await requestJson(`${baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: {
          Cookie: rotatedSessionCookie,
          'X-Forwarded-Proto': 'https',
        },
      })
      assert.equal(httpsLogout.response.status, 200)
      const logoutCookieHeader = httpsLogout.response.headers.get('set-cookie')
      assert.ok(logoutCookieHeader)
      assert.equal(hasSecureAttribute(logoutCookieHeader), true)
      assert.match(logoutCookieHeader, /Max-Age=0/)
      assert.match(logoutCookieHeader, /HttpOnly/)
      assert.match(logoutCookieHeader, /SameSite=Strict/)
    })
  } finally {
    if (prevTrustProxy === undefined) {
      delete process.env.TRUST_PROXY
    } else {
      process.env.TRUST_PROXY = prevTrustProxy
    }
    if (prevCookieSecure === undefined) {
      delete process.env.COOKIE_SECURE
    } else {
      process.env.COOKIE_SECURE = prevCookieSecure
    }
    cleanup()
  }
})

test('COOKIE_SECURE override forces Secure on or off regardless of protocol', async () => {
  const { store, cleanup } = createTempPasswordStore('test-password-123')
  try {
    const forcedOnApp = createServer(createAuthTestContext(store), {
      trustProxy: false,
      cookieSecure: true,
    })
    await withServer(forcedOnApp, async (baseUrl) => {
      const login = await requestJson(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'test-password-123' }),
      })
      assert.equal(login.response.status, 200)
      assert.equal(hasSecureAttribute(login.response.headers.get('set-cookie')), true)
    })

    const forcedOffApp = createServer(createAuthTestContext(store), {
      trustProxy: 1,
      cookieSecure: false,
    })
    await withServer(forcedOffApp, async (baseUrl) => {
      const login = await requestJson(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-Proto': 'https',
        },
        body: JSON.stringify({ password: 'test-password-123' }),
      })
      assert.equal(login.response.status, 200)
      assert.equal(hasSecureAttribute(login.response.headers.get('set-cookie')), false)
    })
  } finally {
    cleanup()
  }
})

test('sessions map enforces cap by evicting oldest entries and prunes expired sessions', async () => {
  const { store, cleanup } = createTempPasswordStore('test-password-123')
  try {
    let fakeNow = 1_700_000_000_000
    const app = express()
    app.use(express.json())
    const auth = createAuthHandlers(createAuthTestContext(store), {
      maxSessions: 3,
      now: () => fakeNow,
    })
    auth.registerAuthRoutes(app)

    await withServer(app, async (baseUrl) => {
      const cookies = []
      for (let i = 0; i < 5; i += 1) {
        const res = await requestJson(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: 'test-password-123' }),
        })
        assert.equal(res.response.status, 200)
        cookies.push(res.response.headers.get('set-cookie').split(';')[0])
        assert.ok(auth.getStats().sessionCount <= 3)
      }

      assert.equal(auth.getStats().sessionCount, 3)

      // Oldest 2 sessions were evicted; newest 3 remain authenticated
      for (const evicted of cookies.slice(0, 2)) {
        const status = await requestJson(`${baseUrl}/api/auth/status`, {
          headers: { Cookie: evicted },
        })
        assert.deepEqual(status.body, { authenticated: false })
      }
      for (const active of cookies.slice(2)) {
        const status = await requestJson(`${baseUrl}/api/auth/status`, {
          headers: { Cookie: active },
        })
        assert.deepEqual(status.body, { authenticated: true })
      }

      // Advance time past 30-day session TTL -> all expired sessions are pruned
      fakeNow += (60 * 60 * 24 * 30 * 1000) + 1000
      const expiredStatus = await requestJson(`${baseUrl}/api/auth/status`, {
        headers: { Cookie: cookies[4] },
      })
      assert.deepEqual(expiredStatus.body, { authenticated: false })
      assert.equal(auth.getStats().sessionCount, 0)
    })
  } finally {
    cleanup()
  }
})

test('loginFailures map prunes expired windows/lockouts and enforces hard entry cap', async () => {
  const { store, cleanup } = createTempPasswordStore('test-password-123')
  try {
    let fakeNow = 1_700_000_000_000
    const app = express()
    app.set('trust proxy', 1)
    app.use(express.json())
    const auth = createAuthHandlers(createAuthTestContext(store), {
      maxLoginFailureEntries: 3,
      now: () => fakeNow,
    })
    auth.registerAuthRoutes(app)

    await withServer(app, async (baseUrl) => {
      // Fill map with 5 distinct IPs -> cap of 3 must never be exceeded
      for (let i = 1; i <= 5; i += 1) {
        const res = await requestJson(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': `198.51.100.${i}`,
          },
          body: JSON.stringify({ password: 'wrong' }),
        })
        assert.equal(res.response.status, 400)
        assert.ok(auth.getStats().loginFailureCount <= 3)
      }
      assert.equal(auth.getStats().loginFailureCount, 3)

      // Advance past 5-minute window; a brand-new IP triggers pruning of all old never-returning IPs
      fakeNow += (5 * 60 * 1000) + 1000
      const afterWindow = await requestJson(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '198.51.100.200',
        },
        body: JSON.stringify({ password: 'wrong' }),
      })
      assert.equal(afterWindow.response.status, 400)
      assert.equal(auth.getStats().loginFailureCount, 1)

      // Lock out 198.51.100.200 with 4 more failures (total 5)
      for (let i = 0; i < 4; i += 1) {
        const fail = await requestJson(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '198.51.100.200',
          },
          body: JSON.stringify({ password: 'wrong' }),
        })
        assert.equal(fail.response.status, 400)
      }
      const throttled = await requestJson(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '198.51.100.200',
        },
        body: JSON.stringify({ password: 'test-password-123' }),
      })
      assert.equal(throttled.response.status, 429)

      // Advance past 60s lockout; another IP's check prunes the expired lockout entry
      fakeNow += (60 * 1000) + 1000
      const otherLogin = await requestJson(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '198.51.100.201',
        },
        body: JSON.stringify({ password: 'test-password-123' }),
      })
      assert.equal(otherLogin.response.status, 200)
      assert.equal(auth.getStats().loginFailureCount, 0)
    })
  } finally {
    cleanup()
  }
})

test('POST /api/auth/password does not throttle validation errors but still throttles wrong currentPassword', async () => {
  const { store, cleanup } = createTempPasswordStore('test-password-123')
  try {
    const app = createServer(createAuthTestContext(store))
    await withServer(app, async (baseUrl) => {
      const login = await requestJson(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'test-password-123' }),
      })
      assert.equal(login.response.status, 200)
      let sessionCookie = login.response.headers.get('set-cookie').split(';')[0]

      // 5 validation errors (short newPassword) must return 400 and NOT trigger 429
      for (let i = 0; i < 5; i += 1) {
        const shortAttempt = await requestJson(`${baseUrl}/api/auth/password`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: sessionCookie,
          },
          body: JSON.stringify({
            currentPassword: 'test-password-123',
            newPassword: '123',
          }),
        })
        assert.equal(shortAttempt.response.status, 400)
        assert.match(shortAttempt.body.error, /至少/)
      }

      // 6th request with a valid newPassword must succeed with 200
      const validChange = await requestJson(`${baseUrl}/api/auth/password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: sessionCookie,
        },
        body: JSON.stringify({
          currentPassword: 'test-password-123',
          newPassword: 'valid-new-pass-456',
        }),
      })
      assert.equal(validChange.response.status, 200)
      assert.equal(validChange.body.ok, true)
      sessionCookie = validChange.response.headers.get('set-cookie').split(';')[0]

      // 5 wrong currentPassword attempts must still trigger HTTP 429 on attempt 6
      for (let i = 0; i < 5; i += 1) {
        const wrongCurrent = await requestJson(`${baseUrl}/api/auth/password`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: sessionCookie,
          },
          body: JSON.stringify({
            currentPassword: 'wrong-current-password',
            newPassword: 'another-valid-pass-789',
          }),
        })
        assert.equal(wrongCurrent.response.status, 400)
        assert.equal(wrongCurrent.body.error, '当前密码不正确')
      }

      const lockedAttempt = await requestJson(`${baseUrl}/api/auth/password`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: sessionCookie,
        },
        body: JSON.stringify({
          currentPassword: 'valid-new-pass-456',
          newPassword: 'another-valid-pass-789',
        }),
      })
      assert.equal(lockedAttempt.response.status, 429)
    })
  } finally {
    cleanup()
  }
})

test('concurrent POST /api/auth/login and POST /api/auth/password requests cannot bypass the 5-attempt throttle', async () => {
  const { store, cleanup } = createTempPasswordStore('initial-pass-123')
  try {
    // Persist an auth.json scrypt hash so verify() and change() execute asynchronous crypto.scrypt
    const validPassword = 'scrypt-password-456'
    const rotated = await store.change('initial-pass-123', validPassword)
    assert.deepEqual(rotated, { ok: true })

    const app = createServer(createAuthTestContext(store), { trustProxy: 1 })
    await withServer(app, async (baseUrl) => {
      // 1) 20 parallel POST /api/auth/login requests (19 wrong + 1 valid) from one IP
      const loginStatuses = await Promise.all(Array.from({ length: 20 }, (_, i) => {
        const password = i === 19 ? validPassword : `wrong-attempt-${i}`
        return fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': '198.51.100.10',
          },
          body: JSON.stringify({ password }),
        }).then(res => res.status)
      }))
      const loginEvaluated = loginStatuses.filter(s => s === 200 || s === 400).length
      const loginThrottled = loginStatuses.filter(s => s === 429).length
      assert.equal(loginEvaluated + loginThrottled, 20)
      assert.ok(loginEvaluated <= 5, `expected at most 5 evaluated login attempts, got ${loginEvaluated}`)
      assert.ok(loginThrottled >= 15, `expected at least 15 throttled login attempts, got ${loginThrottled}`)

      // 2) Authenticate from a clean IP, then fire 20 parallel POST /api/auth/password requests
      const authLogin = await requestJson(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '198.51.100.20',
        },
        body: JSON.stringify({ password: validPassword }),
      })
      assert.equal(authLogin.response.status, 200)
      const sessionCookie = authLogin.response.headers.get('set-cookie').split(';')[0]

      const passwordStatuses = await Promise.all(Array.from({ length: 20 }, (_, i) => {
        const currentPassword = i === 19 ? validPassword : `wrong-current-${i}`
        return fetch(`${baseUrl}/api/auth/password`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Cookie': sessionCookie,
            'X-Forwarded-For': '198.51.100.20',
          },
          body: JSON.stringify({
            currentPassword,
            newPassword: `next-password-${i}-789`,
          }),
        }).then(res => res.status)
      }))
      const passwordEvaluated = passwordStatuses.filter(s => s === 200 || s === 400).length
      const passwordThrottled = passwordStatuses.filter(s => s === 429).length
      assert.equal(passwordEvaluated + passwordThrottled, 20)
      assert.ok(passwordEvaluated <= 5, `expected at most 5 evaluated password changes, got ${passwordEvaluated}`)
      assert.ok(passwordThrottled >= 15, `expected at least 15 throttled password changes, got ${passwordThrottled}`)
    })
  } finally {
    cleanup()
  }
})

test('in-flight throttle slots are released on errors and protected from LRU eviction while active', async () => {
  let rejectNextVerify = false
  const pendingVerifications = []
  const fakePasswordStore = {
    async verify(password) {
      if (rejectNextVerify) {
        rejectNextVerify = false
        throw new Error('simulated scrypt failure')
      }
      if (password === 'hold-slot') {
        return await new Promise((resolve) => {
          pendingVerifications.push(resolve)
        })
      }
      return password === 'valid-pass'
    },
    async change() {
      return { ok: true }
    },
    info() {
      return { source: 'file' }
    },
    hint() {
      return ''
    },
    async setHint() {
      return { ok: true, hint: '' }
    },
  }

  const app = express()
  app.set('trust proxy', 1)
  app.use(express.json())
  const auth = createAuthHandlers(createAuthTestContext(fakePasswordStore), {
    maxLoginFailureEntries: 2,
  })
  auth.registerAuthRoutes(app)
  app.use((err, _req, res, _next) => {
    res.status(500).json({ error: err.message })
  })

  await withServer(app, async (baseUrl) => {
    // 1) Thrown error during verify() must release its slot in finally and not leak an entry
    for (let i = 0; i < 6; i += 1) {
      rejectNextVerify = true
      const errRes = await requestJson(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '198.51.100.30',
        },
        body: JSON.stringify({ password: 'any-password' }),
      })
      assert.equal(errRes.response.status, 500)
    }
    assert.equal(auth.getStats().loginFailureCount, 0)

    const okAfterErrors = await requestJson(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '198.51.100.30',
      },
      body: JSON.stringify({ password: 'valid-pass' }),
    })
    assert.equal(okAfterErrors.response.status, 200)
    assert.equal(auth.getStats().loginFailureCount, 0)

    // 2) Active in-flight entry must not be evicted when other IPs hit maxLoginFailureEntries
    const heldRequests = Array.from({ length: 5 }, () => fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '198.51.100.40',
      },
      body: JSON.stringify({ password: 'hold-slot' }),
    }))

    while (pendingVerifications.length < 5) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }

    // Two other IPs fail while 198.51.100.40 has 5 in-flight slots (cap is 2)
    for (const ip of ['198.51.100.41', '198.51.100.42']) {
      const otherFail = await requestJson(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': ip,
        },
        body: JSON.stringify({ password: 'wrong' }),
      })
      assert.equal(otherFail.response.status, 400)
    }

    // 6th request from 198.51.100.40 must still be throttled because its active entry was not evicted
    const throttledWhileHeld = await requestJson(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '198.51.100.40',
      },
      body: JSON.stringify({ password: 'valid-pass' }),
    })
    assert.equal(throttledWhileHeld.response.status, 429)

    // Release all 5 held requests as failures -> entry becomes locked, and cap is respected
    while (pendingVerifications.length > 0) {
      pendingVerifications.shift()(false)
    }
    const heldResponses = await Promise.all(heldRequests)
    assert.deepEqual(heldResponses.map(res => res.status), [400, 400, 400, 400, 400])
    assert.ok(auth.getStats().loginFailureCount <= 2)

    const lockedAfterRelease = await requestJson(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '198.51.100.40',
      },
      body: JSON.stringify({ password: 'valid-pass' }),
    })
    assert.equal(lockedAfterRelease.response.status, 429)
  })
})
