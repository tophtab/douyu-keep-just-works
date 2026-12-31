import { getFansList } from './api'
import { errorMessage } from './errors'
import { fetchFanCapsViaWs } from './fans-cap'
import { getFollowedRooms, getWatchHistory, selectProbeCandidates } from './room-discovery'
import type { Fans, Logger } from './types'

export interface FanCapSnapshot {
  /** 房间 → 当日真实上限（mafim / 100） */
  caps: Record<string, number>
  /** 房间 → 当日已获亲密度 */
  today: Record<string, number>
}

async function loadFansToday(
  cookie: string,
  log: Logger,
  loadFansList?: () => Promise<Fans[]>,
): Promise<Record<string, number>> {
  try {
    const fans = await (loadFansList ? loadFansList() : getFansList(cookie))
    return Object.fromEntries(fans.map(fan => [String(fan.roomId), fan.today]))
  } catch (error) {
    log(`读取粉丝牌今日已获失败: ${errorMessage(error)}`)
    return {}
  }
}

async function discoverProbeRoom(options: {
  cookie: string
  log: Logger
}): Promise<number | null> {
  const { cookie, log } = options

  const history = await getWatchHistory(cookie).catch((error: unknown) => {
    log(`获取观看历史失败: ${errorMessage(error)}`)
    return []
  })
  const historyCandidates = selectProbeCandidates({ followed: [], history })
  if (historyCandidates.history[0] !== undefined) {
    log(`上限探测: 历史 ${history.length}，历史候选 ${historyCandidates.history.length}`)
    return historyCandidates.history[0]
  }

  const followed = await getFollowedRooms(cookie).catch((error: unknown) => {
    log(`获取关注列表失败: ${errorMessage(error)}`)
    return []
  })
  log(`上限探测: 关注 ${followed.length}，直播中 ${followed.filter(room => room.showStatus === 1).length}，历史 ${history.length}`)

  const candidates = selectProbeCandidates({ followed, history })
  log(`上限探测: 历史候选 ${candidates.history.length}，关注候选 ${candidates.followed.length}`)
  const probeRoomId = candidates.history[0] ?? candidates.followed[0]
  if (probeRoomId === undefined) {
    log('上限探测: 没有符合条件的探测房间，本次按原有逻辑分配')
    return null
  }
  return probeRoomId
}

/**
 * 每次双倍任务运行都重新探测一次亲密度上限：
 * 优先观看历史、无候选时再查关注列表选探测房间 → 弹幕 `blst` 读全部粉丝牌上限。
 * 上限会随双倍卡/活动变化，不能沿用当天早先的结果。
 * 任何必要数据不可用都返回 null，调用方回退原有分配。
 */
export async function scanFanCapSnapshot(options: {
  cookie: string
  log: Logger
  requiredRoomIds: string[]
  loadFansList?: () => Promise<Fans[]>
}): Promise<FanCapSnapshot | null> {
  const { cookie, log, requiredRoomIds, loadFansList } = options
  const [fansToday, probeRoomId] = await Promise.all([
    loadFansToday(cookie, log, loadFansList),
    discoverProbeRoom({ cookie, log }),
  ])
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
  if (!hasRequiredToday({ caps, today, requiredRoomIds, log })) {
    return null
  }

  return { caps, today }
}

function hasRequiredToday(options: {
  caps: Record<string, number>
  today: Record<string, number>
  requiredRoomIds: string[]
  log: Logger
}): boolean {
  const { caps, today, requiredRoomIds, log } = options
  for (const roomId of requiredRoomIds) {
    if (caps[roomId] > 0 && !Number.isFinite(today[roomId])) {
      log(`房间${roomId}今日已获亲密度缺失，本次按原有逻辑分配`)
      return false
    }
  }
  return true
}

/**
 * 同一次任务内送礼会改变今日已获亲密度，但亲密度上限不变：
 * 组间只刷新今日已获，不再连弹幕探测上限。
 * 刷新失败返回 null，调用方对该组回退原有分配。
 */
export async function refreshFanCapToday(options: {
  cookie: string
  log: Logger
  snapshot: FanCapSnapshot
  requiredRoomIds: string[]
}): Promise<FanCapSnapshot | null> {
  const { cookie, log, snapshot, requiredRoomIds } = options
  const today = await loadFansToday(cookie, log)
  if (Object.keys(today).length === 0) {
    log('刷新今日已获亲密度失败，本次按原有逻辑分配')
    return null
  }
  if (!hasRequiredToday({ caps: snapshot.caps, today, requiredRoomIds, log })) {
    return null
  }
  return { caps: snapshot.caps, today }
}
