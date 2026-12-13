import type { BackpackGiftRow, BackpackStatus, DoubleCardAllocationConfig, DoubleCardConfig, ExpiringGiftSelection, GiftSendJobs } from './types'

export interface GiftSendGroup {
  giftCount: number
  giftId: number
  giftName: string
  /** 该礼物在背包里的基础亲密度 */
  intimacy: number
}

export function countParticipatingDoubleCardRooms(config: {
  participatingRoomIds?: Array<string | number>
  roomAllocations?: Record<string, unknown>
} | null | undefined): number {
  if (!config) {
    return 0
  }
  const participatingRoomIds = new Set((config.participatingRoomIds || []).map(String))
  let count = 0
  for (const roomId of participatingRoomIds) {
    if (Object.prototype.hasOwnProperty.call(config.roomAllocations || {}, roomId)) {
      count += 1
    }
  }
  return count
}

export function buildParticipatingAllocation(config: DoubleCardConfig): DoubleCardAllocationConfig {
  const participatingRoomIds = new Set(config.participatingRoomIds.map(String))
  const roomAllocations = Object.fromEntries(Object.entries(config.roomAllocations).filter(([roomId]) => participatingRoomIds.has(roomId)))
  if (config.allocationMode === 'fixed') {
    return { allocationMode: 'fixed', roomAllocations }
  }
  return { allocationMode: config.allocationMode, roomAllocations }
}

export function buildGiftSendGroups(selection: Pick<ExpiringGiftSelection, 'giftCounts' | 'giftNames' | 'giftIntimacies'>): GiftSendGroup[] {
  return Object.entries(selection.giftCounts).map(([giftIdText, giftCount]) => ({
    giftId: Number(giftIdText),
    giftName: selection.giftNames[giftIdText] || '未知礼物',
    giftCount,
    intimacy: selection.giftIntimacies[giftIdText] || 0,
  }))
}

export function applyGiftIdToSendJobs(jobs: GiftSendJobs, giftId: number): GiftSendJobs {
  for (const item of Object.values(jobs)) {
    item.giftId = giftId
  }
  return jobs
}

export function countPositiveGiftTargets(jobs: GiftSendJobs): number {
  return Object.values(jobs).filter(item => item.count > 0).length
}

export function hasActiveDoubleCardRoom(doubleCardRooms: Record<string, boolean>): boolean {
  return Object.values(doubleCardRooms).some(Boolean)
}

export function getEarliestPositiveGiftExpireTime(status: BackpackStatus): number | undefined {
  const expireTimes = status.rows
    .filter(row => Number.isFinite(row.count) && row.count > 0 && row.expireTime)
    .map(row => row.expireTime!)
  return expireTimes.length ? Math.min(...expireTimes) : undefined
}

export function selectExpiringGiftCandidates(status: BackpackStatus, options: {
  thresholdHours: number
  includeAllExpiring?: boolean
  now?: number
}): ExpiringGiftSelection {
  const now = options.now ?? Date.now()
  const thresholdMs = options.thresholdHours * 60 * 60 * 1000
  const candidates: BackpackGiftRow[] = []
  let skippedNotExpiring = 0
  let skippedNoExpireTime = 0

  for (const row of status.rows) {
    if (!Number.isFinite(row.count) || row.count <= 0) {
      continue
    }
    if (!row.expireTime) {
      skippedNoExpireTime += 1
      continue
    }
    if (!options.includeAllExpiring && row.expireTime - now > thresholdMs) {
      skippedNotExpiring += 1
      continue
    }
    candidates.push(row)
  }

  const giftCounts: Record<string, number> = {}
  const giftNames: Record<string, string> = {}
  const giftIntimacies: Record<string, number> = {}
  let budgetCount = 0
  const expireTimes: number[] = []
  for (const row of candidates) {
    const giftKey = String(row.giftId)
    budgetCount += row.count
    giftCounts[giftKey] = (giftCounts[giftKey] || 0) + row.count
    giftNames[giftKey] ||= row.name || '未知礼物'
    if (Number.isFinite(row.intimacy)) {
      giftIntimacies[giftKey] = Math.max(giftIntimacies[giftKey] || 0, row.intimacy)
    }
    if (row.expireTime) {
      expireTimes.push(row.expireTime)
    }
  }

  return {
    candidates,
    totalRows: status.totalRows,
    skippedNotExpiring,
    skippedNoExpireTime,
    skippedUnsafe: 0,
    budgetCount,
    earliestExpireTime: expireTimes.length ? Math.min(...expireTimes) : undefined,
    giftCounts,
    giftNames,
    giftIntimacies,
  }
}
