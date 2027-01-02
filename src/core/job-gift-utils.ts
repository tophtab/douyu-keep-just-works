import { getBackpackStatus, getDid, getGiftNumber, parseDyAndSidFromCookie, sendGift, sleep } from './api'
import { mapWithConcurrency } from './async'
import { errorMessage } from './errors'
import type { BackpackStatus, GiftSendJobs, Logger, SendGiftRequestArgs } from './types'

const ROOM_DID_PREFETCH_CONCURRENCY = 4

export type RoomDidResolver = (roomId: number) => Promise<string>

export function createRoomDidResolver(cookie: string): RoomDidResolver {
  const didByRoom = new Map<number, string>()
  return async (roomId) => {
    const cached = didByRoom.get(roomId)
    if (cached !== undefined) {
      return cached
    }
    const did = await getDid(String(roomId), cookie)
    didByRoom.set(roomId, did)
    return did
  }
}

export async function loadGiftNumber(options: {
  cookie: string
  log: Logger
  prefix?: string
  candidateRoomIds?: number[]
}): Promise<number | null> {
  const { cookie, log, prefix, candidateRoomIds = [] } = options
  if (prefix) {
    log(prefix)
  }

  let number = 0
  try {
    number = await getGiftNumber(cookie, candidateRoomIds)
  } catch (error) {
    log(`获取荧光棒数量失败: ${errorMessage(error)}`)
    return null
  }
  if (number === 0) {
    log('荧光棒数量为0, 结束任务')
  } else {
    log(`荧光棒数量为${number}`)
  }
  return number
}

export async function loadBackpackStatus(options: {
  cookie: string
  log: Logger
  prefix?: string
  candidateRoomIds?: number[]
}): Promise<BackpackStatus | null> {
  const { cookie, log, prefix, candidateRoomIds = [] } = options
  if (prefix) {
    log(prefix)
  }
  try {
    const status = await getBackpackStatus(cookie, candidateRoomIds)
    log(`背包可见礼物行数: ${status.totalRows}，荧光棒数量: ${status.glowStickCount}`)
    return status
  } catch (error) {
    log(`获取背包明细失败: ${errorMessage(error)}`)
    return null
  }
}

export function formatShanghaiTime(value: number): string {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(new Date(value)).replaceAll('/', '-')
}

export interface GiftSendHooks {
  onBeforeSend?: () => Promise<void> | void
  onGiftSent?: (count: number) => void
}

export async function sendGifts(options: {
  jobs: GiftSendJobs
  cookie: string
  log: Logger
  giftLabel?: string
  completionLabel?: string
  resolveDid?: RoomDidResolver
  /** 上限感知分配时传 false：失败数量不转给下一个房间，避免把下一个房间推过上限 */
  carryFailedCounts?: boolean
  onBeforeSend?: () => Promise<void> | void
  onGiftSent?: (count: number) => void
}): Promise<number> {
  const {
    jobs,
    cookie,
    log,
    giftLabel = '荧光棒',
    completionLabel = '任务',
    resolveDid: providedResolveDid,
    carryFailedCounts = true,
    onBeforeSend,
    onGiftSent,
  } = options
  let args: SendGiftRequestArgs
  try {
    args = parseDyAndSidFromCookie(cookie)
  } catch (error: unknown) {
    log(`获取参数失败: ${errorMessage(error)}`)
    return 0
  }

  let failedNumber = 0
  let sentCount = 0
  let beforeSendInvoked = false
  const resolveDid = providedResolveDid || createRoomDidResolver(cookie)
  const sendJobs = Object.values(jobs).filter(item => item.count !== 0)
  const uniqueRoomIds = [...new Set(sendJobs.map(item => item.roomId))]
  const prefetchedDidByRoom = new Map<number, { ok: true; did: string } | { ok: false; error: unknown }>()
  if (uniqueRoomIds.length > 1) {
    await mapWithConcurrency(uniqueRoomIds, ROOM_DID_PREFETCH_CONCURRENCY, async (roomId) => {
      try {
        prefetchedDidByRoom.set(roomId, { ok: true, did: await resolveDid(roomId) })
      } catch (error) {
        prefetchedDidByRoom.set(roomId, { ok: false, error })
      }
    })
  }
  for (const [index, item] of sendJobs.entries()) {
    try {
      item.count += failedNumber
      log(`即将赠送${item.roomId}房间${item.count}个${giftLabel}`)
      const prefetched = prefetchedDidByRoom.get(item.roomId)
      let did: string
      if (prefetched) {
        if (!prefetched.ok) {
          throw prefetched.error
        }
        did = prefetched.did
      } else {
        did = await resolveDid(item.roomId)
      }
      args.did = did
      if (!beforeSendInvoked) {
        beforeSendInvoked = true
        await onBeforeSend?.()
      }
      await sendGift(args, item, cookie)
      sentCount += item.count
      onGiftSent?.(item.count)
      failedNumber = 0
      log(`赠送${item.roomId}房间${item.count}个${giftLabel}成功`)
    } catch (error) {
      if (carryFailedCounts) {
        failedNumber += item.count
        log(`${item.roomId}房间赠送失败: ${error}, ${item.count}个${giftLabel}自动移交给下一个房间`)
      } else {
        log(`${item.roomId}房间赠送失败: ${error}, 保留${item.count}个${giftLabel}（上限模式不转给下一个房间）`)
      }
    }
    if (index < sendJobs.length - 1) {
      await sleep(2000)
    }
  }

  if (failedNumber > 0) {
    log(`${completionLabel}执行完毕, 有${failedNumber}个${giftLabel}未赠送成功`)
  } else {
    log(`${completionLabel}执行完毕`)
  }
  return sentCount
}
