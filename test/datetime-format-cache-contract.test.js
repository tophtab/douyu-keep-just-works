const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const SAMPLE_ISO = '2026-04-05T16:30:45.000Z'
const SAMPLE_MS = Date.parse(SAMPLE_ISO)

function createVueStub() {
  return {
    computed: getter => ({
      get value() {
        return getter()
      },
    }),
    onMounted: () => {},
    ref: value => ({ value }),
  }
}

function loadPushReportModule() {
  return loadTypeScriptModule('src/docker/webui/push-report.ts', {
    'vue': createVueStub(),
    './resource-config': { rawConfig: { value: null } },
    './request': { requestJson: async () => null },
    './toast': { showToast: () => {} },
  })
}

function loadSecurityModule() {
  return loadTypeScriptModule('src/docker/webui/security.ts', {
    'vue': createVueStub(),
    './request': { requestJson: async () => null },
    './toast': { showToast: () => {} },
  })
}

function withWrappedDateTimeFormat(wrapperFactory, run) {
  const OriginalDateTimeFormat = Intl.DateTimeFormat
  Intl.DateTimeFormat = wrapperFactory(OriginalDateTimeFormat)
  try {
    return run(OriginalDateTimeFormat)
  } finally {
    Intl.DateTimeFormat = OriginalDateTimeFormat
  }
}

test('all seven timestamp modules preserve exact output formats and invalid-input placeholders', async () => {
  const { formatDate } = loadTypeScriptModule('src/docker/webui/datetime.ts')
  assert.equal(formatDate(SAMPLE_ISO), '2026/04/06 00:30')
  assert.equal(formatDate(null), '无')
  assert.equal(formatDate(''), '无')
  assert.equal(formatDate('not-a-date'), 'not-a-date')

  const { buildBackpackDisplayRows } = loadTypeScriptModule('src/docker/webui/backpack-display.ts')
  const rows = buildBackpackDisplayRows([
    { giftId: 268, name: '荧光棒', count: 3, intimacy: 1, expireTime: SAMPLE_MS },
    { giftId: 269, name: '未知', count: 1, intimacy: 1, expireTime: undefined },
    { giftId: 270, name: '非法时间', count: 1, intimacy: 1, expireTime: Number.NaN },
  ], 24)
  assert.equal(rows[0].expireText, '04/06 00:30')
  assert.equal(rows[1].expireText, '-')
  assert.equal(rows[2].expireText, '-')

  const { formatRunTime } = loadPushReportModule()
  assert.equal(formatRunTime({ finishedAt: SAMPLE_ISO }), '06/04 00:30:45')
  assert.equal(formatRunTime(undefined), '—')
  assert.equal(formatRunTime({ finishedAt: 'invalid-time' }), 'invalid-time')

  const { formatPasswordTime } = loadSecurityModule()
  assert.equal(formatPasswordTime(SAMPLE_ISO), '2026-04-06 00:30:45')
  assert.equal(formatPasswordTime(undefined), '—')
  assert.equal(formatPasswordTime('invalid-time'), 'invalid-time')

  const logger = loadTypeScriptModule('src/docker/logger.ts')
  const originalConsoleLog = console.log
  console.log = () => {}
  try {
    logger.addLog('系统', '测试日志')
  } finally {
    console.log = originalConsoleLog
  }
  const logEntries = logger.getLogs()
  assert.equal(logEntries.length, 1)
  assert.match(logEntries[0].timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/)

  const runtimeTime = loadTypeScriptModule('src/docker/runtime-time.ts')
  assert.match(runtimeTime.createStatusTimestamp(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/)
  assert.equal(runtimeTime.formatScheduleForLog(SAMPLE_ISO), '2026-04-06 00:30:45  (UTC+08:00)')
  assert.equal(runtimeTime.formatScheduleForLog(null), '无')
  assert.equal(runtimeTime.formatScheduleForLog('invalid-schedule'), 'invalid-schedule')

  const postedPayloads = []
  const runtimeNotify = loadTypeScriptModule('src/docker/runtime-notify.ts', {
    'node:dns': {
      promises: {
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      },
    },
    axios: {
      post: async (_url, body) => {
        postedPayloads.push(body)
        return { data: { success: true } }
      },
    },
  })
  runtimeNotify.setPushChannelConfig({
    enabled: true,
    baseUrl: 'https://push.example.test',
    token: 'test-token-1234',
    mode: 'card',
  })
  assert.match(runtimeNotify.currentDayKey(), /^\d{4}-\d{2}-\d{2}$/)
  assert.match(runtimeNotify.previousDayKey(), /^\d{4}-\d{2}-\d{2}$/)
  const record = runtimeNotify.recordTaskRun({
    type: 'keepalive',
    ok: true,
    startedAt: SAMPLE_ISO,
    logs: [],
  })
  const todayKey = runtimeNotify.currentDayKey()
  const records = runtimeNotify.getAllRecordsForDay(todayKey)
  assert.ok(records.some(item => item.finishedAt === record.finishedAt))

  await runtimeNotify.sendTaskRunCard({
    type: 'keepalive',
    label: '保活任务',
    startedAt: SAMPLE_ISO,
    finishedAt: SAMPLE_ISO,
    ok: true,
    logs: [],
  }, 'manual')
  assert.equal(postedPayloads.length, 1)
  const card = postedPayloads[0].extraData.feishu.card
  assert.equal(card.header.subtitle.content, '手动执行 · 06/04 00:30:45')
  assert.ok(card.body.elements[0].rows.some(row => row.item === '开始' && row.value === '06/04 00:30:45'))

  await runtimeNotify.sendTaskRunCard({
    type: 'keepalive',
    label: '保活任务',
    startedAt: 'invalid-start',
    finishedAt: 'invalid-finish',
    ok: true,
    logs: [],
  }, 'scheduled')
  const invalidCard = postedPayloads[1].extraData.feishu.card
  assert.equal(invalidCard.header.subtitle.content, '定时执行 · invalid-finish')
  assert.ok(invalidCard.body.elements[0].rows.some(row => row.item === '开始' && row.value === 'invalid-start'))
})

test('runtime-time reads DOCKER_TIMEZONE from runtime-constants at module initialization', () => {
  const runtimeTime = loadTypeScriptModule('src/docker/runtime-time.ts', {
    './runtime-constants': { DOCKER_TIMEZONE: 'UTC' },
  })
  assert.equal(runtimeTime.formatScheduleForLog(SAMPLE_ISO), '2026-04-05 16:30:45  (UTC+08:00)')
})

test('WebUI timestamp modules survive Intl.DateTimeFormat constructor failures without crashing on import', () => {
  withWrappedDateTimeFormat(() => function ThrowingDateTimeFormat() {
    throw new RangeError('unsupported timeZone or hourCycle')
  }, () => {
    const { formatDate } = loadTypeScriptModule('src/docker/webui/datetime.ts')
    assert.equal(formatDate(SAMPLE_ISO), '2026-04-06 00:30')

    const { buildBackpackDisplayRows } = loadTypeScriptModule('src/docker/webui/backpack-display.ts')
    const rows = buildBackpackDisplayRows([
      { giftId: 268, name: '荧光棒', count: 1, intimacy: 1, expireTime: SAMPLE_MS },
    ], 24)
    assert.equal(rows[0].expireText, '04/06 00:30')

    const { formatRunTime } = loadPushReportModule()
    assert.equal(formatRunTime({ finishedAt: SAMPLE_ISO }), '06/04 00:30:45')

    const { formatPasswordTime } = loadSecurityModule()
    assert.equal(formatPasswordTime(SAMPLE_ISO), '2026-04-06 00:30:45')
  })
})

test('WebUI timestamp modules fall back to manual UTC+8 formatting when format calls throw', () => {
  withWrappedDateTimeFormat(() => function BrokenFormatter() {
    return {
      format() {
        throw new Error('format failed')
      },
      formatToParts() {
        throw new Error('formatToParts failed')
      },
    }
  }, () => {
    const { formatDate } = loadTypeScriptModule('src/docker/webui/datetime.ts')
    assert.equal(formatDate(SAMPLE_ISO), '2026-04-06 00:30')

    const { buildBackpackDisplayRows } = loadTypeScriptModule('src/docker/webui/backpack-display.ts')
    const rows = buildBackpackDisplayRows([
      { giftId: 268, name: '荧光棒', count: 1, intimacy: 1, expireTime: SAMPLE_MS },
    ], 24)
    assert.equal(rows[0].expireText, '04/06 00:30')

    const { formatRunTime } = loadPushReportModule()
    assert.equal(formatRunTime({ finishedAt: SAMPLE_ISO }), '06/04 00:30:45')

    const { formatPasswordTime } = loadSecurityModule()
    assert.equal(formatPasswordTime(SAMPLE_ISO), '2026-04-06 00:30:45')
  })
})

test('repeated formatting calls allocate zero new Intl.DateTimeFormat instances across all seven modules', async () => {
  let allocations = 0
  const OriginalDateTimeFormat = Intl.DateTimeFormat
  Intl.DateTimeFormat = function CountingDateTimeFormat(...args) {
    allocations += 1
    return new OriginalDateTimeFormat(...args)
  }
  try {
    const moduleCache = new Map()
    const { formatDate } = loadTypeScriptModule('src/docker/webui/datetime.ts', {}, moduleCache)
    const { buildBackpackDisplayRows } = loadTypeScriptModule('src/docker/webui/backpack-display.ts', {}, moduleCache)
    const { formatRunTime } = loadPushReportModule()
    const { formatPasswordTime } = loadSecurityModule()
    const logger = loadTypeScriptModule('src/docker/logger.ts', {}, moduleCache)
    const runtimeNotify = loadTypeScriptModule('src/docker/runtime-notify.ts', {
      './cron': { getNextCronRuns: () => [new Date(SAMPLE_MS)] },
      './logger': logger,
      'node:dns': {
        promises: {
          lookup: async () => [{ address: '93.184.216.34', family: 4 }],
        },
      },
      axios: { post: async () => ({ data: { success: true } }) },
    })
    const runtimeTime = loadTypeScriptModule('src/docker/runtime-time.ts', {}, moduleCache)
    const { createDefaultRawDockerConfig } = loadTypeScriptModule('src/core/task-defaults.ts', {}, moduleCache)

    // 7 modules hoist 8 formatters total at module load (runtime-notify has 2; runtime-time shares 1)
    assert.equal(allocations, 8)

    allocations = 0
    runtimeNotify.setPushChannelConfig({
      enabled: true,
      baseUrl: 'https://push.example.test',
      token: 'test-token-1234',
      mode: 'card',
    })
    const originalConsoleLog = console.log
    console.log = () => {}
    try {
      const config = createDefaultRawDockerConfig()
      for (let i = 0; i < 25; i += 1) {
        const iso = new Date(SAMPLE_MS + i * 60_000).toISOString()
        formatDate(iso)
        buildBackpackDisplayRows([
          { giftId: 268, name: '荧光棒', count: 1, intimacy: 1, expireTime: SAMPLE_MS + i * 60_000 },
        ], 24)
        formatRunTime({ finishedAt: iso })
        formatPasswordTime(iso)
        logger.addLog('系统', `第 ${i} 条日志`)
        logger.getLogsForDay(runtimeNotify.currentDayKey())
        logger.listLogDays()
        runtimeTime.createStatusTimestamp()
        runtimeTime.formatScheduleForLog(iso)
        const record = runtimeNotify.recordTaskRun({
          type: 'keepalive',
          ok: true,
          startedAt: iso,
          logs: [],
        })
        runtimeNotify.currentDayKey()
        runtimeNotify.previousDayKey()
        runtimeNotify.getAllRecordsForDay(runtimeNotify.currentDayKey())
        runtimeNotify.buildDailyReportCard(config, undefined, { dayKey: runtimeNotify.currentDayKey() })
        await runtimeNotify.sendTaskRunCard(record, 'manual')
      }
    } finally {
      console.log = originalConsoleLog
    }

    assert.equal(allocations, 0)
  } finally {
    Intl.DateTimeFormat = OriginalDateTimeFormat
  }
})
