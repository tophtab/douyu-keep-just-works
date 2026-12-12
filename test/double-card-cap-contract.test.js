const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

let fansResult = []
let fansError = null
let discoveryCalls = 0
let probeCalls = 0

const CAP = loadTypeScriptModule('src/core/double-card-cap.ts', {
  './api': {
    getCookieValue: (_cookie, name) => (name === 'acf_uid' ? '42' : undefined),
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
      return [{ roomId: 71415, cap: 12000, today: 25 }]
    },
  },
})

const NOW = Date.UTC(2024, 0, 2, 3, 0, 0)

test('scanFanCapSnapshot probes once per day and refreshes today from the fans list', async () => {
  CAP.clearFanCapCache()
  fansResult = [{ roomId: 71415, today: 30 }]
  fansError = null
  discoveryCalls = 0
  probeCalls = 0
  const logs = []

  const first = await CAP.scanFanCapSnapshot({ cookie: 'cookie', log: message => logs.push(message), now: NOW })
  assert.deepEqual(first, { caps: { 71415: 12000 }, today: { 71415: 30 } })
  assert.equal(discoveryCalls, 1)
  assert.equal(probeCalls, 1)
  assert.ok(logs.includes('上限探测房间: 71415'))
  assert.ok(logs.includes('上限探测: 读取到 1 个粉丝牌上限'))

  fansResult = [{ roomId: 71415, today: 40 }]
  const second = await CAP.scanFanCapSnapshot({ cookie: 'cookie', log: message => logs.push(message), now: NOW })
  assert.deepEqual(second, { caps: { 71415: 12000 }, today: { 71415: 40 } })
  assert.equal(discoveryCalls, 1)
  assert.equal(probeCalls, 1)
  assert.ok(logs.includes('使用当天缓存的上限，今日已获取粉丝牌列表'))
})

test('scanFanCapSnapshot falls back when cached caps cannot be paired with today', async () => {
  CAP.clearFanCapCache()
  fansResult = [{ roomId: 71415, today: 30 }]
  fansError = null
  const logs = []

  await CAP.scanFanCapSnapshot({ cookie: 'cookie', log: message => logs.push(message), now: NOW })
  fansError = new Error('fans badge list down')
  const cached = await CAP.scanFanCapSnapshot({ cookie: 'cookie', log: message => logs.push(message), now: NOW })
  assert.equal(cached, null)
  assert.ok(logs.some(message => message.includes('今日已获读取失败')))
})

test('scanFanCapSnapshot uses WS today when the fans list is unavailable', async () => {
  CAP.clearFanCapCache()
  fansError = new Error('fans badge list down')
  const snapshot = await CAP.scanFanCapSnapshot({ cookie: 'cookie', log: () => {}, now: NOW })
  assert.deepEqual(snapshot, { caps: { 71415: 12000 }, today: { 71415: 25 } })
})
