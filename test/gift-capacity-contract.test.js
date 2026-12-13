const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const { GIFT_INTIMACY_MODEL, allocateGiftCountsByCapacity } = loadTypeScriptModule('src/core/gift-capacity.ts')

const doubleCardRooms = { 100: true, 101: true }

function capacity(cap, today, gainMultiplier) {
  return { cap, today, gainMultiplier }
}

function allocate(options) {
  const result = allocateGiftCountsByCapacity({
    giftCount: 10,
    giftIntimacy: 1,
    doubleCardRooms,
    ...options,
  })
  return JSON.parse(JSON.stringify(result))
}

function counts(result) {
  return Object.fromEntries(Object.entries(result.jobs).map(([roomId, job]) => [roomId, job.count]))
}

test('default intimacy model multiplies backpack intimacy by the gain multiplier', () => {
  assert.equal(GIFT_INTIMACY_MODEL, 'base_times_fab')
})

test('weighted allocation ignores fab when caps allow everything', () => {
  const result = allocate({
    allocation: { allocationMode: 'weighted', roomAllocations: { 100: { weight: 1 }, 101: { weight: 1 } } },
    capacities: { 100: capacity(1000, 0, 3), 101: capacity(1000, 0, 1) },
  })

  assert.equal(result.capacityAware, true)
  assert.deepEqual(counts(result), { 100: 5, 101: 5 })
})

test('weighted_multiplier sends everything to the highest multiplier tier first', () => {
  const result = allocate({
    allocation: { allocationMode: 'weighted_multiplier', roomAllocations: { 100: { weight: 1 }, 101: { weight: 1 } } },
    capacities: { 100: capacity(1000, 0, 3), 101: capacity(1000, 0, 1) },
  })

  assert.equal(result.capacityAware, true)
  assert.deepEqual(counts(result), { 100: 10, 101: 0 })
})

test('weighted_multiplier splits evenly within a tier when weights are equal', () => {
  const result = allocate({
    allocation: {
      allocationMode: 'weighted_multiplier',
      roomAllocations: { 100: { weight: 1 }, 101: { weight: 1 }, 102: { weight: 1 } },
    },
    doubleCardRooms: { 100: true, 101: true, 102: true },
    capacities: { 100: capacity(1000, 0, 3), 101: capacity(1000, 0, 3), 102: capacity(1000, 0, 2) },
  })

  assert.deepEqual(counts(result), { 100: 5, 101: 5, 102: 0 })
})

test('weighted_multiplier uses weights inside a tier', () => {
  const result = allocate({
    giftCount: 9,
    allocation: {
      allocationMode: 'weighted_multiplier',
      roomAllocations: { 100: { weight: 1 }, 101: { weight: 2 }, 102: { weight: 1 } },
    },
    doubleCardRooms: { 100: true, 101: true, 102: true },
    capacities: { 100: capacity(1000, 0, 3), 101: capacity(1000, 0, 3), 102: capacity(1000, 0, 2) },
  })

  assert.deepEqual(counts(result), { 100: 3, 101: 6, 102: 0 })
})

test('weighted_multiplier overflows to the next tier only after the top tier is full', () => {
  const result = allocate({
    allocation: {
      allocationMode: 'weighted_multiplier',
      roomAllocations: { 100: { weight: 1 }, 101: { weight: 1 }, 102: { weight: 1 } },
    },
    doubleCardRooms: { 100: true, 101: true, 102: true },
    capacities: { 100: capacity(9, 0, 3), 101: capacity(1000, 0, 2), 102: capacity(1000, 0, 2) },
  })

  assert.deepEqual(counts(result), { 100: 3, 101: 4, 102: 3 })
  assert.deepEqual(result.clippedRoomIds, ['100'])
  assert.equal(result.droppedCount, 0)
})

test('weighted_multiplier redistributes the clipped overflow to rooms with capacity', () => {
  const result = allocate({
    allocation: { allocationMode: 'weighted_multiplier', roomAllocations: { 100: { weight: 10 }, 101: { weight: 1 } } },
    capacities: { 100: capacity(2, 0, 1), 101: capacity(1000, 0, 1) },
  })

  assert.deepEqual(counts(result), { 100: 2, 101: 8 })
  assert.equal(result.droppedCount, 0)
  assert.deepEqual(result.clippedRoomIds, ['100'])
})

test('weighted allocation skips full rooms and keeps the budget on the rest', () => {
  const result = allocate({
    allocation: { allocationMode: 'weighted', roomAllocations: { 100: { weight: 1 }, 101: { weight: 1 } } },
    capacities: { 100: capacity(500, 500, 1), 101: capacity(1000, 0, 1) },
  })

  assert.deepEqual(counts(result), { 100: 0, 101: 10 })
  assert.deepEqual(result.fullRoomIds, ['100'])
  assert.deepEqual(result.clippedRoomIds, [])
})

test('fixed allocation clips to remaining capacity and drops the excess', () => {
  const result = allocate({
    allocation: { allocationMode: 'fixed', roomAllocations: { 100: { count: 2 }, 101: { count: 3 } } },
    capacities: { 100: capacity(1, 0, 1), 101: capacity(3, 0, 1) },
  })

  assert.deepEqual(counts(result), { 100: 1, 101: 3 })
  assert.equal(result.droppedCount, 1)
  assert.deepEqual(result.clippedRoomIds, ['100'])
})

test('fixed remainder room does not absorb the configured count of a full room', () => {
  const result = allocate({
    allocation: { allocationMode: 'fixed', roomAllocations: { 100: { count: 2 }, 101: { count: -1 } } },
    capacities: { 100: capacity(5, 5, 1), 101: capacity(1000, 0, 1) },
  })

  assert.deepEqual(counts(result), { 100: 0, 101: 8 })
  assert.equal(result.droppedCount, 2)
  assert.deepEqual(result.fullRoomIds, ['100'])
})

test('fixed allocation retries without full rooms when their counts exceed the budget', () => {
  const result = allocateGiftCountsByCapacity({
    giftCount: 4,
    giftIntimacy: 1,
    allocation: { allocationMode: 'fixed', roomAllocations: { 100: { count: 3 }, 101: { count: 3 } } },
    doubleCardRooms,
    capacities: { 100: capacity(5, 5, 1), 101: capacity(1000, 0, 1) },
  })
  assert.deepEqual(counts(JSON.parse(JSON.stringify(result))), { 100: 0, 101: 3 })
})

test('reports allFull when every active room reached its cap', () => {
  const result = allocate({
    allocation: { allocationMode: 'weighted_multiplier', roomAllocations: { 100: { weight: 1 }, 101: { weight: 1 } } },
    capacities: { 100: capacity(500, 500, 3), 101: capacity(900, 900, 1) },
  })

  assert.equal(result.allFull, true)
  assert.equal(result.droppedCount, 10)
  assert.deepEqual(counts(result), { 100: 0, 101: 0 })
  assert.deepEqual(result.fullRoomIds, ['100', '101'])
})

test('unknown caps stay uncapped and prevent allFull', () => {
  const result = allocate({
    allocation: { allocationMode: 'weighted', roomAllocations: { 100: { weight: 1 }, 101: { weight: 1 } } },
    capacities: { 100: capacity(0, 0, 1) },
  })

  assert.equal(result.allFull, false)
  assert.deepEqual(counts(result), { 100: 5, 101: 5 })
  assert.deepEqual(result.clippedRoomIds, [])
  assert.deepEqual(result.fullRoomIds, [])
})

test('drops gifts when no eligible room has a positive weight', () => {
  const result = allocate({
    allocation: { allocationMode: 'weighted', roomAllocations: { 100: { weight: 0 }, 101: { weight: 0 } } },
    capacities: { 100: capacity(1000, 0, 1), 101: capacity(1000, 0, 1) },
  })

  assert.deepEqual(counts(result), { 100: 0, 101: 0 })
  assert.equal(result.droppedCount, 10)
})

test('falls back to the legacy allocation when the gift has no base intimacy', () => {
  const result = allocate({
    giftIntimacy: 0,
    allocation: { allocationMode: 'fixed', roomAllocations: { 100: { count: 2 }, 101: { count: 3 } } },
    capacities: { 100: capacity(1, 0, 1), 101: capacity(1, 0, 1) },
  })

  assert.equal(result.capacityAware, false)
  assert.deepEqual(counts(result), { 100: 2, 101: 3 })
  assert.equal(result.droppedCount, 0)
  assert.deepEqual(result.fullRoomIds, [])
})

test('scales maxCount by the per-gift intimacy', () => {
  const result = allocateGiftCountsByCapacity({
    giftCount: 10,
    giftIntimacy: 2,
    allocation: { allocationMode: 'weighted', roomAllocations: { 100: { weight: 1 }, 101: { weight: 1 } } },
    doubleCardRooms,
    capacities: { 100: capacity(10, 0, 3), 101: capacity(1000, 0, 1) },
  })
  // 100: 每个实际 2×3=6，剩 10 → 最多 1 个；101 拿走其余 9 个
  assert.deepEqual(counts(JSON.parse(JSON.stringify(result))), { 100: 1, 101: 9 })
})

test('largest remainders allocate a 1:2 budget as 3:7', () => {
  const result = allocate({
    allocation: { allocationMode: 'weighted', roomAllocations: { 100: { weight: 1 }, 101: { weight: 2 } } },
    capacities: { 100: capacity(1000, 0, 1), 101: capacity(1000, 0, 1) },
  })

  assert.deepEqual(counts(result), { 100: 3, 101: 7 })
  assert.equal(result.droppedCount, 0)
})

test('equal remainders use ascending numeric room ids', () => {
  const one = allocate({
    giftCount: 1,
    allocation: { allocationMode: 'weighted', roomAllocations: { 102: { weight: 1 }, 101: { weight: 1 } } },
    doubleCardRooms: { 102: true, 101: true },
    capacities: { 101: capacity(1000, 0, 1), 102: capacity(1000, 0, 1) },
  })
  assert.deepEqual(counts(one), { 101: 1, 102: 0 })

  const two = allocate({
    giftCount: 2,
    allocation: { allocationMode: 'weighted', roomAllocations: { 103: { weight: 1 }, 101: { weight: 1 }, 102: { weight: 1 } } },
    doubleCardRooms: { 103: true, 101: true, 102: true },
    capacities: { 101: capacity(1000, 0, 1), 102: capacity(1000, 0, 1), 103: capacity(1000, 0, 1) },
  })
  assert.deepEqual(counts(two), { 101: 1, 102: 1, 103: 0 })
})

test('clipped budgets are repeatedly redistributed only to rooms with capacity', () => {
  const result = allocate({
    allocation: { allocationMode: 'weighted', roomAllocations: { 100: { weight: 1 }, 101: { weight: 1 }, 102: { weight: 1 } } },
    doubleCardRooms: { 100: true, 101: true, 102: true },
    capacities: { 100: capacity(1, 0, 1), 101: capacity(2, 0, 1), 102: capacity(0, 0, 1) },
  })

  assert.deepEqual(counts(result), { 100: 1, 101: 2, 102: 7 })
  assert.deepEqual(result.clippedRoomIds, ['100', '101'])
  assert.equal(result.droppedCount, 0)
  assert.equal(Object.values(counts(result)).reduce((sum, count) => sum + count, 0) + result.droppedCount, 10)
})

test('large budgets conserve the total across multiple finite capacities', () => {
  const result = allocate({
    giftCount: 100000,
    allocation: { allocationMode: 'weighted', roomAllocations: { 100: { weight: 1 }, 101: { weight: 2 }, 102: { weight: 3 } } },
    doubleCardRooms: { 100: true, 101: true, 102: true },
    capacities: { 100: capacity(10, 0, 1), 101: capacity(20, 0, 1), 102: capacity(0, 0, 1) },
  })
  const allocated = counts(result)

  assert.equal(Object.values(allocated).reduce((sum, count) => sum + count, 0) + result.droppedCount, 100000)
  assert.ok(allocated[100] <= 10)
  assert.ok(allocated[101] <= 20)
  assert.ok(allocated[102] >= 0)
})
