<script setup lang="ts">
import { computed } from 'vue'
import type { ThemeMode } from '../../../core/types'
import type { WebUiPageMeta, WebUiPageTab } from '../navigation'

const props = defineProps<{
  activeTab: WebUiPageTab
  appName: string
  drawerOpen: boolean
  handleTabKeydown: (event: KeyboardEvent) => void
  isMobileViewport: boolean
  savingThemeMode: ThemeMode | null
  selectTab: (tab: WebUiPageTab) => void
  selectThemeMode: (mode: ThemeMode) => void
  tabs: WebUiPageMeta[]
  themeMode: ThemeMode
  themeModes: Array<{ mode: ThemeMode, label: string, title: string }>
  versionLabel: string
}>()

const emit = defineEmits<{
  close: []
  select: [tab: WebUiPageTab]
}>()

const isMobileDialog = computed(() => props.isMobileViewport && props.drawerOpen)

function handleSelect(tab: WebUiPageTab): void {
  props.selectTab(tab)
  // 移动端抽屉里点完导航就收起，避免遮挡内容
  emit('select', tab)
  emit('close')
}

const PROJECT_URL = 'https://github.com/tophtab/douyu-keep-just-works'
</script>

<template>
  <aside
    id="app-sidebar"
    class="sidebar"
    :class="{ 'sidebar-drawer-open': drawerOpen }"
    :role="isMobileDialog ? 'dialog' : undefined"
    :aria-modal="isMobileDialog ? 'true' : undefined"
    :aria-label="isMobileDialog ? '导航菜单' : '主导航'"
    :aria-hidden="isMobileViewport && !drawerOpen ? 'true' : undefined"
  >
    <div class="brand-row">
      <img class="brand-logo" src="/icon.png" alt="" aria-hidden="true">
      <div class="brand-title">
        <a
          class="brand-link"
          :href="PROJECT_URL"
          target="_blank"
          rel="noopener noreferrer"
          :aria-label="`${appName} 项目地址`"
        >
          {{ appName }}
        </a>
        <span class="version-label">{{ versionLabel }}</span>
      </div>
    </div>
    <p class="brand-copy">
      <a
        class="brand-link brand-star-link"
        :href="PROJECT_URL"
        target="_blank"
        rel="noopener noreferrer"
      >如果项目帮到了你，请在 GitHub 点个 Star，这对我意义重大。</a>
    </p>

    <nav class="sidebar-nav" aria-label="页面导航">
      <div class="tab-list" role="tablist" aria-label="管理台页面" aria-orientation="vertical">
        <button
          v-for="tab in tabs"
          :id="`tab-${tab.key}`"
          :key="tab.key"
          class="tab-btn"
          :class="{ active: activeTab === tab.key }"
          type="button"
          role="tab"
          :data-tab="tab.key"
          :aria-selected="activeTab === tab.key ? 'true' : 'false'"
          :aria-controls="`page-${tab.key}`"
          :tabindex="activeTab === tab.key ? 0 : -1"
          @click="handleSelect(tab.key)"
          @keydown="handleTabKeydown"
        >
          {{ tab.label }}
        </button>
      </div>
    </nav>

    <div class="theme-box">
      <div class="theme-options" role="group" aria-label="主题模式">
        <button
          v-for="option in themeModes"
          :key="option.mode"
          class="theme-option"
          :class="{ active: themeMode === option.mode }"
          type="button"
          :data-theme-mode="option.mode"
          :aria-label="option.label"
          :aria-pressed="themeMode === option.mode ? 'true' : 'false'"
          :aria-busy="savingThemeMode === option.mode ? 'true' : 'false'"
          :title="option.title"
          @click="selectThemeMode(option.mode)"
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <template v-if="option.mode === 'light'">
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2" />
              <path d="M12 20v2" />
              <path d="m4.93 4.93 1.41 1.41" />
              <path d="m17.66 17.66 1.41 1.41" />
              <path d="M2 12h2" />
              <path d="M20 12h2" />
              <path d="m6.34 17.66-1.41 1.41" />
              <path d="m19.07 4.93-1.41 1.41" />
            </template>
            <template v-else-if="option.mode === 'dark'">
              <path d="M12 3a6 6 0 0 0 9 7.4A9 9 0 1 1 12 3Z" />
            </template>
            <template v-else>
              <rect x="3" y="4" width="18" height="12" rx="2" />
              <path d="M8 20h8" />
              <path d="M12 16v4" />
            </template>
          </svg>
        </button>
      </div>
    </div>
  </aside>
</template>
