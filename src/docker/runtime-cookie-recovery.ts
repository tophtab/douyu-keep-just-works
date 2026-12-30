import { getCookieValue } from '../core/api'
import { fetchDouyuYubaCookiesWithPassport, refreshDouyuMainCookiesWithSafeAuth } from '../core/douyu-passport'
import { errorMessage } from '../core/errors'
import type { DockerConfig } from '../core/types'
import { isCookieCredentialMessage } from './server-errors'

const LOCAL_MAIN_RECOVERY_REQUIRED_KEYS = [
  'acf_uid',
  'dy_did',
  'acf_auth',
  'acf_stk',
  'acf_ltkid',
  'acf_username',
  'acf_biz',
  'acf_ct',
]

export type CookieSnapshotValidator = (mainCookie: string) => Promise<void>
export type CookieRecoveryLogger = (message: string) => void

export interface CredentialSnapshotRecoveryResult {
  recovered: boolean
  refreshedBy: 'safeAuth' | null
  reason: string
}

export interface CookieRecoverySnapshot {
  main: string
  yuba: string
}

export interface CredentialSnapshotRecoveryDeps {
  getCurrentMainCookie(): string
  getCurrentYubaCookie(): string
  getManualPassportCookie(): string
  persistManualCookieSnapshot(mainCookie: string, yubaCookie: string): DockerConfig | Promise<DockerConfig>
  validateMainCookie: CookieSnapshotValidator
  log: CookieRecoveryLogger
  recoverYubaCookie?: boolean
}

export interface DockerRuntimeCookieRecoveryDeps {
  hasLocalPassportCookie: () => boolean
  getCurrentCookies?: () => CookieRecoverySnapshot
  recoverCredentialSnapshot: (options: {
    validateMainCookie: CookieSnapshotValidator
    log: CookieRecoveryLogger
    recoverYubaCookie?: boolean
  }) => Promise<CredentialSnapshotRecoveryResult>
  validateMainCookie: CookieSnapshotValidator
  logSystem: CookieRecoveryLogger
}

interface PassportRecoveryMaterial {
  cookie: string
  ltp0: string
  dyDid?: string
}

function shouldRecoverYubaCookie(message: string, context: string): boolean {
  return context.includes('鱼吧')
    || message.includes('鱼吧')
    || message.includes('acf_yb_t')
    || message.includes('dy-token')
}

export class DockerRuntimeCookieRecoveryService {
  private activeRecovery: {
    recoverYubaCookie: boolean
    promise: Promise<boolean>
  } | null = null

  constructor(private readonly deps: DockerRuntimeCookieRecoveryDeps) {}

  async refreshCookieSourceAfterFailure(
    error: unknown,
    context: string,
    failedCookies?: CookieRecoverySnapshot,
  ): Promise<boolean> {
    const message = errorMessage(error)
    if (!isCookieCredentialMessage(message) || !this.deps.hasLocalPassportCookie()) {
      return false
    }

    const recoverYubaCookie = shouldRecoverYubaCookie(message, context)

    while (true) {
      if (this.hasScopedCookieChanged(recoverYubaCookie, failedCookies)) {
        return true
      }

      if (this.activeRecovery) {
        const active = this.activeRecovery
        if (!recoverYubaCookie || active.recoverYubaCookie) {
          return await active.promise
        }

        const mainRecovered = await active.promise
        if (!mainRecovered) {
          return false
        }
        continue
      }

      const promise = this.executeRecovery(context, recoverYubaCookie).finally(() => {
        if (this.activeRecovery?.promise === promise) {
          this.activeRecovery = null
        }
      })
      this.activeRecovery = {
        recoverYubaCookie,
        promise,
      }
      return await promise
    }
  }

  async runWithCookieSourceRetry<T>(context: string, run: () => Promise<T>): Promise<T> {
    const failedCookies = this.deps.getCurrentCookies?.()
    try {
      return await run()
    } catch (error: unknown) {
      const refreshed = await this.refreshCookieSourceAfterFailure(error, context, failedCookies)
      if (!refreshed) {
        throw error
      }
      return await run()
    }
  }

  private hasScopedCookieChanged(recoverYubaCookie: boolean, failedCookies?: CookieRecoverySnapshot): boolean {
    if (!failedCookies || !this.deps.getCurrentCookies) {
      return false
    }

    const currentCookies = this.deps.getCurrentCookies()
    if (recoverYubaCookie) {
      const currentYuba = currentCookies.yuba.trim()
      return Boolean(currentYuba) && currentYuba !== failedCookies.yuba.trim()
    }

    const currentMain = currentCookies.main.trim()
    return Boolean(currentMain) && currentMain !== failedCookies.main.trim()
  }

  private async executeRecovery(context: string, recoverYubaCookie: boolean): Promise<boolean> {
    try {
      this.deps.logSystem(`${context}检测到登录凭证可能失效，正在尝试恢复后重试`)
      const result = await this.deps.recoverCredentialSnapshot({
        validateMainCookie: this.deps.validateMainCookie,
        log: this.deps.logSystem,
        recoverYubaCookie,
      })
      this.deps.logSystem(result.reason)
      return result.recovered
    } catch (syncError: unknown) {
      this.deps.logSystem(`登录凭证恢复失败: ${errorMessage(syncError)}`)
      return false
    }
  }
}

async function validateRecoveredMainCookie(mainCookie: string, validateMainCookie: CookieSnapshotValidator): Promise<{
  valid: boolean
  reason: string
}> {
  const missingKeys = LOCAL_MAIN_RECOVERY_REQUIRED_KEYS.filter(name => !getCookieValue(mainCookie, name))
  if (missingKeys.length > 0) {
    return {
      valid: false,
      reason: `主站 Cookie 缺少 ${missingKeys.join(', ')}`,
    }
  }

  try {
    await validateMainCookie(mainCookie)
    return {
      valid: true,
      reason: 'ok',
    }
  } catch (error: unknown) {
    return {
      valid: false,
      reason: error instanceof Error ? error.message : String(error),
    }
  }
}

function readPassportRecoveryMaterial(cookie: string): PassportRecoveryMaterial | null {
  const normalizedCookie = cookie.trim()
  const ltp0 = getCookieValue(normalizedCookie, 'LTP0')
  if (!ltp0) {
    return null
  }

  return {
    cookie: normalizedCookie,
    ltp0,
    dyDid: getCookieValue(normalizedCookie, 'dy_did'),
  }
}

async function recoverYubaCookieWithPassport(deps: CredentialSnapshotRecoveryDeps, passportMaterial: PassportRecoveryMaterial, mainCookie: string): Promise<{
  recovered: boolean
  yubaCookie: string
  reason: string
}> {
  const dyDid = passportMaterial.dyDid || getCookieValue(mainCookie, 'dy_did')
  const passportCookie = dyDid ? ensureCookieHasDyDid(passportMaterial.cookie, dyDid) : passportMaterial.cookie

  try {
    const yubaResult = await fetchDouyuYubaCookiesWithPassport({
      passportCookie,
      mainCookie,
    })
    deps.log(`鱼吧 SSO 已使用手填 passport Cookie 返回鱼吧登录字段: ${yubaResult.returnedKeys.join(', ')}`)
    return {
      recovered: true,
      yubaCookie: yubaResult.yubaCookie,
      reason: '鱼吧 SSO 刷新后的鱼吧 Cookie 已通过字段校验',
    }
  } catch (error: unknown) {
    return {
      recovered: false,
      yubaCookie: deps.getCurrentYubaCookie() || mainCookie,
      reason: `鱼吧 SSO 恢复失败，保留当前鱼吧 Cookie: ${errorMessage(error)}`,
    }
  }
}

function resolvePassportRecoveryMaterial(deps: CredentialSnapshotRecoveryDeps): PassportRecoveryMaterial | null {
  const manualPassportCookie = deps.getManualPassportCookie().trim()
  return manualPassportCookie ? readPassportRecoveryMaterial(manualPassportCookie) : null
}

function ensureCookieHasDyDid(cookie: string, dyDid: string): string {
  if (getCookieValue(cookie, 'dy_did')) {
    return cookie
  }
  return cookie.trim() ? `dy_did=${dyDid}; ${cookie.trim()}` : `dy_did=${dyDid}`
}

interface MainCookieStageResult {
  mainCookie: string
  result: CredentialSnapshotRecoveryResult | null
}

interface RefreshedMainCookieStageResult extends MainCookieStageResult {
  passportMaterial: PassportRecoveryMaterial | null
  refreshedBy: CredentialSnapshotRecoveryResult['refreshedBy']
}

async function validateLocalMainCookieStage(
  deps: CredentialSnapshotRecoveryDeps,
  shouldRecoverYuba: boolean,
): Promise<MainCookieStageResult> {
  const mainCookie = deps.getCurrentMainCookie().trim()
  if (!mainCookie) {
    return { mainCookie: '', result: null }
  }

  const validation = await validateRecoveredMainCookie(mainCookie, deps.validateMainCookie)
  if (!validation.valid) {
    deps.log(`本地主站 Cookie 仍不可用: ${validation.reason}`)
    return { mainCookie: '', result: null }
  }

  return {
    mainCookie,
    result: shouldRecoverYuba
      ? null
      : {
          recovered: true,
          refreshedBy: null,
          reason: '本地主站 Cookie 已通过验证',
        },
  }
}

async function refreshMainCookieWithPassportStage(deps: CredentialSnapshotRecoveryDeps): Promise<RefreshedMainCookieStageResult> {
  const passportMaterial = resolvePassportRecoveryMaterial(deps)
  if (!passportMaterial) {
    return {
      mainCookie: '',
      passportMaterial: null,
      refreshedBy: null,
      result: {
        recovered: false,
        refreshedBy: null,
        reason: '手填 passport Cookie 未配置或缺少 LTP0，无法执行 safeAuth',
      },
    }
  }

  const dyDid = passportMaterial.dyDid || getCookieValue(deps.getCurrentMainCookie(), 'dy_did')
  if (!dyDid) {
    return {
      mainCookie: '',
      passportMaterial,
      refreshedBy: null,
      result: {
        recovered: false,
        refreshedBy: null,
        reason: 'passport Cookie 和主站 Cookie 均缺少 dy_did，无法执行 safeAuth',
      },
    }
  }

  const safeAuthResult = await refreshDouyuMainCookiesWithSafeAuth({
    mainCookie: ensureCookieHasDyDid(deps.getCurrentMainCookie().trim(), dyDid),
    dyDid,
    ltp0: passportMaterial.ltp0,
  })
  deps.log(`safeAuth 已使用手填 passport Cookie 返回主站登录字段: ${safeAuthResult.returnedKeys.join(', ')}`)

  const validation = await validateRecoveredMainCookie(safeAuthResult.refreshedCookie, deps.validateMainCookie)
  if (!validation.valid) {
    return {
      mainCookie: '',
      passportMaterial,
      refreshedBy: null,
      result: {
        recovered: false,
        refreshedBy: null,
        reason: `safeAuth 后主站 Cookie 仍不可用: ${validation.reason}`,
      },
    }
  }

  return {
    mainCookie: safeAuthResult.refreshedCookie,
    passportMaterial,
    refreshedBy: 'safeAuth',
    result: null,
  }
}

async function completeYubaRecoveryStage(
  deps: CredentialSnapshotRecoveryDeps,
  mainCookie: string,
  refreshedBy: CredentialSnapshotRecoveryResult['refreshedBy'],
  existingPassportMaterial: PassportRecoveryMaterial | null,
): Promise<CredentialSnapshotRecoveryResult> {
  const passportMaterial = existingPassportMaterial || resolvePassportRecoveryMaterial(deps)
  if (!passportMaterial) {
    if (!refreshedBy) {
      return {
        recovered: false,
        refreshedBy: null,
        reason: '手填 passport Cookie 未配置或缺少 LTP0，无法执行鱼吧 SSO',
      }
    }
    const currentYubaCookie = deps.getCurrentYubaCookie() || mainCookie
    await deps.persistManualCookieSnapshot(mainCookie, currentYubaCookie)
    return {
      recovered: true,
      refreshedBy,
      reason: 'safeAuth 刷新后的主站 Cookie 已通过验证；无法执行鱼吧 SSO: 手填 passport Cookie 未配置或缺少 LTP0',
    }
  }

  const yubaRecovery = await recoverYubaCookieWithPassport(deps, passportMaterial, mainCookie)
  deps.log(yubaRecovery.reason)
  if (!yubaRecovery.recovered && !refreshedBy) {
    return {
      recovered: false,
      refreshedBy: null,
      reason: yubaRecovery.reason,
    }
  }

  await deps.persistManualCookieSnapshot(mainCookie, yubaRecovery.yubaCookie)
  return {
    recovered: true,
    refreshedBy,
    reason: yubaRecovery.recovered
      ? `${refreshedBy === 'safeAuth' ? 'safeAuth 刷新后的' : '本地'}主站 Cookie 已通过验证，且鱼吧 SSO 已刷新鱼吧 Cookie`
      : `safeAuth 刷新后的主站 Cookie 已通过验证；${yubaRecovery.reason}`,
  }
}

async function completeMainRecoveryStage(
  deps: CredentialSnapshotRecoveryDeps,
  mainCookie: string,
  refreshedBy: CredentialSnapshotRecoveryResult['refreshedBy'],
): Promise<CredentialSnapshotRecoveryResult> {
  const currentYubaCookie = deps.getCurrentYubaCookie() || mainCookie
  await deps.persistManualCookieSnapshot(mainCookie, currentYubaCookie)
  return {
    recovered: true,
    refreshedBy,
    reason: refreshedBy === 'safeAuth' ? 'safeAuth 刷新后的主站 Cookie 已通过验证' : '本地主站 Cookie 已通过验证',
  }
}

export async function recoverCredentialSnapshot(deps: CredentialSnapshotRecoveryDeps): Promise<CredentialSnapshotRecoveryResult> {
  const shouldRecoverYuba = deps.recoverYubaCookie === true
  const localStage = await validateLocalMainCookieStage(deps, shouldRecoverYuba)
  if (localStage.result) {
    return localStage.result
  }

  let mainCookie = localStage.mainCookie
  let refreshedBy: CredentialSnapshotRecoveryResult['refreshedBy'] = null
  let passportMaterial: PassportRecoveryMaterial | null = null

  if (!mainCookie) {
    const passportStage = await refreshMainCookieWithPassportStage(deps)
    if (passportStage.result) {
      return passportStage.result
    }
    mainCookie = passportStage.mainCookie
    refreshedBy = passportStage.refreshedBy
    passportMaterial = passportStage.passportMaterial
  }

  if (shouldRecoverYuba) {
    return await completeYubaRecoveryStage(deps, mainCookie, refreshedBy, passportMaterial)
  }

  return await completeMainRecoveryStage(deps, mainCookie, refreshedBy)
}
