const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { loadTypeScriptModule, repoRoot } = require('./helpers/typescript-module-loader')

function createRef(value) {
  return { value }
}

test('LogsPage.vue binds stable log.id keys and tables.css applies content-visibility to .log-line', () => {
  const logsPageSource = fs.readFileSync(
    path.join(repoRoot, 'src/docker/webui/components/LogsPage.vue'),
    'utf8',
  )
  assert.match(
    logsPageSource,
    /v-for="log in formattedLogs"\s+:key="log\.id"/,
    'LogsPage.vue must key .log-line rows by stable log.id without array index',
  )
  assert.doesNotMatch(
    logsPageSource,
    /v-for="\(log,\s*index\)\s+in\s+formattedLogs"/,
    'LogsPage.vue must not use array index in log row v-for',
  )

  const tablesCss = fs.readFileSync(
    path.join(repoRoot, 'src/docker/webui/styles/tables.css'),
    'utf8',
  )
  const logLineBlock = tablesCss.match(/\.log-line\s*\{[\s\S]*?\}/)
  assert.ok(logLineBlock, 'expected .log-line rule in tables.css')
  assert.match(logLineBlock[0], /content-visibility:\s*auto\s*;/)
  assert.match(logLineBlock[0], /contain-intrinsic-size:\s*auto\s+\d+px\s*;/)
})

test('live log append formats only newly arrived entries, preserves surviving IDs, and skips work on empty delta polls', async () => {
  let formatDateCalls = 0
  let deltaCall = 0

  const resourceState = loadTypeScriptModule('src/docker/webui/resource-state.ts', {
    'vue': { ref: createRef, shallowRef: createRef },
    './datetime': {
      formatDate: (value) => {
        formatDateCalls += 1
        return `FMT(${value})`
      },
    },
    './resource-fans': {
      clearFansCookieBackedData: () => {},
      fansListError: createRef(''),
      fansListLoaded: createRef(false),
      fansStatusError: createRef(''),
      fansStatusLoaded: createRef(false),
      fansStatusLoading: createRef(false),
      getManagedFans: () => [],
      loadFansList: async () => true,
      loadFansStatus: async () => true,
      managedLoading: createRef(false),
    },
    './resource-config': {
      getRawConfig: () => ({}),
      hasCookieSourceConfigured: () => false,
      loadConfig: async () => {},
      rawConfig: createRef({}),
    },
    './resource-yuba': {
      clearYubaCookieBackedData: () => {},
      loadYubaStatus: async () => true,
      yubaStatusError: createRef(''),
      yubaStatusLoaded: createRef(false),
      yubaStatusLoading: createRef(false),
    },
    './request': {
      requestJson: async () => {
        deltaCall += 1
        if (deltaCall === 1) {
          return {
            cursor: 's:1:500',
            reset: true,
            logs: Array.from({ length: 500 }, (_, i) => ({
              timestamp: `2026-01-15T10:00:${String(i % 60).padStart(2, '0')}`,
              category: '系统',
              message: `entry-${i + 1}`,
            })),
          }
        }
        if (deltaCall === 2) {
          return { cursor: 's:1:500', reset: false, logs: [] }
        }
        return {
          cursor: 's:1:503',
          reset: false,
          logs: [
            { timestamp: '2026-01-15T10:01:01', category: '系统', message: 'entry-501' },
            { timestamp: '2026-01-15T10:01:02', category: '系统', message: 'entry-502' },
            { timestamp: '2026-01-15T10:01:03', category: '系统', message: 'entry-503' },
          ],
        }
      },
    },
    './task-shared': {
      getErrorMessage: error => String(error),
      isHttpUnauthorized: () => false,
    },
    './toast': { showToast: () => {} },
  })

  // 1. Initial 500-entry load formats 500 entries once
  await resourceState.loadLogs()
  assert.equal(resourceState.logs.value.length, 500)
  assert.equal(formatDateCalls, 500)
  assert.equal(resourceState.logs.value[0].timestamp, 'FMT(2026-01-15T10:00:00)')

  const survivingIdsBefore = resourceState.logs.value.slice(3).map(entry => entry.id)
  const initialArrayRef = resourceState.logs.value

  // 2. Empty delta poll keeps reference equality and calls formatDate 0 times
  formatDateCalls = 0
  await resourceState.loadLogs()
  assert.strictEqual(resourceState.logs.value, initialArrayRef)
  assert.equal(formatDateCalls, 0)

  // 3. Appending 3 new entries at the 500 cap invokes formatDate exactly 3 times and preserves all 497 surviving IDs
  await resourceState.loadLogs()
  assert.equal(formatDateCalls, 3, 'delta append must format only the 3 newly arrived entries')
  assert.equal(resourceState.logs.value.length, 500)
  const survivingIdsAfter = resourceState.logs.value.slice(0, 497).map(entry => entry.id)
  assert.deepEqual(survivingIdsAfter, survivingIdsBefore)
  const newIds = resourceState.logs.value.slice(497).map(entry => entry.id)
  assert.ok(newIds[0] > survivingIdsBefore[survivingIdsBefore.length - 1])
  assert.equal(newIds[1], newIds[0] + 1)
  assert.equal(newIds[2], newIds[1] + 1)
})

test('useLogsPage avoids scrollHeight reads when scrolled up, follows bottom when pinned, and chunks 5,000-entry historical days', async () => {
  const originalWindow = globalThis.window
  const originalDocument = globalThis.document
  const rafQueue = new Map()
  let nextRafId = 1
  const cancelledRafIds = []
  let scrollHeightReads = 0
  let scrollTopWrites = 0
  const scrollListeners = new Set()

  globalThis.window = {
    setInterval: () => 1,
    clearInterval: () => {},
    requestAnimationFrame: (cb) => {
      const id = nextRafId
      nextRafId += 1
      rafQueue.set(id, cb)
      return id
    },
    cancelAnimationFrame: (id) => {
      cancelledRafIds.push(id)
      rafQueue.delete(id)
    },
  }
  globalThis.document = {
    hidden: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }

  try {
    const logs = createRef([])
    const logsSelectedDay = createRef('')
    const watchEntries = []
    let unmountCb = null

    const { useLogsPage, HISTORICAL_LOG_CHUNK_SIZE } = loadTypeScriptModule('src/docker/webui/logs-resource.ts', {
      'vue': {
        computed: getter => ({ get value() {
          return getter()
        } }),
        nextTick: async () => {},
        onMounted: () => {},
        onBeforeUnmount: (cb) => {
          unmountCb = cb
        },
        ref: createRef,
        shallowRef: createRef,
        watch: (source, cb, opts) => {
          const entry = { source, cb, lastValue: Array.isArray(source) ? source.map(s => s.value) : source.value }
          watchEntries.push(entry)
          if (opts?.immediate) {
            cb(entry.lastValue, undefined)
          }
        },
      },
      './datetime': { formatDate: value => String(value) },
      './live-announcer': {
        announceAssertive: () => {},
        announcePolite: () => {},
      },
      './resource-state': {
        clearLogs: async () => {},
        loadLogDays: async () => {},
        loadLogs: async () => true,
        logs,
        logsAutoRefresh: createRef(true),
        logsClearing: createRef(false),
        logsDays: createRef([]),
        logsError: createRef(''),
        logsLoading: createRef(false),
        logsRefreshedAt: createRef(null),
        logsSelectedDay,
      },
    })

    const flushWatchers = () => {
      for (const entry of watchEntries) {
        if (Array.isArray(entry.source)) {
          const next = entry.source.map(s => s.value)
          const changed = next.some((v, idx) => v !== entry.lastValue[idx])
          if (changed) {
            const prev = entry.lastValue
            entry.lastValue = next
            entry.cb(next, prev)
          }
        } else if (entry.source.value !== entry.lastValue) {
          const prev = entry.lastValue
          entry.lastValue = entry.source.value
          entry.cb(entry.source.value, prev)
        }
      }
    }

    const activeTab = createRef('logs')
    const authenticated = createRef(true)
    const page = useLogsPage(activeTab, authenticated)

    let currentScrollTop = 0
    const mockLogBox = {
      clientHeight: 400,
      get scrollHeight() {
        scrollHeightReads += 1
        return 2000
      },
      get scrollTop() {
        return currentScrollTop
      },
      set scrollTop(value) {
        scrollTopWrites += 1
        currentScrollTop = value
      },
      addEventListener: (event, listener) => {
        if (event === 'scroll') {
          scrollListeners.add(listener)
        }
      },
      removeEventListener: (event, listener) => {
        if (event === 'scroll') {
          scrollListeners.delete(listener)
        }
      },
    }
    page.logBoxRef.value = mockLogBox
    flushWatchers()

    // 1. Fresh live load scrolls to bottom
    logs.value = [{ id: 1, timestamp: 't1', rawTimestamp: 't1', category: '系统', message: 'm1' }]
    flushWatchers()
    await Promise.resolve()
    assert.equal(currentScrollTop, 2000)
    assert.equal(page.formattedLogs.value, logs.value, 'formattedLogs must reuse pre-formatted logs array directly')

    // 2. User scrolls upward away from bottom -> subsequent live append does zero scrollHeight reads or scrollTop writes
    currentScrollTop = 100
    for (const listener of scrollListeners) {
      listener()
    }
    scrollHeightReads = 0
    scrollTopWrites = 0

    logs.value = [
      ...logs.value,
      { id: 2, timestamp: 't2', rawTimestamp: 't2', category: '系统', message: 'm2' },
    ]
    flushWatchers()
    await Promise.resolve()
    assert.equal(scrollHeightReads, 0, 'must not read scrollHeight when user scrolled up')
    assert.equal(scrollTopWrites, 0, 'must not snap scrollTop when user scrolled up')

    // 3. Large 5,000-entry historical day mounts newest tail chunk immediately and schedules rAF chunks
    logsSelectedDay.value = '2026-01-10'
    const historical = Array.from({ length: 5000 }, (_, i) => ({
      id: 1000 + i,
      timestamp: `2026-01-10 10:00`,
      rawTimestamp: '2026-01-10T10:00:00',
      category: '系统',
      message: `hist-${i + 1}`,
    }))
    logs.value = historical
    flushWatchers()

    assert.equal(page.formattedLogs.value.length, HISTORICAL_LOG_CHUNK_SIZE)
    assert.equal(page.formattedLogs.value[page.formattedLogs.value.length - 1].message, 'hist-5000')
    assert.equal(rafQueue.size, 1, 'should schedule requestAnimationFrame for remaining historical chunks')

    // Advance one rAF tick -> prepends another chunk
    const [[firstId, firstCb]] = [...rafQueue.entries()]
    rafQueue.delete(firstId)
    firstCb()
    assert.equal(page.formattedLogs.value.length, HISTORICAL_LOG_CHUNK_SIZE * 2)
    assert.equal(rafQueue.size, 1)

    // Leaving the logs tab cancels pending rAF chunking
    activeTab.value = 'overview'
    flushWatchers()
    assert.equal(rafQueue.size, 0, 'leaving logs tab must cancel pending historical chunk rAF')
    assert.ok(cancelledRafIds.length >= 1)

    unmountCb()
    assert.equal(scrollListeners.size, 0)
  } finally {
    globalThis.window = originalWindow
    globalThis.document = originalDocument
  }
})
