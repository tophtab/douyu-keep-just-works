import { computed, onBeforeUnmount, watch } from 'vue'
import { buildLoginStatus, buildPassportQrLoginText } from './cookie-source-copy'
import {
  cancelPassportQrLogin,
  checkCookieSource,
  pollPassportQrLogin,
  refreshCookieDiagnostics,
  retryPassportQrLoginYuba,
  saveCookie,
  startPassportQrLogin,
} from './cookie-source-actions'
import {
  applyRawConfig,
  clearCookieDiagnostics,
  mainCookie,
  passportCookie,
  passportQrLogin,
  passportQrLoginBusy,
  yubaCookie,
} from './cookie-source-state'
import { rawConfig } from './resource-config'

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.hidden
}

function getNormalizedCookieKey(config: { loginCookies?: { passport?: string, main?: string, yuba?: string } }): string {
  const loginCookies = config.loginCookies
  return JSON.stringify([
    String(loginCookies?.passport || '').trim(),
    String(loginCookies?.main || '').trim(),
    String(loginCookies?.yuba || '').trim(),
  ])
}

export function useCookieLoginPage() {
  let passportQrPollingTimer: ReturnType<typeof window.setTimeout> | null = null
  let passportQrPollingActive = false
  const loginStatus = computed(() => buildLoginStatus())
  const passportQrLoginText = computed(() => buildPassportQrLoginText(passportQrLogin.value))
  const shouldPollPassportQrLogin = computed(() => Boolean(passportQrLogin.value && !passportQrLogin.value.finished))

  function stopPassportQrPolling(): void {
    passportQrPollingActive = false
    if (passportQrPollingTimer !== null) {
      window.clearTimeout(passportQrPollingTimer)
      passportQrPollingTimer = null
    }
  }

  function scheduleNextPassportQrPoll(): void {
    if (!passportQrPollingActive || !shouldPollPassportQrLogin.value || isDocumentHidden() || passportQrPollingTimer !== null) {
      return
    }
    passportQrPollingTimer = window.setTimeout(() => {
      passportQrPollingTimer = null
      void runPassportQrPollTick()
    }, 2000)
  }

  async function runPassportQrPollTick(): Promise<void> {
    if (!passportQrPollingActive || !shouldPollPassportQrLogin.value || isDocumentHidden()) {
      return
    }
    await pollPassportQrLogin()
    if (!shouldPollPassportQrLogin.value) {
      stopPassportQrPolling()
      return
    }
    scheduleNextPassportQrPoll()
  }

  function ensurePassportQrPolling(): void {
    if (!shouldPollPassportQrLogin.value || isDocumentHidden()) {
      stopPassportQrPolling()
      return
    }
    passportQrPollingActive = true
    scheduleNextPassportQrPoll()
  }

  function handleVisibilityChange(): void {
    if (isDocumentHidden()) {
      stopPassportQrPolling()
      return
    }
    if (shouldPollPassportQrLogin.value) {
      passportQrPollingActive = true
      void runPassportQrPollTick()
    }
  }

  async function startPassportLogin(): Promise<void> {
    await startPassportQrLogin()
  }

  async function retryPassportYubaLogin(): Promise<void> {
    await retryPassportQrLoginYuba()
  }

  async function cancelPassportLogin(): Promise<void> {
    await cancelPassportQrLogin()
    stopPassportQrPolling()
  }

  let lastDiagnosticsCookieKey: string | null = null

  watch(rawConfig, (config) => {
    applyRawConfig(config)
    if (!config) {
      lastDiagnosticsCookieKey = null
      clearCookieDiagnostics()
      return
    }
    const nextCookieKey = getNormalizedCookieKey(config)
    if (nextCookieKey === lastDiagnosticsCookieKey) {
      return
    }
    lastDiagnosticsCookieKey = nextCookieKey
    void refreshCookieDiagnostics().then((result) => {
      if (!result && lastDiagnosticsCookieKey === nextCookieKey) {
        lastDiagnosticsCookieKey = null
      }
    })
  }, { immediate: true })
  watch(shouldPollPassportQrLogin, () => {
    ensurePassportQrPolling()
  }, { immediate: true })
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }
  onBeforeUnmount(() => {
    stopPassportQrPolling()
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  })

  return {
    cancelPassportLogin,
    checkCookieSource,
    loginStatus,
    mainCookie,
    passportCookie,
    passportQrLogin,
    passportQrLoginBusy,
    passportQrLoginText,
    retryPassportYubaLogin,
    saveCookie,
    startPassportLogin,
    yubaCookie,
  }
}
