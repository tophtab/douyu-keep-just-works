import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import type WebSocket from 'ws'
import { getCookieValue } from './api'

export const DOUYU_LOGIN_VK_SECRET = 'r5*^5;}2#${XF[h+;\'./.Q\'1;,-]f\'p['

/** 弹幕登录必须带的 Cookie 字段；缺任意一个都会让 wsproxy 拒绝登录。 */
export const DANMAKU_LOGIN_REQUIRED_COOKIE_KEYS = ['acf_username', 'acf_ltkid', 'acf_biz', 'acf_stk', 'acf_ct']

export function escapeDouyuValue(value: string): string {
  return value.replaceAll('@', '@A').replaceAll('/', '@S')
}

export function encodeDouyuMessage(params: Record<string, string>): string {
  const payload = Object.entries(params)
    .map(([key, value]) => `${escapeDouyuValue(key)}@=${escapeDouyuValue(value)}/`)
    .join('')

  return `${payload}\0`
}

export function generateDouyuPacket(message: string): Buffer {
  const payload = Buffer.from(message, 'utf8')
  const packet = Buffer.alloc(12 + payload.length + 1)
  const length = 9 + payload.length

  packet.writeInt32LE(length, 0)
  packet.writeInt32LE(length, 4)
  packet.writeInt32LE(689, 8)
  payload.copy(packet, 12)
  packet.writeUInt8(0, 12 + payload.length)

  return packet
}

export function decodeDouyuMessages(data: WebSocket.RawData): string[] {
  const buffer = Buffer.isBuffer(data)
    ? data
    : Array.isArray(data)
      ? Buffer.concat(data)
      : Buffer.from(data)

  return Array.from(buffer.toString('utf8').matchAll(/type@=.*?\0/g), match => match[0].slice(0, -1))
}

export function randomDeviceId(): string {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz'
  const bytes = crypto.randomBytes(31)
  let suffix = ''
  for (const byte of bytes) {
    suffix += alphabet[byte % alphabet.length]
  }

  return `b${suffix}`
}

export function buildLoginVk(rt: string, devid: string): string {
  return crypto
    .createHash('md5')
    .update(`${rt}${DOUYU_LOGIN_VK_SECRET}${devid}`)
    .digest('hex')
}

export function getMissingDanmakuLoginCookieKeys(cookie: string): string[] {
  return DANMAKU_LOGIN_REQUIRED_COOKIE_KEYS.filter(key => !getCookieValue(cookie, key))
}

/**
 * 登录弹幕连接用的 loginreq 包。
 * 只带 wsproxy 鉴权需要的字段：Cookie 里的 acf_* 原样映射，
 * 不要把 `acf_auth_wl` 当 password、也不要把鱼吧的 `acf_dmjwt_token` 当 jwt 发过去，
 * 这两个值都不是 wsproxy 的登录凭证，带上反而会被判登录态无效。
 */
export function buildDanmakuLoginPacket(roomId: string, cookie: string): Buffer {
  const deviceId = randomDeviceId()
  const timestamp = String(Math.floor(Date.now() / 1000))
  const params: Record<string, string> = {
    type: 'loginreq',
    password: '',
    roomid: roomId,
  }

  const cookieMappings: Array<[string, string]> = [
    ['acf_username', 'username'],
    ['acf_ltkid', 'ltkid'],
    ['acf_biz', 'biz'],
    ['acf_stk', 'stk'],
    ['acf_ct', 'ct'],
  ]
  for (const [cookieKey, paramKey] of cookieMappings) {
    const value = getCookieValue(cookie, cookieKey)
    if (value) {
      params[paramKey] = value
    }
  }

  Object.assign(params, {
    devid: deviceId,
    rt: timestamp,
    pt: '2',
    vk: buildLoginVk(timestamp, deviceId),
    ver: '20180222',
    aver: '219032101',
    dmbt: 'mobile safari',
    dmbv: '11',
  })

  return generateDouyuPacket(encodeDouyuMessage(params))
}
