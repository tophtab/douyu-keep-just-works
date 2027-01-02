const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const {
  applyDoubleAllocationModelChange,
  buildAllocationConfig,
  buildDoubleAllocationConfig,
} = loadTypeScriptModule('src/docker/webui/allocation-task.ts')

test('crossing fixed and weighted models resets values but preserves selection', () => {
  const rows = [
    { value: 7, enabled: true },
    { value: 3, enabled: false },
  ]

  applyDoubleAllocationModelChange(rows, 1, 2)
  assert.deepEqual(rows.map(row => row.value), [1, 1])
  assert.deepEqual(rows.map(row => row.enabled), [true, false])

  rows[0].value = 9
  rows[1].value = 4
  applyDoubleAllocationModelChange(rows, 2, 3)
  assert.deepEqual(rows.map(row => row.value), [1, 1])
  assert.deepEqual(rows.map(row => row.enabled), [true, false])
})

test('switching between weighted models preserves values', () => {
  const rows = [
    { value: 7, enabled: true },
    { value: 3, enabled: false },
  ]

  applyDoubleAllocationModelChange(rows, 1, 3)
  assert.deepEqual(rows.map(row => row.value), [7, 3])
  applyDoubleAllocationModelChange(rows, 3, 1)
  assert.deepEqual(rows.map(row => row.value), [7, 3])
  assert.deepEqual(rows.map(row => row.enabled), [true, false])
})

test('buildAllocationConfig builds weighted and fixed roomAllocations and normalizes empty or falsy values', () => {
  const rows = [
    { roomId: 1001, value: 5 },
    { roomId: 1002, value: Number.NaN },
    { roomId: 1003, value: 0 },
  ]

  assert.deepEqual(buildAllocationConfig(rows, 1), {
    allocationMode: 'weighted',
    roomAllocations: {
      1001: { weight: 5 },
      1002: { weight: 0 },
      1003: { weight: 0 },
    },
  })

  assert.deepEqual(buildAllocationConfig(rows, 2), {
    allocationMode: 'fixed',
    roomAllocations: {
      1001: { count: 5 },
      1002: { count: 0 },
      1003: { count: 0 },
    },
  })

  assert.deepEqual(buildAllocationConfig([], 1), {
    allocationMode: 'weighted',
    roomAllocations: {},
  })
})

test('buildDoubleAllocationConfig delegates models 1 and 2 and builds weighted_multiplier for model 3', () => {
  const rows = [
    { roomId: 2001, value: 3 },
    { roomId: 2002, value: undefined },
  ]

  assert.deepEqual(buildDoubleAllocationConfig(rows, 1), {
    allocationMode: 'weighted',
    roomAllocations: {
      2001: { weight: 3 },
      2002: { weight: 0 },
    },
  })

  assert.deepEqual(buildDoubleAllocationConfig(rows, 2), {
    allocationMode: 'fixed',
    roomAllocations: {
      2001: { count: 3 },
      2002: { count: 0 },
    },
  })

  assert.deepEqual(buildDoubleAllocationConfig(rows, 3), {
    allocationMode: 'weighted_multiplier',
    roomAllocations: {
      2001: { weight: 3 },
      2002: { weight: 0 },
    },
  })

  assert.deepEqual(buildDoubleAllocationConfig([], 3), {
    allocationMode: 'weighted_multiplier',
    roomAllocations: {},
  })
})
