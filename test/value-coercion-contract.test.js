const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const {
  asRecord,
  readFiniteNumber,
  readTrimmedString,
} = loadTypeScriptModule('src/core/value-coercion.ts')

test('asRecord narrows plain non-array objects and rejects primitives, null, undefined, and arrays', () => {
  const plain = { a: 1 }
  assert.equal(asRecord(plain), plain)

  const nullProto = Object.create(null)
  nullProto.k = 'v'
  assert.equal(asRecord(nullProto), nullProto)

  for (const nonRecord of [null, undefined, [], [1, 2], 'text', '', 0, 42, true, false, Symbol('s')]) {
    assert.equal(asRecord(nonRecord), undefined)
  }
})

test('readFiniteNumber parses finite numbers and numeric strings while rejecting nullish, empty, NaN, and Infinity', () => {
  assert.equal(readFiniteNumber(0), 0)
  assert.equal(readFiniteNumber(-0), -0)
  assert.equal(readFiniteNumber(42), 42)
  assert.equal(readFiniteNumber(-3.5), -3.5)
  assert.equal(readFiniteNumber('42'), 42)
  assert.equal(readFiniteNumber('  -12.5  '), -12.5)
  assert.equal(readFiniteNumber('   '), 0)

  for (const invalid of [null, undefined, '', Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 'NaN', 'Infinity', 'abc', {}]) {
    assert.equal(readFiniteNumber(invalid), undefined)
  }
})

test('readTrimmedString trims strings and returns empty string for non-strings', () => {
  assert.equal(readTrimmedString('  hello  '), 'hello')
  assert.equal(readTrimmedString('\t\nfoo bar\n'), 'foo bar')
  assert.equal(readTrimmedString('   '), '')
  assert.equal(readTrimmedString(''), '')

  for (const nonString of [null, undefined, 0, 123, true, false, [], {}, Symbol('s')]) {
    assert.equal(readTrimmedString(nonString), '')
  }
})
