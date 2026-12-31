import type { CookieDiagnostics, DockerConfig, Fans, FansStatusResponse, LoginCookiesConfig, PassportQrLoginPublicStatus, PushReportSnapshot, YubaStatusResponse } from '../core/types'
import type { WebPasswordStore } from './auth-password'
import type { DockerConfigUpdate } from './config-store'
import type { LogDeltaResponse, LogEntry } from './logger'
import type { TaskType } from './task-metadata'

export interface JobStatus {
  running: boolean
  lastRun: string | null
  nextRun: string | null
}

export interface CacheRefreshOptions {
  forceRefresh?: boolean
}

export interface AppContext {
  /** WebUI 登录密码存储（改密后立即生效，落盘 config/auth.json） */
  passwordStore: WebPasswordStore
  getConfig(): DockerConfig | null
  saveCookie(cookies: Pick<LoginCookiesConfig, 'main' | 'yuba'>): Promise<void>
  saveTaskConfig(config: DockerConfigUpdate): Promise<{ config: DockerConfig; fans: Fans[] }>
  syncWithFans(): Promise<{ config: DockerConfig; fans: Fans[] }>
  getStatus(): { collectGift: JobStatus; keepalive: JobStatus; doubleCard: JobStatus; expiringGift: JobStatus; yubaCheckIn: JobStatus }
  getLogs(): LogEntry[]
  getLogsSince?(cursor?: string): LogDeltaResponse
  getLogsForDay(day: string): Promise<LogEntry[]>
  listLogDays(): Promise<string[]>
  clearLogs(): Promise<void>
  inspectCookieSource(): Promise<CookieDiagnostics>
  startPassportQrLogin(): Promise<PassportQrLoginPublicStatus>
  getPassportQrLoginStatus(): PassportQrLoginPublicStatus | null
  pollPassportQrLogin(): Promise<PassportQrLoginPublicStatus>
  cancelPassportQrLogin(): PassportQrLoginPublicStatus | null
  retryPassportQrLoginYuba(): Promise<PassportQrLoginPublicStatus>
  triggerTask(type: TaskType): Promise<void>
  fetchFans(options?: CacheRefreshOptions): Promise<Fans[]>
  fetchFansStatusBase(options?: CacheRefreshOptions): Promise<FansStatusResponse>
  fetchFansStatusDetails(options?: CacheRefreshOptions): Promise<FansStatusResponse>
  fetchFansStatus(options?: CacheRefreshOptions): Promise<FansStatusResponse>
  fetchYubaStatus(options?: CacheRefreshOptions): Promise<YubaStatusResponse>
  getPushReportSnapshot(): Promise<PushReportSnapshot> | PushReportSnapshot
  sendPushReportNow(): Promise<{ ok: boolean, error?: string }>
  sendPushTest(): Promise<{ ok: boolean, error?: string }>
}
