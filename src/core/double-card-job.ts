import { GLOW_STICK_GIFT_ID, sleep } from './api'
import { checkDoubleCard } from './double-card'
import { scanFanCapSnapshot } from './double-card-cap'
import { errorMessage } from './errors'
import { fetchRoomGainMultipliers } from './fans-buff'
import { computeGiftCountWithDoubleCard } from './gift'
import { allocateGiftCountsByCapacity } from './gift-capacity'
import type { RoomCapacity } from './gift-capacity'
import { applyGiftIdToSendJobs, buildGiftSendGroups, buildParticipatingAllocation, countPositiveGiftTargets, hasActiveDoubleCardRoom, selectExpiringGiftCandidates } from './gift-task'
import type { GiftSendGroup } from './gift-task'
import { createRoomDidResolver, loadBackpackStatus, sendGifts } from './job-gift-utils'
import type { BackpackStatus, DoubleCardConfig, GiftSendJobs, Logger } from './types'

function maxGiftIntimacy(status: BackpackStatus, giftId: number): number {
  let max = 0
  for (const row of status.rows) {
    if (row.giftId === giftId && Number.isFinite(row.intimacy) && row.intimacy > max) {
      max = row.intimacy
    }
  }
  return max
}

function sumGiftCounts(jobs: GiftSendJobs): number {
  return Object.values(jobs).reduce((sum, job) => sum + (Number.isFinite(job.count) ? job.count : 0), 0)
}

function buildRoomCapacities(options: {
  activeRoomIds: string[]
  caps: Record<string, number>
  today: Record<string, number>
  gainMultipliers: Record<string, number>
  log: Logger
}): Record<string, RoomCapacity> {
  const { activeRoomIds, caps, today, gainMultipliers, log } = options
  const capacities: Record<string, RoomCapacity> = {}
  for (const roomId of activeRoomIds) {
    const cap = caps[roomId] ?? 0
    const obtained = today[roomId] ?? 0
    if (!(cap > 0)) {
      log(`房间${roomId}上限未知，按不裁剪处理`)
    }
    capacities[roomId] = {
      cap: Number.isFinite(cap) ? cap : 0,
      today: Number.isFinite(obtained) ? obtained : 0,
      gainMultiplier: gainMultipliers[roomId] ?? 1,
    }
  }
  return capacities
}

async function loadGiftGroups(options: {
  giftScope: DoubleCardConfig['giftScope']
  roomIds: number[]
  cookie: string
  log: Logger
}): Promise<GiftSendGroup[] | null> {
  const { giftScope, roomIds, cookie, log } = options
  if (giftScope === 'limitedTime') {
    const status = await loadBackpackStatus({ cookie, log, prefix: '正在获取背包明细和过期时间...', candidateRoomIds: roomIds })
    if (!status) {
      return null
    }
    const selection = selectExpiringGiftCandidates(status, {
      thresholdHours: Number.POSITIVE_INFINITY,
      includeAllExpiring: true,
    })
    log(`双倍限时礼物筛选结果: 总背包礼物行 ${selection.totalRows}，限时候选行 ${selection.candidates.length}，无过期时间跳过 ${selection.skippedNoExpireTime}`)
    if (!selection.candidates.length || selection.budgetCount <= 0) {
      log('当前没有可用于双倍任务的限时礼物，跳过本次赠送')
      return null
    }
    return buildGiftSendGroups(selection)
  }

  const status = await loadBackpackStatus({ cookie, log, prefix: '正在获取当前荧光棒数量...', candidateRoomIds: roomIds })
  if (!status) {
    throw new Error('双倍任务获取荧光棒数量失败')
  }
  if (status.glowStickCount === 0) {
    log('荧光棒数量为0, 结束任务')
    return null
  }
  log(`荧光棒数量为${status.glowStickCount}`)
  return [{
    giftId: GLOW_STICK_GIFT_ID,
    giftName: '荧光棒',
    giftCount: status.glowStickCount,
    intimacy: maxGiftIntimacy(status, GLOW_STICK_GIFT_ID),
  }]
}

export async function executeDoubleCardJob(config: DoubleCardConfig, cookie: string, log: Logger): Promise<void> {
  log('开始执行双倍任务')
  const participatingAllocation = buildParticipatingAllocation(config)
  if (Object.keys(participatingAllocation.roomAllocations).length === 0) {
    log('未勾选任何双倍卡房间，跳过本次任务')
    return
  }

  const roomIds = Object.keys(config.roomAllocations).map(Number)
  const giftScope = config.giftScope === 'limitedTime' ? 'limitedTime' : 'glowStick'
  const giftGroups = await loadGiftGroups({ giftScope, roomIds, cookie, log })
  if (!giftGroups) {
    return
  }

  await sleep(2000)
  log(`开始检测双倍状态，待检测房间数: ${Object.keys(participatingAllocation.roomAllocations).length}`)
  const doubleCardRooms: Record<string, boolean> = {}
  for (const roomIdText of Object.keys(participatingAllocation.roomAllocations)) {
    const roomId = Number(roomIdText)
    try {
      const doubleInfo = await checkDoubleCard(roomId, cookie)
      doubleCardRooms[roomIdText] = doubleInfo.active
      log(doubleInfo.active ? `房间${roomId}检测到双倍亲密度卡生效` : `房间${roomId}未检测到双倍亲密度卡`)
    } catch (error: unknown) {
      log(`房间${roomId}双倍状态检测失败，跳过该房间: ${errorMessage(error)}`)
    }
  }

  if (!hasActiveDoubleCardRoom(doubleCardRooms)) {
    log('双倍状态检测完成，未检测到可执行的双倍房间，本次不执行赠送')
    return
  }

  log('双倍状态检测完成，检测到可执行房间，开始执行双倍赠送')
  const activeRoomIds = Object.keys(doubleCardRooms).filter(roomId => doubleCardRooms[roomId])
  let capacityAware = config.capFilterEnabled !== false
  let capSnapshot = capacityAware
    ? await scanFanCapSnapshot({ cookie, log, excludeRoomIds: config.wsProbeExcludeRoomIds })
    : null
  const gainMultipliers = capacityAware && capSnapshot
    ? await fetchRoomGainMultipliers(cookie, activeRoomIds.map(Number), log)
    : null
  if (capacityAware && (!capSnapshot || !gainMultipliers)) {
    log('亲密度上限或倍率数据不可用，本次按原有逻辑分配')
    capacityAware = false
  }

  const resolveDid = createRoomDidResolver(cookie)
  for (const [groupIndex, group] of giftGroups.entries()) {
    const giftLabel = giftScope === 'glowStick' && group.giftId === GLOW_STICK_GIFT_ID
      ? '荧光棒'
      : `${group.giftName}(ID ${group.giftId})`
    let groupCapacityAware = capacityAware && group.intimacy > 0
    if (!groupCapacityAware && capacityAware) {
      log(`${giftLabel}缺少基础亲密度，该礼物按原有逻辑分配`)
    }
    if (groupCapacityAware && groupIndex > 0) {
      const refreshed = await scanFanCapSnapshot({ cookie, log, excludeRoomIds: config.wsProbeExcludeRoomIds })
      if (refreshed) {
        capSnapshot = refreshed
      } else {
        log(`${giftLabel}刷新今日已获失败，该礼物按原有逻辑分配`)
        groupCapacityAware = false
      }
    }

    let jobs: GiftSendJobs | null = null
    try {
      if (groupCapacityAware && capSnapshot && gainMultipliers) {
        const result = allocateGiftCountsByCapacity({
          giftCount: group.giftCount,
          giftIntimacy: group.intimacy,
          allocation: participatingAllocation,
          doubleCardRooms,
          capacities: buildRoomCapacities({
            activeRoomIds,
            caps: capSnapshot.caps,
            today: capSnapshot.today,
            gainMultipliers,
            log,
          }),
        })
        if (result.allFull) {
          log('所有双倍房间今日亲密度均已达上限，跳过本次任务')
          continue
        }
        jobs = result.jobs
        log(`亲密度上限分配: 送礼 ${sumGiftCounts(jobs)} 个，裁剪房间 ${result.clippedRoomIds.join(',') || '无'}，丢弃 ${result.droppedCount} 个`)
      } else {
        jobs = computeGiftCountWithDoubleCard(group.giftCount, participatingAllocation, doubleCardRooms)
      }
    } catch (error: unknown) {
      log(`计算${giftLabel}双倍赠送数量失败: ${errorMessage(error)}`)
      continue
    }
    if (jobs === null) {
      continue
    }
    applyGiftIdToSendJobs(jobs, group.giftId)
    log(`准备使用双倍卡向 ${countPositiveGiftTargets(jobs)} 个房间赠送 ${group.giftCount} 个${giftLabel}`)
    await sendGifts({
      jobs,
      cookie,
      log,
      giftLabel,
      completionLabel: `${giftLabel}双倍赠送`,
      resolveDid,
      carryFailedCounts: !groupCapacityAware,
    })
  }
}
