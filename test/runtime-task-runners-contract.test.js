const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

let fansListHandler
let giftNumberHandler
let backpackStatusHandler
let sendGiftHandler
let checkDoubleCardHandler
let watchHistoryHandler
let followedRoomsHandler
let fetchFanCapsHandler
let fetchMultipliersHandler
let recordedRuns = []

const apiMock = {
  GLOW_STICK_GIFT_ID: 268,
  getFansList: (...args) => fansListHandler(...args),
  getGiftNumber: (...args) => giftNumberHandler(...args),
  getBackpackStatus: (...args) => backpackStatusHandler(...args),
  getDid: async () => 'did-1',
  parseDyAndSidFromCookie: () => ({ dy: 'dy', sid: 'sid', did: '' }),
  sendGift: (...args) => sendGiftHandler(...args),
  sleep: async () => {},
}

const RUNNERS = loadTypeScriptModule('src/docker/runtime-task-runners.ts', {
  '../core/api': apiMock,
  './api': apiMock,
  './double-card': {
    checkDoubleCard: (...args) => checkDoubleCardHandler(...args),
  },
  './room-discovery': {
    getWatchHistory: (...args) => watchHistoryHandler(...args),
    getFollowedRooms: (...args) => followedRoomsHandler(...args),
    selectProbeCandidates: ({ history, followed }) => ({
      history: history.map(item => item.roomId),
      followed: followed.map(item => item.roomId),
    }),
  },
  './fans-cap': {
    fetchFanCapsViaWs: (...args) => fetchFanCapsHandler(...args),
  },
  './fans-buff': {
    fetchRoomGainMultipliers: (...args) => fetchMultipliersHandler(...args),
  },
  './runtime-notify': {
    recordTaskRun: (entry) => {
      recordedRuns.push(entry)
      return entry
    },
    sendTaskRunCard: async () => {},
  },
})

function createDeps(overrides = {}) {
  let currentCookie = overrides.cookie ?? 'cookie-1'
  return {
    setCookie(nextCookie) {
      currentCookie = nextCookie
    },
    deps: {
      taskLoggers: {
        collectGift: () => {},
        keepalive: () => {},
        doubleCard: () => {},
        expiringGift: () => {},
        yubaCheckIn: () => {},
      },
      resolveCookieForUrl: () => currentCookie,
      refreshCookieSourceAfterFailure: overrides.refreshCookieSourceAfterFailure ?? (async () => false),
      runAndInvalidateStatusCache: async (_scope, runTask) => {
        await runTask()
      },
      runTaskWithLock: async (_type, runTask) => {
        await runTask()
        return true
      },
    },
  }
}

function reset() {
  recordedRuns = []
  fansListHandler = async () => [
    { roomId: 1001, name: '主播A', level: 10, intimacy: '100/500', today: 10 },
  ]
  giftNumberHandler = async () => 2
  backpackStatusHandler = async () => ({
    totalRows: 1,
    glowStickCount: 2,
    rows: [{ giftId: 268, name: '荧光棒', count: 2, intimacy: 1 }],
  })
  sendGiftHandler = async () => {}
  checkDoubleCardHandler = async () => ({ active: true })
  watchHistoryHandler = async () => [{ roomId: 700, elapsedSeconds: 50000 }]
  followedRoomsHandler = async () => []
  fetchFanCapsHandler = async () => [{ roomId: 1001, cap: 1000, today: 10 }]
  fetchMultipliersHandler = async () => ({ 1001: 2 })
}

test('zero-send gift runs make zero getFansList calls', async () => {
  reset()
  let fansCalls = 0
  fansListHandler = async () => {
    fansCalls += 1
    return []
  }

  // 1. keepalive with 0 glow sticks
  giftNumberHandler = async () => 0
  const { deps } = createDeps()
  await RUNNERS.runRuntimeTask('keepalive', {
    enabled: true,
    cron: '0 0 9 * * *',
    allocationMode: 'weighted',
    roomAllocations: { 1001: { weight: 1 } },
  }, deps)

  // 2. expiringGift with no expiring gifts
  backpackStatusHandler = async () => ({
    totalRows: 1,
    glowStickCount: 2,
    rows: [{ giftId: 268, name: '荧光棒', count: 2, intimacy: 1 }],
  })
  await RUNNERS.runRuntimeTask('expiringGift', {
    enabled: true,
    cron: '0 0 9 * * *',
    thresholdHours: 24,
    allocationMode: 'weighted',
    roomAllocations: { 1001: { weight: 1 } },
  }, deps)

  // 3. doubleCard with no active rooms
  checkDoubleCardHandler = async () => ({ active: false })
  await RUNNERS.runRuntimeTask('doubleCard', {
    enabled: true,
    cron: '0 0 9 * * *',
    giftScope: 'glowStick',
    participatingRoomIds: [1001],
    allocationMode: 'weighted',
    roomAllocations: { 1001: { weight: 1 } },
  }, deps)

  assert.equal(fansCalls, 0)
  assert.equal(recordedRuns.length, 3)
  for (const run of recordedRuns) {
    assert.deepEqual(run.intimacy, [])
  }
})

test('active doubleCard run shares one pre-send getFansList call between cap scan and beforeIntimacy', async () => {
  reset()
  let fansCalls = 0
  fansListHandler = async () => {
    fansCalls += 1
    if (fansCalls === 1) {
      return [{ roomId: 1001, name: '主播A', level: 10, intimacy: '100/500', today: 10 }]
    }
    return [{ roomId: 1001, name: '主播A', level: 10, intimacy: '104/500', today: 14 }]
  }
  const { deps } = createDeps()

  await RUNNERS.runRuntimeTask('doubleCard', {
    enabled: true,
    cron: '0 0 9 * * *',
    giftScope: 'glowStick',
    participatingRoomIds: [1001],
    allocationMode: 'weighted',
    roomAllocations: { 1001: { weight: 1 } },
  }, deps)

  assert.equal(fansCalls, 2)
  assert.equal(recordedRuns.length, 1)
  assert.equal(recordedRuns[0].ok, true)
  assert.deepEqual(recordedRuns[0].intimacy, [{
    roomId: '1001',
    name: '主播A',
    level: 10,
    current: 104,
    threshold: 500,
    delta: 4,
    levelUp: false,
  }])
})

test('failed initial getFansList skips post-task afterIntimacy snapshot', async () => {
  reset()
  let fansCalls = 0
  fansListHandler = async () => {
    fansCalls += 1
    throw new Error('fans badge list down')
  }
  const { deps } = createDeps()

  await RUNNERS.runRuntimeTask('doubleCard', {
    enabled: true,
    cron: '0 0 9 * * *',
    giftScope: 'glowStick',
    participatingRoomIds: [1001],
    allocationMode: 'weighted',
    roomAllocations: { 1001: { weight: 1 } },
  }, deps)

  assert.equal(fansCalls, 1)
  assert.equal(recordedRuns.length, 1)
  assert.equal(recordedRuns[0].ok, true)
  assert.deepEqual(recordedRuns[0].intimacy, [])
})

test('keepalive skips afterIntimacy when all sendGift calls fail', async () => {
  reset()
  let fansCalls = 0
  fansListHandler = async () => {
    fansCalls += 1
    return [{ roomId: 1001, name: '主播A', level: 10, intimacy: '100/500', today: 10 }]
  }
  sendGiftHandler = async () => {
    throw new Error('send failed')
  }
  const { deps } = createDeps()

  await RUNNERS.runRuntimeTask('keepalive', {
    enabled: true,
    cron: '0 0 9 * * *',
    allocationMode: 'weighted',
    roomAllocations: { 1001: { weight: 1 } },
  }, deps)

  assert.equal(fansCalls, 1)
  assert.equal(recordedRuns.length, 1)
  assert.deepEqual(recordedRuns[0].intimacy, [])
})

test('partial send before an error still captures afterIntimacy in catch branch', async () => {
  reset()
  let fansCalls = 0
  let sendCalls = 0
  fansListHandler = async () => {
    fansCalls += 1
    if (fansCalls === 1) {
      return [{ roomId: 1001, name: '主播A', level: 10, intimacy: '100/500', today: 10 }]
    }
    return [{ roomId: 1001, name: '主播A', level: 10, intimacy: '102/500', today: 12 }]
  }
  backpackStatusHandler = async () => ({
    totalRows: 2,
    glowStickCount: 0,
    rows: [
      { giftId: 268, name: '礼物一', count: 1, intimacy: 1, expireTime: Date.now() + 3600_000 },
      { giftId: 999, name: '礼物二', count: 1, intimacy: 1, expireTime: Date.now() + 7200_000 },
    ],
  })
  sendGiftHandler = async () => {
    sendCalls += 1
    if (sendCalls === 2) {
      throw new Error('second group failed')
    }
  }
  const { deps } = createDeps()
  deps.runAndInvalidateStatusCache = async (_scope, runTask) => {
    await runTask()
    throw new Error('post-send cache invalidation failed')
  }

  await assert.rejects(
    RUNNERS.runRuntimeTask('keepalive', {
      enabled: true,
      cron: '0 0 9 * * *',
      allocationMode: 'weighted',
      roomAllocations: { 1001: { weight: 1 } },
    }, deps),
    { message: 'post-send cache invalidation failed' },
  )

  assert.equal(fansCalls, 2)
  assert.equal(recordedRuns.length, 1)
  assert.equal(recordedRuns[0].ok, false)
  assert.equal(recordedRuns[0].intimacy.length, 1)
  assert.equal(recordedRuns[0].intimacy[0].delta, 2)
})

test('cookie recovery retry captures fresh beforeIntimacy for the refreshed cookie', async () => {
  reset()
  const fansCookies = []
  let attempt = 0
  fansListHandler = async (cookie) => {
    fansCookies.push(cookie)
    if (cookie === 'stale-cookie') {
      throw new Error('cookie expired')
    }
    if (fansCookies.filter(item => item === 'fresh-cookie').length === 1) {
      return [{ roomId: 1001, name: '主播A', level: 10, intimacy: '100/500', today: 10 }]
    }
    return [{ roomId: 1001, name: '主播A', level: 10, intimacy: '104/500', today: 14 }]
  }
  fetchMultipliersHandler = async () => {
    attempt += 1
    if (attempt === 1) {
      throw new Error('auth expired')
    }
    return { 1001: 2 }
  }

  const state = createDeps({
    cookie: 'stale-cookie',
    refreshCookieSourceAfterFailure: async () => {
      state.setCookie('fresh-cookie')
      return true
    },
  })

  await RUNNERS.runRuntimeTask('doubleCard', {
    enabled: true,
    cron: '0 0 9 * * *',
    giftScope: 'glowStick',
    participatingRoomIds: [1001],
    allocationMode: 'weighted',
    roomAllocations: { 1001: { weight: 1 } },
  }, state.deps)

  assert.deepEqual(fansCookies, ['stale-cookie', 'fresh-cookie', 'fresh-cookie'])
  assert.equal(recordedRuns.length, 1)
  assert.equal(recordedRuns[0].ok, true)
  assert.equal(recordedRuns[0].intimacy[0].delta, 4)
})
