const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

function createRef(value) {
  return { value }
}

function createDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function withMockBrowserEnv(initialHref, run) {
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document
  const originalCustomEvent = globalThis.CustomEvent

  const listeners = new Map()
  const dispatchedEvents = []

  globalThis.window = {
    location: { href: initialHref },
    history: {
      replaceState: () => {},
    },
  }
  globalThis.document = {
    hidden: false,
    body: { setAttribute: () => {} },
    dispatchEvent: (event) => {
      dispatchedEvents.push(event)
      const handler = listeners.get(event.type)
      if (handler) {
        handler(event)
      }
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
    .then(() => run({ listeners, dispatchedEvents }))
    .finally(restore)
}

test('useAuthSession trusts initialAuthenticated=true on mount without /api/auth/status and still handles 401 fallback', async () => {
  await withMockBrowserEnv('http://127.0.0.1:3000/', async () => {
    const requests = []
    const mountedHooks = []
    let protectedLoads = 0
    let protectedClears = 0

    const { useAuthSession, UNAUTHORIZED_EVENT_NAME } = loadTypeScriptModule('src/docker/webui/auth.ts', {
      'vue': {
        onMounted: fn => mountedHooks.push(fn),
        onBeforeUnmount: () => {},
        ref: createRef,
        watch: (source, cb, opts) => {
          if (opts?.immediate) {
            cb(source.value)
          }
        },
      },
      './request': {
        UNAUTHORIZED_EVENT_NAME: 'dykw:unauthorized',
        requestJson: async (url) => {
          requests.push(url)
          return { authenticated: true }
        },
      },
      './toast': { showToast: () => {} },
    })

    const session = useAuthSession({
      initialAuthenticated: true,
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
    await new Promise(resolve => setImmediate(resolve))

    assert.deepEqual(requests, [], 'should skip GET /api/auth/status when initialAuthenticated is true')
    assert.equal(session.authChecked.value, true)
    assert.equal(session.authenticated.value, true)
    assert.equal(protectedLoads, 1)
    assert.equal(protectedClears, 0)

    // Simulate HTTP 401 from an initial protected API request
    globalThis.document.dispatchEvent(new globalThis.CustomEvent(UNAUTHORIZED_EVENT_NAME))
    assert.equal(session.authenticated.value, false)
    assert.equal(protectedClears, 1)
    assert.match(session.loginError.value, /登录已失效/)
  })
})

test('loadProtectedData overlaps tab loads with overview, starts logs without waiting for config, and deduplicates loadLogs', async () => {
  const overviewDeferred = createDeferred()
  const configDeferred = createDeferred()
  const logsDeferred = createDeferred()
  const logDaysDeferred = createDeferred()
  const fansStatusDeferred = createDeferred()

  const events = []
  const requestUrls = []

  function loadResourceState() {
    return loadTypeScriptModule('src/docker/webui/resource-state.ts', {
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
        loadFansStatus: async () => {
          events.push('fansStatus:start')
          await fansStatusDeferred.promise
          return true
        },
        managedLoading: createRef(false),
      },
      './resource-config': {
        getRawConfig: () => ({ loginCookies: { main: 'cookie' } }),
        hasCookieSourceConfigured: () => true,
        loadConfig: async () => {
          events.push('config:start')
          await configDeferred.promise
          events.push('config:done')
        },
        rawConfig: createRef({ loginCookies: { main: 'cookie' } }),
      },
      './resource-yuba': {
        clearYubaCookieBackedData: () => {},
        loadYubaStatus: async () => true,
        yubaStatusError: createRef(''),
        yubaStatusLoaded: createRef(false),
        yubaStatusLoading: createRef(false),
      },
      './request': {
        requestJson: async (url, options = {}) => {
          requestUrls.push(`${options.method || 'GET'} ${url}`)
          if (url === '/api/overview') {
            events.push('overview:start')
            await overviewDeferred.promise
            return { ready: true }
          }
          if (url.startsWith('/api/logs?')) {
            events.push('logs:start')
            return await logsDeferred.promise
          }
          if (url === '/api/logs/days') {
            events.push('logDays:start')
            return await logDaysDeferred.promise
          }
          if (url === '/api/logs' && options.method === 'DELETE') {
            return { ok: true }
          }
          return {}
        },
      },
      './task-shared': {
        getErrorMessage: error => String(error),
        isHttpUnauthorized: () => false,
      },
      './toast': { showToast: () => {} },
    })
  }

  // 1. Overview tab starts loadFansStatus as soon as loadConfig resolves without waiting for loadOverview
  const stateOverview = loadResourceState()
  const overviewLoadPromise = stateOverview.loadProtectedData('overview')
  assert.ok(events.includes('overview:start'))
  assert.ok(events.includes('config:start'))
  assert.ok(!events.includes('fansStatus:start'))

  configDeferred.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(events.includes('fansStatus:start'), 'tab load must start before slow loadOverview resolves')

  overviewDeferred.resolve()
  fansStatusDeferred.resolve()
  await overviewLoadPromise

  // 2. Logs tab starts loadLogs and loadLogDays immediately without waiting for config/overview, and deduplicates concurrent loadLogs
  events.length = 0
  requestUrls.length = 0
  const configDeferred2 = createDeferred()
  const overviewDeferred2 = createDeferred()
  const logsDeferred2 = createDeferred()
  const logDaysDeferred2 = createDeferred()

  const stateLogs = loadTypeScriptModule('src/docker/webui/resource-state.ts', {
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
      getRawConfig: () => ({}),
      hasCookieSourceConfigured: () => false,
      loadConfig: async () => {
        await configDeferred2.promise
      },
      rawConfig: createRef({}),
    },
    './resource-yuba': {
      clearYubaCookieBackedData: () => {},
      loadYubaStatus: async () => true,
      yubaStatusError: createRef(''),
      yubaStatusLoaded: createRef(false),
      yubaStatusLoading: createRef(false),
    },
    './request': {
      requestJson: async (url, options = {}) => {
        requestUrls.push(`${options.method || 'GET'} ${url}`)
        if (url === '/api/overview') {
          await overviewDeferred2.promise
          return {}
        }
        if (url.startsWith('/api/logs?')) {
          return await logsDeferred2.promise
        }
        if (url === '/api/logs/days') {
          return await logDaysDeferred2.promise
        }
        return {}
      },
    },
    './task-shared': {
      getErrorMessage: error => String(error),
      isHttpUnauthorized: () => false,
    },
    './toast': { showToast: () => {} },
  })

  const logsLoadPromise = stateLogs.loadProtectedData('logs')
  // Concurrent call mimicking useLogsPage immediate watcher
  const dupLogsPromise = stateLogs.loadLogs()

  // Both /api/logs?after= and /api/logs/days started concurrently before config or overview resolved
  assert.equal(requestUrls.filter(u => u.startsWith('GET /api/logs?')).length, 1, 'concurrent loadLogs must deduplicate')
  assert.equal(requestUrls.filter(u => u === 'GET /api/logs/days').length, 1, 'loadLogDays must start concurrently with loadLogs')

  logsDeferred2.resolve({ cursor: 'c:1', reset: true, logs: [] })
  logDaysDeferred2.resolve({ days: ['2026-01-15'] })
  configDeferred2.resolve()
  overviewDeferred2.resolve()
  await Promise.all([logsLoadPromise, dupLogsPromise])

  // 3. clearLogs runs loadLogs, loadLogDays, and loadOverview concurrently
  requestUrls.length = 0
  const clearLogsDeferred = createDeferred()
  const clearDaysDeferred = createDeferred()
  const clearOverviewDeferred = createDeferred()

  const stateClear = loadTypeScriptModule('src/docker/webui/resource-state.ts', {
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
      getRawConfig: () => ({}),
      hasCookieSourceConfigured: () => false,
      loadConfig: async () => {},
      rawConfig: createRef({}),
    },
    './resource-yuba': {
      clearYubaCookieBackedData: () => {},
      loadYubaStatus: async () => true,
      yubaStatusError: createRef(''),
      yubaStatusLoaded: createRef(false),
      yubaStatusLoading: createRef(false),
    },
    './request': {
      requestJson: async (url, options = {}) => {
        requestUrls.push(`${options.method || 'GET'} ${url}`)
        if (url === '/api/logs' && options.method === 'DELETE') {
          return { ok: true }
        }
        if (url.startsWith('/api/logs?')) {
          return await clearLogsDeferred.promise
        }
        if (url === '/api/logs/days') {
          return await clearDaysDeferred.promise
        }
        if (url === '/api/overview') {
          return await clearOverviewDeferred.promise
        }
        return {}
      },
    },
    './task-shared': {
      getErrorMessage: error => String(error),
      isHttpUnauthorized: () => false,
    },
    './toast': { showToast: () => {} },
  })

  const clearPromise = stateClear.clearLogs()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(
    requestUrls,
    ['DELETE /api/logs', 'GET /api/logs?after=', 'GET /api/logs/days', 'GET /api/overview'],
    'clearLogs must dispatch logs, days, and overview refreshes concurrently',
  )
  clearLogsDeferred.resolve({ cursor: 'c:2', reset: true, logs: [] })
  clearDaysDeferred.resolve({ days: [] })
  clearOverviewDeferred.resolve({})
  await clearPromise
})

test('saveCookie, refreshTaskSurface, and QR login completion skip redundant GET /api/config', async () => {
  const refreshSurfaceCalls = []
  let loadConfigCalls = 0
  const savedConfig = { loginCookies: { passport: 'p1', main: 'm1', yuba: 'y1' } }

  const cookieActions = loadTypeScriptModule('src/docker/webui/cookie-source-actions.ts', {
    './request': {
      requestJson: async () => ({
        data: { status: 'yuba_saved', finished: true, mainSaved: true, yubaSaved: true },
      }),
    },
    './resource-config': {
      loadConfig: async () => {
        loadConfigCalls += 1
      },
      rawConfig: createRef(savedConfig),
      saveConfigPatch: async () => ({ config: savedConfig }),
    },
    './resource-state': {
      clearCookieBackedData: () => {},
      refreshOverviewSurface: async (tab, toast, force, opts) => {
        refreshSurfaceCalls.push({ tab, toast, force, opts })
      },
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
      mainCookie: createRef('m1'),
      passportCookie: createRef('p1'),
      passportQrLogin: createRef(null),
      passportQrLoginBusy: createRef(false),
      yubaCookie: createRef('y1'),
    },
  })

  await cookieActions.saveCookie()
  assert.equal(loadConfigCalls, 0)
  assert.deepEqual(refreshSurfaceCalls[0].opts, { skipConfigReload: true })

  await cookieActions.pollPassportQrLogin()
  assert.equal(loadConfigCalls, 1, 'QR login completion must fetch GET /api/config only once')
  assert.deepEqual(refreshSurfaceCalls[1].opts, { skipConfigReload: true })

  // refreshTaskSurface passes skipConfigReload: true when POST /api/config returned result.config
  const taskRefreshCalls = []
  const managedFansCalls = []
  const taskActions = loadTypeScriptModule('src/docker/webui/task-page-actions.ts', {
    './resource-fans': {
      applyManagedFansResponse: (result, options) => {
        managedFansCalls.push({ result, options })
      },
      loadFansStatus: async () => true,
    },
    './resource-state': {
      loadLogs: async () => true,
      loadOverview: async () => {},
      refreshOverviewSurface: async (tab, toast, force, opts) => {
        taskRefreshCalls.push({ tab, toast, force, opts })
      },
    },
    './task-shared': {
      createPendingTaskCard: () => ({}),
      createScheduledTaskCard: () => ({}),
      disableTaskConfig: async () => {},
      isHttpUnauthorized: () => false,
      saveTaskConfig: async () => {},
      triggerTask: async () => {},
    },
  })

  await taskActions.refreshTaskSurface('collect', { config: savedConfig })
  assert.deepEqual(taskRefreshCalls[0].opts, { skipConfigReload: true })

  await taskActions.refreshTaskSurface('collect', null)
  assert.deepEqual(taskRefreshCalls[1].opts, { skipConfigReload: false })

  await taskActions.refreshTaskSurface('yuba', { config: savedConfig })
  assert.equal(taskRefreshCalls[2].tab, 'yuba')
  assert.deepEqual(taskRefreshCalls[2].opts, { skipConfigReload: true, skipLoadedTabReload: true })
  assert.deepEqual(managedFansCalls[2], {
    result: { config: savedConfig },
    options: { updateFans: false },
  })

  await taskActions.refreshTaskSurface('yuba', null)
  assert.equal(taskRefreshCalls[3].tab, 'yuba')
  assert.deepEqual(taskRefreshCalls[3].opts, { skipConfigReload: false, skipLoadedTabReload: false })
  assert.deepEqual(managedFansCalls[3], {
    result: null,
    options: { updateFans: false },
  })
})

test('useCookieLoginPage skips POST /api/cookie-source/check when non-cookie settings change and runs it once when cookies change', async () => {
  let diagnosticsCalls = 0
  const watchCallbacks = []
  const rawConfig = createRef({
    loginCookies: { passport: 'p1', main: 'm1', yuba: 'y1' },
    collectGift: { enabled: false },
  })

  const { useCookieLoginPage } = loadTypeScriptModule('src/docker/webui/cookie.ts', {
    'vue': {
      computed: getter => ({ get value() {
        return getter()
      } }),
      onBeforeUnmount: () => {},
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
      cancelPassportQrLogin: async () => {},
      checkCookieSource: async () => {},
      pollPassportQrLogin: async () => {},
      refreshCookieDiagnostics: async () => {
        diagnosticsCalls += 1
        return { main: { ready: true }, yuba: { dyTokenReady: true } }
      },
      retryPassportQrLoginYuba: async () => {},
      saveCookie: async () => {},
      startPassportQrLogin: async () => {},
    },
    './cookie-source-state': {
      applyRawConfig: () => {},
      clearCookieDiagnostics: () => {},
      mainCookie: createRef(''),
      passportCookie: createRef(''),
      passportQrLogin: createRef(null),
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

  useCookieLoginPage()
  assert.equal(diagnosticsCalls, 1, 'initial config load triggers cookie diagnostics once')

  // Replace rawConfig with a new object that only changes non-cookie task settings (and whitespace around cookies)
  rawConfig.value = {
    loginCookies: { passport: ' p1 ', main: 'm1', yuba: 'y1' },
    collectGift: { enabled: true },
  }
  flushWatchers()
  assert.equal(diagnosticsCalls, 1, 'non-cookie config replacement must not re-run cookie diagnostics')

  // Update actual cookie value -> triggers cookie diagnostics once
  rawConfig.value = {
    loginCookies: { passport: 'p1', main: 'm2', yuba: 'y1' },
    collectGift: { enabled: true },
  }
  flushWatchers()
  assert.equal(diagnosticsCalls, 2, 'changing cookie values triggers cookie diagnostics once')
})

test('collect, keepalive, double, and expiring task pages forward save/disable results to skip redundant GET /api/config and fall back when config is missing', async () => {
  const savedConfig = {
    loginCookies: { main: 'm1' },
    collectGift: { enabled: true, cron: '0 8 * * *' },
    keepalive: { enabled: true, cron: '0 9 * * *', allocationMode: 'weighted', roomAllocations: {} },
    doubleCard: {
      enabled: true,
      cron: '0 10 * * *',
      giftScope: 'all',
      participatingRoomIds: [],
      allocationMode: 'weighted',
      roomAllocations: {},
    },
    expiringGift: {
      enabled: true,
      cron: '0 11 * * *',
      thresholdHours: 24,
      allocationMode: 'weighted',
      roomAllocations: {},
    },
    yubaCheckIn: {
      enabled: true,
      cron: '0 12 * * *',
      mode: 'followed',
    },
  }
  const savedFans = [{ roomId: 1001, name: 'TestRoom', level: 10 }]

  const taskPages = [
    {
      modulePath: 'src/docker/webui/collect.ts',
      exportName: 'useCollectTaskPage',
      enabledKey: 'collectEnabled',
      saveKey: 'saveCollectConfig',
      toggleKey: 'handleCollectToggle',
      expectedUpdateFans: false,
    },
    {
      modulePath: 'src/docker/webui/keepalive.ts',
      exportName: 'useKeepaliveTaskPage',
      enabledKey: 'keepaliveEnabled',
      saveKey: 'saveKeepaliveConfig',
      toggleKey: 'handleKeepaliveToggle',
      expectedUpdateFans: true,
    },
    {
      modulePath: 'src/docker/webui/double.ts',
      exportName: 'useDoubleTaskPage',
      enabledKey: 'doubleEnabled',
      saveKey: 'saveDoubleConfig',
      toggleKey: 'handleDoubleToggle',
      expectedUpdateFans: true,
    },
    {
      modulePath: 'src/docker/webui/expiring.ts',
      exportName: 'useExpiringGiftTaskPage',
      enabledKey: 'expiringEnabled',
      saveKey: 'saveExpiringGiftConfig',
      toggleKey: 'handleExpiringToggle',
      expectedUpdateFans: true,
    },
    {
      modulePath: 'src/docker/webui/yuba.ts',
      exportName: 'useYubaTaskPage',
      enabledKey: 'yubaEnabled',
      saveKey: 'saveYubaConfig',
      toggleKey: 'handleYubaToggle',
      expectedUpdateFans: false,
    },
  ]

  for (const spec of taskPages) {
    let nextSaveResult = { config: savedConfig, fans: savedFans }
    let loadConfigCalls = 0
    let overviewDeferred = createDeferred()
    const applyManagedFansCalls = []
    const rawConfig = createRef(savedConfig)

    const pageModule = loadTypeScriptModule(spec.modulePath, {
      'vue': {
        computed: getter => ({ get value() {
          return getter()
        } }),
        ref: createRef,
        shallowRef: createRef,
        watch: (_source, cb, opts) => {
          if (opts?.immediate) {
            cb()
          }
        },
      },
      './composables/use-cron-preview': {
        useCronPreview: () => ({
          cronPreview: createRef(null),
          cronPreviewText: createRef(''),
          ensureCronPreview: async () => {},
          loadCronPreview: async () => {},
        }),
      },
      './resource-config': {
        getRawConfig: () => rawConfig.value,
        hasCookieSourceConfigured: () => true,
        loadConfig: async () => {
          loadConfigCalls += 1
        },
        rawConfig,
        saveConfigPatch: async () => nextSaveResult,
        setRawConfig: (config) => {
          rawConfig.value = config
        },
      },
      './resource-fans': {
        applyManagedFansResponse: (result, options) => {
          applyManagedFansCalls.push({ result, options })
        },
        clearFansCookieBackedData: () => {},
        fansListError: createRef(''),
        fansListLoaded: createRef(true),
        fansStatus: createRef([]),
        fansStatusDetailsLoading: createRef(false),
        fansStatusError: createRef(''),
        fansStatusLoaded: createRef(true),
        fansStatusLoading: createRef(false),
        getManagedConfig: () => savedConfig,
        getManagedFans: () => [],
        giftStatus: createRef(null),
        loadFansList: async () => true,
        loadFansStatus: async () => true,
        managed: createRef(null),
        managedLoading: createRef(false),
      },
      './resource-yuba': {
        clearYubaCookieBackedData: () => {},
        loadYubaStatus: async () => true,
        yubaStatus: createRef([]),
        yubaStatusError: createRef(''),
        yubaStatusLoaded: createRef(false),
        yubaStatusLoading: createRef(false),
      },
      './request': {
        requestJson: async (url) => {
          if (url === '/api/overview') {
            overviewDeferred.resolve()
            return { ready: true }
          }
          return {}
        },
      },
      './toast': { showToast: () => {} },
    })

    const page = pageModule[spec.exportName]()

    // 1. Save with { config, fans } forwards result and skips redundant GET /api/config
    nextSaveResult = { config: savedConfig, fans: savedFans }
    loadConfigCalls = 0
    applyManagedFansCalls.length = 0
    overviewDeferred = createDeferred()
    await page[spec.saveKey]()
    await overviewDeferred.promise
    assert.equal(loadConfigCalls, 0, `${spec.modulePath} save must skip GET /api/config when result.config is present`)
    assert.deepEqual(applyManagedFansCalls, [
      { result: nextSaveResult, options: { updateFans: spec.expectedUpdateFans } },
    ], `${spec.modulePath} save must forward { config, fans } to applyManagedFansResponse`)

    // 2. Disable with { config, fans } forwards result and skips redundant GET /api/config
    nextSaveResult = { config: savedConfig, fans: savedFans }
    loadConfigCalls = 0
    applyManagedFansCalls.length = 0
    overviewDeferred = createDeferred()
    page[spec.enabledKey].value = false
    page[spec.toggleKey]()
    await overviewDeferred.promise
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(loadConfigCalls, 0, `${spec.modulePath} disable must skip GET /api/config when result.config is present`)
    assert.deepEqual(applyManagedFansCalls, [
      { result: nextSaveResult, options: { updateFans: spec.expectedUpdateFans } },
    ], `${spec.modulePath} disable must forward { config, fans } to applyManagedFansResponse`)

    // 3. Fallback when save response lacks config: triggers GET /api/config reload
    nextSaveResult = {}
    loadConfigCalls = 0
    applyManagedFansCalls.length = 0
    overviewDeferred = createDeferred()
    await page[spec.saveKey]()
    await overviewDeferred.promise
    assert.equal(loadConfigCalls, 1, `${spec.modulePath} save must fall back to GET /api/config when result.config is missing`)

    // 4. Fallback when disable response is null: triggers GET /api/config reload
    nextSaveResult = null
    loadConfigCalls = 0
    applyManagedFansCalls.length = 0
    overviewDeferred = createDeferred()
    page[spec.enabledKey].value = false
    page[spec.toggleKey]()
    await overviewDeferred.promise
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(loadConfigCalls, 1, `${spec.modulePath} disable must fall back to GET /api/config when result is null`)
  }
})

test('saving or disabling loaded keepalive, double-card, expiring-gift, and yuba tabs only requests /api/overview and falls back when unloaded or response fields are missing', async () => {
  const savedConfig = {
    loginCookies: { main: 'm1', yuba: 'y1' },
    keepalive: { enabled: true, cron: '0 9 * * *', allocationMode: 'weighted', roomAllocations: {} },
    doubleCard: {
      enabled: true,
      cron: '0 10 * * *',
      giftScope: 'glowStick',
      participatingRoomIds: [],
      allocationMode: 'weighted',
      roomAllocations: {},
    },
    expiringGift: {
      enabled: true,
      cron: '0 11 * * *',
      thresholdHours: 24,
      allocationMode: 'weighted',
      roomAllocations: {},
    },
    yubaCheckIn: {
      enabled: true,
      cron: '0 12 * * *',
      mode: 'followed',
    },
  }
  const savedFans = [{ roomId: 1001, name: 'TestRoom', level: 10, rank: 1, intimacy: '10/20', today: 5 }]

  // 1. Direct refreshOverviewSurface contract for skipLoadedTabReload, unloaded fallback, forceRefresh, and yuba mode guard
  const calls = []
  const rawConfig = createRef(savedConfig)
  const fansStatusLoaded = createRef(true)
  const fansListLoaded = createRef(true)
  const yubaStatusLoaded = createRef(true)

  const resourceState = loadTypeScriptModule('src/docker/webui/resource-state.ts', {
    'vue': { ref: createRef, shallowRef: createRef },
    './datetime': { formatDate: value => String(value || '') },
    './resource-fans': {
      clearFansCookieBackedData: () => {},
      fansListError: createRef(''),
      fansListLoaded,
      fansStatusError: createRef(''),
      fansStatusLoaded,
      fansStatusLoading: createRef(false),
      getManagedFans: () => savedFans,
      loadFansList: async (_toast, force) => {
        calls.push(['loadFansList', Boolean(force)])
        return true
      },
      loadFansStatus: async (_toast, force) => {
        calls.push(['loadFansStatus', Boolean(force)])
        return true
      },
      managedLoading: createRef(false),
    },
    './resource-config': {
      getRawConfig: () => rawConfig.value,
      hasCookieSourceConfigured: () => true,
      loadConfig: async () => {
        calls.push(['loadConfig'])
      },
      rawConfig,
    },
    './resource-yuba': {
      clearYubaCookieBackedData: () => {},
      loadYubaStatus: async (_toast, force) => {
        calls.push(['loadYubaStatus', Boolean(force)])
        return true
      },
      yubaStatusError: createRef(''),
      yubaStatusLoaded,
      yubaStatusLoading: createRef(false),
    },
    './request': {
      requestJson: async (url) => {
        calls.push(['requestJson', url])
        return { ready: true }
      },
    },
    './task-shared': {
      getErrorMessage: error => String(error),
      isHttpUnauthorized: () => false,
    },
    './toast': { showToast: () => {} },
  })

  // Loaded tabs with skipLoadedTabReload: true -> only GET /api/overview
  for (const tab of ['expiring-gift', 'keepalive', 'double-card', 'yuba']) {
    calls.length = 0
    await resourceState.refreshOverviewSurface(tab, false, false, {
      skipConfigReload: true,
      skipLoadedTabReload: true,
    })
    assert.deepEqual(
      calls,
      [['requestJson', '/api/overview']],
      `loaded ${tab} tab with skipLoadedTabReload must only request /api/overview`,
    )
  }

  // Unloaded tabs with skipLoadedTabReload: true -> backfills missing tab resource
  fansStatusLoaded.value = false
  calls.length = 0
  await resourceState.refreshOverviewSurface('expiring-gift', false, false, {
    skipConfigReload: true,
    skipLoadedTabReload: true,
  })
  assert.deepEqual(calls, [['requestJson', '/api/overview'], ['loadFansStatus', false]])

  fansListLoaded.value = false
  calls.length = 0
  await resourceState.refreshOverviewSurface('keepalive', false, false, {
    skipConfigReload: true,
    skipLoadedTabReload: true,
  })
  assert.deepEqual(calls, [['requestJson', '/api/overview'], ['loadFansList', false]])

  yubaStatusLoaded.value = false
  calls.length = 0
  await resourceState.refreshOverviewSurface('yuba', false, false, {
    skipConfigReload: true,
    skipLoadedTabReload: true,
  })
  assert.deepEqual(calls, [['requestJson', '/api/overview'], ['loadYubaStatus', false]])

  // Manual forceRefresh overrides skipLoadedTabReload even when loaded
  fansStatusLoaded.value = true
  calls.length = 0
  await resourceState.refreshOverviewSurface('expiring-gift', false, true, {
    skipConfigReload: true,
    skipLoadedTabReload: true,
  })
  assert.deepEqual(calls, [['requestJson', '/api/overview'], ['loadFansStatus', true]])

  // Yuba non-followed mode never requests loadYubaStatus during refreshOverviewSurface
  rawConfig.value = {
    ...savedConfig,
    yubaCheckIn: { enabled: true, cron: '0 12 * * *', mode: 'custom' },
  }
  yubaStatusLoaded.value = false
  calls.length = 0
  await resourceState.refreshOverviewSurface('yuba', false, false, { skipConfigReload: true })
  assert.deepEqual(calls, [['requestJson', '/api/overview']])
  calls.length = 0
  await resourceState.refreshOverviewSurface('yuba', false, true, { skipConfigReload: true })
  assert.deepEqual(calls, [['requestJson', '/api/overview']])

  // 2. End-to-end refreshTaskSurface & yuba save/disable contract (loaded vs missing fans/config fallback)
  const taskPages = [
    {
      modulePath: 'src/docker/webui/keepalive.ts',
      exportName: 'useKeepaliveTaskPage',
      enabledKey: 'keepaliveEnabled',
      saveKey: 'saveKeepaliveConfig',
      toggleKey: 'handleKeepaliveToggle',
      fallbackLoader: 'loadFansList',
    },
    {
      modulePath: 'src/docker/webui/double.ts',
      exportName: 'useDoubleTaskPage',
      enabledKey: 'doubleEnabled',
      saveKey: 'saveDoubleConfig',
      toggleKey: 'handleDoubleToggle',
      fallbackLoader: 'loadFansList',
    },
    {
      modulePath: 'src/docker/webui/expiring.ts',
      exportName: 'useExpiringGiftTaskPage',
      enabledKey: 'expiringEnabled',
      saveKey: 'saveExpiringGiftConfig',
      toggleKey: 'handleExpiringToggle',
      fallbackLoader: 'loadFansStatus',
    },
    {
      modulePath: 'src/docker/webui/yuba.ts',
      exportName: 'useYubaTaskPage',
      enabledKey: 'yubaEnabled',
      saveKey: 'saveYubaConfig',
      toggleKey: 'handleYubaToggle',
      fallbackLoader: 'loadYubaStatus',
    },
  ]

  for (const spec of taskPages) {
    let nextSaveResult = { config: savedConfig, fans: savedFans }
    const pageCalls = []
    const pageRawConfig = createRef(savedConfig)
    const pageFansListLoaded = createRef(true)
    const pageFansStatusLoaded = createRef(true)
    const pageYubaStatusLoaded = createRef(true)
    let overviewDeferred = createDeferred()

    const pageModule = loadTypeScriptModule(spec.modulePath, {
      'vue': {
        computed: getter => ({ get value() {
          return getter()
        } }),
        ref: createRef,
        shallowRef: createRef,
        watch: (_source, cb, opts) => {
          if (opts?.immediate) {
            cb()
          }
        },
      },
      './composables/use-cron-preview': {
        useCronPreview: () => ({
          cronPreview: createRef(null),
          cronPreviewText: createRef(''),
          ensureCronPreview: async () => {},
          loadCronPreview: async () => {},
        }),
      },
      './resource-config': {
        getRawConfig: () => pageRawConfig.value,
        hasCookieSourceConfigured: () => true,
        loadConfig: async () => {
          pageCalls.push('loadConfig')
        },
        rawConfig: pageRawConfig,
        saveConfigPatch: async () => nextSaveResult,
        setRawConfig: (config) => {
          pageRawConfig.value = config
        },
      },
      './resource-fans': {
        applyManagedFansResponse: (result, opts) => {
          if (result?.config) {
            pageRawConfig.value = result.config
          }
          if (opts?.updateFans && Array.isArray(result?.fans)) {
            pageFansListLoaded.value = true
          }
        },
        clearFansCookieBackedData: () => {},
        fansListError: createRef(''),
        fansListLoaded: pageFansListLoaded,
        fansStatus: createRef([]),
        fansStatusDetailsLoading: createRef(false),
        fansStatusError: createRef(''),
        fansStatusLoaded: pageFansStatusLoaded,
        fansStatusLoading: createRef(false),
        getManagedConfig: () => pageRawConfig.value,
        getManagedFans: () => savedFans,
        giftStatus: createRef(null),
        loadFansList: async () => {
          pageCalls.push('loadFansList')
          return true
        },
        loadFansStatus: async () => {
          pageCalls.push('loadFansStatus')
          return true
        },
        managed: createRef({ config: savedConfig, fans: savedFans }),
        managedLoading: createRef(false),
      },
      './resource-yuba': {
        clearYubaCookieBackedData: () => {},
        loadYubaStatus: async () => {
          pageCalls.push('loadYubaStatus')
          return true
        },
        yubaStatus: createRef([]),
        yubaStatusError: createRef(''),
        yubaStatusLoaded: pageYubaStatusLoaded,
        yubaStatusLoading: createRef(false),
      },
      './request': {
        requestJson: async (url) => {
          pageCalls.push(`GET ${url}`)
          if (url === '/api/overview') {
            overviewDeferred.resolve()
            return { ready: true }
          }
          return {}
        },
      },
      './toast': { showToast: () => {} },
    })

    const page = pageModule[spec.exportName]()

    // Save when loaded -> only GET /api/overview
    nextSaveResult = { config: savedConfig, fans: savedFans }
    pageCalls.length = 0
    overviewDeferred = createDeferred()
    await page[spec.saveKey]()
    await overviewDeferred.promise
    assert.deepEqual(pageCalls, ['GET /api/overview'], `${spec.modulePath} save must only request /api/overview when loaded`)

    // Disable when loaded -> only GET /api/overview
    pageCalls.length = 0
    overviewDeferred = createDeferred()
    page[spec.enabledKey].value = false
    page[spec.toggleKey]()
    await overviewDeferred.promise
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(pageCalls, ['GET /api/overview'], `${spec.modulePath} disable must only request /api/overview when loaded`)

    // Missing fans on fans-backed task response -> falls back to reloading fans list/status
    if (spec.modulePath !== 'src/docker/webui/yuba.ts') {
      nextSaveResult = { config: savedConfig }
      pageCalls.length = 0
      overviewDeferred = createDeferred()
      await page[spec.saveKey]()
      await overviewDeferred.promise
      assert.deepEqual(
        pageCalls,
        ['GET /api/overview', spec.fallbackLoader],
        `${spec.modulePath} must fall back to ${spec.fallbackLoader} when response lacks fans`,
      )
    }

    // Missing config -> falls back to loadConfig + tab resource reload
    nextSaveResult = {}
    pageCalls.length = 0
    overviewDeferred = createDeferred()
    await page[spec.saveKey]()
    await overviewDeferred.promise
    assert.deepEqual(
      pageCalls,
      ['loadConfig', 'GET /api/overview', spec.fallbackLoader],
      `${spec.modulePath} must fall back to loadConfig + ${spec.fallbackLoader} when response lacks config`,
    )
  }
})
