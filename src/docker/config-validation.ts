import type { DoubleCardConfig, ExpiringGiftConfig, JobConfig, YubaCheckInConfig } from '../core/types'
import { validateCronExpression } from './cron'

type UnknownRecord = Record<string, unknown>

function asRecord(value: unknown): UnknownRecord | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as UnknownRecord
    : undefined
}

export function validateCronConfig(name: string, config: { cron?: unknown; enabled?: unknown }): string | null {
  if (config.enabled !== undefined && typeof config.enabled !== 'boolean') {
    return `${name} 启用状态无效`
  }
  return validateCronExpression(name, typeof config.cron === 'string' ? config.cron : '')
}

export function validateJobConfig(name: string, input: JobConfig | unknown): string | null {
  const config = asRecord(input)
  if (!config) {
    return `${name} 配置无效`
  }
  const cronError = validateCronConfig(name, config)
  if (cronError) {
    return cronError
  }

  const allocationMode = config.allocationMode
  if (allocationMode !== 'weighted' && allocationMode !== 'fixed') {
    return `${name} 分配模式无效`
  }

  const allocations = asRecord(config.roomAllocations)
  if (!allocations) {
    return `${name} 房间配置无效`
  }

  if (allocationMode === 'weighted') {
    for (const [key, rawItem] of Object.entries(allocations)) {
      const item = asRecord(rawItem)
      if (!item) {
        return `${name} 房间 ${key} 的配置无效`
      }
      if (item.count !== undefined) {
        return `${name} 房间 ${key} 的固定数量字段不适用于按权重模式`
      }
      if (!Number.isFinite(item.weight) || Number(item.weight) < 0) {
        return `${name} 房间 ${key} 的权重值无效`
      }
    }
    return null
  }

  const remainderRooms: string[] = []
  for (const [key, rawItem] of Object.entries(allocations)) {
    const item = asRecord(rawItem)
    if (!item) {
      return `${name} 房间 ${key} 的配置无效`
    }
    if (item.weight !== undefined) {
      return `${name} 房间 ${key} 的权重字段不适用于固定数量模式`
    }
    const value = item.count
    if (!Number.isInteger(value) || Number(value) < -1) {
      return `${name} 房间 ${key} 的数量无效`
    }
    if (value === -1) {
      remainderRooms.push(key)
    }
  }

  return remainderRooms.length > 1
    ? `${name} 固定数量模式最多只能有一个房间配置为-1`
    : null
}

export function validateDoubleCardConfig(input: DoubleCardConfig | unknown): string | null {
  const config = asRecord(input)
  if (!config) {
    return 'doubleCard 配置无效'
  }
  const error = config.allocationMode === 'weighted_multiplier'
    ? validateJobConfig('doubleCard', { ...config, allocationMode: 'weighted' })
    : validateJobConfig('doubleCard', config)
  if (error) {
    return error
  }
  if (config.participatingRoomIds !== undefined && !Array.isArray(config.participatingRoomIds)) {
    return 'doubleCard 勾选配置无效'
  }
  if (Array.isArray(config.participatingRoomIds) && config.participatingRoomIds.some(roomId => !Number.isInteger(Number(roomId)))) {
    return 'doubleCard 勾选配置无效'
  }
  if (config.giftScope !== undefined && config.giftScope !== 'glowStick' && config.giftScope !== 'limitedTime') {
    return 'doubleCard 礼物范围无效'
  }
  if (config.capFilterEnabled !== undefined && typeof config.capFilterEnabled !== 'boolean') {
    return 'doubleCard 亲密度上限分配开关无效'
  }
  if (config.wsProbeExcludeRoomIds !== undefined) {
    if (!Array.isArray(config.wsProbeExcludeRoomIds)) {
      return 'doubleCard WS 探测排除房间无效'
    }
    if (config.wsProbeExcludeRoomIds.some(roomId => !Number.isInteger(Number(roomId)) || Number(roomId) <= 0)) {
      return 'doubleCard WS 探测排除房间无效'
    }
  }

  const allocationSource = asRecord(config.roomAllocations)!
  const participatingRoomIds = Array.isArray(config.participatingRoomIds)
    ? config.participatingRoomIds.map(String)
    : []
  const usesWeights = config.allocationMode === 'weighted' || config.allocationMode === 'weighted_multiplier'
  if (usesWeights && participatingRoomIds.length > 0) {
    const totalWeight = participatingRoomIds.reduce((sum, roomId) => {
      const item = asRecord(allocationSource[roomId])
      return sum + (typeof item?.weight === 'number' ? item.weight : 0)
    }, 0)
    if (totalWeight <= 0) {
      return 'doubleCard 按权重模式至少需要一个已勾选房间填写大于 0 的权重值'
    }
  }
  return null
}

export function validateExpiringGiftConfig(input: ExpiringGiftConfig | unknown): string | null {
  const error = validateJobConfig('expiringGift', input)
  if (error) {
    return error
  }
  const config = asRecord(input)!
  if (config.thresholdHours !== undefined && (!Number.isFinite(config.thresholdHours) || Number(config.thresholdHours) <= 0)) {
    return 'expiringGift 临期阈值无效'
  }
  return null
}

export function validateYubaCheckInConfig(input: YubaCheckInConfig | unknown): string | null {
  const config = asRecord(input)
  if (!config) {
    return 'yubaCheckIn 配置无效'
  }
  const cronError = validateCronConfig('yubaCheckIn', config)
  if (cronError) {
    return cronError
  }
  return config.mode !== undefined && config.mode !== 'followed'
    ? 'yubaCheckIn 模式无效'
    : null
}
