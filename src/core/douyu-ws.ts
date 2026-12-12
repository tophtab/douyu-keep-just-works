import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import type WebSocket from 'ws'

export const DOUYU_LOGIN_VK_SECRET = 'r5*^5;}2#${XF[h+;\'./.Q\'1;,-]f\'p['

export function escapeDouyuValue(value: string): string {
  return value.replace(/@/g, '@A').replace(/\//g, '@S')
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
