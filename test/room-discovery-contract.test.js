const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const DISCOVERY = loadTypeScriptModule('src/core/room-discovery.ts')

let axiosHandler = async () => {
  throw new Error('axios mock not configured')
}
const DISCOVERY_WITH_AXIOS = loadTypeScriptModule('src/core/room-discovery.ts', {
  'axios': { __esModule: true, default: { get: (...args) => axiosHandler(...args) } },
})

function candidateIds(options) {
  return JSON.parse(JSON.stringify(DISCOVERY.selectProbeCandidates({ rng: () => 0, ...options })))
}

test('selectProbeCandidates keeps only live followed rooms outside watch windows', () => {
  const followed = [
    { roomId: 100, name: 'recent', showStatus: 1 },
    { roomId: 200, name: 'soft', showStatus: 1 },
    { roomId: 300, name: 'eligible', showStatus: 1 },
    { roomId: 400, name: 'offline', showStatus: 2 },
    { roomId: 500, name: 'manual-exclude', showStatus: 1 },
  ]
  const history = [
    { roomId: 100, elapsedSeconds: 600 },
    { roomId: 200, elapsedSeconds: 6 * 3600 },
    { roomId: 300, elapsedSeconds: 4 * 24 * 3600 },
    { roomId: 700, elapsedSeconds: 4 * 24 * 3600 },
  ]

  assert.deepEqual(candidateIds({ followed, history, excludeRoomIds: [500] }), [300])
})

test('selectProbeCandidates drops the most recent history room and stale history', () => {
  const followed = [100, 200, 300].map(roomId => ({ roomId, name: String(roomId), showStatus: 1 }))
  const history = [
    { roomId: 200, elapsedSeconds: 4 * 24 * 3600 },
    { roomId: 200, elapsedSeconds: 2 * 24 * 3600 },
    { roomId: 300, elapsedSeconds: 29 * 24 * 3600 },
  ]

  // 200 去重后取最早的 2 天前，是最新历史房间 → 硬排除；300 超出 28 天不进历史。
  assert.deepEqual(candidateIds({ followed, history, excludeRoomIds: [] }), [300, 100])
})

test('selectProbeCandidates returns every live candidate in shuffled order', () => {
  const followed = [1, 2, 3].map(roomId => ({ roomId, name: String(roomId), showStatus: 1 }))
  const options = { followed, history: [], excludeRoomIds: [] }

  assert.deepEqual(candidateIds({ ...options, rng: () => 0 }), [2, 3, 1])
  assert.deepEqual(candidateIds({ ...options, rng: () => 0.999 }), [1, 2, 3])
  assert.deepEqual(candidateIds({ followed: [], history: [], excludeRoomIds: [] }), [])
})

test('getFollowedRooms pages until pageCount and stops on a page without new rooms', async () => {
  const pages = {
    1: { pageCount: 5, list: [{ room_id: 100, show_status: '1', room_name: 'a' }, { room_id: 200, show_status: 2, nickname: 'b' }] },
    2: { pageCount: 5, list: [{ room_id: 100, show_status: 1, room_name: 'a' }, { room_id: 300, show_status: '1', room_name: 'c' }] },
    3: { pageCount: 5, list: [{ room_id: 100, show_status: 1 }] },
    4: { pageCount: 5, list: [{ room_id: 400, show_status: 1 }] },
  }
  const requested = []
  axiosHandler = async (url, options) => {
    requested.push({ url, page: options.params.page })
    return { data: { data: pages[options.params.page] } }
  }

  const rooms = await DISCOVERY_WITH_AXIOS.getFollowedRooms('cookie')
  assert.deepEqual(JSON.parse(JSON.stringify(rooms)), [
    { roomId: 100, name: 'a', showStatus: 1 },
    { roomId: 200, name: 'b', showStatus: 2 },
    { roomId: 300, name: 'c', showStatus: 1 },
  ])
  assert.deepEqual(requested.map(item => item.page), [1, 2, 3])
  assert.ok(requested.every(item => item.url === 'https://www.douyu.com/wgapi/livenc/liveweb/follow/list'))
})

test('getFollowedRooms stops at pageCount and rejects malformed responses', async () => {
  const requested = []
  axiosHandler = async (_url, options) => {
    requested.push(options.params.page)
    return { data: { data: { pageCount: 1, list: [{ room_id: 100, show_status: 1 }] } } }
  }
  assert.deepEqual(JSON.parse(JSON.stringify(await DISCOVERY_WITH_AXIOS.getFollowedRooms('cookie'))), [
    { roomId: 100, name: '', showStatus: 1 },
  ])
  assert.deepEqual(requested, [1])

  axiosHandler = async () => ({ data: { data: { list: 'nope' } } })
  await assert.rejects(() => DISCOVERY_WITH_AXIOS.getFollowedRooms('cookie'), /返回数据格式异常/)
})

test('getWatchHistory reads seconds-since and rejects login or shape errors', async () => {
  axiosHandler = async () => ({
    data: {
      data: [
        { rid: '100', time: 3600 },
        { rid: 200, time: 0 },
        { rid: 0, time: 10 },
        { rid: 300, time: -5 },
        { rid: 400 },
      ],
    },
  })
  assert.deepEqual(JSON.parse(JSON.stringify(await DISCOVERY_WITH_AXIOS.getWatchHistory('cookie'))), [
    { roomId: 100, elapsedSeconds: 3600 },
    { roomId: 200, elapsedSeconds: 0 },
  ])

  axiosHandler = async () => ({ data: { error: 5, msg: '用户未登录' } })
  await assert.rejects(() => DISCOVERY_WITH_AXIOS.getWatchHistory('cookie'), /错误码 5: 用户未登录/)
})

test('isRoomLive only accepts show_status 1 with a room id', async () => {
  const responses = new Map([
    [71415, { room_id: 71415, show_status: '1' }],
    [84452, { room_id: 84452, show_status: 2 }],
    [1, {}],
    [2, { room_id: 2 }],
  ])
  axiosHandler = async (url) => {
    const roomId = Number(url.split('/').pop())
    return { data: { data: responses.get(roomId) } }
  }

  assert.equal(await DISCOVERY_WITH_AXIOS.isRoomLive(71415), true)
  assert.equal(await DISCOVERY_WITH_AXIOS.isRoomLive(84452), false)
  assert.equal(await DISCOVERY_WITH_AXIOS.isRoomLive(1), false)
  assert.equal(await DISCOVERY_WITH_AXIOS.isRoomLive(2), false)
})
