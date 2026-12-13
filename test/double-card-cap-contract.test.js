const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

let fansResult = []
let fansError = null
let probeResult = []
let discoveryCalls = 0
let probeCalls = 0

const CAP = loadTypeScriptModule('src/core/double-card-cap.ts', {
  './api': {
    getFansList: async () => {
      if (fansError) {
        throw fansError
      }
      return fansResult
    },
  },
  './room-discovery': {
    getFollowedRooms: async () => {
      discoveryCalls += 1
      return [{ roomId: 71415, name: 'anchor', showStatus: 1 }]
    },
    getWatchHistory: async () => [],
    isRoomLive: async () => true,
    selectProbeCandidates: () => [71415],
  },
  './fans-cap': {
    fetchFanCapsViaWs: async () => {
      probeCalls += 1
      return probeResult
    },
  },
})

function reset(options) {
  fansResult = options.fans
  fansError = null
  probeResult = options.probes
  discoveryCalls = 0
  probeCalls = 0
}

test('scanFanCapSnapshot probes again on every run instead of reusing the day cache', async () => {
  reset({ fans: [{ roomId: 71415, today: 30 }], probes: [{ roomId: 71415, cap: 12000, today: 25 }] })
  const logs = []

  const first = await CAP.scanFanCapSnapshot({ cookie: 'a', log: message => logs.push(message) })
  assert.deepEqual(first, { caps: { 71415: 12000 }, today: { 71415: 30 } })
  assert.equal(discoveryCalls, 1)
  assert.equal(probeCalls, 1)
  assert.ok(logs.includes('上限探测房间: 71415'))
  assert.ok(logs.includes('上限探测: 读取到 1 个粉丝牌上限'))

  fansResult = [{ roomId: 71415, today: 40 }]
  probeResult = [{ roomId: 71415, cap: 15000, today: 25 }]
  const second = await CAP.scanFanCapSnapshot({ cookie: 'a', log: message => logs.push(message) })
  assert.deepEqual(second, { caps: { 71415: 15000 }, today: { 71415: 40 } })
  assert.equal(discoveryCalls, 2)
  assert.equal(probeCalls, 2)
})

test('refreshFanCapToday refreshes today without probing the cap again', async () => {
  reset({ fans: [{ roomId: 71415, today: 30 }], probes: [{ roomId: 71415, cap: 12000, today: 25 }] })
  const snapshot = await CAP.scanFanCapSnapshot({ cookie: 'a', log: () => {} })
  assert.equal(probeCalls, 1)

  fansResult = [{ roomId: 71415, today: 55 }]
  const refreshed = await CAP.refreshFanCapToday({ cookie: 'a', log: () => {}, snapshot })
  assert.deepEqual(refreshed, { caps: { 71415: 12000 }, today: { 71415: 55 } })
  assert.equal(probeCalls, 1)
  assert.equal(discoveryCalls, 1)
})

test('refreshFanCapToday returns null when today cannot be read', async () => {
  reset({ fans: [{ roomId: 71415, today: 30 }], probes: [{ roomId: 71415, cap: 12000, today: 25 }] })
  const logs = []
  const snapshot = await CAP.scanFanCapSnapshot({ cookie: 'a', log: message => logs.push(message) })

  fansError = new Error('fans badge list down')
  const refreshed = await CAP.refreshFanCapToday({ cookie: 'a', log: message => logs.push(message), snapshot })
  assert.equal(refreshed, null)
  assert.ok(logs.some(message => message.includes('刷新今日已获亲密度失败')))
})

test('scanFanCapSnapshot uses WS today when the fans list is unavailable', async () => {
  reset({ fans: [], probes: [{ roomId: 71415, cap: 12000, today: 25 }] })
  fansError = new Error('fans badge list down')
  const snapshot = await CAP.scanFanCapSnapshot({ cookie: 'a', log: () => {} })
  assert.deepEqual(snapshot, { caps: { 71415: 12000 }, today: { 71415: 25 } })
})
