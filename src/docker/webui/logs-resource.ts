import type { Ref } from 'vue'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { formatDate } from './datetime'
import { announceAssertive, announcePolite } from './live-announcer'
import { clearLogs, loadLogDays, loadLogs, logs, logsAutoRefresh, logsClearing, logsDays, logsError, logsLoading, logsRefreshedAt, logsSelectedDay } from './resource-state'

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden
}

function getLocalDateKey(now = new Date()): string {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function useLogsPage(activeTab: Readonly<Ref<string>>, authenticated: Readonly<Ref<boolean>>) {
  const logBoxRef = ref<HTMLElement | null>(null)
  let autoRefreshTimer: number | undefined
  let lastDateKey = getLocalDateKey()

  const isToday = computed(() => !logsSelectedDay.value)
  const activeDayLabel = computed(() => (logsSelectedDay.value ? logsSelectedDay.value : '今日实时'))

  const logsSummary = computed(() => {
    if (logsLoading.value && !logsRefreshedAt.value) {
      return '正在加载…'
    }

    const refreshedAt = logsRefreshedAt.value ? formatDate(logsRefreshedAt.value) : '尚未刷新'
    if (logsError.value) {
      return logsRefreshedAt.value
        ? `加载日志失败：${logsError.value}。当前显示上次结果。最近刷新：${refreshedAt}`
        : `加载日志失败：${logsError.value}。请稍后重试。`
    }
    if (!isToday.value) {
      return `${activeDayLabel.value} 共 ${logs.value.length} 条日志（历史只读，保留 30 天）`
    }
    return `当前 ${logs.value.length} 条日志，实时视图最多 500 条；磁盘保留 30 天。最近刷新：${refreshedAt}`
  })

  async function selectDay(day: string): Promise<void> {
    logsSelectedDay.value = day
    const ok = await loadLogs()
    if (ok === true) {
      announcePolite(`已切换到${activeDayLabel.value}，共 ${logs.value.length} 条日志`)
    } else if (ok === false && logsError.value) {
      announceAssertive(`加载日志失败：${logsError.value}`)
    }
  }

  async function refreshLogs(): Promise<void> {
    const ok = await loadLogs(true)
    if (ok === true) {
      announcePolite(`日志已刷新，当前共 ${logs.value.length} 条`)
    } else if (ok === false && logsError.value) {
      announceAssertive(`加载日志失败：${logsError.value}`)
    }
  }

  function toggleAutoRefresh(): void {
    logsAutoRefresh.value = !logsAutoRefresh.value
    announcePolite(logsAutoRefresh.value ? '已开启日志自动刷新' : '已关闭日志自动刷新')
  }

  function pollLogsIfNeeded(): void {
    // 历史日期是静态文件，不需要轮询；标签页隐藏时暂停轮询
    if (!isToday.value || isDocumentHidden()) {
      return
    }
    if (authenticated.value && activeTab.value === 'logs' && logsAutoRefresh.value && !logsLoading.value) {
      const currentDateKey = getLocalDateKey()
      if (currentDateKey !== lastDateKey) {
        lastDateKey = currentDateKey
        void loadLogDays()
      }
      void loadLogs().then((ok) => {
        if (ok === false && logsError.value) {
          announceAssertive(`加载日志失败：${logsError.value}`, { deduplicate: true })
        }
      })
    }
  }

  function handleVisibilityChange(): void {
    if (isDocumentHidden()) {
      return
    }
    pollLogsIfNeeded()
  }

  const formattedLogs = computed(() => logs.value.map(log => ({
    ...log,
    timestamp: formatDate(log.timestamp),
  })))

  watch(logs, async () => {
    await nextTick()
    if (logBoxRef.value) {
      logBoxRef.value.scrollTop = logBoxRef.value.scrollHeight
    }
  })

  watch([activeTab, authenticated], ([nextTab, nextAuthenticated]) => {
    if (nextAuthenticated && nextTab === 'logs' && !logsLoading.value) {
      lastDateKey = getLocalDateKey()
      void loadLogDays()
      void loadLogs()
    }
  }, { immediate: true })

  onMounted(() => {
    lastDateKey = getLocalDateKey()
    autoRefreshTimer = window.setInterval(pollLogsIfNeeded, 5000)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }
  })

  onBeforeUnmount(() => {
    if (autoRefreshTimer !== undefined) {
      window.clearInterval(autoRefreshTimer)
      autoRefreshTimer = undefined
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  })

  return {
    clearLogs,
    clearingLogs: logsClearing,
    formattedLogs,
    isToday,
    logs,
    logsAutoRefresh,
    logsDays,
    logsLoading,
    logsSelectedDay,
    logsSummary,
    logBoxRef,
    refreshLogs,
    refreshLogDays: () => loadLogDays(),
    selectDay,
    toggleAutoRefresh,
  }
}
