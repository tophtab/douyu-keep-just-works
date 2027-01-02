const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

function createBaseConfig(overrides = {}) {
  return {
    loginCookies: {
      passport: 'p-1',
      main: 'acf_uid=1; acf_ltkid=2; acf_stk=3',
      yuba: 'acf_uid=1; acf_ltkid=2; acf_stk=3',
    },
    ui: { themeMode: 'system' },
    pushChannel: { url: '', token: '', mode: 'card' },
    pushReport: { enabled: false, cron: '0 9 * * *' },
    collectGift: { enabled: false, cron: '0 8 * * *' },
    keepalive: {
      enabled: true,
      cron: '0 9 * * *',
      allocationMode: 'weighted',
      roomAllocations: {
        101: { weight: 1 },
        102: { weight: 1 },
      },
    },
    doubleCard: {
      enabled: true,
      cron: '0 10 * * *',
      giftScope: 'glowStick',
      participatingRoomIds: [101],
      allocationMode: 'weighted',
      roomAllocations: {
        101: { weight: 1 },
      },
    },
    expiringGift: {
      enabled: true,
      cron: '0 11 * * *',
      thresholdHours: 24,
      allocationMode: 'weighted',
      roomAllocations: {
        101: { weight: 1 },
      },
    },
    yubaCheckIn: {
      enabled: true,
      cron: '0 12 * * *',
      mode: 'followed',
    },
    ...overrides,
  }
}

function createSampleFans() {
  return [
    { roomId: 101, name: '主播A', level: 12, rank: 1, intimacy: '100/200', today: 50 },
    { roomId: 102, name: '主播B', level: 10, rank: 2, intimacy: '80/150', today: 30 },
  ]
}

function createRuntimeHarness({ initialFans = createSampleFans() } = {}) {
  let upstreamFans = initialFans.map(fan => ({ ...fan }))
  let fansListCalls = 0
  let giftStatusCalls = 0
  let doubleCardCalls = 0
  let yubaStatusCalls = 0
  const invalidationCalls = []
  let clearFansListCalls = 0

  const { DockerRuntimeCache } = loadTypeScriptModule('src/docker/runtime-cache.ts', {
    '../core/api': {
      getFansList: async () => {
        fansListCalls += 1
        return upstreamFans.map(fan => ({ ...fan }))
      },
      getGiftStatus: async () => {
        giftStatusCalls += 1
        return {
          count: 10 + giftStatusCalls,
          expireTime: 3600,
          rows: [],
          totalRows: 0,
        }
      },
    },
    '../core/double-card': {
      checkDoubleCard: async (roomId) => {
        doubleCardCalls += 1
        return {
          active: roomId === 101,
          expireTime: 999999,
        }
      },
    },
  })

  const { DockerRuntimeConfigService, analyzeDockerRuntimeConfigChange } = loadTypeScriptModule('src/docker/runtime-config-service.ts')
  const { DockerRuntimeFansSyncService } = loadTypeScriptModule('src/docker/runtime-fans-sync.ts')

  const cache = new DockerRuntimeCache()
  const originalInvalidate = cache.invalidateStatus.bind(cache)
  const originalClearFansList = cache.clearFansList.bind(cache)
  cache.invalidateStatus = (scope) => {
    invalidationCalls.push(scope)
    originalInvalidate(scope)
  }
  cache.clearFansList = () => {
    clearFansListCalls += 1
    originalClearFansList()
  }

  let currentConfig = createBaseConfig()
  const configService = new DockerRuntimeConfigService({
    clearFansListCache: () => cache.clearFansList(),
    getCurrentConfig: () => currentConfig,
    hasConfiguredCookieSource: config => Boolean(config?.loginCookies?.main),
    invalidateStatusCaches: scope => cache.invalidateStatus(scope),
    logSystem: () => {},
    logTaskReloadSummary: () => {},
    reconcileTaskJobs: () => ({ started: [], updated: [], stopped: [] }),
    setCurrentConfig: (next) => {
      currentConfig = next
    },
    stopTaskJobs: () => {},
  })

  const fansSyncService = new DockerRuntimeFansSyncService({
    getCurrentConfig: () => currentConfig,
    getConfigPath: () => '/tmp/config.json',
    resolveCookieForUrlFromConfig: (_url, config) => config?.loginCookies?.main || '',
    getFansList: async cookie => await cache.getFansList(cookie),
    getCachedFansStatusSnapshot: () => cache.getCachedFansStatusSnapshot(),
    invalidateStatusCaches: scope => cache.invalidateStatus(scope),
    saveConfig: async () => {},
    applyConfig: (next, reason) => configService.applyConfig(next, reason),
    runWithCookieSourceRetry: async (_context, run) => await run(),
  })

  const fetchYubaStatus = async (forceRefresh = false) => await cache.getYubaStatus(async () => {
    yubaStatusCalls += 1
    return {
      groups: [
        { groupId: 1, groupName: '鱼吧A', unreadFeedNum: 0, groupLevel: 8, isSigned: 1 },
      ],
    }
  }, forceRefresh)

  return {
    analyzeDockerRuntimeConfigChange,
    cache,
    configService,
    fansSyncService,
    fetchYubaStatus,
    getCurrentConfig: () => currentConfig,
    setUpstreamFans: (next) => {
      upstreamFans = next.map(fan => ({ ...fan }))
    },
    getCounts: () => ({
      fansListCalls,
      giftStatusCalls,
      doubleCardCalls,
      yubaStatusCalls,
      clearFansListCalls,
      invalidationCalls: [...invalidationCalls],
    }),
    resetInvalidationLog: () => {
      invalidationCalls.length = 0
      clearFansListCalls = 0
    },
  }
}

test('saving keepalive, doubleCard, expiringGift, and yubaCheckIn configs preserves pre-warmed status caches with zero upstream refetches', async () => {
  const harness = createRuntimeHarness()
  const mainCookie = harness.getCurrentConfig().loginCookies.main

  // Pre-warm fansStatusCache and yubaStatusCache
  const warmedFansStatus = await harness.cache.getFansStatus(mainCookie, () => {})
  const warmedYubaStatus = await harness.fetchYubaStatus()
  assert.equal(warmedFansStatus.complete, true)
  assert.equal(warmedFansStatus.fans.length, 2)
  assert.equal(warmedYubaStatus.groups.length, 1)

  const baseline = harness.getCounts()
  assert.equal(baseline.giftStatusCalls, 1)
  assert.equal(baseline.doubleCardCalls, 2)
  assert.equal(baseline.yubaStatusCalls, 1)
  harness.resetInvalidationLog()

  // 1. Save expiringGift config (threshold + allocation change) via syncConfigWithFans('tasks_saved')
  const nextExpiring = {
    ...harness.getCurrentConfig(),
    expiringGift: {
      ...harness.getCurrentConfig().expiringGift,
      thresholdHours: 48,
      roomAllocations: { 101: { weight: 3 }, 102: { weight: 1 } },
    },
  }
  await harness.fansSyncService.syncConfigWithFans('tasks_saved', nextExpiring)

  // 2. Save keepalive config via syncConfigWithFans('tasks_saved')
  const nextKeepalive = {
    ...harness.getCurrentConfig(),
    keepalive: {
      ...harness.getCurrentConfig().keepalive,
      roomAllocations: { 101: { weight: 5 }, 102: { weight: 2 } },
    },
  }
  await harness.fansSyncService.syncConfigWithFans('tasks_saved', nextKeepalive)

  // 3. Save doubleCard config via syncConfigWithFans('tasks_saved')
  const nextDouble = {
    ...harness.getCurrentConfig(),
    doubleCard: {
      ...harness.getCurrentConfig().doubleCard,
      participatingRoomIds: [101, 102],
      roomAllocations: { 101: { weight: 2 }, 102: { weight: 1 } },
    },
  }
  await harness.fansSyncService.syncConfigWithFans('tasks_saved', nextDouble)

  // 4. Save yubaCheckIn config via applyConfig('tasks_saved')
  const nextYuba = {
    ...harness.getCurrentConfig(),
    yubaCheckIn: {
      ...harness.getCurrentConfig().yubaCheckIn,
      enabled: false,
      cron: '30 12 * * *',
    },
  }
  harness.configService.applyConfig(nextYuba, 'tasks_saved')

  // Verify zero cache invalidations occurred across all 4 task saves
  const afterSaves = harness.getCounts()
  assert.deepEqual(afterSaves.invalidationCalls, [])
  assert.equal(afterSaves.clearFansListCalls, 0)

  // Subsequent reads hit pre-warmed caches directly with 0 additional upstream calls
  const baseAfter = await harness.cache.getFansStatusBase(mainCookie)
  const detailsAfter = await harness.cache.getFansStatus(mainCookie, () => {})
  const yubaAfter = await harness.fetchYubaStatus()

  assert.equal(baseAfter.complete, true)
  assert.equal(detailsAfter.gift.count, warmedFansStatus.gift.count)
  assert.equal(yubaAfter, warmedYubaStatus)

  const finalCounts = harness.getCounts()
  assert.equal(finalCounts.giftStatusCalls - baseline.giftStatusCalls, 0, 'zero upstream getGiftStatus calls after task saves')
  assert.equal(finalCounts.doubleCardCalls - baseline.doubleCardCalls, 0, 'zero upstream checkDoubleCard calls after task saves')
  assert.equal(finalCounts.yubaStatusCalls - baseline.yubaStatusCalls, 0, 'zero upstream yuba status calls after task saves')
})

test('legitimate cache invalidation paths still invalidate and refetch upstream status', async () => {
  // 1. cookieSourceChanged invalidates fansListCache + all status caches
  {
    const harness = createRuntimeHarness()
    const mainCookie = harness.getCurrentConfig().loginCookies.main
    await harness.cache.getFansStatus(mainCookie, () => {})
    await harness.fetchYubaStatus()
    harness.resetInvalidationLog()

    const changedCookieConfig = createBaseConfig({
      loginCookies: {
        passport: 'p-2',
        main: 'acf_uid=9; acf_ltkid=9; acf_stk=9',
        yuba: 'acf_uid=9; acf_ltkid=9; acf_stk=9',
      },
    })
    assert.deepEqual(
      harness.analyzeDockerRuntimeConfigChange(harness.getCurrentConfig(), changedCookieConfig),
      { cookieSourceChanged: true },
    )
    harness.configService.applyConfig(changedCookieConfig, 'cookie_saved')

    const afterCookieChange = harness.getCounts()
    assert.equal(afterCookieChange.clearFansListCalls, 1)
    assert.deepEqual(afterCookieChange.invalidationCalls, ['all'])

    await harness.cache.getFansStatus(changedCookieConfig.loginCookies.main, () => {})
    await harness.fetchYubaStatus()
    const afterRefetch = harness.getCounts()
    assert.equal(afterRefetch.giftStatusCalls, 2)
    assert.equal(afterRefetch.doubleCardCalls, 4)
    assert.equal(afterRefetch.yubaStatusCalls, 2)
  }

  // 2. Explicit medal_synced (POST /api/fans/reconcile) still invalidates fansStatusCache even if fans unchanged
  {
    const harness = createRuntimeHarness()
    const mainCookie = harness.getCurrentConfig().loginCookies.main
    await harness.cache.getFansStatus(mainCookie, () => {})
    harness.resetInvalidationLog()

    await harness.fansSyncService.syncConfigWithFans('medal_synced')
    assert.deepEqual(harness.getCounts().invalidationCalls, ['fans'])

    await harness.cache.getFansStatus(mainCookie, () => {})
    assert.equal(harness.getCounts().giftStatusCalls, 2)
    assert.equal(harness.getCounts().doubleCardCalls, 4)
  }

  // 3. Task execution via runAndInvalidateStatus invalidates status cache
  {
    const harness = createRuntimeHarness()
    const mainCookie = harness.getCurrentConfig().loginCookies.main
    await harness.cache.getFansStatus(mainCookie, () => {})
    await harness.fetchYubaStatus()
    harness.resetInvalidationLog()

    await harness.cache.runAndInvalidateStatus('fans', async () => {})
    await harness.cache.runAndInvalidateStatus('yuba', async () => {})
    assert.deepEqual(harness.getCounts().invalidationCalls, ['fans', 'yuba'])

    await harness.cache.getFansStatus(mainCookie, () => {})
    await harness.fetchYubaStatus()
    assert.equal(harness.getCounts().giftStatusCalls, 2)
    assert.equal(harness.getCounts().yubaStatusCalls, 2)
  }

  // 4. tasks_saved invalidates fansStatusCache when fetched fans list changes (room set or key attributes)
  {
    const harness = createRuntimeHarness()
    const mainCookie = harness.getCurrentConfig().loginCookies.main
    await harness.cache.getFansStatus(mainCookie, () => {})
    harness.resetInvalidationLog()

    // Clear only fansListCache to simulate 60s fansList TTL expiry while 5m fansStatusCache is still fresh
    harness.cache.clearFansList()
    harness.resetInvalidationLog()

    // Attribute change (level increased on room 101)
    harness.setUpstreamFans([
      { roomId: 101, name: '主播A', level: 13, rank: 1, intimacy: '120/200', today: 70 },
      { roomId: 102, name: '主播B', level: 10, rank: 2, intimacy: '80/150', today: 30 },
    ])
    await harness.fansSyncService.syncConfigWithFans('tasks_saved', harness.getCurrentConfig())
    assert.deepEqual(harness.getCounts().invalidationCalls, ['fans'])

    // Refetch to re-warm with updated fans
    await harness.cache.getFansStatus(mainCookie, () => {})
    assert.equal(harness.getCounts().giftStatusCalls, 2)

    // Room added -> invalidates fansStatusCache
    harness.cache.clearFansList()
    harness.resetInvalidationLog()
    harness.setUpstreamFans([
      { roomId: 101, name: '主播A', level: 13, rank: 1, intimacy: '120/200', today: 70 },
      { roomId: 102, name: '主播B', level: 10, rank: 2, intimacy: '80/150', today: 30 },
      { roomId: 103, name: '主播C', level: 1, rank: 3, intimacy: '0/50', today: 0 },
    ])
    await harness.fansSyncService.syncConfigWithFans('tasks_saved', harness.getCurrentConfig())
    assert.deepEqual(harness.getCounts().invalidationCalls, ['fans'])
  }
})
