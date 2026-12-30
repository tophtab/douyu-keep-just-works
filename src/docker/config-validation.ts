import { isIP } from 'node:net'
import process from 'node:process'
import type { DoubleCardConfig, ExpiringGiftConfig, JobConfig, PushChannelConfig, YubaCheckInConfig } from '../core/types'
import { validateCronExpression } from './cron'

type UnknownRecord = Record<string, unknown>

const TRUTHY_ENV_VALUES = new Set(['1', 'true', 'yes', 'on'])

export interface PushUrlValidationOptions {
  allowEmpty?: boolean
  allowPrivateHosts?: boolean
}

export interface PushChannelValidationOptions {
  allowPrivateHosts?: boolean
  defaultEnabled?: boolean
}

function asRecord(value: unknown): UnknownRecord | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as UnknownRecord
    : undefined
}

export function isPrivateHostOptInEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.MAGICPUSH_ALLOW_PRIVATE_HOSTS
  if (typeof raw !== 'string') {
    return false
  }
  return TRUTHY_ENV_VALUES.has(raw.trim().toLowerCase())
}

function normalizeIpLiteral(rawIp: string): string {
  let normalized = rawIp.trim().toLowerCase()
  if (normalized.startsWith('[') && normalized.endsWith(']')) {
    normalized = normalized.slice(1, -1)
  }
  const zoneIndex = normalized.indexOf('%')
  if (zoneIndex !== -1) {
    normalized = normalized.slice(0, zoneIndex)
  }
  return normalized
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.')
  if (parts.length !== 4) {
    return null
  }
  const octets: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null
    }
    const num = Number(part)
    if (!Number.isInteger(num) || num < 0 || num > 255) {
      return null
    }
    octets.push(num)
  }
  return [octets[0], octets[1], octets[2], octets[3]]
}

function validateIpv4Octets(octets: [number, number, number, number], allowPrivateHosts: boolean): string | null {
  const [a, b] = octets
  if (a === 0) {
    return 'pushChannel.baseUrl 不允许指向未指定地址 (0.0.0.0/8)'
  }
  if (a === 127) {
    return 'pushChannel.baseUrl 不允许指向回环地址 (127.0.0.0/8)'
  }
  if (a === 169 && b === 254) {
    return 'pushChannel.baseUrl 不允许指向链路本地或云元数据地址 (169.254.0.0/16)'
  }
  if (a >= 224) {
    return 'pushChannel.baseUrl 不允许指向保留或组播地址'
  }
  const isRfc1918 = a === 10
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
  if (isRfc1918 && !allowPrivateHosts) {
    return 'pushChannel.baseUrl 不允许指向内网私有地址（如需允许局域网网关，请设置 MAGICPUSH_ALLOW_PRIVATE_HOSTS=true）'
  }
  return null
}

function expandIpv6Hextets(ip: string): number[] | null {
  let input = ip.toLowerCase()
  const lastColon = input.lastIndexOf(':')
  if (lastColon !== -1 && input.includes('.')) {
    const ipv4Tail = parseIpv4Octets(input.slice(lastColon + 1))
    if (!ipv4Tail) {
      return null
    }
    const high = ((ipv4Tail[0] << 8) | ipv4Tail[1]).toString(16)
    const low = ((ipv4Tail[2] << 8) | ipv4Tail[3]).toString(16)
    input = `${input.slice(0, lastColon + 1)}${high}:${low}`
  }

  const doubleColonParts = input.split('::')
  if (doubleColonParts.length > 2) {
    return null
  }

  const parseSegment = (segment: string): number[] | null => {
    if (!segment) {
      return []
    }
    const tokens = segment.split(':')
    const values: number[] = []
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) {
        return null
      }
      values.push(Number.parseInt(token, 16))
    }
    return values
  }

  const left = parseSegment(doubleColonParts[0])
  if (!left) {
    return null
  }
  if (doubleColonParts.length === 1) {
    return left.length === 8 ? left : null
  }

  const right = parseSegment(doubleColonParts[1])
  if (!right) {
    return null
  }
  const missing = 8 - (left.length + right.length)
  if (missing < 1) {
    return null
  }
  return [...left, ...Array.from<number>({ length: missing }).fill(0), ...right]
}

export function validatePushTargetIp(ip: string, options?: { allowPrivateHosts?: boolean }): string | null {
  const allowPrivateHosts = options?.allowPrivateHosts ?? isPrivateHostOptInEnabled()
  const normalized = normalizeIpLiteral(ip)
  const family = isIP(normalized)

  if (family === 4) {
    const octets = parseIpv4Octets(normalized)
    if (!octets) {
      return 'pushChannel.baseUrl 目标 IP 地址无效'
    }
    return validateIpv4Octets(octets, allowPrivateHosts)
  }

  if (family === 6) {
    const hextets = expandIpv6Hextets(normalized)
    if (!hextets) {
      return 'pushChannel.baseUrl 目标 IPv6 地址无效'
    }

    const isUnspecified = hextets.every(h => h === 0)
    if (isUnspecified) {
      return 'pushChannel.baseUrl 不允许指向未指定地址 (::)'
    }

    const isLoopback = hextets.slice(0, 7).every(h => h === 0) && hextets[7] === 1
    if (isLoopback) {
      return 'pushChannel.baseUrl 不允许指向回环地址 (::1)'
    }

    // IPv4-mapped (::ffff:0:0/96) and IPv4-compatible (::/96) IPv6 addresses
    const isIpv4Mapped = hextets.slice(0, 5).every(h => h === 0) && hextets[5] === 0xFFFF
    const isIpv4Compatible = hextets.slice(0, 6).every(h => h === 0) && (hextets[6] !== 0 || hextets[7] > 1)
    if (isIpv4Mapped || isIpv4Compatible) {
      const mappedOctets: [number, number, number, number] = [
        (hextets[6] >> 8) & 0xFF,
        hextets[6] & 0xFF,
        (hextets[7] >> 8) & 0xFF,
        hextets[7] & 0xFF,
      ]
      return validateIpv4Octets(mappedOctets, allowPrivateHosts)
    }

    // Link-local fe80::/10
    if ((hextets[0] & 0xFFC0) === 0xFE80) {
      return 'pushChannel.baseUrl 不允许指向链路本地地址 (fe80::/10)'
    }

    // Multicast ff00::/8
    if ((hextets[0] & 0xFF00) === 0xFF00) {
      return 'pushChannel.baseUrl 不允许指向组播地址 (ff00::/8)'
    }

    // Unique local fc00::/7
    if ((hextets[0] & 0xFE00) === 0xFC00 && !allowPrivateHosts) {
      return 'pushChannel.baseUrl 不允许指向内网私有地址（如需允许局域网网关，请设置 MAGICPUSH_ALLOW_PRIVATE_HOSTS=true）'
    }

    return null
  }

  return 'pushChannel.baseUrl 目标 IP 地址无效'
}

export function validatePushChannelUrl(rawUrl: unknown, options?: PushUrlValidationOptions): string | null {
  if (typeof rawUrl !== 'string') {
    return 'pushChannel.baseUrl 无效'
  }
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return options?.allowEmpty ? null : 'pushChannel.baseUrl 不能为空'
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return 'pushChannel.baseUrl URL 格式无效'
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'pushChannel.baseUrl 仅支持 http 或 https 协议'
  }

  if (parsed.username || parsed.password) {
    return 'pushChannel.baseUrl 不允许包含用户名或密码'
  }

  const bareHost = parsed.hostname.toLowerCase().replace(/\.+$/, '')
  if (!bareHost) {
    return 'pushChannel.baseUrl 缺少有效主机名'
  }

  if (bareHost === 'localhost' || bareHost.endsWith('.localhost')) {
    return 'pushChannel.baseUrl 不允许指向本地回环主机 (localhost)'
  }

  const unbracketed = bareHost.startsWith('[') && bareHost.endsWith(']')
    ? bareHost.slice(1, -1)
    : bareHost
  if (isIP(unbracketed) !== 0) {
    return validatePushTargetIp(unbracketed, { allowPrivateHosts: options?.allowPrivateHosts })
  }

  return null
}

export function validatePushChannelConfig(
  input: PushChannelConfig | unknown,
  options?: PushChannelValidationOptions,
): string | null {
  const config = asRecord(input)
  if (!config) {
    return 'pushChannel 配置无效'
  }
  if (config.enabled !== undefined && typeof config.enabled !== 'boolean') {
    return 'pushChannel 启用状态无效'
  }
  if (config.mode !== undefined && config.mode !== 'card' && config.mode !== 'text') {
    return 'pushChannel 推送模式无效'
  }
  if (config.token !== undefined && typeof config.token !== 'string') {
    return 'pushChannel token 无效'
  }
  if (config.baseUrl !== undefined) {
    const effectiveEnabled = typeof config.enabled === 'boolean'
      ? config.enabled
      : (options?.defaultEnabled ?? false)
    const urlError = validatePushChannelUrl(config.baseUrl, {
      allowEmpty: !effectiveEnabled,
      allowPrivateHosts: options?.allowPrivateHosts,
    })
    if (urlError) {
      return urlError
    }
  }
  return null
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
