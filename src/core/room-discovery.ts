import axios from 'axios'
import { makeHeaders, withHttpTimeout } from './api'
import { mapWithConcurrency } from './async'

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
const FOLLOW_LIST_PAGE_CONCURRENCY = 5
/** 超过这个时间未观看，才允许把观看历史里的房间作为上限探测候选。 */
const PROBE_HISTORY_SECONDS = 12 * 3600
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

interface FollowedRoomsPage {
  list: unknown[]
  pageCount?: number
}

async function fetchFollowedRoomsPage(
  headers: Record<string, string>,
  page: number,
): Promise<FollowedRoomsPage> {
  const { data } = await axios.get(FOLLOW_LIST_URL, withHttpTimeout({
    params: { sort: 0, cid1: 0, page },
    headers,
  }))
  const error = readBusinessError(data)
  if (error) {
    throw new Error(`获取关注列表失败，${error}`)
  }
  const payload = asRecord(asRecord(data)?.data)
  const list = Array.isArray(payload?.list) ? payload.list : undefined
  if (!list) {
    throw new TypeError('获取关注列表失败，返回数据格式异常')
  }
  return {
    list,
    pageCount: toNumber(payload?.pageCount),
  }
}

function appendFollowedRooms(list: unknown[], seen: Set<number>, rooms: FollowedRoom[]): number {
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
  return added
}

/** 完整关注列表，按页翻到 pageCount 或无新增房间为止。 */
export async function getFollowedRooms(cookie: string): Promise<FollowedRoom[]> {
  const rooms: FollowedRoom[] = []
  const seen = new Set<number>()
  const headers = makeHeaders(cookie, { referer: 'https://www.douyu.com/directory/myFollow' })

  const firstPage = await fetchFollowedRoomsPage(headers, 1)
  const addedFirst = appendFollowedRooms(firstPage.list, seen, rooms)
  if (addedFirst === 0 || firstPage.list.length === 0) {
    return rooms
  }

  if (firstPage.pageCount !== undefined) {
    const targetPages = Math.min(Math.floor(firstPage.pageCount), MAX_FOLLOW_PAGES)
    if (targetPages <= 1) {
      return rooms
    }

    const remainingPages = Array.from({ length: targetPages - 1 }, (_, index) => index + 2)
    const results = await mapWithConcurrency(
      remainingPages,
      FOLLOW_LIST_PAGE_CONCURRENCY,
      async (page): Promise<{ ok: true; data: FollowedRoomsPage } | { ok: false; error: unknown }> => {
        try {
          return { ok: true, data: await fetchFollowedRoomsPage(headers, page) }
        } catch (error) {
          return { ok: false, error }
        }
      },
    )

    for (const result of results) {
      if (!result.ok) {
        throw result.error
      }
      const added = appendFollowedRooms(result.data.list, seen, rooms)
      if (added === 0 || result.data.list.length === 0) {
        break
      }
    }

    return rooms
  }

  for (let page = 2; page <= MAX_FOLLOW_PAGES; page += 1) {
    const pageData = await fetchFollowedRoomsPage(headers, page)
    const added = appendFollowedRooms(pageData.list, seen, rooms)
    if (added === 0 || pageData.list.length === 0) {
      break
    }
    if (pageData.pageCount !== undefined && page >= Math.min(pageData.pageCount, MAX_FOLLOW_PAGES)) {
      break
    }
  }

  return rooms
}

/** 观看历史；`time` 是距今秒数。 */
export async function getWatchHistory(cookie: string): Promise<WatchHistoryEntry[]> {
  const { data } = await axios.get(WATCH_HISTORY_URL, withHttpTimeout({
    params: { filterLive: 0, view: 0 },
    headers: makeHeaders(cookie, { referer: 'https://www.douyu.com/' }),
  }))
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

export interface ProbeCandidates {
  /** 观看历史中最后观看超过 12 小时的直播间，随机顺序 */
  history: number[]
  /** 关注列表中 12 小时内未观看过且不在历史候选中的直播间，随机顺序 */
  followed: number[]
}

function shuffle(roomIds: number[], rng: () => number): void {
  for (let index = roomIds.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.min(index, Math.max(0, Math.floor(rng() * (index + 1))))
    const current = roomIds[index]
    roomIds[index] = roomIds[swapIndex]
    roomIds[swapIndex] = current
  }
}

/**
 * 选出可用来做 WS 上限探测的房间：
 * 1. 观看历史中超过 12 小时未观看的直播间，不要求已关注；
 * 2. 关注列表中 12 小时内未观看过的直播间，不回退重复第一组。
 * 两组各自 Fisher-Yates 洗牌；第一组为空时再试第二组。
 * 房间不在直播也能读到 `blst` / `fab`，所以这里不按直播状态过滤。
 */
export function selectProbeCandidates(options: {
  followed: FollowedRoom[]
  history: WatchHistoryEntry[]
  rng?: () => number
}): ProbeCandidates {
  const { followed, history, rng = Math.random } = options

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

  const historyCandidates: number[] = []
  const recentlyWatched = new Set<number>()
  for (const [roomId, elapsedSeconds] of latestByRoom) {
    if (elapsedSeconds > PROBE_HISTORY_SECONDS) {
      historyCandidates.push(roomId)
    } else if (elapsedSeconds < PROBE_HISTORY_SECONDS) {
      recentlyWatched.add(roomId)
    }
  }
  const historyCandidateIds = new Set(historyCandidates)

  const followedCandidates = Array.from(new Set(followed.map(room => room.roomId)))
    .filter(roomId => !recentlyWatched.has(roomId) && !historyCandidateIds.has(roomId))

  shuffle(historyCandidates, rng)
  shuffle(followedCandidates, rng)
  return { history: historyCandidates, followed: followedCandidates }
}
