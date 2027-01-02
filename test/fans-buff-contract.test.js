const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

let axiosHandler = async () => {
  throw new Error('axios mock not configured')
}
const BUFF = loadTypeScriptModule('src/core/fans-buff.ts', {
  'axios': { __esModule: true, default: { get: (...args) => axiosHandler(...args) } },
})

test('fetchRoomGainMultipliers maps fab to a multiplier and logs flb separately', async () => {
  const infos = {
    71415: { fab: 300, flb: 400 },
    84452: { fab: 100, flb: 100 },
    1: { fab: 0, flb: 200 },
    2: {},
  }
  const logs = []
  axiosHandler = async (_url, options) => ({ data: { data: infos[options.params.rid] } })

  const multipliers = await BUFF.fetchRoomGainMultipliers('cookie', [71415, 84452, 1, 2], message => logs.push(message))
  assert.deepEqual(multipliers, { 71415: 3, 84452: 1, 1: 1, 2: 1 })
  assert.ok(logs.some(message => message.includes('房间71415亲密度倍率: fab=300, flb=400')))
})

test('fetchRoomGainMultipliers omits a failed room and finishes the remaining queue', async () => {
  const logs = []
  const requested = []
  axiosHandler = async (_url, options) => {
    requested.push(options.params.rid)
    if (options.params.rid === 84452) {
      throw new Error('boom')
    }
    return { data: { data: { fab: 200, flb: 100 } } }
  }

  const multipliers = await BUFF.fetchRoomGainMultipliers('cookie', [71415, 84452, 1, 2], message => logs.push(message))
  assert.deepEqual(multipliers, { 71415: 2, 1: 2, 2: 2 })
  assert.deepEqual(requested.sort((a, b) => a - b), [1, 2, 71415, 84452])
  assert.ok(logs.some(message => message.includes('读取房间84452亲密度倍率失败，本次跳过该房间: boom')))
})

test('fetchRoomGainMultipliers omits only rooms with business error codes', async () => {
  axiosHandler = async (_url, options) => options.params.rid === 84452
    ? { data: { error: 9, msg: '未登录' } }
    : { data: { data: { fab: 300, flb: 100 } } }
  assert.deepEqual(await BUFF.fetchRoomGainMultipliers('cookie', [71415, 84452]), { 71415: 3 })
})

test('fetchRoomGainMultipliers keeps concurrency at four and dedupes room ids', async () => {
  const requested = []
  let inFlight = 0
  let maxInFlight = 0
  axiosHandler = async (_url, options) => {
    requested.push(options.params.rid)
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    await new Promise(resolve => setTimeout(resolve, 2))
    inFlight -= 1
    return { data: { data: { fab: 100, flb: 100 } } }
  }

  const roomIds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 1, 2]
  const multipliers = await BUFF.fetchRoomGainMultipliers('cookie', roomIds)
  assert.deepEqual(Object.keys(multipliers), ['1', '2', '3', '4', '5', '6', '7', '8', '9'])
  assert.deepEqual(requested.sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.equal(maxInFlight, 4)
})

test('fetchRoomGainMultipliers returns empty object without requesting when roomIds are empty or all invalid', async () => {
  let requestCount = 0
  axiosHandler = async () => {
    requestCount += 1
    return { data: { data: { fab: 100, flb: 100 } } }
  }

  assert.deepEqual(await BUFF.fetchRoomGainMultipliers('cookie', []), {})
  assert.deepEqual(
    await BUFF.fetchRoomGainMultipliers('cookie', [0, -1, -100, 1.5, Number.NaN, Number.POSITIVE_INFINITY]),
    {},
  )
  assert.equal(requestCount, 0)
})
