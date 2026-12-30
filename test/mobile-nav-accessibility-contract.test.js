const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const { loadTypeScriptModule, repoRoot } = require('./helpers/typescript-module-loader')

function createMockElement(id, options = {}) {
  const attributes = new Map(Object.entries(options.attributes || {}))
  const style = options.style || { display: 'block', visibility: 'visible' }
  const focusCalls = []
  const element = {
    id,
    tabIndex: options.tabIndex ?? 0,
    focusCalls,
    style,
    focus() {
      focusCalls.push(id)
      if (options.onFocus) {
        options.onFocus(element)
      }
    },
    hasAttribute(name) {
      return attributes.has(name)
    },
    getAttribute(name) {
      return attributes.has(name) ? String(attributes.get(name)) : null
    },
    closest(selector) {
      if (options.closestMatch && selector.includes(options.closestMatch)) {
        return element
      }
      return null
    },
    contains(target) {
      return Boolean(options.children && options.children.includes(target))
    },
    querySelectorAll() {
      return options.children || []
    },
  }
  return element
}

function createVueHarness() {
  const watchers = []
  const mountedHooks = []
  const unmountedHooks = []

  function ref(initial) {
    let current = initial
    return {
      get value() {
        return current
      },
      set value(next) {
        const prev = current
        current = next
        for (const watcher of watchers) {
          watcher.notify(prev)
        }
      },
    }
  }

  function computed(getter) {
    return {
      get value() {
        return getter()
      },
    }
  }

  function watch(source, callback) {
    let lastValue = typeof source === 'function' ? source() : source.value
    watchers.push({
      notify() {
        const nextValue = typeof source === 'function' ? source() : source.value
        if (nextValue !== lastValue) {
          const prev = lastValue
          lastValue = nextValue
          callback(nextValue, prev)
        }
      },
    })
  }

  return {
    vueMock: {
      computed,
      nextTick: () => Promise.resolve(),
      onBeforeUnmount: fn => unmountedHooks.push(fn),
      onMounted: fn => mountedHooks.push(fn),
      ref,
      watch,
    },
    mount() {
      for (const fn of mountedHooks) {
        fn()
      }
    },
    unmount() {
      for (const fn of unmountedHooks) {
        fn()
      }
    },
  }
}

function createMockDomEnvironment({ matches = true } = {}) {
  const windowListeners = new Map()
  const mediaListeners = new Set()
  let activeElement = null

  const mediaQueryList = {
    matches,
    addEventListener(type, listener) {
      if (type === 'change') {
        mediaListeners.add(listener)
      }
    },
    removeEventListener(type, listener) {
      if (type === 'change') {
        mediaListeners.delete(listener)
      }
    },
  }

  const mockWindow = {
    matchMedia() {
      return mediaQueryList
    },
    addEventListener(type, listener) {
      if (!windowListeners.has(type)) {
        windowListeners.set(type, new Set())
      }
      windowListeners.get(type).add(listener)
    },
    removeEventListener(type, listener) {
      windowListeners.get(type)?.delete(listener)
    },
    getComputedStyle(element) {
      return element.style || { display: 'block', visibility: 'visible' }
    },
  }

  const mockDocument = {
    get activeElement() {
      return activeElement
    },
    set activeElement(el) {
      activeElement = el
    },
  }

  return {
    mockDocument,
    mockWindow,
    mediaListeners,
    windowListeners,
    setActiveElement(el) {
      activeElement = el
    },
    dispatchKeydown(event) {
      for (const listener of windowListeners.get('keydown') || []) {
        listener(event)
      }
    },
    setMobileMatches(nextMatches) {
      mediaQueryList.matches = nextMatches
      for (const listener of mediaListeners) {
        listener({ matches: nextMatches })
      }
    },
  }
}

function withMockGlobals(mockWindow, mockDocument, fn) {
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  const prevHTMLElement = globalThis.HTMLElement
  globalThis.window = mockWindow
  globalThis.document = mockDocument
  globalThis.HTMLElement = Object
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.window = prevWindow
      globalThis.document = prevDocument
      globalThis.HTMLElement = prevHTMLElement
    })
}

test('getFocusableElements filters disabled, hidden, inert, aria-hidden, and roving tabindex=-1 controls', async () => {
  const env = createMockDomEnvironment()
  await withMockGlobals(env.mockWindow, env.mockDocument, () => {
    const { getFocusableElements } = loadTypeScriptModule('src/docker/webui/composables/use-modal-focus-trap.ts', {
      vue: createVueHarness().vueMock,
    })

    const brandLink = createMockElement('brand-link')
    const activeTab = createMockElement('tab-overview', { attributes: { tabindex: '0' }, tabIndex: 0 })
    const inactiveTab = createMockElement('tab-logs', { attributes: { tabindex: '-1' }, tabIndex: -1 })
    const disabledBtn = createMockElement('disabled-btn', { attributes: { disabled: '' } })
    const hiddenBtn = createMockElement('hidden-btn', { attributes: { hidden: '' } })
    const inertDescendant = createMockElement('inert-btn', { closestMatch: '[inert]' })
    const ariaHiddenBtn = createMockElement('aria-hidden-btn', { attributes: { 'aria-hidden': 'true' } })
    const displayNoneBtn = createMockElement('none-btn', { style: { display: 'none', visibility: 'visible' } })
    const visibilityHiddenBtn = createMockElement('vis-hidden-btn', { style: { display: 'block', visibility: 'hidden' } })
    const themeBtn = createMockElement('theme-system')

    const container = createMockElement('app-sidebar', {
      children: [
        brandLink,
        activeTab,
        inactiveTab,
        disabledBtn,
        hiddenBtn,
        inertDescendant,
        ariaHiddenBtn,
        displayNoneBtn,
        visibilityHiddenBtn,
        themeBtn,
      ],
    })

    const focusables = getFocusableElements(container)
    assert.deepEqual(focusables.map(el => el.id), ['brand-link', 'tab-overview', 'theme-system'])
  })
})

test('trapTabKey wraps Tab and Shift+Tab between first and last focusable controls', async () => {
  const env = createMockDomEnvironment()
  await withMockGlobals(env.mockWindow, env.mockDocument, () => {
    const { trapTabKey } = loadTypeScriptModule('src/docker/webui/composables/use-modal-focus-trap.ts', {
      vue: createVueHarness().vueMock,
    })

    const brandLink = createMockElement('brand-link', { onFocus: el => env.setActiveElement(el) })
    const activeTab = createMockElement('tab-overview', { onFocus: el => env.setActiveElement(el) })
    const lastThemeBtn = createMockElement('theme-system', { onFocus: el => env.setActiveElement(el) })
    const container = createMockElement('app-sidebar', {
      children: [brandLink, activeTab, lastThemeBtn],
    })

    // Tab on last element wraps to first (.brand-link)
    env.setActiveElement(lastThemeBtn)
    let prevented = false
    const wrappedForward = trapTabKey({
      key: 'Tab',
      shiftKey: false,
      preventDefault: () => {
        prevented = true
      },
    }, container)
    assert.equal(wrappedForward, true)
    assert.equal(prevented, true)
    assert.equal(env.mockDocument.activeElement, brandLink)

    // Shift+Tab on first element wraps to last theme button
    prevented = false
    const wrappedBackward = trapTabKey({
      key: 'Tab',
      shiftKey: true,
      preventDefault: () => {
        prevented = true
      },
    }, container)
    assert.equal(wrappedBackward, true)
    assert.equal(prevented, true)
    assert.equal(env.mockDocument.activeElement, lastThemeBtn)

    // Tab on middle element does not intercept
    env.setActiveElement(activeTab)
    prevented = false
    const middleResult = trapTabKey({
      key: 'Tab',
      shiftKey: false,
      preventDefault: () => {
        prevented = true
      },
    }, container)
    assert.equal(middleResult, false)
    assert.equal(prevented, false)
  })
})

test('useModalFocusTrap focuses active tab on open, handles Escape/return focus, tab-select focus, and desktop resize', async () => {
  const env = createMockDomEnvironment({ matches: true })
  await withMockGlobals(env.mockWindow, env.mockDocument, async () => {
    const harness = createVueHarness()
    const { MOBILE_BREAKPOINT_QUERY, useModalFocusTrap } = loadTypeScriptModule(
      'src/docker/webui/composables/use-modal-focus-trap.ts',
      { vue: harness.vueMock },
    )

    const mobileBarBtn = createMockElement('mobile-bar-btn', { onFocus: el => env.setActiveElement(el) })
    const brandLink = createMockElement('brand-link', { onFocus: el => env.setActiveElement(el) })
    const activeTabBtn = createMockElement('tab-overview', { onFocus: el => env.setActiveElement(el) })
    const lastThemeBtn = createMockElement('theme-system', { onFocus: el => env.setActiveElement(el) })
    const logsPanel = createMockElement('page-logs', { onFocus: el => env.setActiveElement(el) })
    const sidebar = createMockElement('app-sidebar', {
      children: [brandLink, activeTabBtn, lastThemeBtn],
    })

    const drawerOpen = harness.vueMock.ref(false)
    let breakpointDeactivated = 0

    const trap = useModalFocusTrap({
      container: () => sidebar,
      initialFocus: () => activeTabBtn,
      isOpen: drawerOpen,
      mediaQuery: MOBILE_BREAKPOINT_QUERY,
      onBreakpointDeactivate: () => {
        breakpointDeactivated += 1
        drawerOpen.value = false
      },
      onEscape: () => {
        drawerOpen.value = false
      },
      returnFocusTo: () => mobileBarBtn,
    })

    harness.mount()
    assert.equal(trap.isMobileViewport.value, true)
    assert.equal(trap.isTrapActive.value, false)

    // 1. Opening drawer moves focus to active tab after nextTick
    env.setActiveElement(mobileBarBtn)
    drawerOpen.value = true
    assert.equal(trap.isTrapActive.value, true)
    await Promise.resolve()
    assert.equal(env.mockDocument.activeElement, activeTabBtn)

    // 2. Escape closes drawer and returns focus to .mobile-bar-btn
    let escapePrevented = false
    env.dispatchKeydown({
      key: 'Escape',
      preventDefault: () => {
        escapePrevented = true
      },
    })
    assert.equal(escapePrevented, true)
    assert.equal(drawerOpen.value, false)
    await Promise.resolve()
    assert.equal(env.mockDocument.activeElement, mobileBarBtn)

    // 3. Tab selection transfers focus to #page-logs instead of .mobile-bar-btn
    drawerOpen.value = true
    await Promise.resolve()
    assert.equal(env.mockDocument.activeElement, activeTabBtn)

    trap.prepareCloseFocus({ focusTarget: () => logsPanel })
    drawerOpen.value = false
    await Promise.resolve()
    assert.equal(env.mockDocument.activeElement, logsPanel)

    // 4. Widening viewport past 960px closes drawer without focusing hidden mobile button
    const prevMobileBtnFocusCount = mobileBarBtn.focusCalls.length
    drawerOpen.value = true
    await Promise.resolve()
    assert.equal(env.mockDocument.activeElement, activeTabBtn)

    env.setMobileMatches(false)
    await Promise.resolve()
    assert.equal(breakpointDeactivated, 1)
    assert.equal(drawerOpen.value, false)
    assert.equal(trap.isMobileViewport.value, false)
    assert.equal(trap.isTrapActive.value, false)
    assert.equal(mobileBarBtn.focusCalls.length, prevMobileBtnFocusCount)

    // 5. Unmount removes listeners cleanly
    harness.unmount()
    assert.equal(env.mediaListeners.size, 0)
    assert.equal(env.windowListeners.get('keydown')?.size ?? 0, 0)
  })
})

test('AppShell, SidebarNav, and responsive.css wire inert main, dynamic mobile dialog ARIA, and scroll-padding-top', () => {
  const appShellSource = fs.readFileSync(path.join(repoRoot, 'src/docker/webui/components/AppShell.vue'), 'utf8')
  const sidebarNavSource = fs.readFileSync(path.join(repoRoot, 'src/docker/webui/components/SidebarNav.vue'), 'utf8')
  const responsiveCssSource = fs.readFileSync(path.join(repoRoot, 'src/docker/webui/styles/responsive.css'), 'utf8')

  assert.match(appShellSource, /useModalFocusTrap/)
  assert.match(appShellSource, /<main\s+id="main-content"\s+class="main"\s+tabindex="-1"\s+:inert="isMobileViewport && drawerOpen">/)
  assert.match(appShellSource, /:aria-label="drawerOpen \? '关闭导航菜单' : '打开导航菜单'"/)
  assert.match(appShellSource, /document\.getElementById\(`page-\$\{tab\}`\)/)

  assert.match(sidebarNavSource, /:role="isMobileDialog \? 'dialog' : undefined"/)
  assert.match(sidebarNavSource, /:aria-modal="isMobileDialog \? 'true' : undefined"/)
  assert.match(sidebarNavSource, /:aria-label="isMobileDialog \? '导航菜单' : '主导航'"/)

  const media960Index = responsiveCssSource.indexOf('@media (max-width: 960px)')
  const media560Index = responsiveCssSource.indexOf('@media (max-width: 560px)')
  assert.ok(media960Index >= 0 && media560Index > media960Index)
  const media960Block = responsiveCssSource.slice(media960Index, media560Index)
  const media560Block = responsiveCssSource.slice(media560Index)

  assert.match(media960Block, /--mobile-bar-offset:\s*calc\(/)
  assert.match(media960Block, /scroll-padding-top:\s*var\(--mobile-bar-offset\)/)
  assert.match(media560Block, /--mobile-bar-offset:\s*calc\(/)
  assert.match(media560Block, /scroll-padding-top:\s*var\(--mobile-bar-offset\)/)
})
