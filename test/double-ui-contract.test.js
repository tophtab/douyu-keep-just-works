const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const { applyDoubleAllocationModelChange } = loadTypeScriptModule('src/docker/webui/allocation-task.ts')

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
