<script setup lang="ts">
import { defineAsyncComponent, onBeforeUnmount, ref, watch } from 'vue'
import type { ThemeMode } from '../../../core/types'
import { MOBILE_BREAKPOINT_QUERY, useModalFocusTrap } from '../composables/use-modal-focus-trap'
import type { CloseFocusOptions } from '../composables/use-modal-focus-trap'
import type { WebUiPageMeta, WebUiPageTab } from '../navigation'
import type { useOverviewPage } from '../overview'
import OverviewPage from './OverviewPage.vue'
import SidebarNav from './SidebarNav.vue'
import TopToolbar from './TopToolbar.vue'

defineProps<{
  activePageMeta: WebUiPageMeta
  activeTab: WebUiPageTab
  appName: string
  authenticated: boolean
  handleTabKeydown: (event: KeyboardEvent) => void
  overviewPage: ReturnType<typeof useOverviewPage>
  savingThemeMode: ThemeMode | null
  selectTab: (tab: WebUiPageTab) => void
  selectThemeMode: (mode: ThemeMode) => void
  tabs: WebUiPageMeta[]
  themeMode: ThemeMode
  themeModes: Array<{ mode: ThemeMode, label: string, title: string }>
  versionLabel: string
}>()

const emit = defineEmits<{
  logout: []
  refreshOverview: []
}>()

const CollectPage = defineAsyncComponent(() => import('./CollectPage.vue'))
const DoublePage = defineAsyncComponent(() => import('./DoublePage.vue'))
const ExpiringPage = defineAsyncComponent(() => import('./ExpiringPage.vue'))
const KeepalivePage = defineAsyncComponent(() => import('./KeepalivePage.vue'))
const LoginConfigPage = defineAsyncComponent(() => import('./LoginConfigPage.vue'))
const LogsPage = defineAsyncComponent(() => import('./LogsPage.vue'))
const PushSettingsPage = defineAsyncComponent(() => import('./PushSettingsPage.vue'))
const SecurityPage = defineAsyncComponent(() => import('./SecurityPage.vue'))
const YubaPage = defineAsyncComponent(() => import('./YubaPage.vue'))

// 移动端抽屉导航：桌面端样式里 sidebar 常驻，drawerOpen 只影响窄屏
const drawerOpen = ref(false)
const mobileBarBtnRef = ref<HTMLButtonElement | null>(null)

const {
  isMobileViewport,
  isTrapActive: isDrawerModalActive,
  prepareCloseFocus,
} = useModalFocusTrap({
  container: () => document.getElementById('app-sidebar'),
  initialFocus: () => document.querySelector<HTMLElement>('#app-sidebar .tab-btn.active'),
  isOpen: drawerOpen,
  mediaQuery: MOBILE_BREAKPOINT_QUERY,
  onBreakpointDeactivate: () => {
    drawerOpen.value = false
  },
  onEscape: () => closeDrawer(),
  returnFocusTo: () => mobileBarBtnRef.value,
})

function closeDrawer(closeOptions?: CloseFocusOptions): void {
  if (!drawerOpen.value) {
    return
  }
  prepareCloseFocus(closeOptions)
  drawerOpen.value = false
}

function handleSidebarSelect(tab: WebUiPageTab): void {
  if (!isMobileViewport.value || !drawerOpen.value) {
    return
  }
  closeDrawer({
    focusTarget: () => document.getElementById(`page-${tab}`),
  })
}

function toggleDrawer(): void {
  if (drawerOpen.value) {
    closeDrawer()
    return
  }
  drawerOpen.value = true
}

// 抽屉打开时锁滚动，关闭或切回桌面端时恢复
watch(isDrawerModalActive, (open) => {
  document.body.classList.toggle('drawer-locked', open)
})

onBeforeUnmount(() => {
  document.body.classList.remove('drawer-locked')
})
</script>

<template>
  <div id="app-shell" class="shell">
    <div
      class="drawer-backdrop"
      :class="{ 'drawer-backdrop-visible': drawerOpen }"
      aria-hidden="true"
      @click="closeDrawer()"
    />

    <SidebarNav
      :drawer-open="drawerOpen"
      :is-mobile-viewport="isMobileViewport"
      :active-tab="activeTab"
      :app-name="appName"
      :handle-tab-keydown="handleTabKeydown"
      :saving-theme-mode="savingThemeMode"
      :select-tab="selectTab"
      :select-theme-mode="selectThemeMode"
      :tabs="tabs"
      :theme-mode="themeMode"
      :theme-modes="themeModes"
      :version-label="versionLabel"
      @select="handleSidebarSelect"
      @close="closeDrawer()"
    />

    <main class="main" :inert="isMobileViewport && drawerOpen">
      <div class="mobile-bar">
        <button
          ref="mobileBarBtnRef"
          class="mobile-bar-btn"
          type="button"
          :aria-expanded="drawerOpen ? 'true' : 'false'"
          aria-controls="app-sidebar"
          :aria-label="drawerOpen ? '关闭导航菜单' : '打开导航菜单'"
          @click="toggleDrawer"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 6h18" />
            <path d="M3 12h18" />
            <path d="M3 18h18" />
          </svg>
        </button>
        <div class="mobile-bar-title">
          <span class="mobile-bar-app">{{ appName }}</span>
          <span class="mobile-bar-page">{{ activePageMeta.title }}</span>
        </div>
        <TopToolbar
          :refresh-loading="overviewPage.refreshLoading.value"
          :refresh-overview-title="overviewPage.refreshOverviewTitle.value"
          @refresh="emit('refreshOverview')"
          @logout="emit('logout')"
        />
      </div>

      <div class="header">
        <div>
          <h2 id="page-title" class="page-title">
            {{ activePageMeta.title }}
          </h2>
          <p v-if="activePageMeta.subtitle" id="page-subtitle" class="page-subtitle">
            {{ activePageMeta.subtitle }}
          </p>
        </div>
        <TopToolbar
          :refresh-loading="overviewPage.refreshLoading.value"
          :refresh-overview-title="overviewPage.refreshOverviewTitle.value"
          @refresh="emit('refreshOverview')"
          @logout="emit('logout')"
        />
      </div>

      <section id="page-overview" class="page" :class="{ active: activeTab === 'overview' }" role="tabpanel" aria-labelledby="tab-overview" tabindex="0" :aria-hidden="activeTab === 'overview' ? 'false' : 'true'" :hidden="activeTab !== 'overview'">
        <OverviewPage v-if="activeTab === 'overview'" :state="overviewPage" />
      </section>

      <section id="page-login" class="page" :class="{ active: activeTab === 'login' }" role="tabpanel" aria-labelledby="tab-login" tabindex="0" :aria-hidden="activeTab === 'login' ? 'false' : 'true'" :hidden="activeTab !== 'login'">
        <LoginConfigPage v-if="activeTab === 'login'" />
      </section>

      <section id="page-collect" class="page" :class="{ active: activeTab === 'collect' }" role="tabpanel" aria-labelledby="tab-collect" tabindex="0" :aria-hidden="activeTab === 'collect' ? 'false' : 'true'" :hidden="activeTab !== 'collect'">
        <CollectPage v-if="activeTab === 'collect'" />
      </section>

      <section id="page-yuba" class="page" :class="{ active: activeTab === 'yuba' }" role="tabpanel" aria-labelledby="tab-yuba" tabindex="0" :aria-hidden="activeTab === 'yuba' ? 'false' : 'true'" :hidden="activeTab !== 'yuba'">
        <YubaPage v-if="activeTab === 'yuba'" />
      </section>

      <section id="page-keepalive" class="page" :class="{ active: activeTab === 'keepalive' }" role="tabpanel" aria-labelledby="tab-keepalive" tabindex="0" :aria-hidden="activeTab === 'keepalive' ? 'false' : 'true'" :hidden="activeTab !== 'keepalive'">
        <KeepalivePage v-if="activeTab === 'keepalive'" />
      </section>

      <section id="page-double-card" class="page" :class="{ active: activeTab === 'double-card' }" role="tabpanel" aria-labelledby="tab-double-card" tabindex="0" :aria-hidden="activeTab === 'double-card' ? 'false' : 'true'" :hidden="activeTab !== 'double-card'">
        <DoublePage v-if="activeTab === 'double-card'" />
      </section>

      <section id="page-expiring-gift" class="page" :class="{ active: activeTab === 'expiring-gift' }" role="tabpanel" aria-labelledby="tab-expiring-gift" tabindex="0" :aria-hidden="activeTab === 'expiring-gift' ? 'false' : 'true'" :hidden="activeTab !== 'expiring-gift'">
        <ExpiringPage v-if="activeTab === 'expiring-gift'" />
      </section>

      <section id="page-push" class="page" :class="{ active: activeTab === 'push' }" role="tabpanel" aria-labelledby="tab-push" tabindex="0" :aria-hidden="activeTab === 'push' ? 'false' : 'true'" :hidden="activeTab !== 'push'">
        <PushSettingsPage v-if="activeTab === 'push'" />
      </section>

      <section id="page-security" class="page" :class="{ active: activeTab === 'security' }" role="tabpanel" aria-labelledby="tab-security" tabindex="0" :aria-hidden="activeTab === 'security' ? 'false' : 'true'" :hidden="activeTab !== 'security'">
        <SecurityPage v-if="activeTab === 'security'" />
      </section>

      <section id="page-logs" class="page" :class="{ active: activeTab === 'logs' }" role="tabpanel" aria-labelledby="tab-logs" tabindex="0" :aria-hidden="activeTab === 'logs' ? 'false' : 'true'" :hidden="activeTab !== 'logs'">
        <LogsPage v-if="activeTab === 'logs'" :active-tab="activeTab" :authenticated="authenticated" />
      </section>
    </main>
  </div>
</template>
