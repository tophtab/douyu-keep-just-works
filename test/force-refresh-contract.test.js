const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

function createRouteResponse() {
  return {
    body: undefined,
    statusCode: 200,
    json(value) {
      this.body = value
      return this
    },
    status(statusCode) {
      this.statusCode = statusCode
      return this
    },
  }
}

async function runRoute(routes, method, pathname, query = {}) {
  const handler = routes.get(`${method} ${pathname}`)
  assert.equal(typeof handler, 'function', `Missing route ${method} ${pathname}`)
  const response = createRouteResponse()
  await handler({ query }, response)
  return response
}

test('force refresh query is forwarded only through cache-backed read routes', async () => {
  const { registerFansRoutes } = loadTypeScriptModule('src/docker/server-fans-routes.ts')
  const routes = new Map()
  const calls = []
  const app = {
    get: (pathname, handler) => {
      routes.set(`GET ${pathname}`, handler)
    },
    post: (pathname, handler) => {
      routes.set(`POST ${pathname}`, handler)
    },
  }
  const ctx = {
    syncWithFans: async () => ({ config: {}, fans: [] }),
    fetchFans: async (options) => {
      calls.push(['fans', options])
      return []
    },
    fetchFansStatusBase: async (options) => {
      calls.push(['fans-status-base', options])
      return { fans: [], gift: {} }
    },
    fetchFansStatusDetails: async (options) => {
      calls.push(['fans-status-details', options])
      return { fans: [], gift: {} }
    },
    fetchFansStatus: async (options) => {
      calls.push(['fans-status', options])
      return { fans: [], gift: {} }
    },
    fetchYubaStatus: async (options) => {
      calls.push(['yuba-status', options])
      return { groups: [] }
    },
  }

  registerFansRoutes(app, ctx)

  await runRoute(routes, 'GET', '/api/fans', { force: '1' })
  await runRoute(routes, 'GET', '/api/fans/status/base', { force: '1' })
  await runRoute(routes, 'GET', '/api/fans/status/details', { force: 'true' })
  await runRoute(routes, 'GET', '/api/fans/status', { force: ['0', '1'] })
  await runRoute(routes, 'GET', '/api/yuba/status')
  await runRoute(routes, 'POST', '/api/fans/reconcile', { force: '1' })

  assert.deepEqual(calls, [
    ['fans', { forceRefresh: true }],
    ['fans-status-base', { forceRefresh: true }],
    ['fans-status-details', { forceRefresh: true }],
    ['fans-status', { forceRefresh: true }],
    ['yuba-status', { forceRefresh: false }],
  ])
})

test('Docker runtime cache force refresh bypasses fresh snapshots without duplicating pending work', async () => {
  let fansListCalls = 0
  let giftCalls = 0
  let doubleCalls = 0
  const { DockerRuntimeCache } = loadTypeScriptModule('src/docker/runtime-cache.ts', {
    '../core/api': {
      getFansList: async () => {
        fansListCalls += 1
        return [{
          roomId: fansListCalls,
          name: `room-${fansListCalls}`,
          level: fansListCalls,
        }]
      },
      getGiftStatus: async () => {
        giftCalls += 1
        return {
          count: giftCalls,
          expireTime: giftCalls,
        }
      },
    },
    '../core/double-card': {
      checkDoubleCard: async () => {
        doubleCalls += 1
        return {
          active: doubleCalls % 2 === 0,
          expireTime: String(doubleCalls),
        }
      },
    },
  })

  const listCache = new DockerRuntimeCache()
  const firstList = await listCache.getFansList('main-cookie')
  const cachedList = await listCache.getFansList('main-cookie')
  const forcedList = await listCache.getFansList('main-cookie', true)
  assert.equal(firstList[0].roomId, 1)
  assert.equal(cachedList[0].roomId, 1)
  assert.equal(forcedList[0].roomId, 2)
  assert.equal(fansListCalls, 2)

  const statusCache = new DockerRuntimeCache()
  const firstStatus = await statusCache.getFansStatus('main-cookie', () => {})
  const cachedStatus = await statusCache.getFansStatus('main-cookie', () => {})
  const forcedStatus = await statusCache.getFansStatus('main-cookie', () => {}, true)
  const forcedBaseStatus = await statusCache.getFansStatusBase('main-cookie', true)
  assert.equal(firstStatus.gift.count, 1)
  assert.equal(cachedStatus.gift.count, 1)
  assert.equal(forcedStatus.gift.count, 2)
  assert.equal(firstStatus.fans[0].roomId, 3)
  assert.equal(forcedStatus.fans[0].roomId, 4)
  assert.equal(forcedBaseStatus.fans[0].roomId, 5)
  assert.equal(giftCalls, 2)
  assert.equal(fansListCalls, 5)

  const yubaCache = new DockerRuntimeCache()
  let yubaFetches = 0
  const firstYuba = await yubaCache.getYubaStatus(async () => {
    yubaFetches += 1
    return { groups: [{ name: 'cached-yuba' }] }
  })
  const cachedYuba = await yubaCache.getYubaStatus(async () => {
    yubaFetches += 1
    return { groups: [{ name: 'unexpected-yuba' }] }
  })
  const forcedYuba = await yubaCache.getYubaStatus(async () => {
    yubaFetches += 1
    return { groups: [{ name: 'fresh-yuba' }] }
  }, true)
  assert.equal(firstYuba.groups[0].name, 'cached-yuba')
  assert.equal(cachedYuba.groups[0].name, 'cached-yuba')
  assert.equal(forcedYuba.groups[0].name, 'fresh-yuba')
  assert.equal(yubaFetches, 2)

  let pendingFetches = 0
  const pendingCache = new DockerRuntimeCache()
  const pending = pendingCache.getYubaStatus(async () => {
    pendingFetches += 1
    await new Promise(resolve => setTimeout(resolve, 20))
    return { groups: [{ name: 'pending-yuba' }] }
  })
  const duplicate = pendingCache.getYubaStatus(async () => {
    pendingFetches += 1
    return { groups: [{ name: 'duplicate-yuba' }] }
  }, true)

  const [pendingResult, duplicateResult] = await Promise.all([pending, duplicate])
  assert.equal(pendingResult.groups[0].name, 'pending-yuba')
  assert.equal(duplicateResult.groups[0].name, 'pending-yuba')
  assert.equal(pendingFetches, 1)
})

test('DockerRuntimeCache.buildFansStatusSnapshot runs gift and double-card fetches concurrently', async () => {
  let giftSettledAt = 0
  let firstDoubleCardStartedAt = 0
  const fans = [
    { roomId: 101, name: 'room-101', level: 10 },
    { roomId: 102, name: 'room-102', level: 11 },
    { roomId: 103, name: 'room-103', level: 12 },
    { roomId: 104, name: 'room-104', level: 13 },
  ]
  const { DockerRuntimeCache } = loadTypeScriptModule('src/docker/runtime-cache.ts', {
    '../core/api': {
      getFansList: async () => fans,
      getGiftStatus: async () => {
        await new Promise(resolve => setTimeout(resolve, 60))
        giftSettledAt = Date.now()
        return { count: 7, expireTime: 123456 }
      },
    },
    '../core/double-card': {
      checkDoubleCard: async (roomId) => {
        if (!firstDoubleCardStartedAt) {
          firstDoubleCardStartedAt = Date.now()
        }
        await new Promise(resolve => setTimeout(resolve, 60))
        return { active: roomId % 2 === 1, expireTime: `exp-${roomId}` }
      },
    },
  })

  const cache = new DockerRuntimeCache()
  const startedAt = Date.now()
  const snapshot = await cache.getFansStatus('main-cookie', () => {})
  const elapsedMs = Date.now() - startedAt

  assert.ok(firstDoubleCardStartedAt > 0, 'checkDoubleCard should have started')
  assert.ok(giftSettledAt > 0, 'getGiftStatus should have settled')
  assert.ok(
    firstDoubleCardStartedAt < giftSettledAt,
    `expected checkDoubleCard (${firstDoubleCardStartedAt}) to start before getGiftStatus settled (${giftSettledAt})`,
  )
  assert.ok(elapsedMs < 110, `expected concurrent fetch under 110ms, got ${elapsedMs}ms`)
  assert.equal(snapshot.complete, true)
  assert.equal(snapshot.statusPhase, 'details')
  assert.deepEqual(snapshot.gift, { count: 7, expireTime: 123456 })
  assert.deepEqual(snapshot.fans.map(fan => fan.roomId), [101, 102, 103, 104])
  assert.deepEqual(snapshot.fans.map(fan => fan.doubleActive), [true, false, true, false])
})

test('DockerRuntimeCache.buildFansStatusSnapshot preserves non-credential gift errors, credential rethrows, and partial double-card fallbacks', async () => {
  // 1. Non-credential getGiftStatus error + partial double-card failure
  const nonCredLogs = []
  const threeFans = [
    { roomId: 201, name: 'room-201', level: 5 },
    { roomId: 202, name: 'room-202', level: 6 },
    { roomId: 203, name: 'room-203', level: 7 },
  ]
  const { DockerRuntimeCache: NonCredCache } = loadTypeScriptModule('src/docker/runtime-cache.ts', {
    '../core/api': {
      getFansList: async () => threeFans,
      getGiftStatus: async () => {
        throw new Error('背包接口暂时超时')
      },
    },
    '../core/double-card': {
      checkDoubleCard: async (roomId) => {
        if (roomId === 202) {
          throw new Error('房间双倍查询超时')
        }
        return { active: true, expireTime: `ok-${roomId}` }
      },
    },
  })

  const nonCredCache = new NonCredCache()
  const nonCredSnapshot = await nonCredCache.getFansStatus('main-cookie', message => nonCredLogs.push(message))
  assert.deepEqual(nonCredSnapshot.gift, { error: '背包接口暂时超时' })
  assert.equal(nonCredSnapshot.complete, true)
  assert.equal(nonCredSnapshot.statusPhase, 'details')
  assert.deepEqual(nonCredSnapshot.fans.map(fan => ({ roomId: fan.roomId, doubleActive: fan.doubleActive })), [
    { roomId: 201, doubleActive: true },
    { roomId: 202, doubleActive: false },
    { roomId: 203, doubleActive: true },
  ])
  assert.ok(nonCredLogs.some(line => line.includes('背包接口暂时超时')))
  assert.ok(nonCredLogs.some(line => line.includes('房间202双倍状态失败')))

  // 2. Cookie credential getGiftStatus error rethrows immediately, skips queued double-card waves, and does not cache
  let doubleCardCalls = 0
  let giftCalls = 0
  const eightFans = Array.from({ length: 8 }, (_, index) => ({
    roomId: 300 + index,
    name: `room-${300 + index}`,
    level: index + 1,
  }))
  const { DockerRuntimeCache: CredCache } = loadTypeScriptModule('src/docker/runtime-cache.ts', {
    '../core/api': {
      getFansList: async () => eightFans,
      getGiftStatus: async () => {
        giftCalls += 1
        if (giftCalls === 1) {
          await new Promise(resolve => setTimeout(resolve, 10))
          throw new Error('请检查主站 Cookie')
        }
        return { count: 1 }
      },
    },
    '../core/double-card': {
      checkDoubleCard: async () => {
        doubleCardCalls += 1
        await new Promise(resolve => setTimeout(resolve, 35))
        return { active: false }
      },
    },
  })

  const credCache = new CredCache()
  await assert.rejects(
    async () => await credCache.getFansStatus('expired-cookie', () => {}),
    /请检查主站 Cookie/,
  )
  // Wait for in-flight wave to settle and confirm queued second wave was skipped
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.ok(doubleCardCalls <= 4, `expected queued waves to be skipped after credential failure, got ${doubleCardCalls} calls`)

  // Confirm failed snapshot was not cached and subsequent call succeeds
  const recoveredSnapshot = await credCache.getFansStatus('fresh-cookie', () => {})
  assert.equal(giftCalls, 2)
  assert.deepEqual(recoveredSnapshot.gift, { count: 1 })
  assert.equal(recoveredSnapshot.fans.length, 8)
})

test('forced two-step fan status refresh calls getFansList once and still refreshes gift and double-card details', async () => {
  let fansListCalls = 0
  let giftCalls = 0
  let doubleCardCalls = 0
  const { DockerRuntimeCache } = loadTypeScriptModule('src/docker/runtime-cache.ts', {
    '../core/api': {
      getFansList: async () => {
        fansListCalls += 1
        return [{
          roomId: 1000 + fansListCalls,
          name: `room-${fansListCalls}`,
          level: 10 + fansListCalls,
        }]
      },
      getGiftStatus: async () => {
        giftCalls += 1
        return { count: giftCalls * 5, expireTime: 1000 + giftCalls }
      },
    },
    '../core/double-card': {
      checkDoubleCard: async () => {
        doubleCardCalls += 1
        return { active: true, expireTime: `exp-${doubleCardCalls}` }
      },
    },
  })

  const cache = new DockerRuntimeCache()
  // Seed initial cached snapshot
  const initial = await cache.getFansStatus('main-cookie', () => {})
  assert.equal(initial.fans[0].roomId, 1001)
  assert.equal(fansListCalls, 1)
  assert.equal(giftCalls, 1)
  assert.equal(doubleCardCalls, 1)

  // Forced WebUI two-step refresh: base?force=1 followed by details (forceRefresh=false)
  const base = await cache.getFansStatusBase('main-cookie', true)
  const details = await cache.getFansStatus('main-cookie', () => {}, false)

  assert.equal(base.complete, false)
  assert.equal(base.fans[0].roomId, 1002)
  assert.equal(details.complete, true)
  assert.equal(details.fans[0].roomId, 1002)
  assert.equal(details.fans[0].doubleActive, true)
  assert.equal(details.gift.count, 10)
  // getFansList called only once for the forced two-step refresh (2 total including initial seed)
  assert.equal(fansListCalls, 2)
  assert.equal(giftCalls, 2)
  assert.equal(doubleCardCalls, 2)
})

test('WebUI loadFansStatus forced refresh sends force=1 only on base and omits force on details follow-up', async () => {
  const requestedUrls = []
  const createRef = value => ({ value })
  const resourceFans = loadTypeScriptModule('src/docker/webui/resource-fans.ts', {
    'vue': { ref: createRef },
    './resource-config': {
      getRawConfig: () => ({ loginCookies: { main: 'cookie-val' } }),
      hasCookieSourceConfigured: () => true,
      setRawConfig: () => {},
    },
    './request': {
      requestJson: async (url) => {
        requestedUrls.push(url)
        if (url.startsWith('/api/fans/status/base')) {
          return {
            complete: false,
            statusPhase: 'base',
            fans: [{ roomId: 1001, name: '主播A', level: 12 }],
          }
        }
        return {
          complete: true,
          statusPhase: 'details',
          fans: [{ roomId: 1001, name: '主播A', level: 12, doubleActive: true }],
          gift: { count: 3, rows: [] },
        }
      },
    },
    './task-shared': {
      getErrorMessage: error => String(error),
      isHttpUnauthorized: () => false,
    },
    './toast': { showToast: () => {} },
  })

  const ok = await resourceFans.loadFansStatus(false, true)
  assert.equal(ok, true)
  assert.deepEqual(requestedUrls, [
    '/api/fans/status/base?force=1',
    '/api/fans/status/details',
  ])
  assert.equal(resourceFans.fansStatusDetailsLoaded.value, true)
  assert.equal(resourceFans.fansStatus.value[0].doubleActive, true)
})

test('WebUI loadFansStatus complete fast path skips details, resets loading, and respects showSuccessToast', async () => {
  const requestedUrls = []
  const toasts = []
  let nextBaseResponse = {
    complete: true,
    statusPhase: 'complete',
    fans: [{ roomId: 2001, name: '主播B', level: 15, doubleActive: true }],
    gift: { count: 4, rows: [] },
  }
  const createRef = value => ({ value })
  const resourceFans = loadTypeScriptModule('src/docker/webui/resource-fans.ts', {
    'vue': { ref: createRef },
    './resource-config': {
      getRawConfig: () => ({ loginCookies: { main: 'cookie-val' } }),
      hasCookieSourceConfigured: () => true,
      setRawConfig: () => {},
    },
    './request': {
      requestJson: async (url) => {
        requestedUrls.push(url)
        return nextBaseResponse
      },
    },
    './task-shared': {
      getErrorMessage: error => String(error),
      isHttpUnauthorized: () => false,
    },
    './toast': {
      showToast: (message, ok) => {
        toasts.push({ message, ok })
      },
    },
  })

  const okWithFans = await resourceFans.loadFansStatus(true, false)
  assert.equal(okWithFans, true)
  assert.deepEqual(requestedUrls, ['/api/fans/status/base'])
  assert.equal(resourceFans.fansStatusLoading.value, false)
  assert.equal(resourceFans.fansStatusDetailsLoading.value, false)
  assert.equal(resourceFans.fansStatusLoaded.value, true)
  assert.equal(resourceFans.fansStatusDetailsLoaded.value, true)
  assert.deepEqual(toasts, [{ message: '粉丝牌状态已刷新', ok: true }])

  nextBaseResponse = {
    complete: true,
    statusPhase: 'complete',
    fans: [],
    gift: { count: 0, rows: [] },
  }
  const okEmpty = await resourceFans.loadFansStatus(false, false)
  assert.equal(okEmpty, true)
  assert.deepEqual(requestedUrls, ['/api/fans/status/base', '/api/fans/status/base'])
  assert.equal(resourceFans.fansStatus.value.length, 0)
  assert.equal(resourceFans.fansStatusLoading.value, false)
  assert.equal(resourceFans.fansStatusDetailsLoading.value, false)
  assert.equal(toasts.length, 1)
})

test('WebUI loadFansStatus ignores stale details response when superseded by a newer request', async () => {
  const toasts = []
  let resolveStaleDetails
  const staleDetailsPromise = new Promise((resolve) => {
    resolveStaleDetails = resolve
  })
  let baseCallCount = 0
  const createRef = value => ({ value })
  const resourceFans = loadTypeScriptModule('src/docker/webui/resource-fans.ts', {
    'vue': { ref: createRef },
    './resource-config': {
      getRawConfig: () => ({ loginCookies: { main: 'cookie-val' } }),
      hasCookieSourceConfigured: () => true,
      setRawConfig: () => {},
    },
    './request': {
      requestJson: async (url) => {
        if (url.startsWith('/api/fans/status/base')) {
          baseCallCount += 1
          if (baseCallCount === 1) {
            return {
              complete: false,
              statusPhase: 'base',
              fans: [{ roomId: 3001, name: '旧主播', level: 5 }],
            }
          }
          return {
            complete: true,
            statusPhase: 'complete',
            fans: [{ roomId: 3002, name: '新主播', level: 20, doubleActive: true }],
            gift: { count: 9, rows: [] },
          }
        }
        return await staleDetailsPromise
      },
    },
    './task-shared': {
      getErrorMessage: error => String(error),
      isHttpUnauthorized: () => false,
    },
    './toast': {
      showToast: (message, ok) => {
        toasts.push({ message, ok })
      },
    },
  })

  const firstPromise = resourceFans.loadFansStatus(true, false)
  await new Promise(resolve => setImmediate(resolve))
  resourceFans.clearFansCookieBackedData()
  const secondResult = await resourceFans.loadFansStatus(true, false)
  assert.equal(secondResult, true)
  assert.equal(resourceFans.fansStatus.value[0].roomId, 3002)

  resolveStaleDetails({
    complete: true,
    statusPhase: 'details',
    fans: [{ roomId: 3001, name: '旧主播', level: 5, doubleActive: false }],
    gift: { count: 1, rows: [] },
  })
  const firstResult = await firstPromise
  assert.equal(firstResult, undefined)
  assert.equal(resourceFans.fansStatus.value[0].roomId, 3002)
  assert.equal(toasts.length, 1)
})
