const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { loadTypeScriptModule, repoRoot } = require('./helpers/typescript-module-loader')

const SECONDARY_TAB_COMPONENTS = [
  'CollectPage',
  'DoublePage',
  'ExpiringPage',
  'KeepalivePage',
  'LoginConfigPage',
  'LogsPage',
  'PushSettingsPage',
  'SecurityPage',
  'YubaPage',
]

const TAB_SECTION_BINDINGS = [
  { tab: 'overview', component: 'OverviewPage' },
  { tab: 'login', component: 'LoginConfigPage' },
  { tab: 'collect', component: 'CollectPage' },
  { tab: 'yuba', component: 'YubaPage' },
  { tab: 'keepalive', component: 'KeepalivePage' },
  { tab: 'double-card', component: 'DoublePage' },
  { tab: 'expiring-gift', component: 'ExpiringPage' },
  { tab: 'push', component: 'PushSettingsPage' },
  { tab: 'security', component: 'SecurityPage' },
  { tab: 'logs', component: 'LogsPage' },
]

function readWebUiSource(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8')
}

function createRef(value) {
  return { value }
}

test('App.vue conditionally mounts AuthShell with v-if instead of v-show', () => {
  const source = readWebUiSource('src/docker/webui/App.vue')
  const authShellMatch = source.match(/<AuthShell\b[\s\S]*?\/>/)

  assert.ok(authShellMatch, 'expected <AuthShell ... /> in App.vue')
  assert.match(authShellMatch[0], /\bv-if="!authenticated"/)
  assert.doesNotMatch(authShellMatch[0], /\bv-show=/)
})

test('AppShell.vue keeps OverviewPage static and defines all 9 secondary tabs as async components', () => {
  const source = readWebUiSource('src/docker/webui/components/AppShell.vue')

  assert.match(source, /import\s+\{[^}]*\bdefineAsyncComponent\b[^}]*\}\s+from\s+'vue'/)
  assert.match(source, /import OverviewPage from '\.\/OverviewPage\.vue'/)

  for (const name of SECONDARY_TAB_COMPONENTS) {
    assert.doesNotMatch(
      source,
      new RegExp(`import\\s+${name}\\s+from\\s+'\\.\\/${name}\\.vue'`),
      `${name} should not be statically imported`,
    )
    assert.match(
      source,
      new RegExp(`const\\s+${name}\\s*=\\s*defineAsyncComponent\\(\\(\\)\\s*=>\\s*import\\('\\.\\/${name}\\.vue'\\)\\)`),
      `${name} should be defined with defineAsyncComponent`,
    )
  }
})

test('AppShell.vue preserves all 10 tabpanel sections and mounts only the active tab component', () => {
  const source = readWebUiSource('src/docker/webui/components/AppShell.vue')

  for (const { tab, component } of TAB_SECTION_BINDINGS) {
    const escapedTab = tab.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const sectionPattern = new RegExp(
      `<section\\s+id="page-${escapedTab}"[^>]*role="tabpanel"[^>]*aria-labelledby="tab-${escapedTab}"[^>]*:aria-hidden="activeTab === '${escapedTab}' \\? 'false' : 'true'"[^>]*:hidden="activeTab !== '${escapedTab}'">([\\s\\S]*?)<\\/section>`,
    )
    const sectionMatch = source.match(sectionPattern)

    assert.ok(sectionMatch, `expected tabpanel <section id="page-${tab}"> with ARIA attributes intact`)
    assert.match(
      sectionMatch[1],
      new RegExp(`<${component}\\s+v-if="activeTab === '${escapedTab}'"`),
      `expected <${component} v-if="activeTab === '${tab}'"> inside #page-${tab}`,
    )
  }
})

test('useLogsPage loads logs immediately on mount when authenticated on logs tab and clears timer on unmount', () => {
  const loadLogDaysCalls = []
  const loadLogsCalls = []
  const watcherRegistrations = []
  const mountedHooks = []
  const unmountedHooks = []
  const clearedTimers = []
  let scheduledIntervalMs = null
  const timerHandle = 4242

  const originalWindow = globalThis.window
  globalThis.window = {
    setInterval: (_fn, ms) => {
      scheduledIntervalMs = ms
      return timerHandle
    },
    clearInterval: (id) => {
      clearedTimers.push(id)
    },
  }

  try {
    const { useLogsPage } = loadTypeScriptModule('src/docker/webui/logs-resource.ts', {
      'vue': {
        computed: fn => ({ get value() {
          return fn()
        } }),
        nextTick: async () => {},
        onBeforeUnmount: fn => unmountedHooks.push(fn),
        onMounted: fn => mountedHooks.push(fn),
        ref: createRef,
        shallowRef: createRef,
        watch: (source, callback, options) => {
          watcherRegistrations.push({ source, callback, options })
          if (options?.immediate && Array.isArray(source)) {
            callback(source.map(item => item.value))
          }
        },
      },
      './datetime': { formatDate: value => String(value) },
      './resource-state': {
        clearLogs: async () => {},
        loadLogDays: async () => {
          loadLogDaysCalls.push(true)
        },
        loadLogs: async () => {
          loadLogsCalls.push(true)
        },
        logs: createRef([]),
        logsAutoRefresh: createRef(true),
        logsClearing: createRef(false),
        logsDays: createRef([]),
        logsError: createRef(''),
        logsLoading: createRef(false),
        logsRefreshedAt: createRef(null),
        logsSelectedDay: createRef(''),
      },
    })

    const activeTab = createRef('logs')
    const authenticated = createRef(true)
    useLogsPage(activeTab, authenticated)

    const tabWatcher = watcherRegistrations.find(item => Array.isArray(item.source))
    assert.ok(tabWatcher, 'expected [activeTab, authenticated] watcher')
    assert.equal(tabWatcher.options?.immediate, true)
    assert.equal(loadLogDaysCalls.length, 1)
    assert.equal(loadLogsCalls.length, 1)

    for (const hook of mountedHooks) {
      hook()
    }
    assert.equal(scheduledIntervalMs, 5000)

    for (const hook of unmountedHooks) {
      hook()
    }
    assert.deepEqual(clearedTimers, [timerHandle])

    // When mounted while unauthenticated or on another tab, immediate watcher should not fetch logs.
    loadLogDaysCalls.length = 0
    loadLogsCalls.length = 0
    useLogsPage(createRef('overview'), createRef(true))
    useLogsPage(createRef('logs'), createRef(false))
    assert.equal(loadLogDaysCalls.length, 0)
    assert.equal(loadLogsCalls.length, 0)
  } finally {
    if (originalWindow === undefined) {
      delete globalThis.window
    } else {
      globalThis.window = originalWindow
    }
  }
})
