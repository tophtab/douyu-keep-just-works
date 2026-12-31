import { getFansList } from '../core/api'
import { errorMessage } from '../core/errors'
import { executeCollectGiftJob, executeDoubleCardJob, executeExpiringGiftJob, executeKeepaliveJob, executeYubaCheckInJob } from '../core/job'
import type { DoubleCardJobOptions } from '../core/double-card-job'
import type { GiftSendHooks } from '../core/job-gift-utils'
import type { DockerConfig, DoubleCardConfig, ExpiringGiftConfig, Fans, JobConfig, TaskRunRecord, YubaCheckInConfig } from '../core/types'
import type { StatusCacheScope } from './runtime-cache'
import { MAIN_DOUYU_URL, YUBA_DOUYU_URL } from './runtime-constants'
import type { CookieRecoverySnapshot } from './runtime-cookie-recovery'
import { getTaskLabel, getTaskNotConfiguredMessage, createTaskRecord, getTriggerableTaskConfig } from './task-metadata'
import type { TaskType } from './task-metadata'
import { recordTaskRun, sendTaskRunCard } from './runtime-notify'
import { buildIntimacySnapshot, diffIntimacy, snapshotIntimacy } from './runtime-fans-intimacy'
import type { IntimacySnapshot } from './runtime-fans-intimacy'

type TaskLoggerMap = Record<TaskType, (message: string) => void>

type TaskLockRunner = (
  type: TaskType,
  runTask: () => Promise<void>,
  options: {
    onBusy: 'skip' | 'throw'
    busyMessage: string
  },
) => Promise<boolean>

export interface RuntimeTaskRunnerDeps {
  taskLoggers: TaskLoggerMap
  resolveCookieForUrl: (targetUrl: string) => string
  refreshCookieSourceAfterFailure: (
    error: unknown,
    context: string,
    failedCookies?: CookieRecoverySnapshot,
  ) => Promise<boolean>
  runAndInvalidateStatusCache: (scope: StatusCacheScope, runTask: () => Promise<void>) => Promise<void>
  runTaskWithLock: TaskLockRunner
}

const manualTriggerOptions = {
  onBusy: 'throw' as const,
  busyMessage: '任务正在执行中，请稍后再试',
}

/**
 * 会真正送出礼物的任务。只有这些任务需要读粉丝牌算亲密度增量；
 * 领取、鱼吧签到不发礼物，多读一次只是浪费请求。
 */
const GIFT_TASK_TYPES = new Set<TaskType>(['expiringGift', 'doubleCard', 'keepalive'])

/**
 * 读取亲密度快照。cookie 解析失败、网络失败都只返回 null。
 * 亲密度只是附加信息：既不能阻止任务执行，也不能阻止失败记录落盘，
 * 更不能把原始任务错误替换成「请先配置 cookie」。
 */
async function safeSnapshotIntimacy(resolveCookie: () => string): Promise<IntimacySnapshot | null> {
  try {
    return await snapshotIntimacy(resolveCookie())
  } catch {
    return null
  }
}

interface GiftTaskExecutionHooks {
  createJobOptions: (cookie: string) => DoubleCardJobOptions
}

type RuntimeTaskRunner = (
  config: DockerConfig[TaskType],
  deps: RuntimeTaskRunnerDeps,
  giftHooks?: GiftTaskExecutionHooks,
) => Promise<void>

const runtimeTaskRunners: Record<TaskType, RuntimeTaskRunner> = createTaskRecord(type => async (config, deps, giftHooks) => {
  switch (type) {
    case 'collectGift':
      await runCollectGiftTask(deps)
      return
    case 'keepalive':
      await runKeepaliveTask(config as JobConfig, deps, giftHooks)
      return
    case 'doubleCard':
      await runDoubleCardTask(config as DoubleCardConfig, deps, giftHooks)
      return
    case 'expiringGift':
      await runExpiringGiftTask(config as ExpiringGiftConfig, deps, giftHooks)
      return
    case 'yubaCheckIn':
      await runYubaCheckInTask(config as YubaCheckInConfig, deps)
  }
})

async function triggerConfiguredTask<TConfig>(options: {
  config: TConfig | null | undefined
  deps: RuntimeTaskRunnerDeps
  runTask: (config: TConfig) => Promise<void>
  taskType: TaskType
}): Promise<void> {
  if (!options.config) {
    throw new Error(getTaskNotConfiguredMessage(options.taskType))
  }

  await options.deps.runTaskWithLock(options.taskType, async () => {
    options.deps.taskLoggers[options.taskType]('手动触发执行...')
    await options.runTask(options.config as TConfig)
  }, manualTriggerOptions)
}

function dispatchManualTaskNotification(record: TaskRunRecord): void {
  void sendTaskRunCard(record, 'manual').then((result) => {
    if (!result.ok && result.error && !result.error.includes('未配置')) {
      console.error(`[通知] 手动任务推送失败: ${result.error}`)
    }
  }).catch((error: unknown) => {
    console.error(`[通知] 手动任务推送异常: ${errorMessage(error)}`)
  })
}

export async function runRuntimeTask(
  type: TaskType,
  config: DockerConfig[TaskType],
  deps: RuntimeTaskRunnerDeps,
  trigger: 'manual' | 'scheduled' = 'scheduled',
): Promise<void> {
  const startedAt = new Date().toISOString()
  const collected: string[] = []
  const recordingDeps: RuntimeTaskRunnerDeps = {
    ...deps,
    taskLoggers: {
      ...deps.taskLoggers,
      [type]: (message: string) => {
        deps.taskLoggers[type](message)
        collected.push(message)
        if (collected.length > 40) {
          collected.shift()
        }
      },
    },
  }

  // 送礼类任务：按需在首次读粉丝牌/首次送礼前抓一次前置快照，实际送出礼物且前置快照有效时再抓后置快照算增量
  const trackIntimacy = GIFT_TASK_TYPES.has(type)
  let beforeSnapshotCookie: string | null = null
  let beforeFansPromise: Promise<Fans[]> | null = null
  let beforeIntimacy: IntimacySnapshot | null = null
  let sentAnyGift = false

  const loadBeforeFans = (cookie: string): Promise<Fans[]> => {
    if (beforeFansPromise === null || (!sentAnyGift && beforeSnapshotCookie !== cookie)) {
      beforeSnapshotCookie = cookie
      beforeIntimacy = null
      const request = getFansList(cookie).then((fans) => {
        if (beforeSnapshotCookie === cookie) {
          beforeIntimacy = buildIntimacySnapshot(fans)
        }
        return fans
      })
      request.catch(() => {})
      beforeFansPromise = request
    }
    return beforeFansPromise
  }

  const giftHooks: GiftTaskExecutionHooks | undefined = trackIntimacy
    ? {
        createJobOptions: (cookie: string): DoubleCardJobOptions => ({
          loadFansList: () => loadBeforeFans(cookie),
          onBeforeSend: async () => {
            try {
              await loadBeforeFans(cookie)
            } catch {
              // 亲密度快照失败不影响送礼执行
            }
          },
          onGiftSent: (count: number) => {
            if (count > 0) {
              sentAnyGift = true
            }
          },
        }),
      }
    : undefined

  const computeIntimacyAfterRun = async () => {
    if (!trackIntimacy) {
      return undefined
    }
    if (!sentAnyGift || beforeIntimacy === null) {
      return []
    }
    return diffIntimacy(beforeIntimacy, await safeSnapshotIntimacy(() => deps.resolveCookieForUrl(MAIN_DOUYU_URL)))
  }

  try {
    await executeRuntimeTask(type, config, recordingDeps, giftHooks)
    const intimacy = await computeIntimacyAfterRun()
    const record = recordTaskRun({ type, ok: true, startedAt, logs: collected, intimacy })
    // 定时任务只记录，等每日汇总统一发；手动触发后台推送单次结果，不阻塞锁释放和 HTTP 响应
    if (trigger === 'manual') {
      dispatchManualTaskNotification(record)
    }
  } catch (error: unknown) {
    const intimacy = await computeIntimacyAfterRun()
    const record = recordTaskRun({ type, ok: false, startedAt, error, logs: collected, intimacy })
    if (trigger === 'manual') {
      dispatchManualTaskNotification(record)
    }
    throw error
  }
}

function captureTaskCookies(resolveCookieForUrl: (targetUrl: string) => string): CookieRecoverySnapshot {
  let main = ''
  let yuba = ''
  try {
    main = resolveCookieForUrl(MAIN_DOUYU_URL)
  } catch {
    main = ''
  }
  try {
    yuba = resolveCookieForUrl(YUBA_DOUYU_URL)
  } catch {
    yuba = ''
  }
  return { main, yuba }
}

async function executeRuntimeTask(
  type: TaskType,
  config: DockerConfig[TaskType],
  deps: RuntimeTaskRunnerDeps,
  giftHooks?: GiftTaskExecutionHooks,
): Promise<void> {
  const failedCookies = captureTaskCookies(deps.resolveCookieForUrl)
  try {
    await runtimeTaskRunners[type](config, deps, giftHooks)
  } catch (error: unknown) {
    const refreshed = await deps.refreshCookieSourceAfterFailure(error, getTaskLabel(type), failedCookies)
    if (!refreshed) {
      throw error
    }

    deps.taskLoggers[type]('登录凭证恢复完成，重试本次任务...')
    await runtimeTaskRunners[type](config, deps, giftHooks)
  }
}

export async function triggerRuntimeTask(
  type: TaskType,
  config: DockerConfig | null,
  hasSendRooms: (config: JobConfig | DoubleCardConfig | ExpiringGiftConfig | null | undefined) => boolean,
  deps: RuntimeTaskRunnerDeps,
): Promise<void> {
  const taskConfig = getTriggerableTaskConfig(config, type, hasSendRooms)
  await triggerConfiguredTask({
    config: taskConfig,
    deps,
    taskType: type,
    runTask: async resolvedConfig => await runRuntimeTask(type, resolvedConfig, deps, 'manual'),
  })
}

export async function runCollectGiftTask(deps: RuntimeTaskRunnerDeps): Promise<void> {
  const cookie = deps.resolveCookieForUrl(MAIN_DOUYU_URL)
  await deps.runAndInvalidateStatusCache('fans', async () => {
    await executeCollectGiftJob(cookie, deps.taskLoggers.collectGift)
  })
}

export async function runKeepaliveTask(
  config: JobConfig,
  deps: RuntimeTaskRunnerDeps,
  giftHooks?: GiftTaskExecutionHooks,
): Promise<void> {
  const cookie = deps.resolveCookieForUrl(MAIN_DOUYU_URL)
  const options: GiftSendHooks | undefined = giftHooks?.createJobOptions(cookie)
  await deps.runAndInvalidateStatusCache('fans', async () => {
    await executeKeepaliveJob(config, cookie, deps.taskLoggers.keepalive, options)
  })
}

export async function runDoubleCardTask(
  config: DoubleCardConfig,
  deps: RuntimeTaskRunnerDeps,
  giftHooks?: GiftTaskExecutionHooks,
): Promise<void> {
  const cookie = deps.resolveCookieForUrl(MAIN_DOUYU_URL)
  const options: DoubleCardJobOptions | undefined = giftHooks?.createJobOptions(cookie)
  await deps.runAndInvalidateStatusCache('fans', async () => {
    await executeDoubleCardJob(config, cookie, deps.taskLoggers.doubleCard, options)
  })
}

export async function runExpiringGiftTask(
  config: ExpiringGiftConfig,
  deps: RuntimeTaskRunnerDeps,
  giftHooks?: GiftTaskExecutionHooks,
): Promise<void> {
  const cookie = deps.resolveCookieForUrl(MAIN_DOUYU_URL)
  const options: GiftSendHooks | undefined = giftHooks?.createJobOptions(cookie)
  await deps.runAndInvalidateStatusCache('fans', async () => {
    await executeExpiringGiftJob(config, cookie, deps.taskLoggers.expiringGift, options)
  })
}

export async function runYubaCheckInTask(config: YubaCheckInConfig, deps: RuntimeTaskRunnerDeps): Promise<void> {
  const mainCookie = deps.resolveCookieForUrl(MAIN_DOUYU_URL)
  const yubaCookie = deps.resolveCookieForUrl(YUBA_DOUYU_URL)
  await deps.runAndInvalidateStatusCache('yuba', async () => {
    await executeYubaCheckInJob(config, yubaCookie, mainCookie, deps.taskLoggers.yubaCheckIn)
  })
}
