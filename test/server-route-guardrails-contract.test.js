const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const { createServer } = loadTypeScriptModule('src/docker/server.ts')
const { normalizeDockerConfig } = loadTypeScriptModule('src/core/config-normalization.ts')
const { buildConfigWithPartialUpdate } = loadTypeScriptModule('src/docker/config-store.ts')

const MAIN_COOKIE = 'acf_uid=uid-redacted; dy_did=did-redacted; acf_auth=main-auth-redacted-secret-value; acf_stk=main-stk-redacted'
const YUBA_COOKIE = 'acf_yb_uid=yb-uid-redacted; acf_yb_t=yuba-token-redacted-secret-value; acf_yb_auth=yuba-auth-redacted'
const PASSPORT_COOKIE = 'dy_did=did-redacted; LTP0=passport-ltp0-redacted-secret-value'

function createJobStatus() {
  return {
    running: false,
    lastRun: null,
    nextRun: null,
  }
}

function createInitialConfig() {
  return normalizeDockerConfig({
    loginCookies: {
      passport: PASSPORT_COOKIE,
      main: MAIN_COOKIE,
      yuba: YUBA_COOKIE,
    },
  })
}

function createPasswordStore(password = 'secret') {
  let current = password
  let currentHint = ''
  return {
    verify: async candidate => candidate === current,
    hint: () => currentHint,
    info: () => ({ source: 'file' }),
    setHint: async (nextHint) => {
      currentHint = nextHint
      return { ok: true, hint: currentHint }
    },
    change: async (currentPassword, nextPassword) => {
      if (currentPassword !== current) {
        return { ok: false, error: '当前密码不正确' }
      }
      current = nextPassword
      return { ok: true }
    },
  }
}

function createRouteTestContext() {
  let config = {
    ...createInitialConfig(),
  }
  const calls = {
    inspectCookieSource: [],
    saveCookie: [],
    saveTaskConfig: [],
  }
  let lastSavePayload = null

  return {
    context: {
      passwordStore: createPasswordStore(),
      getConfig: () => config,
      saveCookie: (cookies) => {
        calls.saveCookie.push(cookies)
        config = buildConfigWithPartialUpdate(config, {
          loginCookies: {
            passport: config.loginCookies.passport,
            main: cookies.main,
            yuba: cookies.yuba,
          },
        })
      },
      saveTaskConfig: async (updates) => {
        calls.saveTaskConfig.push(updates)
        lastSavePayload = updates
        config = buildConfigWithPartialUpdate(config, updates)
        return { config, fans: [] }
      },
      syncWithFans: async () => ({ config, fans: [] }),
      getStatus: () => ({
        collectGift: createJobStatus(),
        keepalive: createJobStatus(),
        doubleCard: createJobStatus(),
        expiringGift: createJobStatus(),
        yubaCheckIn: createJobStatus(),
      }),
      getLogs: () => [],
      clearLogs: () => {},
      inspectCookieSource: async (...args) => {
        calls.inspectCookieSource.push(args)
        return {
          passport: { ltp0Present: true },
          main: { ready: true, missingKeys: [] },
          yuba: {
            dyTokenReady: true,
            cookieReady: true,
            missingDyTokenKeys: [],
            missingCookieKeys: [],
          },
          snapshot: { cookieCount: 3 },
        }
      },
      triggerTask: async () => {},
      fetchFans: async () => [],
      fetchFansStatusBase: async () => ({ fans: [], gift: {} }),
      fetchFansStatusDetails: async () => ({ fans: [], gift: {} }),
      fetchFansStatus: async () => ({ fans: [], gift: {} }),
      fetchYubaStatus: async () => ({ groups: [] }),
    },
    calls,
    getLastSavePayload: () => lastSavePayload,
    setConfig: (nextConfig) => {
      config = nextConfig
    },
  }
}

async function withServer(app, run) {
  const server = app.listen(0)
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

function getSessionCookie(response) {
  const cookieHeader = response.headers.get('set-cookie')
  assert.ok(cookieHeader, 'login must issue a session cookie')
  return cookieHeader.split(';')[0]
}

async function loginAndGetSessionCookie(baseUrl) {
  const login = await requestJson(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'secret' }),
  })
  assert.equal(login.response.status, 200)
  return getSessionCookie(login.response)
}

test('createServer injects configured WebUI theme into served HTML', async () => {
  const { context, setConfig } = createRouteTestContext()
  setConfig({
    ...createInitialConfig(),
    ui: { themeMode: 'light' },
  })

  await withServer(createServer(context), async (baseUrl) => {
    const lightResponse = await fetch(`${baseUrl}/`)
    const lightHtml = await lightResponse.text()

    assert.equal(lightResponse.status, 200)
    assert.match(lightHtml, /initialThemeMode: 'light'/)
    assert.match(lightHtml, /<html lang="zh-CN" data-theme="light">/)
    assert.match(lightHtml, /<body data-theme="light" data-auth="login">/)
    assert.match(lightHtml, /<meta name="theme-color" content="#f4ede4" id="theme-color-meta">/)
    assert.doesNotMatch(lightHtml, /__INITIAL_THEME/)

    setConfig({
      ...createInitialConfig(),
      ui: { themeMode: 'neon' },
    })

    const fallbackResponse = await fetch(`${baseUrl}/`)
    const fallbackHtml = await fallbackResponse.text()

    assert.equal(fallbackResponse.status, 200)
    assert.match(fallbackHtml, /initialThemeMode: 'system'/)
    assert.match(fallbackHtml, /<html lang="zh-CN" data-theme="light">/)
    assert.match(fallbackHtml, /<body data-theme="light" data-auth="login">/)
    assert.match(fallbackHtml, /<meta name="theme-color" content="#f4ede4" id="theme-color-meta">/)
    assert.match(fallbackHtml, /prefers-color-scheme: dark/)
  })
})

test('createServer injects session auth into served HTML so the first paint skips the login page', async () => {
  const { context } = createRouteTestContext()
  await withServer(createServer(context), async (baseUrl) => {
    const anonymousResponse = await fetch(`${baseUrl}/`)
    const anonymousHtml = await anonymousResponse.text()
    assert.equal(anonymousResponse.status, 200)
    assert.equal(anonymousResponse.headers.get('cache-control'), 'no-store')
    assert.match(anonymousHtml, /initialAuthenticated: false/)
    assert.match(anonymousHtml, /<body data-theme="light" data-auth="login">/)

    const cookie = await loginAndGetSessionCookie(baseUrl)
    const authenticatedResponse = await fetch(`${baseUrl}/`, {
      headers: { Cookie: cookie },
    })
    const authenticatedHtml = await authenticatedResponse.text()
    assert.equal(authenticatedResponse.status, 200)
    assert.match(authenticatedHtml, /initialAuthenticated: true/)
    assert.match(authenticatedHtml, /<body data-theme="light" data-auth="app">/)
    assert.doesNotMatch(authenticatedHtml, /__INITIAL_AUTH/)
  })
})

test('createServer protects config route and keeps overview summary free of config secrets', async () => {
  const { context } = createRouteTestContext()
  await withServer(createServer(context), async (baseUrl) => {
    const authStatus = await requestJson(`${baseUrl}/api/auth/status`)
    assert.equal(authStatus.response.status, 200)
    assert.deepEqual(authStatus.body, { authenticated: false })

    const unauthenticatedConfig = await requestJson(`${baseUrl}/api/config`)
    assert.equal(unauthenticatedConfig.response.status, 401)
    assert.deepEqual(unauthenticatedConfig.body, { error: '请先登录' })

    const sessionCookie = await loginAndGetSessionCookie(baseUrl)

    const config = await requestJson(`${baseUrl}/api/config`, {
      headers: { Cookie: sessionCookie },
    })
    assert.equal(config.response.status, 200)
    assert.equal(config.body.exists, true)
    assert.equal(config.body.data.loginCookies.main, MAIN_COOKIE)
    assert.equal(config.body.data.loginCookies.yuba, YUBA_COOKIE)
    assert.equal(config.body.data.loginCookies.passport, PASSPORT_COOKIE)
    assert.equal(config.body.data.manualCookies, undefined)
    assert.equal(config.body.data.manualPassport, undefined)
    assert.equal(config.body.data.cookieCloud, undefined)

    const removedRawConfig = await fetch(`${baseUrl}/api/config/raw`, {
      headers: { Cookie: sessionCookie },
    })
    assert.equal(removedRawConfig.status, 404)

    const overview = await requestJson(`${baseUrl}/api/overview`, {
      headers: { Cookie: sessionCookie },
    })
    assert.equal(overview.response.status, 200)
    assert.equal(overview.body.passportConfigured, true)
    assert.equal(Object.prototype.hasOwnProperty.call(overview.body, 'cookieCloudConfigured'), false)
    const overviewJson = JSON.stringify(overview.body)
    assert.equal(overviewJson.includes('main-auth-redacted-secret-value'), false)
    assert.equal(overviewJson.includes('passport-ltp0-redacted-secret-value'), false)
  })
})

test('createServer config round trips preserve unspecified cookies and allow explicit clearing', async () => {
  const { context, getLastSavePayload } = createRouteTestContext()
  const nextPassportCookie = 'dy_did=did-next-redacted; LTP0=next-passport-ltp0-redacted-secret-value'

  await withServer(createServer(context), async (baseUrl) => {
    const sessionCookie = await loginAndGetSessionCookie(baseUrl)

    const saveResult = await requestJson(`${baseUrl}/api/config`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: sessionCookie,
      },
      body: JSON.stringify({
        loginCookies: {
          passport: nextPassportCookie,
        },
      }),
    })

    assert.equal(saveResult.response.status, 200)
    assert.equal(getLastSavePayload().loginCookies.passport, nextPassportCookie)
    assert.deepEqual(saveResult.body.data.config.loginCookies, {
      passport: nextPassportCookie,
      main: MAIN_COOKIE,
      yuba: YUBA_COOKIE,
    })
    assert.equal(saveResult.body.data.config.manualPassport, undefined)

    const cleared = await requestJson(`${baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ loginCookies: { main: '', yuba: ' ' } }),
    })
    assert.equal(cleared.response.status, 200)
    assert.deepEqual(cleared.body.data.config.loginCookies, { passport: nextPassportCookie, main: '', yuba: '' })
    const saved = await requestJson(`${baseUrl}/api/config`, { headers: { Cookie: sessionCookie } })
    assert.equal(saved.response.status, 200)
    assert.deepEqual(saved.body.data, cleared.body.data.config)
  })
})

test('createServer config mutations validate before save and return JSON envelopes', async () => {
  const { calls, context } = createRouteTestContext()
  const nextMainCookie = 'acf_uid=next-uid-redacted; acf_auth=next-main-redacted-secret-value'
  const nextYubaCookie = 'acf_yb_uid=next-yb-redacted; acf_yb_t=next-yuba-redacted-secret-value'

  await withServer(createServer(context), async (baseUrl) => {
    const sessionCookie = await loginAndGetSessionCookie(baseUrl)

    const missingCookie = await requestJson(`${baseUrl}/api/cookie`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: sessionCookie,
      },
      body: JSON.stringify({ mainCookie: ' ', yubaCookie: '' }),
    })
    assert.equal(missingCookie.response.status, 400)
    assert.deepEqual(missingCookie.body, { error: '缺少 cookie' })
    assert.deepEqual(calls.saveCookie, [])

    const oldCookieAlias = await requestJson(`${baseUrl}/api/cookie`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: sessionCookie },
      body: JSON.stringify({ cookie: nextMainCookie }),
    })
    assert.equal(oldCookieAlias.response.status, 400)
    assert.deepEqual(oldCookieAlias.body, { error: '缺少 cookie' })
    assert.deepEqual(calls.saveCookie, [])

    const saveCookie = await requestJson(`${baseUrl}/api/cookie`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: sessionCookie,
      },
      body: JSON.stringify({
        mainCookie: ` ${nextMainCookie} `,
        yubaCookie: nextYubaCookie,
      }),
    })
    assert.equal(saveCookie.response.status, 200)
    assert.deepEqual(saveCookie.body, { ok: true })
    assert.deepEqual(calls.saveCookie, [{
      main: nextMainCookie,
      yuba: nextYubaCookie,
    }])

    const invalidConfig = await requestJson(`${baseUrl}/api/config`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: sessionCookie,
      },
      body: JSON.stringify({ loginCookies: [] }),
    })
    assert.equal(invalidConfig.response.status, 400)
    assert.deepEqual(invalidConfig.body, { error: 'loginCookies 配置无效' })
    assert.deepEqual(calls.saveTaskConfig, [])

    const validConfig = await requestJson(`${baseUrl}/api/config`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: sessionCookie,
      },
      body: JSON.stringify({
        loginCookies: {
          main: MAIN_COOKIE,
          yuba: YUBA_COOKIE,
        },
        ui: {
          themeMode: 'dark',
        },
      }),
    })
    assert.equal(validConfig.response.status, 200)
    assert.equal(validConfig.body.ok, true)
    assert.equal(validConfig.body.data.config.ui.themeMode, 'dark')
    assert.deepEqual(calls.saveTaskConfig, [{
      loginCookies: {
        main: MAIN_COOKIE,
        yuba: YUBA_COOKIE,
      },
      ui: {
        themeMode: 'dark',
      },
    }])
  })
})

test('createServer ignores obsolete credential aliases and rejects old task shapes before saving', async () => {
  const { calls, context } = createRouteTestContext()
  const initial = context.getConfig()

  await withServer(createServer(context), async (baseUrl) => {
    const sessionCookie = await loginAndGetSessionCookie(baseUrl)
    const headers = { 'Content-Type': 'application/json', Cookie: sessionCookie }
    const keepalive = initial.keepalive
    const invalidPayloads = [
      { keepalive: { active: true, cron: keepalive.cron, model: 2, send: { 100: { number: -1 } } } },
      { keepalive: { ...keepalive, roomAllocations: undefined, send: { 100: { number: -1 } } } },
      { keepalive: { ...keepalive, roomAllocations: { 100: { number: -1 } } } },
      { doubleCard: { ...initial.doubleCard, enabled: { 100: true } } },
      { collectGift: { ...initial.collectGift, enabled: 'yes' } },
      { keepalive: { ...keepalive, cron: 'invalid' } },
    ]
    for (const payload of invalidPayloads) {
      const result = await requestJson(`${baseUrl}/api/config`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      })
      assert.equal(result.response.status, 400)
      assert.equal(typeof result.body.error, 'string')
      assert.deepEqual(calls.saveTaskConfig, [])
    }

    for (const payload of [
      { cookie: 'old-main-redacted', manualCookies: { main: 'old-main-redacted', yuba: 'old-yuba-redacted' }, manualPassport: { cookie: 'old-passport-redacted' } },
      { manualCookies: [], manualPassport: [] },
    ]) {
      const result = await requestJson(`${baseUrl}/api/config`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      })
      assert.equal(result.response.status, 200)
      assert.deepEqual(result.body.data.config, initial)
    }
    const saved = await requestJson(`${baseUrl}/api/config`, { headers })
    assert.deepEqual(saved.body.data, initial)
  })
})

test('createServer keeps local cookie diagnostics and removes cloud-only routes', async () => {
  const { calls, context } = createRouteTestContext()

  await withServer(createServer(context), async (baseUrl) => {
    const sessionCookie = await loginAndGetSessionCookie(baseUrl)

    const check = await requestJson(`${baseUrl}/api/cookie-source/check`, {
      method: 'POST',
      headers: { Cookie: sessionCookie },
    })
    assert.equal(check.response.status, 200)
    assert.equal(check.body.main.ready, true)
    assert.equal(check.body.yuba.cookieReady, true)
    assert.equal(Object.prototype.hasOwnProperty.call(check.body, 'source'), false)
    assert.deepEqual(calls.inspectCookieSource, [[]])

    const persist = await fetch(`${baseUrl}/api/cookie-source/persist`, {
      method: 'POST',
      headers: { Cookie: sessionCookie },
    })
    assert.equal(persist.status, 404)

    const effective = await fetch(`${baseUrl}/api/cookie-source/effective`, {
      headers: { Cookie: sessionCookie },
    })
    assert.equal(effective.status, 404)
  })
})

test('createServer awaits async log routes and supports optional cursor delta polling on GET /api/logs', async () => {
  const { context } = createRouteTestContext()
  const entries = [
    { timestamp: '2026-01-15T10:00:00', category: '系统', message: '第一条' },
    { timestamp: '2026-01-15T10:00:01', category: '系统', message: '第二条' },
  ]
  let cleared = false
  context.getLogs = () => [...entries]
  context.getLogsSince = (cursor) => {
    if (!cursor) {
      return { cursor: 'store:1:2', reset: true, logs: [...entries] }
    }
    if (cursor === 'store:1:2') {
      return { cursor: 'store:1:2', reset: false, logs: [] }
    }
    return { cursor: 'store:1:2', reset: true, logs: [...entries] }
  }
  context.getLogsForDay = async day => [{ timestamp: `${day}T09:00:00`, category: '历史', message: `day-${day}` }]
  context.listLogDays = async () => ['2026-01-15', '2026-01-14']
  context.clearLogs = async () => {
    cleared = true
  }

  await withServer(createServer(context), async (baseUrl) => {
    const sessionCookie = await loginAndGetSessionCookie(baseUrl)
    const headers = { Cookie: sessionCookie }

    // Legacy raw array when after is omitted
    const rawLogs = await requestJson(`${baseUrl}/api/logs`, { headers })
    assert.equal(rawLogs.response.status, 200)
    assert.deepEqual(rawLogs.body, entries)

    // Initial cursor poll
    const initialDelta = await requestJson(`${baseUrl}/api/logs?after=`, { headers })
    assert.equal(initialDelta.response.status, 200)
    assert.deepEqual(initialDelta.body, { cursor: 'store:1:2', reset: true, logs: entries })

    // Idle cursor poll
    const idleDelta = await requestJson(`${baseUrl}/api/logs?after=${encodeURIComponent('store:1:2')}`, { headers })
    assert.equal(idleDelta.response.status, 200)
    assert.deepEqual(idleDelta.body, { cursor: 'store:1:2', reset: false, logs: [] })

    // Historical day read (async)
    const dayLogs = await requestJson(`${baseUrl}/api/logs?date=2026-01-14`, { headers })
    assert.equal(dayLogs.response.status, 200)
    assert.deepEqual(dayLogs.body, [{ timestamp: '2026-01-14T09:00:00', category: '历史', message: 'day-2026-01-14' }])

    // Invalid date returns 400
    const invalidDate = await requestJson(`${baseUrl}/api/logs?date=bad`, { headers })
    assert.equal(invalidDate.response.status, 400)

    // Async day list
    const days = await requestJson(`${baseUrl}/api/logs/days`, { headers })
    assert.equal(days.response.status, 200)
    assert.deepEqual(days.body, { days: ['2026-01-15', '2026-01-14'] })

    // Async clearLogs
    const del = await requestJson(`${baseUrl}/api/logs`, { method: 'DELETE', headers })
    assert.equal(del.response.status, 200)
    assert.deepEqual(del.body, { ok: true })
    assert.equal(cleared, true)
  })
})

test('createServer handles async auth hint and password updates while rotating sessions', async () => {
  const { context } = createRouteTestContext()

  await withServer(createServer(context), async (baseUrl) => {
    const firstSession = await loginAndGetSessionCookie(baseUrl)
    const secondSession = await loginAndGetSessionCookie(baseUrl)

    const setHint = await requestJson(`${baseUrl}/api/auth/hint`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: firstSession,
      },
      body: JSON.stringify({ hint: 'my-hint' }),
    })
    assert.equal(setHint.response.status, 200)
    assert.deepEqual(setHint.body, { ok: true, hint: 'my-hint' })

    const readHint = await requestJson(`${baseUrl}/api/auth/hint`)
    assert.equal(readHint.response.status, 200)
    assert.deepEqual(readHint.body, { hint: 'my-hint' })

    const wrongPassword = await requestJson(`${baseUrl}/api/auth/password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: firstSession,
      },
      body: JSON.stringify({ currentPassword: 'wrong', newPassword: 'newsecret' }),
    })
    assert.equal(wrongPassword.response.status, 400)
    assert.deepEqual(wrongPassword.body, { error: '当前密码不正确' })

    const changed = await requestJson(`${baseUrl}/api/auth/password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: firstSession,
      },
      body: JSON.stringify({ currentPassword: 'secret', newPassword: 'newsecret' }),
    })
    assert.equal(changed.response.status, 200)
    assert.equal(changed.body.ok, true)
    const rotatedSession = getSessionCookie(changed.response)

    const oldSessionStatus = await requestJson(`${baseUrl}/api/auth/status`, {
      headers: { Cookie: secondSession },
    })
    assert.deepEqual(oldSessionStatus.body, { authenticated: false })

    const rotatedSessionStatus = await requestJson(`${baseUrl}/api/auth/status`, {
      headers: { Cookie: rotatedSession },
    })
    assert.deepEqual(rotatedSessionStatus.body, { authenticated: true })
  })
})
