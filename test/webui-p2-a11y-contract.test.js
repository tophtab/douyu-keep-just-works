const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const REPO_ROOT = path.resolve(__dirname, '..')

function readRepoFile(relativePath) {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8')
}

function createRefStub() {
  return {
    ref: value => ({ value }),
  }
}

test('useLiveAnnouncer routes polite/assertive messages, deduplicates polling, re-triggers repeats, and auto-clears after 3200ms', () => {
  const scheduled = []
  const cleared = []
  let nextTimerId = 1

  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  globalThis.setTimeout = (fn, delay) => {
    const id = nextTimerId++
    scheduled.push({ id, fn, delay })
    return id
  }
  globalThis.clearTimeout = (id) => {
    cleared.push(id)
  }

  try {
    const mod = loadTypeScriptModule('src/docker/webui/live-announcer.ts', {
      vue: createRefStub(),
    })
    const { announcePolite, announceAssertive, politeMessage, assertiveMessage } = mod.useLiveAnnouncer()

    // Initial polite announcement clears first, schedules 0ms insert and 3200ms clear
    announcePolite('保存成功')
    assert.equal(politeMessage.value, '')
    assert.equal(scheduled.length, 2)
    assert.equal(scheduled[0].delay, 0)
    assert.equal(scheduled[1].delay, 3200)
    scheduled[0].fn()
    assert.equal(politeMessage.value, '保存成功')

    // Deduplicated repeat does not clear or reschedule
    announcePolite('保存成功', { deduplicate: true })
    assert.equal(politeMessage.value, '保存成功')
    assert.equal(scheduled.length, 2)

    // Non-deduplicated explicit repeat clears text and schedules 0ms re-insert + 3200ms clear
    announcePolite('保存成功')
    assert.equal(politeMessage.value, '')
    assert.equal(scheduled.length, 4)
    assert.equal(scheduled[2].delay, 0)
    assert.equal(scheduled[3].delay, 3200)
    scheduled[2].fn()
    assert.equal(politeMessage.value, '保存成功')

    // Auto-clear timer clears message
    scheduled[3].fn()
    assert.equal(politeMessage.value, '')

    // Assertive announcement uses independent channel
    announceAssertive('网络错误')
    const assertiveInsertTimer = scheduled[scheduled.length - 2]
    const assertiveClearTimer = scheduled[scheduled.length - 1]
    assert.equal(assertiveInsertTimer.delay, 0)
    assert.equal(assertiveClearTimer.delay, 3200)
    assertiveInsertTimer.fn()
    assert.equal(assertiveMessage.value, '网络错误')
    assert.equal(politeMessage.value, '')
    assertiveClearTimer.fn()
    assert.equal(assertiveMessage.value, '')
    assert.ok(cleared.length > 0)
  } finally {
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  }
})

test('formatDocumentTitle returns route-aware titles for login and authenticated pages', () => {
  const { formatDocumentTitle, WEBUI_PAGE_TABS } = loadTypeScriptModule('src/docker/webui/navigation.ts', {
    vue: {
      computed: getter => ({
        get value() {
          return getter()
        },
      }),
      nextTick: async () => {},
      onBeforeUnmount: () => {},
      onMounted: () => {},
      ref: value => ({ value }),
    },
  })

  assert.equal(formatDocumentTitle(false, '总览', '斗鱼稳了'), '登录 - 斗鱼稳了')
  assert.equal(formatDocumentTitle(false, '运行日志', '斗鱼稳了'), '登录 - 斗鱼稳了')
  assert.equal(formatDocumentTitle(true, '总览', '斗鱼稳了'), '总览 - 斗鱼稳了')
  assert.equal(formatDocumentTitle(true, '密码设置', '斗鱼稳了'), '密码设置 - 斗鱼稳了')
  assert.equal(formatDocumentTitle(true, '', ''), `${WEBUI_PAGE_TABS[0].title} - DOUYU-KEEP`)

  for (const tab of WEBUI_PAGE_TABS) {
    assert.equal(formatDocumentTitle(true, tab.title, '斗鱼稳了'), `${tab.title} - 斗鱼稳了`)
  }
})

test('SchedulePicker.vue uses useModalFocusTrap, unique IDs, inline alert validation, close button, and matching visible labels', () => {
  const source = readRepoFile('src/docker/webui/components/SchedulePicker.vue')

  assert.match(source, /useModalFocusTrap/)
  assert.match(source, /useId\s*\(\)/)
  assert.match(source, /role="dialog"/)
  assert.match(source, /aria-modal="true"/)
  assert.match(source, /:aria-labelledby="dialogTitleId"/)
  assert.match(source, /class="schedule-close-btn"/)
  assert.match(source, /role="alert"/)
  assert.match(source, /:aria-invalid=/)
  assert.match(source, /:aria-describedby=/)

  // Visible labels for hour, minute, second, and repeat must not be overridden with conflicting aria-labels
  assert.doesNotMatch(source, /aria-label="小时"/)
  assert.doesNotMatch(source, /aria-label="分钟"/)
  assert.doesNotMatch(source, /aria-label="秒"/)
  assert.doesNotMatch(source, /aria-label="重复方式"/)
})

test('Shell landmarks, skip link, single h1, and heading hierarchy satisfy SC 2.4.1/2.4.2/1.3.1', () => {
  const appSource = readRepoFile('src/docker/webui/App.vue')
  const appShellSource = readRepoFile('src/docker/webui/components/AppShell.vue')
  const authShellSource = readRepoFile('src/docker/webui/components/AuthShell.vue')
  const sidebarSource = readRepoFile('src/docker/webui/components/SidebarNav.vue')
  const pageSectionSource = readRepoFile('src/docker/webui/components/PageSection.vue')
  const taskStatusCardSource = readRepoFile('src/docker/webui/components/TaskStatusCard.vue')
  const doublePageSource = readRepoFile('src/docker/webui/components/DoublePage.vue')

  // App.vue updates document.title and mounts LiveAnnouncer
  assert.match(appSource, /formatDocumentTitle/)
  assert.match(appSource, /document\.title\s*=/)
  assert.match(appSource, /<LiveAnnouncer\s*\/>/)
  assert.match(appSource, /id="toast"[\s\S]*?aria-hidden="true"/)

  // AppShell.vue has skip link, #main-content tabindex="-1", and single h1#page-title
  assert.match(appShellSource, /href="#main-content"/)
  assert.match(appShellSource, /class="skip-link"/)
  assert.match(appShellSource, /<main[^>]+id="main-content"[^>]*tabindex="-1"/)
  const h1Matches = appShellSource.match(/<h1\b/g) || []
  assert.equal(h1Matches.length, 1, 'AppShell.vue should render exactly one <h1>')
  assert.match(appShellSource, /<h1[^>]+id="page-title"/)

  // AuthShell.vue uses <main> landmark and single <h1>
  assert.match(authShellSource, /<main[^>]+class="auth-shell"/)
  assert.match(authShellSource, /<h1\b/)

  // SidebarNav.vue uses named <aside>, <nav>, and non-heading brand title
  assert.match(sidebarSource, /<aside[^>]+:aria-label="isMobileDialog \? '导航菜单' : '主导航'"/)
  assert.match(sidebarSource, /<nav[^>]+aria-label="页面导航"/)
  assert.match(sidebarSource, /<div class="brand-title">/)
  assert.doesNotMatch(sidebarSource, /<h1\b/)

  // Section headings use <h2> instead of skipping from <h1> to <h3>
  assert.match(pageSectionSource, /<h2\b/)
  assert.doesNotMatch(pageSectionSource, /<h3\b/)
  assert.match(taskStatusCardSource, /<h2\b/)
  assert.doesNotMatch(taskStatusCardSource, /<h3\b/)
  assert.match(doublePageSource, /<h2\b/)
  assert.doesNotMatch(doublePageSource, /<h3\b/)
})

test('Form controls expose switch roles, cron error associations, and FormField bindings', () => {
  const switchSource = readRepoFile('src/docker/webui/components/EnableSwitch.vue')
  const cronFieldSource = readRepoFile('src/docker/webui/components/CronField.vue')
  const formFieldSource = readRepoFile('src/docker/webui/components/FormField.vue')
  const securityPageSource = readRepoFile('src/docker/webui/components/SecurityPage.vue')
  const pushPageSource = readRepoFile('src/docker/webui/components/PushSettingsPage.vue')

  assert.match(switchSource, /role="switch"/)
  assert.match(switchSource, /:aria-describedby=/)

  assert.match(cronFieldSource, /invalid\?: boolean/)
  assert.match(cronFieldSource, /:aria-invalid="invalid \? 'true' : undefined"/)
  assert.match(cronFieldSource, /:aria-describedby="previewText \? previewId : undefined"/)
  assert.match(cronFieldSource, /:role="invalid \? 'alert' : 'status'"/)

  assert.match(formFieldSource, /aria-invalid/)
  assert.match(formFieldSource, /aria-describedby/)
  assert.match(formFieldSource, /role="alert"/)

  assert.match(securityPageSource, /<FormField\b/)
  assert.match(pushPageSource, /<FormField\b/)

  for (const page of [
    'src/docker/webui/components/CollectPage.vue',
    'src/docker/webui/components/KeepalivePage.vue',
    'src/docker/webui/components/ExpiringPage.vue',
    'src/docker/webui/components/DoublePage.vue',
    'src/docker/webui/components/YubaPage.vue',
    'src/docker/webui/components/PushSettingsPage.vue',
  ]) {
    const content = readRepoFile(page)
    assert.match(content, /:invalid=/, `${page} must pass :invalid to CronField`)
  }
})

test('Data tables expose scrollable region semantics, captions, rowheaders, explicit ARIA table roles, and plain room links', () => {
  const tableSectionSource = readRepoFile('src/docker/webui/components/TableSection.vue')
  const tablesCss = readRepoFile('src/docker/webui/styles/tables.css')
  const responsiveCss = readRepoFile('src/docker/webui/styles/responsive.css')

  assert.match(tableSectionSource, /class="table-shell"[\s\S]*?tabindex="0"[\s\S]*?role="region"/)
  assert.doesNotMatch(tableSectionSource, /class="empty"[^>]*tabindex="0"/)

  for (const tableFile of [
    'src/docker/webui/components/AllocationTable.vue',
    'src/docker/webui/components/ExpiringBackpackTable.vue',
    'src/docker/webui/components/FansStatusTable.vue',
    'src/docker/webui/components/YubaStatusTable.vue',
  ]) {
    const content = readRepoFile(tableFile)
    assert.match(content, /role="table"/, `${tableFile} must declare role="table"`)
    assert.match(content, /<caption class="sr-only">/, `${tableFile} must include <caption class="sr-only">`)
    assert.match(content, /role="rowgroup"/, `${tableFile} must declare role="rowgroup"`)
    assert.match(content, /role="columnheader"/, `${tableFile} must declare role="columnheader"`)
    assert.match(content, /<th[^>]*scope="row"[^>]*role="rowheader"/, `${tableFile} must include <th scope="row" role="rowheader">`)
  }

  assert.match(tablesCss, /\.room-link\s*\{[\s\S]*?text-decoration:\s*none/)
  assert.match(tablesCss, /\.table-shell:focus-visible/)
  assert.match(responsiveCss, /thead\s*\{[\s\S]*?clip-path:\s*inset\(\s*50%\s*\)/)
  assert.match(responsiveCss, /content:\s*attr\(data-label\)\s*\/\s*""/)
})

test('WebUI navigation and styles stay free of dead subtitle/skipLazyLoad code and deprecated CSS clip declarations', () => {
  const navigationSource = readRepoFile('src/docker/webui/navigation.ts')
  const appShellSource = readRepoFile('src/docker/webui/components/AppShell.vue')
  const shellCss = readRepoFile('src/docker/webui/styles/shell.css')
  const tablesCss = readRepoFile('src/docker/webui/styles/tables.css')
  const responsiveCss = readRepoFile('src/docker/webui/styles/responsive.css')

  for (const [filePath, content] of [
    ['src/docker/webui/navigation.ts', navigationSource],
    ['src/docker/webui/components/AppShell.vue', appShellSource],
    ['src/docker/webui/styles/shell.css', shellCss],
    ['src/docker/webui/styles/responsive.css', responsiveCss],
  ]) {
    assert.doesNotMatch(content, /skipLazyLoad/, `${filePath} must not retain dead skipLazyLoad option`)
    assert.doesNotMatch(content, /page-subtitle/, `${filePath} must not retain dead page-subtitle code`)
  }
  assert.doesNotMatch(navigationSource, /\bsubtitle\??\s*:/, 'navigation.ts must not retain unused subtitle field')

  assert.match(shellCss, /\.field-label\.auth-field-label\s*\{[\s\S]*?clip-path:\s*inset\(\s*50%\s*\)/)
  assert.match(tablesCss, /\.sr-only\s*\{[\s\S]*?clip-path:\s*inset\(\s*50%\s*\)/)

  for (const [filePath, css] of [
    ['src/docker/webui/styles/shell.css', shellCss],
    ['src/docker/webui/styles/tables.css', tablesCss],
    ['src/docker/webui/styles/responsive.css', responsiveCss],
  ]) {
    assert.doesNotMatch(css, /(?:^|[;{\s])clip\s*:/, `${filePath} must not use deprecated CSS clip property`)
  }
})

test('Live regions suppress polling chatter and StatusStepList conveys step states without relying on color alone', () => {
  const logsPageSource = readRepoFile('src/docker/webui/components/LogsPage.vue')
  const loginConfigSource = readRepoFile('src/docker/webui/components/LoginConfigPage.vue')
  const stepListSource = readRepoFile('src/docker/webui/components/StatusStepList.vue')

  // Polling regions must not have role="status" or aria-live
  assert.doesNotMatch(logsPageSource, /id="logs-summary"[^>]*(?:role="status"|aria-live=)/)
  assert.doesNotMatch(loginConfigSource, /class="passport-qr-panel"[^>]*(?:role="status"|aria-live=)/)
  assert.match(loginConfigSource, /<StatusStepList\b/)

  // StatusStepList uses ordered list, SVG icons, and .sr-only state suffixes
  assert.match(stepListSource, /<ol\b/)
  assert.match(stepListSource, /<li\b/)
  assert.match(stepListSource, /<svg[^>]+aria-hidden="true"/)
  assert.match(stepListSource, /class="sr-only"/)
  assert.match(stepListSource, /已完成/)
  assert.match(stepListSource, /需重试/)
  assert.match(stepListSource, /未完成/)
})
