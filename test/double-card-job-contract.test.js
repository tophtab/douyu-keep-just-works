const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

let checkDoubleCard
let loadBackpackStatus
let scanFanCapSnapshot
let refreshFanCapToday
let fetchRoomGainMultipliers
let allocateGiftCountsByCapacity
let sendGifts
let sleepCalls = 0

const JOB = loadTypeScriptModule('src/core/double-card-job.ts', {
  './api': {
    GLOW_STICK_GIFT_ID: 268,
    sleep: async () => {
      sleepCalls += 1
    },
  },
  './double-card': { checkDoubleCard: (...args) => checkDoubleCard(...args) },
  './double-card-cap': {
    scanFanCapSnapshot: (...args) => scanFanCapSnapshot(...args),
    refreshFanCapToday: (...args) => refreshFanCapToday(...args),
  },
  './fans-buff': { fetchRoomGainMultipliers: (...args) => fetchRoomGainMultipliers(...args) },
  './gift-capacity': { allocateGiftCountsByCapacity: (...args) => allocateGiftCountsByCapacity(...args) },
  './job-gift-utils': {
    loadBackpackStatus: (...args) => loadBackpackStatus(...args),
    createRoomDidResolver: () => async () => 'did',
    sendGifts: (...args) => sendGifts(...args),
  },
})

function createConfig(roomIds = [1001], overrides = {}) {
  return {
    enabled: true,
    cron: '0 0 9 * * *',
    giftScope: 'glowStick',
    participatingRoomIds: [...roomIds],
    allocationMode: 'weighted',
    roomAllocations: Object.fromEntries(roomIds.map(roomId => [roomId, { weight: 1 }])),
    ...overrides,
  }
}

function reset() {
  sleepCalls = 0
  checkDoubleCard = async () => ({ active: true })
  loadBackpackStatus = async () => ({
    totalRows: 1,
    glowStickCount: 2,
    rows: [{ giftId: 268, name: '荧光棒', count: 2, intimacy: 1 }],
  })
  scanFanCapSnapshot = async () => null
  refreshFanCapToday = async () => null
  fetchRoomGainMultipliers = async () => ({})
  allocateGiftCountsByCapacity = options => ({
    jobs: Object.fromEntries(Object.keys(options.doubleCardRooms)
      .filter(roomId => options.doubleCardRooms[roomId])
      .map(roomId => [roomId, { roomId: Number(roomId), giftId: 268, count: options.giftCount }])),
    capacityAware: true,
    clippedRoomIds: [],
    fullRoomIds: [],
    droppedCount: 0,
    allFull: false,
  })
  sendGifts = async () => {}
}

test('no active rooms skips backpack loading and capacity probing', async () => {
  reset()
  let backpackCalls = 0
  let scanCalls = 0
  let sendCalls = 0
  checkDoubleCard = async () => ({ active: false })
  loadBackpackStatus = async () => {
    backpackCalls += 1
    throw new Error('must not load backpack')
  }
  scanFanCapSnapshot = async () => {
    scanCalls += 1
    return null
  }
  sendGifts = async () => {
    sendCalls += 1
  }
  const logs = []

  await JOB.executeDoubleCardJob(createConfig([1001, 1002]), 'cookie', message => logs.push(message))

  assert.equal(backpackCalls, 0)
  assert.equal(scanCalls, 0)
  assert.equal(sendCalls, 0)
  assert.ok(logs.includes('双倍状态检测完成，未检测到可执行的双倍房间，本次不执行赠送'))
  assert.equal(sleepCalls, 0)
})

test('double status detection keeps at most four requests in flight', async () => {
  reset()
  const roomIds = Array.from({ length: 9 }, (_, index) => 1001 + index)
  let inFlight = 0
  let maxInFlight = 0
  let started = 0
  let releaseFirstBatch
  let notifyFirstBatchStarted
  const firstBatchStarted = new Promise((resolve) => {
    notifyFirstBatchStarted = resolve
  })
  const firstBatch = new Promise((resolve) => {
    releaseFirstBatch = resolve
  })
  checkDoubleCard = async () => {
    started += 1
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    if (started === 4) {
      notifyFirstBatchStarted()
    }
    if (started <= 4) {
      await firstBatch
    }
    inFlight -= 1
    return { active: false }
  }

  const execution = JOB.executeDoubleCardJob(createConfig(roomIds), 'cookie', () => {})
  await firstBatchStarted
  assert.equal(started, 4)
  assert.equal(maxInFlight, 4)
  releaseFirstBatch()
  await execution
  assert.equal(started, 9)
  assert.equal(maxInFlight, 4)
  assert.equal(sleepCalls, 0)
})

test('all detection failures reject before backpack loading', async () => {
  reset()
  let backpackCalls = 0
  checkDoubleCard = async () => {
    throw new Error('detection unavailable')
  }
  loadBackpackStatus = async () => {
    backpackCalls += 1
    return null
  }

  await assert.rejects(
    JOB.executeDoubleCardJob(createConfig([1001, 1002]), 'cookie', () => {}),
    { message: '双倍状态检测失败：所有参与房间均未能完成检测' },
  )
  assert.equal(backpackCalls, 0)
})

test('partial detection failures keep successful active rooms and order logs by input', async () => {
  reset()
  const checked = []
  let backpackOptions
  let sentOptions
  checkDoubleCard = async (roomId) => {
    checked.push(roomId)
    if (roomId === 1002) {
      throw new Error('boom')
    }
    return { active: true }
  }
  loadBackpackStatus = async (options) => {
    backpackOptions = options
    return {
      totalRows: 1,
      glowStickCount: 2,
      rows: [{ giftId: 268, name: '荧光棒', count: 2, intimacy: 1 }],
    }
  }
  sendGifts = async (options) => {
    sentOptions = options
  }
  const logs = []

  await JOB.executeDoubleCardJob(createConfig([1001, 1002, 1003]), 'cookie', message => logs.push(message))

  assert.deepEqual(checked.sort((a, b) => a - b), [1001, 1002, 1003])
  assert.deepEqual(backpackOptions.candidateRoomIds, [1001, 1003])
  assert.deepEqual(Object.keys(sentOptions.jobs).sort(), ['1001', '1003'])
  assert.ok(logs.findIndex(message => message.includes('房间1001检测到')) < logs.findIndex(message => message.includes('房间1002双倍状态检测失败')))
  assert.ok(logs.findIndex(message => message.includes('房间1002双倍状态检测失败')) < logs.findIndex(message => message.includes('房间1003检测到')))
  assert.equal(sleepCalls, 0)
})

for (const giftScope of ['limitedTime', 'glowStick']) {
  test(`${giftScope} backpack failure rejects with the unified error`, async () => {
    reset()
    let scanCalls = 0
    loadBackpackStatus = async () => null
    scanFanCapSnapshot = async () => {
      scanCalls += 1
      return null
    }

    await assert.rejects(
      JOB.executeDoubleCardJob(createConfig([1001], { giftScope }), 'cookie', () => {}),
      { message: '双倍任务获取背包明细失败' },
    )
    assert.equal(scanCalls, 0)
  })
}

test('backpack candidates contain only participating active rooms', async () => {
  reset()
  let backpackOptions
  const detected = []
  checkDoubleCard = async (roomId) => {
    detected.push(roomId)
    return { active: roomId === 1003 }
  }
  loadBackpackStatus = async (options) => {
    backpackOptions = options
    return {
      totalRows: 1,
      glowStickCount: 2,
      rows: [{ giftId: 268, name: '荧光棒', count: 2, intimacy: 1 }],
    }
  }

  await JOB.executeDoubleCardJob(createConfig([1001, 1002, 1003], {
    participatingRoomIds: [1001, 1003],
  }), 'cookie', () => {})

  assert.deepEqual(detected.sort((a, b) => a - b), [1001, 1003])
  assert.deepEqual(backpackOptions.candidateRoomIds, [1003])
  assert.equal(sleepCalls, 0)
})

test('a missing multiplier disables only that room for capacity allocation', async () => {
  reset()
  let allocationOptions
  scanFanCapSnapshot = async () => ({ caps: { 1001: 100, 1002: 100 }, today: { 1001: 0, 1002: 0 } })
  fetchRoomGainMultipliers = async () => ({ 1001: 2 })
  allocateGiftCountsByCapacity = (options) => {
    allocationOptions = options
    return {
      jobs: { 1001: { roomId: 1001, giftId: 268, count: 2 } },
      capacityAware: true,
      clippedRoomIds: [],
      fullRoomIds: [],
      droppedCount: 0,
      allFull: false,
    }
  }

  await JOB.executeDoubleCardJob(createConfig([1001, 1002]), 'cookie', () => {})

  assert.deepEqual(allocationOptions.doubleCardRooms, { 1001: true, 1002: false })
  assert.deepEqual(Object.keys(allocationOptions.capacities), ['1001'])
})

test('all missing multipliers reject a positive-intimacy job before sending', async () => {
  reset()
  let sendCalls = 0
  scanFanCapSnapshot = async () => ({ caps: { 1001: 100, 1002: 100 }, today: { 1001: 0, 1002: 0 } })
  fetchRoomGainMultipliers = async () => ({})
  sendGifts = async () => {
    sendCalls += 1
  }

  await assert.rejects(
    JOB.executeDoubleCardJob(createConfig([1001, 1002]), 'cookie', () => {}),
    { message: '双倍房间亲密度倍率获取失败：所有可执行房间均缺少倍率数据' },
  )
  assert.equal(sendCalls, 0)
})

test('non-positive-intimacy groups skip multipliers and use legacy allocation', async () => {
  reset()
  let multiplierCalls = 0
  let allocationCalls = 0
  let sentOptions
  loadBackpackStatus = async () => ({
    totalRows: 1,
    glowStickCount: 2,
    rows: [{ giftId: 268, name: '荧光棒', count: 2, intimacy: 0 }],
  })
  scanFanCapSnapshot = async () => ({ caps: { 1001: 100 }, today: { 1001: 0 } })
  fetchRoomGainMultipliers = async () => {
    multiplierCalls += 1
    return { 1001: 2 }
  }
  allocateGiftCountsByCapacity = async () => {
    allocationCalls += 1
  }
  sendGifts = async (options) => {
    sentOptions = options
  }

  await JOB.executeDoubleCardJob(createConfig([1001]), 'cookie', () => {})

  assert.equal(multiplierCalls, 0)
  assert.equal(allocationCalls, 0)
  assert.deepEqual(Object.keys(sentOptions.jobs), ['1001'])
})

test('group refresh requires only multiplier-filtered active rooms', async () => {
  reset()
  const refreshRoomIds = []
  loadBackpackStatus = async () => ({
    totalRows: 2,
    glowStickCount: 0,
    rows: [
      { giftId: 268, name: '荧光棒', count: 1, intimacy: 1, expireTime: 1000 },
      { giftId: 999, name: '礼物九', count: 1, intimacy: 1, expireTime: 2000 },
    ],
  })
  scanFanCapSnapshot = async () => ({ caps: { 1001: 100, 1002: 100 }, today: { 1001: 0, 1002: 0 } })
  fetchRoomGainMultipliers = async () => ({ 1001: 1 })
  refreshFanCapToday = async (options) => {
    refreshRoomIds.push(options.requiredRoomIds)
    return options.snapshot
  }

  await JOB.executeDoubleCardJob(createConfig([1001, 1002], { giftScope: 'limitedTime' }), 'cookie', () => {})

  assert.deepEqual(refreshRoomIds, [['1001']])
})

test('capacity logs use the clipped plan count instead of backpack inventory', async () => {
  reset()
  loadBackpackStatus = async () => ({
    totalRows: 1,
    glowStickCount: 10,
    rows: [{ giftId: 268, name: '荧光棒', count: 10, intimacy: 1 }],
  })
  scanFanCapSnapshot = async () => ({ caps: { 1001: 100 }, today: { 1001: 0 } })
  fetchRoomGainMultipliers = async () => ({ 1001: 1 })
  allocateGiftCountsByCapacity = () => ({
    jobs: { 1001: { roomId: 1001, giftId: 268, count: 4 } },
    capacityAware: true,
    clippedRoomIds: ['1001'],
    fullRoomIds: [],
    droppedCount: 6,
    allFull: false,
  })
  const logs = []

  await JOB.executeDoubleCardJob(createConfig([1001]), 'cookie', message => logs.push(message))

  assert.ok(logs.includes('亲密度上限分配: 送礼 4 个，裁剪房间 1001，满上限房间 无，保留 6 个'))
  assert.ok(logs.includes('准备使用双倍卡向 1 个房间赠送 4 个荧光棒'))
})

test('a zero-count plan skips gift sending', async () => {
  reset()
  let sendCalls = 0
  scanFanCapSnapshot = async () => ({ caps: { 1001: 100 }, today: { 1001: 0 } })
  fetchRoomGainMultipliers = async () => ({ 1001: 1 })
  allocateGiftCountsByCapacity = () => ({
    jobs: { 1001: { roomId: 1001, giftId: 268, count: 0 } },
    capacityAware: true,
    clippedRoomIds: [],
    fullRoomIds: [],
    droppedCount: 2,
    allFull: false,
  })
  sendGifts = async () => {
    sendCalls += 1
  }
  const logs = []

  await JOB.executeDoubleCardJob(createConfig([1001]), 'cookie', message => logs.push(message))

  assert.equal(sendCalls, 0)
  assert.ok(logs.some(message => message.includes('本轮无可赠送数量')))
})

test('scanFanCapSnapshot and fetchRoomGainMultipliers start in parallel and replay multiplier logs after cap logs', async () => {
  reset()
  let scanStarted = false
  let multipliersStarted = false
  let releaseScan
  let releaseMultipliers
  let notifyBothStarted
  const bothStarted = new Promise((resolve) => {
    notifyBothStarted = resolve
  })
  const scanGate = new Promise((resolve) => {
    releaseScan = resolve
  })
  const multipliersGate = new Promise((resolve) => {
    releaseMultipliers = resolve
  })
  scanFanCapSnapshot = async (options) => {
    scanStarted = true
    if (scanStarted && multipliersStarted) {
      notifyBothStarted()
    }
    await scanGate
    options.log('cap-snapshot-log')
    return { caps: { 1001: 100 }, today: { 1001: 0 } }
  }
  fetchRoomGainMultipliers = async (_cookie, _roomIds, log) => {
    multipliersStarted = true
    log?.('multiplier-buffered-log')
    if (scanStarted && multipliersStarted) {
      notifyBothStarted()
    }
    await multipliersGate
    return { 1001: 2 }
  }
  const logs = []

  const execution = JOB.executeDoubleCardJob(createConfig([1001]), 'cookie', message => logs.push(message))
  await bothStarted
  assert.equal(scanStarted, true)
  assert.equal(multipliersStarted, true)
  assert.equal(logs.includes('multiplier-buffered-log'), false)

  releaseMultipliers()
  releaseScan()
  await execution

  const capLogIndex = logs.indexOf('cap-snapshot-log')
  const multiplierLogIndex = logs.indexOf('multiplier-buffered-log')
  assert.ok(capLogIndex >= 0)
  assert.ok(multiplierLogIndex > capLogIndex)
})

test('null capSnapshot discards multiplier results, buffered logs, and unexpected multiplier rejections', async () => {
  reset()
  let sentOptions
  scanFanCapSnapshot = async () => null
  fetchRoomGainMultipliers = async (_cookie, _roomIds, log) => {
    log?.('multiplier-should-be-discarded')
    throw new Error('unexpected multiplier boom')
  }
  sendGifts = async (options) => {
    sentOptions = options
    return 2
  }
  const logs = []

  await JOB.executeDoubleCardJob(createConfig([1001, 1002]), 'cookie', message => logs.push(message))

  assert.equal(logs.includes('multiplier-should-be-discarded'), false)
  assert.ok(logs.includes('亲密度上限或倍率数据不可用，本次按原有逻辑分配'))
  assert.deepEqual(Object.keys(sentOptions.jobs).sort(), ['1001', '1002'])
})

test('skipped limited-time groups do not trigger refreshFanCapToday', async () => {
  reset()
  let refreshCalls = 0
  let groupCall = 0
  loadBackpackStatus = async () => ({
    totalRows: 3,
    glowStickCount: 0,
    rows: [
      { giftId: 268, name: '礼物一', count: 1, intimacy: 1, expireTime: 1000 },
      { giftId: 999, name: '礼物二', count: 1, intimacy: 1, expireTime: 2000 },
      { giftId: 888, name: '礼物三', count: 1, intimacy: 1, expireTime: 3000 },
    ],
  })
  scanFanCapSnapshot = async () => ({ caps: { 1001: 100 }, today: { 1001: 0 } })
  fetchRoomGainMultipliers = async () => ({ 1001: 1 })
  refreshFanCapToday = async (options) => {
    refreshCalls += 1
    return options.snapshot
  }
  allocateGiftCountsByCapacity = () => {
    groupCall += 1
    if (groupCall === 1) {
      return {
        jobs: {},
        capacityAware: true,
        clippedRoomIds: [],
        fullRoomIds: ['1001'],
        droppedCount: 1,
        allFull: true,
      }
    }
    if (groupCall === 2) {
      return {
        jobs: { 1001: { roomId: 1001, giftId: 999, count: 0 } },
        capacityAware: true,
        clippedRoomIds: [],
        fullRoomIds: [],
        droppedCount: 1,
        allFull: false,
      }
    }
    return {
      jobs: { 1001: { roomId: 1001, giftId: 888, count: 1 } },
      capacityAware: true,
      clippedRoomIds: [],
      fullRoomIds: [],
      droppedCount: 0,
      allFull: false,
    }
  }
  sendGifts = async () => 0

  await JOB.executeDoubleCardJob(createConfig([1001], { giftScope: 'limitedTime' }), 'cookie', () => {})

  assert.equal(refreshCalls, 0)
})

test('executeDoubleCardJob forwards loadFansList and gift send hooks', async () => {
  reset()
  let receivedLoadFansList
  let receivedSendHooks
  const loadFansList = async () => []
  const onBeforeSend = async () => {}
  const onGiftSent = () => {}
  scanFanCapSnapshot = async (options) => {
    receivedLoadFansList = options.loadFansList
    return { caps: { 1001: 100 }, today: { 1001: 0 } }
  }
  fetchRoomGainMultipliers = async () => ({ 1001: 1 })
  sendGifts = async (options) => {
    receivedSendHooks = { onBeforeSend: options.onBeforeSend, onGiftSent: options.onGiftSent }
    return 2
  }

  await JOB.executeDoubleCardJob(createConfig([1001]), 'cookie', () => {}, {
    loadFansList,
    onBeforeSend,
    onGiftSent,
  })

  assert.equal(receivedLoadFansList, loadFansList)
  assert.equal(receivedSendHooks.onBeforeSend, onBeforeSend)
  assert.equal(receivedSendHooks.onGiftSent, onGiftSent)
})
