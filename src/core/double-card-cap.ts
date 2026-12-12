import { getCookieValue, getFansList } from './api'
import { errorMessage } from './errors'
import { fetchFanCapsViaWs } from './fans-cap'
import { getFollowedRooms, getWatchHistory, isRoomLive, selectProbeCandidates } from './room-discovery'
import type { Logger } from './types'

export interface FanCapSnapshot {
  /** 房间 → 当日真实上限（mafim / 100） */
  caps: Record<string, number>
  /** 房间 → 当日已获亲密度 */
  today: Record<string, number>
}

/** mafim 按天缓存：同一天后续运行只刷新 today，不再连 WS。 */
const capCache = new Map<string, Record<string, number>>()

export function clearFanCapCache(): void {
  capCache.clear()
}

function shanghaiDateKey(now: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(now))
}

async function loadFansToday(cookie: string, log: Logger): Promise<Record<string, number>> {
  try {
    const fans = await getFansList(cookie)
    return Object.fromEntries(fans.map(fan => [String(fan.roomId), fan.today]))
  } catch (error) {
    log(`读取粉丝牌今日已获失败: ${errorMessage(error)}`)
    return {}
  }
}

async function discoverProbeRoom(options: {
  cookie: string
  log: Logger
  excludeRoomIds: number[]
}): Promise<number | null> {
  const { cookie, log, excludeRoomIds } = options

  const followed = await getFollowedRooms(cookie).catch((error: unknown) => {
    log(`获取关注列表失败: ${errorMessage(error)}`)
    return []
  })
  const history = await getWatchHistory(cookie).catch((error: unknown) => {
    log(`获取观看历史失败: ${errorMessage(error)}`)
    return []
  })
  log(`上限探测: 关注 ${followed.length}，直播中 ${followed.filter(room => room.showStatus === 1).length}，历史 ${history.length}`)

  const candidates = selectProbeCandidates({ followed, history, excludeRoomIds })
  if (candidates.length === 0) {
    log('上限探测: 没有符合条件的探测房间，本次按原有逻辑分配')
    return null
  }

  for (const roomId of candidates.slice(0, 3)) {
    try {
      if (await isRoomLive(roomId)) {
        return roomId
      }
    } catch (error) {
      log(`探测房间${roomId}直播状态读取失败: ${errorMessage(error)}`)
    }
  }
  log('上限探测: 候选房间均未在直播，本次按原有逻辑分配')
  return null
}

/**
 * 读取当日上限快照：
 * - 当天首次：关注列表 + 观看历史选探测房间 → 弹幕 `blst` 读全部粉丝牌上限，缓存 cap
 * - 当天后续：用粉丝牌列表的 today + 缓存 cap，不再连 WS
 * 任何必要数据不可用都返回 null，调用方回退原有分配。
 */
export async function scanFanCapSnapshot(options: {
  cookie: string
  log: Logger
  excludeRoomIds?: number[]
  now?: number
}): Promise<FanCapSnapshot | null> {
  const { cookie, log, excludeRoomIds = [], now = Date.now() } = options
  const cacheKey = `${shanghaiDateKey(now)}|${getCookieValue(cookie, 'acf_uid') || ''}`
  const fansToday = await loadFansToday(cookie, log)
  const cachedCaps = capCache.get(cacheKey)
  if (cachedCaps) {
    if (Object.keys(fansToday).length === 0) {
      log('使用当天缓存的上限，但今日已获读取失败，本次按原有逻辑分配')
      return null
    }
    log('使用当天缓存的上限，今日已获取粉丝牌列表')
    return { caps: cachedCaps, today: fansToday }
  }

  const probeRoomId = await discoverProbeRoom({ cookie, log, excludeRoomIds })
  if (probeRoomId === null) {
    return null
  }
  log(`上限探测房间: ${probeRoomId}`)

  let entries
  try {
    entries = await fetchFanCapsViaWs({ cookie, roomId: probeRoomId, log })
  } catch (error) {
    log(`上限探测失败，本次按原有逻辑分配: ${errorMessage(error)}`)
    return null
  }

  const caps: Record<string, number> = {}
  const today: Record<string, number> = { ...fansToday }
  for (const entry of entries) {
    if (entry.cap > 0) {
      caps[String(entry.roomId)] = entry.cap
    }
    if (today[String(entry.roomId)] === undefined) {
      today[String(entry.roomId)] = entry.today
    }
  }
  log(`上限探测: 读取到 ${entries.length} 个粉丝牌上限`)
  if (Object.keys(caps).length === 0) {
    log('上限探测: 没有读到可用上限，本次按原有逻辑分配')
    return null
  }

  capCache.set(cacheKey, caps)
  return { caps, today }
}
