import { computed, getCurrentScope, onScopeDispose, ref } from 'vue'
import type { WebUiRequestError } from '../request'
import { requestJson } from '../request'
import { getErrorMessage } from '../task-shared'

export const CRON_PREVIEW_DEBOUNCE_MS = 250

export interface CronPreview {
  error: string
  loading: boolean
  runs: string[]
  value: string
}

function isAbortError(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === 'object'
    && 'name' in error
    && error.name === 'AbortError',
  )
}

export function useCronPreview(getRawValue: () => string, debounceMs = CRON_PREVIEW_DEBOUNCE_MS) {
  const cronPreview = ref<CronPreview>({
    value: '',
    runs: [],
    error: '',
    loading: false,
  })
  let requestSeq = 0
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let resolvePendingDebounce: (() => void) | null = null
  let activeController: AbortController | null = null

  function isUnauthorizedError(error: unknown): error is WebUiRequestError {
    return Boolean(error && typeof error === 'object' && 'status' in error && error.status === 401)
  }

  function clearDebounceTimer(): void {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    if (resolvePendingDebounce) {
      const resolve = resolvePendingDebounce
      resolvePendingDebounce = null
      resolve()
    }
  }

  function abortActiveRequest(): void {
    if (activeController) {
      activeController.abort()
      activeController = null
    }
  }

  function cancelPendingPreview(): void {
    requestSeq += 1
    clearDebounceTimer()
    abortActiveRequest()
  }

  async function fetchCronPreview(value: string): Promise<void> {
    requestSeq += 1
    const currentRequestSeq = requestSeq
    abortActiveRequest()

    if (!value) {
      cronPreview.value = { value: '', runs: [], error: '', loading: false }
      return
    }

    const controller = typeof AbortController === 'function' ? new AbortController() : null
    activeController = controller
    cronPreview.value = { value, runs: [], error: '', loading: true }
    try {
      const data = await requestJson<{ runs?: string[] }>(
        `/api/cron-preview?value=${encodeURIComponent(value)}`,
        controller ? { signal: controller.signal } : {},
      )
      if (requestSeq !== currentRequestSeq) {
        return
      }
      cronPreview.value = { value, runs: data.runs || [], error: '', loading: false }
    } catch (error) {
      if (requestSeq !== currentRequestSeq || isAbortError(error)) {
        return
      }
      if (isUnauthorizedError(error)) {
        cronPreview.value = { value, runs: [], error: '', loading: false }
        return
      }
      cronPreview.value = { value, runs: [], error: getErrorMessage(error), loading: false }
    } finally {
      if (activeController === controller) {
        activeController = null
      }
    }
  }

  function loadCronPreview(): Promise<void> {
    clearDebounceTimer()
    const value = getRawValue().trim()

    if (!value) {
      requestSeq += 1
      abortActiveRequest()
      cronPreview.value = { value: '', runs: [], error: '', loading: false }
      return Promise.resolve()
    }

    return new Promise((resolve) => {
      resolvePendingDebounce = resolve
      debounceTimer = setTimeout(() => {
        debounceTimer = null
        resolvePendingDebounce = null
        void fetchCronPreview(getRawValue().trim()).finally(resolve)
      }, debounceMs)
    })
  }

  function ensureCronPreview(): Promise<void> {
    clearDebounceTimer()
    const value = getRawValue().trim()
    const preview = cronPreview.value
    if (preview.value !== value || (!preview.loading && !preview.error && !preview.runs.length)) {
      return fetchCronPreview(value)
    }
    return Promise.resolve()
  }

  if (getCurrentScope()) {
    onScopeDispose(() => {
      cancelPendingPreview()
    })
  }

  const cronPreviewText = computed(() => {
    const preview = cronPreview.value
    if (!preview.value) {
      return ''
    }
    if (preview.loading) {
      return ''
    }
    if (preview.error) {
      return `cron 校验失败：${preview.error}`
    }
    if (!preview.runs.length) {
      return '暂未生成未来执行时间。'
    }
    return ''
  })

  return {
    cronPreview,
    cronPreviewText,
    ensureCronPreview,
    loadCronPreview,
  }
}
