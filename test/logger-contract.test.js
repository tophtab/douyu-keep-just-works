const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

function createTempLogDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function getTodayShanghaiKey() {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
}

test('async logger preserves FIFO write order, 0o600 permissions, and clearLogs queue serialization', async () => {
  const dir = createTempLogDir('douyu-logger-fifo-')
  const logger = loadTypeScriptModule('src/docker/logger.ts')
  const originalConsoleLog = console.log
  console.log = () => {}

  try {
    logger.initLogStore(dir)
    for (let i = 1; i <= 50; i += 1) {
      logger.addLog('测试', `第 ${i} 条日志`)
    }
    await logger.flushLogs()

    const today = getTodayShanghaiKey()
    const todayFile = path.join(dir, `${today}.jsonl`)
    const lines = fs.readFileSync(todayFile, 'utf-8').trim().split('\n').map(line => JSON.parse(line))
    assert.equal(lines.length, 50)
    assert.equal(lines[0].message, '第 1 条日志')
    assert.equal(lines[49].message, '第 50 条日志')

    const mode = fs.statSync(todayFile).mode & 0o777
    assert.equal(mode, 0o600)

    // Burst pre-clear writes, clear, then write post-clear entries without awaiting between them
    for (let i = 1; i <= 20; i += 1) {
      logger.addLog('测试', `清空前 ${i}`)
    }
    const clearPromise = logger.clearLogs()
    logger.addLog('测试', '清空后 1')
    logger.addLog('测试', '清空后 2')
    await clearPromise
    await logger.flushLogs()

    const afterClearLines = fs.readFileSync(todayFile, 'utf-8').trim().split('\n').map(line => JSON.parse(line))
    assert.deepEqual(afterClearLines.map(entry => entry.message), ['清空后 1', '清空后 2'])
    assert.equal(fs.statSync(todayFile).mode & 0o777, 0o600)
  } finally {
    console.log = originalConsoleLog
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('reverse-chunk tail reader handles multi-byte UTF-8 across 64 KiB boundaries, malformed lines, and 5000 cap', async () => {
  const dir = createTempLogDir('douyu-logger-tail-')
  const logger = loadTypeScriptModule('src/docker/logger.ts')

  try {
    logger.initLogStore(dir)
    const day = '2026-01-15'
    const file = path.join(dir, `${day}.jsonl`)
    const chunks = []
    // Write 5200 valid entries with multi-byte Chinese characters (~130 bytes each -> ~676 KiB, >10 chunks of 64 KiB)
    for (let i = 1; i <= 5200; i += 1) {
      if (i % 1000 === 0) {
        chunks.push('\n')
        chunks.push('{"timestamp":"broken-json\n')
        chunks.push('{"notALog":true}\n')
      }
      chunks.push(`${JSON.stringify({
        timestamp: `${day}T12:00:00`,
        category: '保活',
        message: `中文多字节边界测试条目-${i}-斗鱼粉丝牌续牌日志填充内容确认不被截断`,
      })}\n`)
    }
    fs.writeFileSync(file, chunks.join(''), 'utf-8')

    const entries = await logger.getLogsForDay(day)
    assert.equal(entries.length, 5000)
    assert.equal(entries[0].message, '中文多字节边界测试条目-201-斗鱼粉丝牌续牌日志填充内容确认不被截断')
    assert.equal(entries[4999].message, '中文多字节边界测试条目-5200-斗鱼粉丝牌续牌日志填充内容确认不被截断')

    const days = await logger.listLogDays()
    assert.ok(days.includes(day))
    assert.ok(days.includes(getTodayShanghaiKey()))
    assert.deepEqual(days, [...days].sort().reverse())
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('initLogStore restores only the last MAX_LOGS entries via bounded sync tail read', async () => {
  const dir = createTempLogDir('douyu-logger-init-')
  const logger = loadTypeScriptModule('src/docker/logger.ts')

  try {
    const today = getTodayShanghaiKey()
    const file = path.join(dir, `${today}.jsonl`)
    const lines = []
    for (let i = 1; i <= 650; i += 1) {
      lines.push(JSON.stringify({
        timestamp: `${today}T08:00:00`,
        category: '系统',
        message: `启动恢复条目-${i}`,
      }))
    }
    fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf-8')

    logger.initLogStore(dir)
    const restored = logger.getLogs()
    assert.equal(restored.length, 500)
    assert.equal(restored[0].message, '启动恢复条目-151')
    assert.equal(restored[499].message, '启动恢复条目-650')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('getLogsSince supports O(1) idle deltas, incremental slices, buffer wrap resets, and clearLogs epoch resets', async () => {
  const logger = loadTypeScriptModule('src/docker/logger.ts')
  const originalConsoleLog = console.log
  console.log = () => {}

  try {
    logger.addLog('系统', 'msg-1')
    logger.addLog('系统', 'msg-2')

    const initial = logger.getLogsSince()
    assert.equal(initial.reset, true)
    assert.equal(typeof initial.cursor, 'string')
    assert.ok(initial.cursor.length > 0)
    assert.deepEqual(initial.logs.map(entry => entry.message), ['msg-1', 'msg-2'])

    const idle = logger.getLogsSince(initial.cursor)
    assert.equal(idle.reset, false)
    assert.equal(idle.cursor, initial.cursor)
    assert.deepEqual(idle.logs, [])

    logger.addLog('系统', 'msg-3')
    logger.addLog('系统', 'msg-4')
    const delta = logger.getLogsSince(idle.cursor)
    assert.equal(delta.reset, false)
    assert.notEqual(delta.cursor, idle.cursor)
    assert.deepEqual(delta.logs.map(entry => entry.message), ['msg-3', 'msg-4'])

    // Wrap the 500-entry ring buffer past delta.cursor
    for (let i = 5; i <= 520; i += 1) {
      logger.addLog('系统', `msg-${i}`)
    }
    const wrapped = logger.getLogsSince(delta.cursor)
    assert.equal(wrapped.reset, true)
    assert.equal(wrapped.logs.length, 500)
    assert.equal(wrapped.logs[0].message, 'msg-21')
    assert.equal(wrapped.logs[499].message, 'msg-520')

    // Clearing logs bumps clearGeneration so stale cursors trigger reset: true
    await logger.clearLogs()
    const afterClear = logger.getLogsSince(wrapped.cursor)
    assert.equal(afterClear.reset, true)
    assert.notEqual(afterClear.cursor, wrapped.cursor)
    assert.deepEqual(afterClear.logs, [])

    // Invalid cursor triggers reset: true
    const invalid = logger.getLogsSince('invalid-cursor')
    assert.equal(invalid.reset, true)
    assert.deepEqual(invalid.logs, [])
  } finally {
    console.log = originalConsoleLog
  }
})
