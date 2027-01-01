const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

function loadJobGiftUtils(apiOverrides = {}) {
  return loadTypeScriptModule('src/core/job-gift-utils.ts', {
    './api': {
      getBackpackStatus: async () => ({ totalRows: 0, glowStickCount: 0 }),
      getDid: async roomId => `did-${roomId}`,
      getGiftNumber: async () => 0,
      parseDyAndSidFromCookie: () => ({ dy: 'dy-val', sid: 'sid-val' }),
      sendGift: async () => '{}',
      sleep: async () => {},
      ...apiOverrides,
    },
  })
}

function loadApiModule(axiosGet) {
  return loadTypeScriptModule('src/core/api.ts', {
    axios: { __esModule: true, default: { get: axiosGet } },
  })
}

test('sendGifts prefetches unique room DIDs with concurrency cap 4, deduplicates rooms, and preserves send order', async () => {
  let inFlight = 0
  let maxInFlight = 0
  const resolvedRooms = []
  const sentCalls = []
  const sleepCalls = []
  let beforeSendCount = 0

  const { sendGifts } = loadJobGiftUtils({
    sendGift: async (args, job) => {
      sentCalls.push({ roomId: job.roomId, count: job.count, did: args.did })
      return '{}'
    },
    sleep: async (ms) => {
      sleepCalls.push(ms)
    },
  })

  const jobs = {
    1: { roomId: 1001, giftId: 268, count: 1 },
    2: { roomId: 1002, giftId: 268, count: 2 },
    3: { roomId: 1003, giftId: 268, count: 3 },
    4: { roomId: 1004, giftId: 268, count: 4 },
    5: { roomId: 1005, giftId: 268, count: 5 },
    6: { roomId: 1006, giftId: 268, count: 6 },
    7: { roomId: 1002, giftId: 268, count: 1 },
    8: { roomId: 2000, giftId: 268, count: 0 },
  }

  const sentCount = await sendGifts({
    jobs,
    cookie: 'acf_uid=1',
    log: () => {},
    resolveDid: async (roomId) => {
      resolvedRooms.push(roomId)
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise(resolve => setTimeout(resolve, 20))
      inFlight -= 1
      return `did-${roomId}`
    },
    onBeforeSend: () => {
      beforeSendCount += 1
      assert.equal(sentCalls.length, 0)
    },
  })

  assert.equal(maxInFlight, 4)
  assert.deepEqual(resolvedRooms, [1001, 1002, 1003, 1004, 1005, 1006])
  assert.equal(beforeSendCount, 1)
  assert.deepEqual(sentCalls, [
    { roomId: 1001, count: 1, did: 'did-1001' },
    { roomId: 1002, count: 2, did: 'did-1002' },
    { roomId: 1003, count: 3, did: 'did-1003' },
    { roomId: 1004, count: 4, did: 'did-1004' },
    { roomId: 1005, count: 5, did: 'did-1005' },
    { roomId: 1006, count: 6, did: 'did-1006' },
    { roomId: 1002, count: 1, did: 'did-1002' },
  ])
  assert.deepEqual(sleepCalls, [2000, 2000, 2000, 2000, 2000, 2000])
  assert.equal(sentCount, 22)
})

test('sendGifts preserves log order, onBeforeSend timing, and carryFailedCounts=true on single-room DID failure', async () => {
  const events = []

  const { sendGifts } = loadJobGiftUtils({
    sendGift: async (args, job) => {
      events.push(`send:${job.roomId}:${job.count}:${args.did}`)
      return '{}'
    },
    sleep: async (ms) => {
      events.push(`sleep:${ms}`)
    },
  })

  const jobs = {
    1001: { roomId: 1001, giftId: 268, count: 2 },
    1002: { roomId: 1002, giftId: 268, count: 3 },
    1003: { roomId: 1003, giftId: 268, count: 4 },
  }

  const sentCount = await sendGifts({
    jobs,
    cookie: 'acf_uid=1',
    log: message => events.push(`log:${message}`),
    carryFailedCounts: true,
    resolveDid: async (roomId) => {
      if (roomId === 1001) {
        throw new Error('did timeout')
      }
      return `did-${roomId}`
    },
    onBeforeSend: () => {
      events.push('onBeforeSend')
    },
  })

  assert.equal(sentCount, 9)
  assert.deepEqual(events, [
    'log:即将赠送1001房间2个荧光棒',
    'log:1001房间赠送失败: Error: did timeout, 2个荧光棒自动移交给下一个房间',
    'sleep:2000',
    'log:即将赠送1002房间5个荧光棒',
    'onBeforeSend',
    'send:1002:5:did-1002',
    'log:赠送1002房间5个荧光棒成功',
    'sleep:2000',
    'log:即将赠送1003房间4个荧光棒',
    'send:1003:4:did-1003',
    'log:赠送1003房间4个荧光棒成功',
    'log:任务执行完毕',
  ])
})

test('sendGifts preserves carryFailedCounts=false semantics when a prefetched room DID fails', async () => {
  const events = []

  const { sendGifts } = loadJobGiftUtils({
    sendGift: async (args, job) => {
      events.push(`send:${job.roomId}:${job.count}:${args.did}`)
      return '{}'
    },
    sleep: async (ms) => {
      events.push(`sleep:${ms}`)
    },
  })

  const jobs = {
    1001: { roomId: 1001, giftId: 268, count: 2 },
    1002: { roomId: 1002, giftId: 268, count: 3 },
  }

  const sentCount = await sendGifts({
    jobs,
    cookie: 'acf_uid=1',
    log: message => events.push(`log:${message}`),
    carryFailedCounts: false,
    resolveDid: async (roomId) => {
      if (roomId === 1001) {
        throw new Error('did failed')
      }
      return `did-${roomId}`
    },
    onBeforeSend: () => {
      events.push('onBeforeSend')
    },
  })

  assert.equal(sentCount, 3)
  assert.deepEqual(events, [
    'log:即将赠送1001房间2个荧光棒',
    'log:1001房间赠送失败: Error: did failed, 保留2个荧光棒（上限模式不转给下一个房间）',
    'sleep:2000',
    'log:即将赠送1002房间3个荧光棒',
    'onBeforeSend',
    'send:1002:3:did-1002',
    'log:赠送1002房间3个荧光棒成功',
    'log:任务执行完毕',
  ])
})

test('getDid short-circuits and skips second regex scan when first pattern matches', async () => {
  const patternsHit1 = []
  const apiHit1 = loadApiModule(async () => ({
    data: {
      match(regex) {
        patternsHit1.push(regex.source)
        return 'var owner_uid = 123456;'.match(regex)
      },
    },
  }))

  const did1 = await apiHit1.getDid('1001', 'acf_uid=1')
  assert.equal(did1, '123456')
  assert.deepEqual(patternsHit1, ['owner_uid =(.*?);'])

  const patternsHit2 = []
  const apiHit2 = loadApiModule(async () => ({
    data: {
      match(regex) {
        patternsHit2.push(regex.source)
        return '{"owner_uid": 0, owner_uid: 654321,}'.match(regex)
      },
    },
  }))

  const did2 = await apiHit2.getDid('1002', 'acf_uid=1')
  assert.equal(did2, '654321')
  assert.deepEqual(patternsHit2, ['owner_uid =(.*?);', 'owner_uid:(.*?),'])

  const apiMiss = loadApiModule(async () => ({
    data: '<html>no owner uid</html>',
  }))

  await assert.rejects(
    () => apiMiss.getDid('1003', 'acf_uid=1'),
    /获取did失败/,
  )
})
