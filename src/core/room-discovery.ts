import axios from 'axios'
import { DOUYU_USER_AGENT, makeHeaders } from './api'

export interface FollowedRoom {
  roomId: number
  name: string
  showStatus: number
}

export interface WatchHistoryEntry {
  roomId: number
  elapsedSeconds: number
}

const FOLLOW_LIST_URL = 'https://www.douyu.com/wgapi/livenc/liveweb/follow/list'
const WATCH_HISTORY_URL = 'https://www.douyu.com/japi/watchHistory/apinc/getHistoryList'
const MAX_FOLLOW_PAGES = 20
const RECENT_WATCH_SECONDS = 3 * 3600
const SOFT_WATCH_SECONDS = 24 * 3600
const MAX_WATCH_AGE_SECONDS = 28 * 24 * 3600

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function toNumber(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') {
    return undefined
  }
  const parsed = typeof value === 'number' ? value : Number(String(value).trim())
  return Number.isFinite(parsed) ? parsed : undefined
}

function readBusinessError(data: unknown): string | null {
  const record = asRecord(data)
  const error = toNumber(record?.error)
  if (error === undefined || error === 0) {
    return null
  }
  const message = typeof record?.msg === 'string' ? record.msg.trim() : ''
  return `接口返回错误码 ${error}${message ? `: ${message}` : ''}`
}

function normalizeFollowedRoom(item: unknown): FollowedRoom | null {
  const record = asRecord(item)
  const roomId = toNumber(record?.room_id ?? record?.rid)
  if (roomId === undefined || roomId <= 0) {
    return null
  }
  const name = String(record?.room_name ?? record?.nickname ?? '').trim()
  return {
    roomId,
    name,
    showStatus: toNumber(record?.show_status) ?? 0,
  }
}

/** 完整关注列表，按页翻到 pageCount 或无新增房间为止。 */
export async function getFollowedRooms(cookie: string): Promise<FollowedRoom[]> {
  const rooms: FollowedRoom[] = []
  const seen = new Set<number>()

  for (let page = 1; page <= MAX_FOLLOW_PAGES; page += 1) {
    const { data } = await axios.get(FOLLOW_LIST_URL, {
      params: { sort: 0, cid1: 0, page },
      headers: makeHeaders(cookie, { referer: 'https://www.douyu.com/directory/myFollow' }),
    })
    const error = readBusinessError(data)
    if (error) {
      throw new Error(`获取关注列表失败，${error}`)
    }
    const payload = asRecord(asRecord(data)?.data)
    const list = Array.isArray(payload?.list) ? payload.list : undefined
    if (!list) {
      throw new TypeError('获取关注列表失败，返回数据格式异常')
    }

    let added = 0
    for (const item of list) {
      const room = normalizeFollowedRoom(item)
      if (!room || seen.has(room.roomId)) {
        continue
      }
      seen.add(room.roomId)
      rooms.push(room)
      added += 1
    }
    if (added === 0 || list.length === 0) {
      break
    }
    const pageCount = toNumber(payload?.pageCount)
    if (pageCount !== undefined && page >= Math.min(pageCount, MAX_FOLLOW_PAGES)) {
      break
    }
  }

  return rooms
}

/** 观看历史；`time` 是距今秒数。 */
export async function getWatchHistory(cookie: string): Promise<WatchHistoryEntry[]> {
  const { data } = await axios.get(WATCH_HISTORY_URL, {
    params: { filterLive: 0, view: 0 },
    headers: makeHeaders(cookie, { referer: 'https://www.douyu.com/' }),
  })
  const error = readBusinessError(data)
  if (error) {
    throw new Error(`获取观看历史失败，${error}`)
  }
  const list = asRecord(data)?.data
  if (!Array.isArray(list)) {
    throw new TypeError('获取观看历史失败，返回数据格式异常')
  }

  const entries: WatchHistoryEntry[] = []
  for (const item of list) {
    const record = asRecord(item)
    const roomId = toNumber(record?.rid)
    const elapsedSeconds = toNumber(record?.time)
    if (roomId === undefined || roomId <= 0 || elapsedSeconds === undefined || elapsedSeconds < 0) {
      continue
    }
    entries.push({ roomId, elapsedSeconds })
  }
  return entries
}

/** 公开接口确认房间正在直播（show_status === 1；2 是回放）。 */
export async function isRoomLive(roomId: number): Promise<boolean> {
  const { data } = await axios.get(`https://www.douyu.com/swf_api/h5room/${roomId}`, {
    headers: {
      'User-Agent': DOUYU_USER_AGENT,
      'Referer': 'https://www.douyu.com/',
    },
  })
  const payload = asRecord(asRecord(data)?.data)
  if (!payload || payload.room_id === undefined || payload.room_id === null || payload.room_id === '') {
    return false
  }
  return toNumber(payload.show_status) === 1
}

/**
 * 选出可用来做 WS 上限探测的房间。
 * 硬排除：手动排除、最近一次观看、3 小时内有观看；软排除：3–24 小时内有观看。
 * 候选只取关注列表中正在直播的房间，返回 Fisher-Yates 洗牌后的顺序。
 */
export function selectProbeCandidates(options: {
  followed: FollowedRoom[]
  history: WatchHistoryEntry[]
  excludeRoomIds: number[]
  rng?: () => number
}): number[] {
  const { followed, history, excludeRoomIds, rng = Math.random } = options

  const latestByRoom = new Map<number, number>()
  for (const entry of history) {
    if (!(entry.elapsedSeconds >= 0 && entry.elapsedSeconds < MAX_WATCH_AGE_SECONDS)) {
      continue
    }
    const previous = latestByRoom.get(entry.roomId)
    if (previous === undefined || entry.elapsedSeconds < previous) {
      latestByRoom.set(entry.roomId, entry.elapsedSeconds)
    }
  }

  const excluded = new Set(excludeRoomIds)
  const softExcluded = new Set<number>()
  let latestRoomId: number | undefined
  let latestElapsed = Number.POSITIVE_INFINITY
  for (const [roomId, elapsedSeconds] of latestByRoom) {
    if (elapsedSeconds < latestElapsed) {
      latestElapsed = elapsedSeconds
      latestRoomId = roomId
    }
    if (elapsedSeconds < RECENT_WATCH_SECONDS) {
      excluded.add(roomId)
    } else if (elapsedSeconds < SOFT_WATCH_SECONDS) {
      softExcluded.add(roomId)
    }
  }
  if (latestRoomId !== undefined) {
    excluded.add(latestRoomId)
  }

  const candidates = Array.from(new Set(followed
    .filter(room => room.showStatus === 1)
    .map(room => room.roomId)))
    .filter(roomId => !excluded.has(roomId) && !softExcluded.has(roomId))

  for (let index = candidates.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.min(index, Math.max(0, Math.floor(rng() * (index + 1))))
    const current = candidates[index]
    candidates[index] = candidates[swapIndex]
    candidates[swapIndex] = current
  }

  return candidates
}
