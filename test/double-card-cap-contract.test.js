const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

let fansResult = []
let fansError = null
let historyResult = []
let historyError = null
let probeResult = []
let discoveryCalls = 0
let historyCalls = 0
let fansCalls = 0
let probeCalls = 0
let selectCalls = []
let fansGate = null
let followedGate = null
let historyGate = null
let onRequestStart = null
let candidateGroups = { history: [], followed: [71415] }
let probedRoomId = null

const CAP = loadTypeScriptModule('src/core/double-card-cap.ts', {
  './api': {
    getFansList: async () => {
      fansCalls += 1
      onRequestStart?.()
      if (fansGate) {
        await fansGate
      }
      if (fansError) {
        throw fansError
      }
      return fansResult
    },
  },
  './room-discovery': {
    getFollowedRooms: async () => {
      discoveryCalls += 1
      onRequestStart?.()
      if (followedGate) {
        await followedGate
      }
      return [{ roomId: 71415, name: 'anchor', showStatus: 1 }]
    },
    getWatchHistory: async () => {
      historyCalls += 1
      onRequestStart?.()
      if (historyGate) {
        await historyGate
      }
      if (historyError) {
        throw historyError
      }
      return historyResult
    },
    selectProbeCandidates: (options) => {
      selectCalls.push(options)
      if (options.followed.length === 0) {
        return { history: candidateGroups.history, followed: [] }
      }
      return candidateGroups
    },
  },
  './fans-cap': {
    fetchFanCapsViaWs: async (options) => {
      probedRoomId = options.roomId
      probeCalls += 1
      return probeResult
    },
  },
})

function reset(options) {
  fansResult = options.fans
  fansError = null
  historyResult = []
  historyError = null
  probeResult = options.probes
  discoveryCalls = 0
  historyCalls = 0
  fansCalls = 0
  probeCalls = 0
  selectCalls = []
  fansGate = null
  followedGate = null
  historyGate = null
  onRequestStart = null
  candidateGroups = { history: [], followed: [71415] }
  probedRoomId = null
}

test('scanFanCapSnapshot probes again on every run instead of reusing the day cache', async () => {
  reset({ fans: [{ roomId: 71415, today: 30 }], probes: [{ roomId: 71415, cap: 12000, today: 25 }] })
  const logs = []

  const first = await CAP.scanFanCapSnapshot({ cookie: 'a', log: message => logs.push(message), requiredRoomIds: ['71415'] })
  assert.deepEqual(first, { caps: { 71415: 12000 }, today: { 71415: 30 } })
  assert.equal(discoveryCalls, 1)
  assert.equal(probeCalls, 1)
  assert.ok(logs.includes('上限探测房间: 71415'))
  assert.ok(logs.includes('上限探测: 读取到 1 个粉丝牌上限'))

  fansResult = [{ roomId: 71415, today: 40 }]
  probeResult = [{ roomId: 71415, cap: 15000, today: 25 }]
  const second = await CAP.scanFanCapSnapshot({ cookie: 'a', log: message => logs.push(message), requiredRoomIds: ['71415'] })
  assert.deepEqual(second, { caps: { 71415: 15000 }, today: { 71415: 40 } })
  assert.equal(discoveryCalls, 2)
  assert.equal(probeCalls, 2)
})

test('scanFanCapSnapshot uses the first history candidate without fetching followed rooms', async () => {
  reset({ fans: [], probes: [{ roomId: 700, cap: 12000, today: 25 }] })
  historyResult = [{ roomId: 700, elapsedSeconds: 50000 }]
  candidateGroups = { history: [700], followed: [71415] }

  const snapshot = await CAP.scanFanCapSnapshot({ cookie: 'a', log: () => {}, requiredRoomIds: ['71415'] })

  assert.deepEqual(snapshot, { caps: { 700: 12000 }, today: { 700: 25 } })
  assert.equal(probedRoomId, 700)
  assert.equal(historyCalls, 1)
  assert.equal(discoveryCalls, 0)
})

test('scanFanCapSnapshot falls back to followed rooms when there is no history candidate and preserves history exclusion', async () => {
  reset({ fans: [{ roomId: 71415, today: 30 }], probes: [{ roomId: 71415, cap: 12000, today: 25 }] })
  historyResult = [{ roomId: 99999, elapsedSeconds: 600 }]
  candidateGroups = { history: [], followed: [71415] }

  const snapshot = await CAP.scanFanCapSnapshot({ cookie: 'a', log: () => {}, requiredRoomIds: ['71415'] })

  assert.deepEqual(snapshot, { caps: { 71415: 12000 }, today: { 71415: 30 } })
  assert.equal(probedRoomId, 71415)
  assert.equal(historyCalls, 1)
  assert.equal(discoveryCalls, 1)
  assert.equal(selectCalls.length, 2)
  assert.deepEqual(selectCalls[1].history, historyResult)
  assert.equal(selectCalls[1].followed.length, 1)
})

test('scanFanCapSnapshot falls back to followed rooms when watch history fails', async () => {
  reset({ fans: [{ roomId: 71415, today: 30 }], probes: [{ roomId: 71415, cap: 12000, today: 25 }] })
  historyError = new Error('history unavailable')
  candidateGroups = { history: [], followed: [71415] }
  const logs = []

  const snapshot = await CAP.scanFanCapSnapshot({ cookie: 'a', log: message => logs.push(message), requiredRoomIds: ['71415'] })

  assert.deepEqual(snapshot, { caps: { 71415: 12000 }, today: { 71415: 30 } })
  assert.equal(probedRoomId, 71415)
  assert.equal(historyCalls, 1)
  assert.equal(discoveryCalls, 1)
  assert.ok(logs.some(message => message.includes('获取观看历史失败')))
})

test('refreshFanCapToday refreshes today without probing the cap again', async () => {
  reset({ fans: [{ roomId: 71415, today: 30 }], probes: [{ roomId: 71415, cap: 12000, today: 25 }] })
  const snapshot = await CAP.scanFanCapSnapshot({ cookie: 'a', log: () => {}, requiredRoomIds: ['71415'] })
  assert.equal(probeCalls, 1)

  fansResult = [{ roomId: 71415, today: 55 }]
  const refreshed = await CAP.refreshFanCapToday({ cookie: 'a', log: () => {}, snapshot, requiredRoomIds: ['71415'] })
  assert.deepEqual(refreshed, { caps: { 71415: 12000 }, today: { 71415: 55 } })
  assert.equal(probeCalls, 1)
  assert.equal(discoveryCalls, 1)
})

test('refreshFanCapToday returns null when today cannot be read', async () => {
  reset({ fans: [{ roomId: 71415, today: 30 }], probes: [{ roomId: 71415, cap: 12000, today: 25 }] })
  const logs = []
  const snapshot = await CAP.scanFanCapSnapshot({ cookie: 'a', log: message => logs.push(message), requiredRoomIds: ['71415'] })

  fansError = new Error('fans badge list down')
  const refreshed = await CAP.refreshFanCapToday({ cookie: 'a', log: message => logs.push(message), snapshot, requiredRoomIds: ['71415'] })
  assert.equal(refreshed, null)
  assert.ok(logs.some(message => message.includes('刷新今日已获亲密度失败')))
})

test('scanFanCapSnapshot uses WS today when the fans list is unavailable', async () => {
  reset({ fans: [], probes: [{ roomId: 71415, cap: 12000, today: 25 }] })
  fansError = new Error('fans badge list down')
  const snapshot = await CAP.scanFanCapSnapshot({ cookie: 'a', log: () => {}, requiredRoomIds: ['71415'] })
  assert.deepEqual(snapshot, { caps: { 71415: 12000 }, today: { 71415: 25 } })
})

test('scanFanCapSnapshot starts fans and history requests together and defers followed rooms until fallback', async () => {
  reset({ fans: [{ roomId: 71415, today: 30 }], probes: [{ roomId: 71415, cap: 12000, today: 25 }] })
  let releaseFans
  let releaseHistory
  let releaseFollowed
  let notifyInitialStarted
  let notifyFollowedStarted
  const initialStarted = new Promise((resolve) => {
    notifyInitialStarted = resolve
  })
  const followedStarted = new Promise((resolve) => {
    notifyFollowedStarted = resolve
  })
  fansGate = new Promise((resolve) => {
    releaseFans = resolve
  })
  historyGate = new Promise((resolve) => {
    releaseHistory = resolve
  })
  followedGate = new Promise((resolve) => {
    releaseFollowed = resolve
  })
  onRequestStart = () => {
    if (fansCalls === 1 && historyCalls === 1) {
      notifyInitialStarted()
    }
    if (discoveryCalls === 1) {
      notifyFollowedStarted()
    }
  }

  const pending = CAP.scanFanCapSnapshot({ cookie: 'a', log: () => {}, requiredRoomIds: ['71415'] })
  await initialStarted
  assert.equal(fansCalls, 1)
  assert.equal(historyCalls, 1)
  assert.equal(discoveryCalls, 0)
  assert.equal(probeCalls, 0)

  releaseHistory()
  await followedStarted
  assert.equal(discoveryCalls, 1)
  assert.equal(probeCalls, 0)

  releaseFans()
  releaseFollowed()
  const snapshot = await pending
  assert.deepEqual(snapshot, { caps: { 71415: 12000 }, today: { 71415: 30 } })
  assert.equal(probeCalls, 1)
})

test('scanFanCapSnapshot uses custom loadFansList loader when provided', async () => {
  reset({ fans: [{ roomId: 71415, today: 999 }], probes: [{ roomId: 71415, cap: 12000, today: 25 }] })
  let customLoaderCalls = 0

  const snapshot = await CAP.scanFanCapSnapshot({
    cookie: 'a',
    log: () => {},
    requiredRoomIds: ['71415'],
    loadFansList: async () => {
      customLoaderCalls += 1
      return [{ roomId: 71415, today: 42 }]
    },
  })

  assert.deepEqual(snapshot, { caps: { 71415: 12000 }, today: { 71415: 42 } })
  assert.equal(customLoaderCalls, 1)
  assert.equal(fansCalls, 0)
})

test('scanFanCapSnapshot rejects a missing today value for a known-cap room', async () => {
  reset({ fans: [], probes: [{ roomId: 71415, cap: 12000 }] })
  const logs = []

  const snapshot = await CAP.scanFanCapSnapshot({ cookie: 'a', log: message => logs.push(message), requiredRoomIds: ['71415'] })

  assert.equal(snapshot, null)
  assert.ok(logs.includes('房间71415今日已获亲密度缺失，本次按原有逻辑分配'))
})

test('refreshFanCapToday rejects one missing today value among known-cap rooms', async () => {
  reset({
    fans: [{ roomId: 71415, today: 30 }, { roomId: 84452, today: 40 }],
    probes: [{ roomId: 71415, cap: 12000, today: 25 }, { roomId: 84452, cap: 13000, today: 35 }],
  })
  const snapshot = await CAP.scanFanCapSnapshot({ cookie: 'a', log: () => {}, requiredRoomIds: ['71415', '84452'] })
  fansResult = [{ roomId: 71415, today: 55 }]
  const logs = []

  const refreshed = await CAP.refreshFanCapToday({
    cookie: 'a',
    log: message => logs.push(message),
    snapshot,
    requiredRoomIds: ['71415', '84452'],
  })

  assert.equal(refreshed, null)
  assert.ok(logs.includes('房间84452今日已获亲密度缺失，本次按原有逻辑分配'))
})

test('unknown-cap required rooms do not need a today value', async () => {
  reset({ fans: [{ roomId: 71415, today: 30 }], probes: [{ roomId: 71415, cap: 12000, today: 25 }] })

  const snapshot = await CAP.scanFanCapSnapshot({ cookie: 'a', log: () => {}, requiredRoomIds: ['71415', '999'] })

  assert.deepEqual(snapshot, { caps: { 71415: 12000 }, today: { 71415: 30 } })
})
