<script setup lang="ts">
import type { ThemeMode } from '../../core/types'
import { nextTick, watch } from 'vue'
import { useAuthSession } from './auth'
import AppShell from './components/AppShell.vue'
import AuthShell from './components/AuthShell.vue'
import LiveAnnouncer from './components/LiveAnnouncer.vue'
import { formatDocumentTitle, usePageNavigation } from './navigation'
import { useOverviewPage } from './overview'
import { clearProtectedState, loadActiveTabData, loadProtectedData } from './resource-state'
import { useThemeMode } from './theme'
import { useToastRegion } from './toast'

interface WebUiBootstrap {
  appName: string
  appVersionLabel: string
  initialAuthenticated?: boolean
  initialThemeMode?: ThemeMode
  pageRoutes: Record<string, string>
}

declare global {
  interface Window {
    DOUYU_KEEP_WEBUI_BOOTSTRAP?: WebUiBootstrap
  }
}

const bootstrap: WebUiBootstrap = window.DOUYU_KEEP_WEBUI_BOOTSTRAP ?? {
  appName: 'DOUYU-KEEP',
  appVersionLabel: 'V0.0.0',
  initialAuthenticated: false,
  initialThemeMode: 'system',
  pageRoutes: { overview: '/' },
}

const {
  activePageMeta,
  activeTab,
  handleTabKeydown,
  selectTab,
  tabs,
} = usePageNavigation(bootstrap.pageRoutes)

const {
  authenticated,
  loginError,
  logout,
  password,
  submitLogin,
  submittingLogin,
} = useAuthSession({
  clearProtectedState,
  initialAuthenticated: bootstrap.initialAuthenticated,
  loadProtectedData: () => loadProtectedData(activeTab.value),
})

const {
  savingThemeMode,
  selectThemeMode,
  themeMode,
  themeModes,
} = useThemeMode(bootstrap.initialThemeMode)

const {
  toastMessage,
  toastOk,
  toastVisible,
} = useToastRegion()

const overviewPage = useOverviewPage(activeTab)

watch([authenticated, activeTab], ([nextAuthenticated, nextTab]) => {
  if (nextAuthenticated) {
    void loadActiveTabData(nextTab)
  }
})

watch([authenticated, activePageMeta], ([nextAuthenticated, pageMeta]) => {
  document.title = formatDocumentTitle(nextAuthenticated, pageMeta.title, bootstrap.appName)
}, { immediate: true })

watch(authenticated, async (nextAuthenticated, prevAuthenticated) => {
  if (nextAuthenticated === prevAuthenticated) {
    return
  }
  await nextTick()
  if (nextAuthenticated) {
    document.getElementById('main-content')?.focus()
    return
  }
  document.getElementById('web-password-input')?.focus()
})
</script>

<template>
  <AuthShell
    v-if="!authenticated"
    v-model:password="password"
    :app-name="bootstrap.appName"
    :login-error="loginError"
    :submitting-login="submittingLogin"
    @submit="submitLogin"
  />

  <AppShell
    v-if="authenticated"
    :active-page-meta="activePageMeta"
    :active-tab="activeTab"
    :app-name="bootstrap.appName"
    :authenticated="authenticated"
    :handle-tab-keydown="handleTabKeydown"
    :overview-page="overviewPage"
    :saving-theme-mode="savingThemeMode"
    :select-tab="selectTab"
    :select-theme-mode="selectThemeMode"
    :tabs="tabs"
    :theme-mode="themeMode"
    :theme-modes="themeModes"
    :version-label="bootstrap.appVersionLabel"
    @refresh-overview="overviewPage.refreshOverview"
    @logout="logout"
  />

  <LiveAnnouncer />
  <div
    id="toast"
    class="toast"
    aria-hidden="true"
    :style="{
      background: toastOk ? '#15803d' : '#dc2626',
      display: toastVisible ? 'block' : 'none',
    }"
  >
    {{ toastMessage }}
  </div>
</template>
