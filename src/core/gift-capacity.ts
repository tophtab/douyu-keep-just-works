import { computeGiftCountOfNumber, computeGiftCountWithDoubleCard } from './gift'
import { DEFAULT_GIFT_ID } from './task-defaults'
import type { DoubleCardAllocationConfig, FixedAllocationConfig, GiftSendJobs } from './types'

/**
 * 背包 `intimacy` 与房间获取倍率 `fab/100` 的口径。
 * 定标结果不同时只改这里：
 * - base_times_fab：实际单礼物亲密度 = intimacy × fab/100
 * - already_buffed：背包 intimacy 已是加成后的实际值
 * - base_times_fab_times_2：fab 不含双倍卡，再乘 2
 */
export type GiftIntimacyModel = 'base_times_fab' | 'already_buffed' | 'base_times_fab_times_2'
export const GIFT_INTIMACY_MODEL: GiftIntimacyModel = 'base_times_fab'

export interface RoomCapacity {
  /** 房间当日真实亲密度上限（mafim / 100） */
  cap: number
  /** 房间当日已获亲密度（afim / 100 或粉丝牌列表 today） */
  today: number
  /** 亲密度获取倍率（fab / 100），>= 1 */
  gainMultiplier: number
}

export interface CapacityAllocationOptions {
  giftCount: number
  /** 背包礼物的基础亲密度 */
  giftIntimacy: number
  allocation: DoubleCardAllocationConfig
  doubleCardRooms: Record<string, boolean>
  capacities: Record<string, RoomCapacity>
}

export interface CapacityAllocationResult {
  jobs: GiftSendJobs
  /** false 表示无法精确裁剪，jobs 是旧分配或空 */
  capacityAware: boolean
  clippedRoomIds: string[]
  fullRoomIds: string[]
  droppedCount: number
  allFull: boolean
}

function readGainMultiplier(capacity: RoomCapacity | undefined): number {
  const value = capacity?.gainMultiplier
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 1
}

function perGiftActual(options: CapacityAllocationOptions, roomId: string): number {
  const gain = readGainMultiplier(options.capacities[roomId])
  const multiplier = GIFT_INTIMACY_MODEL === 'already_buffed'
    ? 1
    : GIFT_INTIMACY_MODEL === 'base_times_fab_times_2'
      ? 2 * gain
      : gain
  return options.giftIntimacy * multiplier
}

function apportionWeightedBudget(
  budget: number,
  eligibleRoomIds: string[],
  weights: Record<string, number>,
): Record<string, number> {
  const totalWeight = eligibleRoomIds.reduce((sum, roomId) => sum + weights[roomId], 0)
  const shares = eligibleRoomIds.map((roomId) => {
    const exactShare = budget * weights[roomId] / totalWeight
    const count = Math.floor(exactShare)
    return { roomId, count, remainder: exactShare - count }
  })
  const counts = Object.fromEntries(shares.map(share => [share.roomId, share.count]))
  let remaining = budget - shares.reduce((sum, share) => sum + share.count, 0)
  shares.sort((a, b) => b.remainder - a.remainder || weights[b.roomId] - weights[a.roomId] || Number(a.roomId) - Number(b.roomId))
  for (const share of shares) {
    if (remaining === 0) {
      break
    }
    counts[share.roomId] += 1
    remaining -= 1
  }
  return counts
}

function allocationTiers(
  roomIds: string[],
  capacities: Record<string, RoomCapacity>,
  mode: DoubleCardAllocationConfig['allocationMode'],
): string[][] {
  if (mode !== 'weighted_multiplier') {
    return [roomIds]
  }
  const tiers = new Map<number, string[]>()
  for (const roomId of roomIds) {
    const gain = readGainMultiplier(capacities[roomId])
    const tier = tiers.get(gain)
    if (tier) {
      tier.push(roomId)
    } else {
      tiers.set(gain, [roomId])
    }
  }
  return [...tiers.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([, tierRoomIds]) => tierRoomIds)
}

function allocateBudgetWithinRooms(params: {
  budget: number
  roomIds: string[]
  weights: Record<string, number>
  maxCounts: Record<string, number>
  counts: Record<string, number>
  clipped: Set<string>
}): number {
  const { roomIds, weights, maxCounts, counts, clipped } = params
  let budget = params.budget
  while (budget > 0) {
    const eligible = roomIds.filter(roomId => weights[roomId] > 0 && counts[roomId] < maxCounts[roomId])
    if (eligible.length === 0) {
      break
    }

    const requested = apportionWeightedBudget(budget, eligible, weights)

    let added = 0
    for (const [roomId, wanted] of Object.entries(requested)) {
      const allowed = Math.max(0, Math.min(wanted, maxCounts[roomId] - counts[roomId]))
      if (allowed < wanted) {
        clipped.add(roomId)
      }
      counts[roomId] += allowed
      added += allowed
    }
    if (added === 0) {
      break
    }
    budget -= added
  }
  return budget
}

function createCountResult(params: {
  activeRoomIds: string[]
  counts: Record<string, number>
  clippedRoomIds: string[]
  fullRoomIds: string[]
  droppedCount: number
  allFull?: boolean
}): CapacityAllocationResult {
  const { activeRoomIds, counts, clippedRoomIds, fullRoomIds, droppedCount, allFull = false } = params
  return {
    jobs: Object.fromEntries(activeRoomIds.map(roomId => [roomId, { roomId: Number(roomId), giftId: DEFAULT_GIFT_ID, count: counts[roomId] || 0 }])),
    capacityAware: true,
    clippedRoomIds,
    fullRoomIds,
    droppedCount,
    allFull,
  }
}

/**
 * 按每个房间的真实剩余容量分配礼物数量。
 * 达到上限（maxCount = 0）的房间本轮不送；超出部分按模式处理：
 * - weighted：转给还有容量且有效权重 > 0 的房间
 * - weighted_multiplier：先按亲密度获取倍率分档，全部给最高倍率档；
 *   该档房间填满后才溢出到下一档，同一档内按权重分配
 * - fixed：先按配置数量赠送；超出容量的部分保留不赠送，不转给其他房间
 */
export function allocateGiftCountsByCapacity(options: CapacityAllocationOptions): CapacityAllocationResult {
  const { giftCount, giftIntimacy, allocation, doubleCardRooms, capacities } = options

  if (!(giftIntimacy > 0)) {
    const legacy = computeGiftCountWithDoubleCard(giftCount, allocation, doubleCardRooms)
    return {
      jobs: legacy || {},
      capacityAware: false,
      clippedRoomIds: [],
      fullRoomIds: [],
      droppedCount: 0,
      allFull: false,
    }
  }

  const allocationRooms = new Set(Object.keys(allocation.roomAllocations))
  const activeRoomIds = Object.keys(doubleCardRooms)
    .filter(roomId => doubleCardRooms[roomId] && allocationRooms.has(roomId))
  if (activeRoomIds.length === 0 || giftCount <= 0) {
    return createCountResult({ activeRoomIds, counts: {}, clippedRoomIds: [], fullRoomIds: [], droppedCount: 0 })
  }

  const maxCounts: Record<string, number> = {}
  let allRoomsKnown = true
  for (const roomId of activeRoomIds) {
    const capacity = capacities[roomId]
    const cap = capacity?.cap
    if (cap === undefined || !(cap > 0)) {
      allRoomsKnown = false
      maxCounts[roomId] = Number.POSITIVE_INFINITY
      continue
    }
    const today = typeof capacity.today === 'number' && Number.isFinite(capacity.today) ? capacity.today : 0
    const remaining = Math.max(0, cap - today)
    const perGift = perGiftActual(options, roomId)
    maxCounts[roomId] = perGift > 0 ? Math.floor(remaining / perGift) : Number.POSITIVE_INFINITY
  }

  const capacityFullRoomIds = activeRoomIds.filter(roomId => maxCounts[roomId] === 0)
  const allFull = allRoomsKnown && activeRoomIds.every(roomId => maxCounts[roomId] === 0)
  if (allFull) {
    return createCountResult({ activeRoomIds, counts: {}, clippedRoomIds: [], fullRoomIds: capacityFullRoomIds, droppedCount: giftCount, allFull: true })
  }

  if (allocation.allocationMode === 'fixed') {
    const fixedAllocations: FixedAllocationConfig['roomAllocations'] = Object.fromEntries(
      activeRoomIds.map(roomId => [roomId, allocation.roomAllocations[roomId]]),
    )
    let base: GiftSendJobs
    try {
      base = computeGiftCountOfNumber(giftCount, fixedAllocations)
    } catch (error) {
      const fullRoomIds = new Set(activeRoomIds.filter(roomId => maxCounts[roomId] === 0))
      if (fullRoomIds.size === 0) {
        throw error
      }
      base = computeGiftCountOfNumber(giftCount, Object.fromEntries(
        Object.entries(fixedAllocations).filter(([roomId]) => !fullRoomIds.has(roomId)),
      ))
    }

    const counts: Record<string, number> = {}
    const clipped = new Set<string>()
    let dropped = 0
    for (const roomId of activeRoomIds) {
      const configured = base[roomId]?.count || 0
      const allowed = Number.isFinite(maxCounts[roomId])
        ? Math.max(0, Math.min(configured, maxCounts[roomId]))
        : configured
      counts[roomId] = allowed
      if (allowed < configured) {
        clipped.add(roomId)
        dropped += configured - allowed
      }
    }
    return createCountResult({
      activeRoomIds,
      counts,
      clippedRoomIds: activeRoomIds.filter(roomId => clipped.has(roomId)),
      fullRoomIds: capacityFullRoomIds,
      droppedCount: dropped,
    })
  }

  const weights: Record<string, number> = {}
  for (const roomId of activeRoomIds) {
    const configuredWeight = allocation.roomAllocations[roomId]?.weight
    weights[roomId] = typeof configuredWeight === 'number' && Number.isFinite(configuredWeight)
      ? Math.max(0, configuredWeight)
      : 0
  }

  const counts: Record<string, number> = Object.fromEntries(activeRoomIds.map(roomId => [roomId, 0]))
  const clipped = new Set<string>()
  let budget = giftCount
  for (const tierRoomIds of allocationTiers(activeRoomIds, capacities, allocation.allocationMode)) {
    if (budget === 0) {
      break
    }
    budget = allocateBudgetWithinRooms({ budget, roomIds: tierRoomIds, weights, maxCounts, counts, clipped })
  }

  return createCountResult({
    activeRoomIds,
    counts,
    clippedRoomIds: activeRoomIds.filter(roomId => clipped.has(roomId)),
    fullRoomIds: capacityFullRoomIds,
    droppedCount: budget,
  })
}
