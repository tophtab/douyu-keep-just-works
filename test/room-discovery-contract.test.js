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

function candidateGroups(options) {
  return JSON.parse(JSON.stringify(DISCOVERY.selectProbeCandidates({ rng: () => 0, ...options })))
}

test('selectProbeCandidates tries history watched over 12 hours ago before followed rooms', () => {
  const followed = [
    { roomId: 100, name: 'recent', showStatus: 1 },
    { roomId: 200, name: 'recent-six-hours', showStatus: 1 },
    { roomId: 300, name: 'old-watch', showStatus: 2 },
    { roomId: 400, name: 'offline', showStatus: 2 },
    { roomId: 500, name: 'never-watched', showStatus: 1 },
  ]
  const history = [
    { roomId: 100, elapsedSeconds: 600 },
    { roomId: 200, elapsedSeconds: 6 * 3600 },
    { roomId: 300, elapsedSeconds: 4 * 24 * 3600 },
    { roomId: 700, elapsedSeconds: 4 * 24 * 3600 },
  ]

  // 700 不在关注列表也能作为历史候选；300/700 洗牌后为 [700, 300]。
  // 关注候选不再按直播状态过滤：400（未直播）和 500 都可用，洗牌后为 [500, 400]。
  assert.deepEqual(candidateGroups({ followed, history }), {
    history: [700, 300],
    followed: [500, 400],
  })
})

test('selectProbeCandidates keeps the latest watch per room and drops stale history', () => {
  const followed = [100, 200, 300].map(roomId => ({ roomId, name: String(roomId), showStatus: 1 }))
  const history = [
    { roomId: 200, elapsedSeconds: 4 * 24 * 3600 },
    { roomId: 200, elapsedSeconds: 2 * 24 * 3600 },
    { roomId: 300, elapsedSeconds: 29 * 24 * 3600 },
  ]

  // 200 去重后取最近的 2 天前，进入历史候选；300 超出 28 天不算历史，仍可作为关注候选。
  assert.deepEqual(candidateGroups({ followed, history }), {
    history: [200],
    followed: [300, 100],
  })
})

test('selectProbeCandidates excludes rooms watched within 12 hours from both groups', () => {
  const followed = [
    { roomId: 100, name: 'eleven-hours', showStatus: 1 },
    { roomId: 200, name: 'thirteen-hours', showStatus: 1 },
    { roomId: 300, name: 'never-watched', showStatus: 1 },
  ]
  const history = [
    { roomId: 100, elapsedSeconds: 11 * 3600 },
    { roomId: 200, elapsedSeconds: 13 * 3600 },
  ]

  assert.deepEqual(candidateGroups({ followed, history }), {
    history: [200],
    followed: [300],
  })
})

test('selectProbeCandidates treats exactly 12 hours as eligible for followed rooms', () => {
  const followed = [
    { roomId: 100, name: 'exactly-twelve-hours', showStatus: 1 },
    { roomId: 200, name: 'over-twelve-hours', showStatus: 1 },
  ]
  const history = [
    { roomId: 100, elapsedSeconds: 12 * 3600 },
    { roomId: 200, elapsedSeconds: 12 * 3600 + 1 },
  ]

  assert.deepEqual(candidateGroups({ followed, history }), {
    history: [200],
    followed: [100],
  })
})

test('selectProbeCandidates shuffles each candidate group independently', () => {
  const followed = [1, 2, 3].map(roomId => ({ roomId, name: String(roomId), showStatus: 1 }))
  const history = [10, 20, 30].map(roomId => ({ roomId, elapsedSeconds: 24 * 3600 }))

  assert.deepEqual(candidateGroups({ followed, history }), {
    history: [20, 30, 10],
    followed: [2, 3, 1],
  })
  assert.deepEqual(candidateGroups({ followed, history, rng: () => 0.999 }), {
    history: [10, 20, 30],
    followed: [1, 2, 3],
  })
  assert.deepEqual(candidateGroups({ followed: [], history: [] }), { history: [], followed: [] })
})

test('getFollowedRooms pages until pageCount and stops merging on a page without new rooms', async () => {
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
  assert.equal(requested[0].page, 1)
  assert.deepEqual(requested.map(item => item.page).sort((a, b) => a - b), [1, 2, 3, 4, 5])
  assert.ok(requested.every(item => item.url === 'https://www.douyu.com/wgapi/livenc/liveweb/follow/list'))
})

test('getFollowedRooms fetches remaining pages concurrently with limit 5 and preserves ascending order', async () => {
  const totalPages = 10
  let inFlight = 0
  let maxInFlight = 0

  axiosHandler = async (_url, options) => {
    const page = options.params.page
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    // Reverse delay slightly on later pages to verify ascending-page merge order.
    const delayMs = page === 1 ? 20 : 20 + (totalPages - page)
    await new Promise(resolve => setTimeout(resolve, delayMs))
    inFlight -= 1
    return {
      data: {
        data: {
          pageCount: totalPages,
          list: [
            { room_id: page * 100, show_status: 1, room_name: `room-${page}` },
            { room_id: 100, show_status: 2, room_name: `dup-${page}` },
          ],
        },
      },
    }
  }

  const startedAt = Date.now()
  const rooms = await DISCOVERY_WITH_AXIOS.getFollowedRooms('cookie')
  const elapsedMs = Date.now() - startedAt

  assert.equal(maxInFlight, 5)
  assert.ok(elapsedMs < 160, `Expected concurrent 10-page fetch to finish under 160ms, got ${elapsedMs}ms`)
  assert.deepEqual(
    JSON.parse(JSON.stringify(rooms.map(room => ({ roomId: room.roomId, name: room.name })))),
    Array.from({ length: totalPages }, (_, index) => ({
      roomId: (index + 1) * 100,
      name: `room-${index + 1}`,
    })),
  )
})

test('getFollowedRooms falls back to sequential pagination when pageCount is omitted', async () => {
  const pages = {
    1: { list: [{ room_id: 100, show_status: 1, room_name: 'a' }] },
    2: { list: [{ room_id: 200, show_status: 1, room_name: 'b' }] },
    3: { list: [{ room_id: 100, show_status: 1, room_name: 'a' }] },
  }
  const requested = []
  axiosHandler = async (_url, options) => {
    requested.push(options.params.page)
    return { data: { data: pages[options.params.page] } }
  }

  const rooms = await DISCOVERY_WITH_AXIOS.getFollowedRooms('cookie')
  assert.deepEqual(JSON.parse(JSON.stringify(rooms)), [
    { roomId: 100, name: 'a', showStatus: 1 },
    { roomId: 200, name: 'b', showStatus: 1 },
  ])
  assert.deepEqual(requested, [1, 2, 3])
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
