const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

function createRef(value) {
  return { value }
}

test('gift sends reuse successful room DID lookups across gift groups', async () => {
  const didCalls = []
  const sendCalls = []
  const delays = []
  const api = {
    getBackpackStatus: async () => ({ rows: [], totalRows: 0, glowStickCount: 0 }),
    getDid: async (roomId) => {
      didCalls.push(roomId)
      return `did-${roomId}`
    },
    getGiftNumber: async () => 0,
    parseDyAndSidFromCookie: () => ({ sid: 'sid', dy: 'dy' }),
    sendGift: async (args, job) => {
      sendCalls.push({ did: args.did, giftId: job.giftId, roomId: job.roomId })
    },
    sleep: async delay => delays.push(delay),
  }
  const { createRoomDidResolver, sendGifts } = loadTypeScriptModule('src/core/job-gift-utils.ts', {
    './api': api,
  })
  const resolveDid = createRoomDidResolver('cookie')
  const firstGroup = {
    1001: { roomId: 1001, giftId: 268, count: 1 },
    1002: { roomId: 1002, giftId: 268, count: 1 },
  }
  const secondGroup = {
    1001: { roomId: 1001, giftId: 999, count: 1 },
    1002: { roomId: 1002, giftId: 999, count: 1 },
  }

  await sendGifts({
    jobs: firstGroup,
    cookie: 'cookie',
    log: () => {},
    giftLabel: '礼物一',
    completionLabel: '礼物一任务',
    resolveDid,
  })
  await sendGifts({
    jobs: secondGroup,
    cookie: 'cookie',
    log: () => {},
    giftLabel: '礼物二',
    completionLabel: '礼物二任务',
    resolveDid,
  })

  assert.deepEqual(didCalls, ['1001', '1002'])
  assert.deepEqual(sendCalls, [
    { did: 'did-1001', giftId: 268, roomId: 1001 },
    { did: 'did-1002', giftId: 268, roomId: 1002 },
    { did: 'did-1001', giftId: 999, roomId: 1001 },
    { did: 'did-1002', giftId: 999, roomId: 1002 },
  ])
  assert.deepEqual(delays, [2000, 2000])
})

test('room DID resolver retries lookups that previously failed', async () => {
  let attempts = 0
  const { createRoomDidResolver } = loadTypeScriptModule('src/core/job-gift-utils.ts', {
    './api': {
      getDid: async () => {
        attempts += 1
        if (attempts === 1) {
          throw new Error('temporary room page failure')
        }
        return 'did-recovered'
      },
    },
  })
  const resolveDid = createRoomDidResolver('cookie')

  await assert.rejects(() => resolveDid(1001), /temporary room page failure/)
  assert.equal(await resolveDid(1001), 'did-recovered')
  assert.equal(attempts, 2)
})

test('gift sends stay serial, carry failed counts forward, and delay only between attempts', async () => {
  const events = []
  let sendAttempt = 0
  const { sendGifts } = loadTypeScriptModule('src/core/job-gift-utils.ts', {
    './api': {
      getDid: async roomId => `did-${roomId}`,
      parseDyAndSidFromCookie: () => ({ sid: 'sid', dy: 'dy' }),
      sendGift: async (_args, job) => {
        sendAttempt += 1
        events.push(`send:${job.roomId}:${job.count}`)
        if (sendAttempt === 1) {
          throw new Error('first send failed')
        }
      },
      sleep: async delay => events.push(`sleep:${delay}`),
    },
  })

  await sendGifts({
    jobs: {
      1001: { roomId: 1001, giftId: 268, count: 2 },
      1002: { roomId: 1002, giftId: 268, count: 3 },
    },
    cookie: 'cookie',
    log: () => {},
  })

  assert.deepEqual(events, [
    'send:1001:2',
    'sleep:2000',
    'send:1002:5',
  ])
})

test('protected WebUI bootstrap defers full logs until the logs tab is active', async () => {
  const requestUrls = []
  const config = { cookie: 'main-cookie' }
  const resourceState = loadTypeScriptModule('src/docker/webui/resource-state.ts', {
    'vue': { ref: createRef, shallowRef: createRef },
    './resource-fans': {
      clearFansCookieBackedData: () => {},
      fansListError: createRef(''),
      fansListLoaded: createRef(false),
      fansStatusError: createRef(''),
      fansStatusLoaded: createRef(false),
      fansStatusLoading: createRef(false),
      getManagedFans: () => [],
      loadFansList: async () => true,
      loadFansStatus: async () => true,
      managedLoading: createRef(false),
    },
    './resource-config': {
      getRawConfig: () => config,
      hasCookieSourceConfigured: () => true,
      loadConfig: async () => {},
      rawConfig: createRef(config),
    },
    './resource-yuba': {
      clearYubaCookieBackedData: () => {},
      loadYubaStatus: async () => true,
      yubaStatusError: createRef(''),
      yubaStatusLoaded: createRef(false),
      yubaStatusLoading: createRef(false),
    },
    './request': {
      requestJson: async (url) => {
        requestUrls.push(url)
        return url.startsWith('/api/logs?') ? { cursor: 'store:1:0', reset: true, logs: [] } : {}
      },
    },
    './task-shared': {
      getErrorMessage: error => String(error),
      isHttpUnauthorized: () => false,
    },
    './toast': { showToast: () => {} },
  })

  await resourceState.loadProtectedData('overview')
  assert.deepEqual(requestUrls, ['/api/overview'])

  await resourceState.loadActiveTabData('logs')
  assert.deepEqual(requestUrls, ['/api/overview', '/api/logs?after=', '/api/logs/days'])
})

test('WebUI config patch helper applies the authoritative full config response', async () => {
  const requests = []
  const fullConfig = {
    cookie: 'normalized-cookie',
    ui: { themeMode: 'dark' },
  }
  const fans = [{ roomId: 1001, name: '测试房间' }]
  const resourceConfig = loadTypeScriptModule('src/docker/webui/resource-config.ts', {
    'vue': { ref: createRef },
    '../../core/task-defaults': {
      createDefaultRawDockerConfig: () => ({ cookie: '' }),
    },
    './request': {
      requestJson: async (url, options) => {
        requests.push({ url, options })
        return { ok: true, data: { config: fullConfig, fans } }
      },
    },
    './task-shared': {
      hasCookieSourceConfigured: () => true,
    },
  })

  const result = await resourceConfig.saveConfigPatch({ ui: { themeMode: 'dark' } })

  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, '/api/config')
  assert.equal(requests[0].options.method, 'POST')
  assert.deepEqual(JSON.parse(requests[0].options.body), { ui: { themeMode: 'dark' } })
  assert.equal(resourceConfig.rawConfig.value, fullConfig)
  assert.equal(result.config, fullConfig)
  assert.equal(result.fans, fans)
})

test('capacity-aware gift sends drop failed counts instead of carrying them forward', async () => {
  const sends = []
  const logs = []
  let sendAttempt = 0
  const { sendGifts } = loadTypeScriptModule('src/core/job-gift-utils.ts', {
    './api': {
      getDid: async roomId => `did-${roomId}`,
      parseDyAndSidFromCookie: () => ({ sid: 'sid', dy: 'dy' }),
      sendGift: async (_args, job) => {
        sendAttempt += 1
        sends.push(`${job.roomId}:${job.count}`)
        if (sendAttempt === 1) {
          throw new Error('first send failed')
        }
      },
      sleep: async () => {},
    },
  })

  await sendGifts({
    jobs: {
      1001: { roomId: 1001, giftId: 268, count: 2 },
      1002: { roomId: 1002, giftId: 268, count: 3 },
    },
    cookie: 'cookie-redacted',
    log: message => logs.push(message),
    carryFailedCounts: false,
  })

  assert.deepEqual(sends, ['1001:2', '1002:3'])
  assert.ok(logs.some(message => message.includes('保留2个荧光棒（上限模式不转给下一个房间）')))
  assert.ok(logs.includes('任务执行完毕'))
  assert.ok(logs.every(message => !message.includes('未赠送成功')))
})

test('WebUI loadLogs uses cursor deltas, skips idle array replacement, trims at 500, and deduplicates loadLogDays', async () => {
  const requestUrls = []
  let dayRequestResolve = null
  let deltaCall = 0
  const resourceState = loadTypeScriptModule('src/docker/webui/resource-state.ts', {
    'vue': { ref: createRef, shallowRef: createRef },
    './resource-fans': {
      clearFansCookieBackedData: () => {},
      fansListError: createRef(''),
      fansListLoaded: createRef(false),
      fansStatusError: createRef(''),
      fansStatusLoaded: createRef(false),
      fansStatusLoading: createRef(false),
      getManagedFans: () => [],
      loadFansList: async () => true,
      loadFansStatus: async () => true,
      managedLoading: createRef(false),
    },
    './resource-config': {
      getRawConfig: () => ({ cookie: 'main-cookie' }),
      hasCookieSourceConfigured: () => true,
      loadConfig: async () => {},
      rawConfig: createRef({ cookie: 'main-cookie' }),
    },
    './resource-yuba': {
      clearYubaCookieBackedData: () => {},
      loadYubaStatus: async () => true,
      yubaStatusError: createRef(''),
      yubaStatusLoaded: createRef(false),
      yubaStatusLoading: createRef(false),
    },
    './request': {
      requestJson: async (url) => {
        requestUrls.push(url)
        if (url === '/api/logs/days') {
          return await new Promise((resolve) => {
            dayRequestResolve = resolve
          })
        }
        if (url.startsWith('/api/logs?date=')) {
          return [{ timestamp: '2026-01-10T01:00:00', category: '历史', message: 'hist-1' }]
        }
        deltaCall += 1
        if (deltaCall === 1) {
          return {
            cursor: 's:1:499',
            reset: true,
            logs: Array.from({ length: 499 }, (_, i) => ({
              timestamp: '2026-01-15T10:00:00',
              category: '系统',
              message: `entry-${i + 1}`,
            })),
          }
        }
        if (deltaCall === 2) {
          return { cursor: 's:1:499', reset: false, logs: [] }
        }
        if (deltaCall === 3) {
          return {
            cursor: 's:1:502',
            reset: false,
            logs: [
              { timestamp: '2026-01-15T10:00:01', category: '系统', message: 'entry-500' },
              { timestamp: '2026-01-15T10:00:02', category: '系统', message: 'entry-501' },
              { timestamp: '2026-01-15T10:00:03', category: '系统', message: 'entry-502' },
            ],
          }
        }
        if (deltaCall === 4) {
          return {
            cursor: 's:2:0',
            reset: true,
            logs: [],
          }
        }
        return [{ timestamp: '2026-01-15T10:00:04', category: '系统', message: 'legacy-1' }]
      },
    },
    './task-shared': {
      getErrorMessage: error => String(error),
      isHttpUnauthorized: () => false,
    },
    './toast': { showToast: () => {} },
  })

  // 1. Initial live load (reset: true)
  await resourceState.loadLogs()
  assert.equal(resourceState.logs.value.length, 499)
  const initialRef = resourceState.logs.value

  // 2. Idle delta poll must NOT replace logs.value reference and must NOT call /api/logs/days
  await resourceState.loadLogs()
  assert.strictEqual(resourceState.logs.value, initialRef)
  assert.equal(requestUrls.filter(url => url === '/api/logs/days').length, 0)

  // 3. Incremental append trims to 500 entries
  await resourceState.loadLogs()
  assert.equal(resourceState.logs.value.length, 500)
  assert.equal(resourceState.logs.value[0].message, 'entry-3')
  assert.equal(resourceState.logs.value[499].message, 'entry-502')

  // 4. Reset replaces logs.value
  await resourceState.loadLogs()
  assert.deepEqual(resourceState.logs.value, [])

  // 5. Historical date resets cursor so next live load starts with ?after=
  resourceState.logsSelectedDay.value = '2026-01-10'
  await resourceState.loadLogs()
  assert.equal(resourceState.logs.value[0].message, 'hist-1')
  resourceState.logsSelectedDay.value = ''
  await resourceState.loadLogs()
  assert.equal(requestUrls[requestUrls.length - 1], '/api/logs?after=')
  assert.equal(resourceState.logs.value[0].message, 'legacy-1')

  // 6. Concurrent loadLogDays calls share a single in-flight request
  const p1 = resourceState.loadLogDays()
  const p2 = resourceState.loadLogDays()
  assert.equal(requestUrls.filter(url => url === '/api/logs/days').length, 1)
  dayRequestResolve({ days: ['2026-01-15', '2026-01-14'] })
  await Promise.all([p1, p2])
  assert.deepEqual(resourceState.logsDays.value, ['2026-01-15', '2026-01-14'])
})

test('useLogsPage pauses polling when hidden, resumes on visibilitychange, and skips /api/logs/days on steady ticks', async () => {
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document
  let intervalCallback = null
  const visibilityListeners = new Set()
  let loadLogsCalls = 0
  let loadLogDaysCalls = 0
  let mountedCb = null
  let unmountCb = null

  globalThis.window = {
    setInterval: (cb) => {
      intervalCallback = cb
      return 1
    },
    clearInterval: () => {
      intervalCallback = null
    },
  }
  globalThis.document = {
    hidden: false,
    addEventListener: (event, listener) => {
      if (event === 'visibilitychange') {
        visibilityListeners.add(listener)
      }
    },
    removeEventListener: (event, listener) => {
      if (event === 'visibilitychange') {
        visibilityListeners.delete(listener)
      }
    },
  }

  try {
    const { useLogsPage } = loadTypeScriptModule('src/docker/webui/logs-resource.ts', {
      'vue': {
        computed: getter => ({
          get value() {
            return getter()
          },
        }),
        nextTick: async () => {},
        onMounted: (cb) => {
          mountedCb = cb
        },
        onBeforeUnmount: (cb) => {
          unmountCb = cb
        },
        ref: createRef,
        shallowRef: createRef,
        watch: () => {},
      },
      './datetime': { formatDate: value => value },
      './resource-state': {
        clearLogs: async () => {},
        loadLogDays: async () => {
          loadLogDaysCalls += 1
        },
        loadLogs: async () => {
          loadLogsCalls += 1
          return true
        },
        logs: createRef([]),
        logsAutoRefresh: createRef(true),
        logsClearing: createRef(false),
        logsDays: createRef([]),
        logsError: createRef(''),
        logsLoading: createRef(false),
        logsRefreshedAt: createRef(null),
        logsSelectedDay: createRef(''),
      },
    })

    const activeTab = createRef('logs')
    const authenticated = createRef(true)
    useLogsPage(activeTab, authenticated)
    mountedCb()

    // 12 ticks (60 seconds) while hidden -> 0 requests
    globalThis.document.hidden = true
    for (let i = 0; i < 12; i += 1) {
      intervalCallback()
    }
    assert.equal(loadLogsCalls, 0)
    assert.equal(loadLogDaysCalls, 0)

    // Tab becomes visible -> visibilitychange triggers immediate refresh
    globalThis.document.hidden = false
    for (const listener of visibilityListeners) {
      listener()
    }
    assert.equal(loadLogsCalls, 1)
    assert.equal(loadLogDaysCalls, 0)

    // 12 steady-state ticks (60 seconds) while visible -> 12 loadLogs, 0 loadLogDays
    for (let i = 0; i < 12; i += 1) {
      intervalCallback()
    }
    assert.equal(loadLogsCalls, 13)
    assert.equal(loadLogDaysCalls, 0)

    unmountCb()
    assert.equal(visibilityListeners.size, 0)
  } finally {
    globalThis.window = originalWindow
    globalThis.document = originalDocument
  }
})

test('client QR polling serializes slow polls without setInterval churn and pauses when tab is hidden', async () => {
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document
  let nextTimeoutId = 1
  const timeouts = new Map()
  let clearedTimeouts = 0
  let setIntervalCalls = 0
  const visibilityListeners = new Set()
  let pollCalls = 0
  let resolveCurrentPoll = null
  let unmountCb = null
  const watchCallbacks = []

  globalThis.window = {
    setInterval: () => {
      setIntervalCalls += 1
      return 999
    },
    clearInterval: () => {},
    setTimeout: (cb, ms) => {
      const id = nextTimeoutId
      nextTimeoutId += 1
      timeouts.set(id, { cb, ms })
      return id
    },
    clearTimeout: (id) => {
      if (timeouts.delete(id)) {
        clearedTimeouts += 1
      }
    },
  }
  globalThis.document = {
    hidden: false,
    addEventListener: (event, listener) => {
      if (event === 'visibilitychange') {
        visibilityListeners.add(listener)
      }
    },
    removeEventListener: (event, listener) => {
      if (event === 'visibilitychange') {
        visibilityListeners.delete(listener)
      }
    },
  }

  try {
    const passportQrLogin = createRef(null)
    const rawConfig = createRef(null)

    const { useCookieLoginPage } = loadTypeScriptModule('src/docker/webui/cookie.ts', {
      'vue': {
        computed: getter => ({
          get value() {
            return getter()
          },
        }),
        onBeforeUnmount: (cb) => {
          unmountCb = cb
        },
        watch: (source, cb, options) => {
          watchCallbacks.push({ source, cb, lastValue: source.value })
          if (options?.immediate) {
            cb(source.value)
          }
        },
      },
      './cookie-source-copy': {
        buildLoginStatus: () => ({}),
        buildPassportQrLoginText: () => '',
      },
      './cookie-source-actions': {
        cancelPassportQrLogin: async () => {
          passportQrLogin.value = { status: 'cancelled', finished: true }
        },
        checkCookieSource: async () => {},
        pollPassportQrLogin: async () => {
          pollCalls += 1
          return await new Promise((resolve) => {
            resolveCurrentPoll = resolve
          })
        },
        refreshCookieDiagnostics: async () => {},
        retryPassportQrLoginYuba: async () => {},
        saveCookie: async () => {},
        startPassportQrLogin: async () => {
          passportQrLogin.value = { status: 'waiting', finished: false }
        },
      },
      './cookie-source-state': {
        applyRawConfig: () => {},
        clearCookieDiagnostics: () => {},
        mainCookie: createRef(''),
        passportCookie: createRef(''),
        passportQrLogin,
        passportQrLoginBusy: createRef(false),
        yubaCookie: createRef(''),
      },
      './resource-config': { rawConfig },
    })

    const flushWatchers = () => {
      for (const entry of watchCallbacks) {
        const nextVal = entry.source.value
        if (nextVal !== entry.lastValue) {
          entry.lastValue = nextVal
          entry.cb(nextVal)
        }
      }
    }

    const page = useCookieLoginPage()
    assert.equal(setIntervalCalls, 0)
    assert.equal(timeouts.size, 0)

    await page.startPassportLogin()
    flushWatchers()
    assert.equal(timeouts.size, 1)

    // Trigger first poll tick; while slow poll (>2000ms) is in flight, no second timer is scheduled
    const firstTimer = [...timeouts.entries()][0]
    timeouts.delete(firstTimer[0])
    firstTimer[1].cb()
    assert.equal(pollCalls, 1)
    assert.equal(timeouts.size, 0)

    // Updating passportQrLogin while still unfinished must NOT trigger timer churn
    passportQrLogin.value = { status: 'scanned', finished: false }
    flushWatchers()
    assert.equal(clearedTimeouts, 0)

    // Resolve slow poll -> next 2000ms timer is scheduled only after settlement
    resolveCurrentPoll({ status: 'scanned', finished: false })
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(timeouts.size, 1)

    // Hide tab -> timer is cancelled
    globalThis.document.hidden = true
    for (const listener of visibilityListeners) {
      listener()
    }
    assert.equal(timeouts.size, 0)

    // Show tab -> resumes immediately
    globalThis.document.hidden = false
    for (const listener of visibilityListeners) {
      listener()
    }
    assert.equal(pollCalls, 2)
    passportQrLogin.value = { status: 'yuba_saved', finished: true }
    resolveCurrentPoll({ status: 'yuba_saved', finished: true })
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(timeouts.size, 0)

    unmountCb()
    assert.equal(visibilityListeners.size, 0)
  } finally {
    globalThis.window = originalWindow
    globalThis.document = originalDocument
  }
})

test('pollPassportQrLogin deduplicates concurrent client poll calls via passportQrPollPending', async () => {
  let requestCount = 0
  let resolveRequest = null
  const passportQrLogin = createRef(null)
  const actions = loadTypeScriptModule('src/docker/webui/cookie-source-actions.ts', {
    './request': {
      requestJson: async () => {
        requestCount += 1
        return await new Promise((resolve) => {
          resolveRequest = resolve
        })
      },
    },
    './resource-config': {
      loadConfig: async () => {},
      rawConfig: createRef(null),
      saveConfigPatch: async () => ({}),
    },
    './resource-state': {
      clearCookieBackedData: () => {},
      refreshOverviewSurface: async () => {},
    },
    './task-shared': {
      getErrorMessage: error => String(error),
      isHttpUnauthorized: () => false,
    },
    './toast': { showToast: () => {} },
    './cookie-source-state': {
      applyLoginCookieSaveResponse: () => {},
      applyRawConfig: () => {},
      clearCookieDiagnostics: () => {},
      cookieDiagnostics: createRef(null),
      mainCookie: createRef(''),
      passportCookie: createRef(''),
      passportQrLogin,
      passportQrLoginBusy: createRef(false),
      yubaCookie: createRef(''),
    },
  })

  const p1 = actions.pollPassportQrLogin()
  const p2 = actions.pollPassportQrLogin()
  assert.equal(requestCount, 1)
  resolveRequest({ data: { status: 'waiting', finished: false, mainSaved: false, yubaSaved: false } })
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(r1.status, 'waiting')
  assert.deepEqual(r2, r1)
})
