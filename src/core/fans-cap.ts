import type { Buffer } from 'node:buffer'
import WebSocket from 'ws'
import { DOUYU_USER_AGENT, getCookieValue } from './api'
import { buildLoginVk, decodeDouyuMessages, encodeDouyuMessage, generateDouyuPacket, randomDeviceId } from './douyu-ws'
import type { Logger } from './types'

/** 上限探测失败是因为登录态无效：不要继续换端口重试。 */
export class FansCapAuthError extends Error {}

export interface FanCapEntry {
  /** 粉丝牌房间号 */
  roomId: number
  /** 房间当日真实亲密度上限（blst.mafim / 100） */
  cap: number
  /** 房间当日已获亲密度（blst.afim / 100） */
  today: number
}

export const FANS_CAP_WS_PORTS = [6671, 6674, 6672]
const DEFAULT_PROBE_TIMEOUT_MS = 10000
const LOGIN_ERROR_CODES = new Set([51, 4206])

function unescapeDouyuValue(value: string): string {
  return value.replace(/@S/g, '/').replace(/@A/g, '@')
}

function readDouyuField(message: string, key: string): string | undefined {
  const match = message.match(new RegExp(`(?:^|/)${key}@=([^/]*)`))
  return match ? unescapeDouyuValue(match[1]) : undefined
}

/**
 * 解析 `type@=blst` 帧。真实帧形如：
 * `type@=blst/wf@=2/list@=rid@AA=71415@ASbnn@AA=CSTG@ASafim@AA=1000@ASmafim@AA=1000000@AS@Srid@AA=74751...`
 * `list` 的值被转义了两层：字段之间是 `@AS`，粉丝牌之间是 `@AS@S`，键值之间是 `@AA=`。
 * `afim` / `mafim` 是 ×100 的整数。
 */
export function parseBlstMessage(message: string): FanCapEntry[] {
  const listToken = message.split('/').find(token => token.startsWith('list@='))
  if (!listToken) {
    return []
  }

  const entries: FanCapEntry[] = []
  for (const item of listToken.slice('list@='.length).split('@AS@S')) {
    if (!item) {
      continue
    }
    const fields = new Map<string, string>()
    for (const field of item.split('@AS')) {
      const separatorIndex = field.indexOf('@AA=')
      if (separatorIndex < 0) {
        continue
      }
      fields.set(field.slice(0, separatorIndex), unescapeDouyuValue(unescapeDouyuValue(field.slice(separatorIndex + 4))))
    }

    const roomId = Number(fields.get('rid'))
    if (!Number.isFinite(roomId) || roomId <= 0) {
      continue
    }
    const mafim = Number(fields.get('mafim'))
    const afim = Number(fields.get('afim'))
    entries.push({
      roomId,
      cap: Number.isFinite(mafim) ? mafim / 100 : 0,
      today: Number.isFinite(afim) ? afim / 100 : 0,
    })
  }

  return entries
}

function buildProbeLoginPacket(roomId: string, cookie: string): Buffer {
  const deviceId = getCookieValue(cookie, 'acf_did') || getCookieValue(cookie, 'dy_did') || randomDeviceId()
  const rt = String(Math.floor(Date.now() / 1000))
  const params: Record<string, string> = {
    type: 'loginreq',
    roomid: roomId,
    dfl: '',
    devid: deviceId,
    ct: '0',
    pt: '2',
    cvr: '0',
    tvr: '7',
    apd: '',
    rt,
    vk: buildLoginVk(rt, deviceId),
    ver: '20220825',
    aver: '218101901',
    dmbt: 'chrome',
    dmbv: '157',
  }

  const cookieMappings: Array<[string, string]> = [
    ['acf_username', 'username'],
    ['acf_auth_wl', 'password'],
    ['acf_ltkid', 'ltkid'],
    ['acf_biz', 'biz'],
    ['acf_stk', 'stk'],
    ['acf_dmjwt_token', 'jwt'],
  ]
  for (const [cookieKey, paramKey] of cookieMappings) {
    const value = getCookieValue(cookie, cookieKey)
    params[paramKey] = value || ''
  }

  return generateDouyuPacket(encodeDouyuMessage(params))
}

function readLoginFailure(message: string): string | null {
  const errorText = readDouyuField(message, 'error')
  const errorCode = errorText === undefined || errorText === '' ? undefined : Number(errorText)
  if (errorCode !== undefined && Number.isFinite(errorCode) && LOGIN_ERROR_CODES.has(errorCode)) {
    return `登录态无效(error ${errorCode})`
  }
  if (!message.includes('roomgroup@=1')) {
    return '登录鉴权未通过'
  }
  return null
}

function connectForCaps(options: {
  port: number
  cookie: string
  roomId: number
  timeoutMs: number
}): Promise<FanCapEntry[]> {
  const { port, cookie, roomId, timeoutMs } = options
  const { promise, resolve, reject } = Promise.withResolvers<FanCapEntry[]>()
  let settled = false
  let timer: NodeJS.Timeout | undefined
  const ws = new WebSocket(`wss://wsproxy.douyu.com:${port}/`, {
    handshakeTimeout: 10000,
    headers: {
      'Cookie': cookie,
      'User-Agent': DOUYU_USER_AGENT,
      'Origin': 'https://www.douyu.com',
      'Referer': `https://www.douyu.com/${roomId}`,
    },
  })

  const finish = (error?: Error, entries?: FanCapEntry[]) => {
    if (settled) {
      return
    }
    settled = true
    clearTimeout(timer)
    ws.close()
    if (error) {
      reject(error)
    } else {
      resolve(entries || [])
    }
  }

  timer = setTimeout(() => {
    finish(new Error(`等待 blst 帧超时(${port})`))
  }, timeoutMs)

  ws.on('open', () => {
    ws.send(buildProbeLoginPacket(String(roomId), cookie))
  })

  ws.on('message', (data) => {
    for (const message of decodeDouyuMessages(data)) {
      if (message.startsWith('type@=loginres')) {
        const failure = readLoginFailure(message)
        if (failure) {
          finish(new FansCapAuthError(failure))
        }
        continue
      }
      if (message.startsWith('type@=blst')) {
        finish(undefined, parseBlstMessage(message))
      }
    }
  })

  ws.on('error', error => finish(new Error(`弹幕连接失败(${port}): ${error.message}`)))
  ws.on('close', () => {
    if (!settled) {
      finish(new Error(`弹幕连接在读到 blst 前关闭(${port})`))
    }
  })

  return promise
}

/**
 * 用登录态弹幕连接读一次 `blst`，拿到全部粉丝牌的真实上限。
 * 端口按 6671 → 6674 → 6672 依次尝试；登录态无效时直接抛 FansCapAuthError，不再换端口。
 */
export async function fetchFanCapsViaWs(options: {
  cookie: string
  roomId: number
  log?: Logger
  ports?: number[]
  timeoutMs?: number
}): Promise<FanCapEntry[]> {
  const { cookie, roomId, log, ports = FANS_CAP_WS_PORTS, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS } = options
  let lastError: Error | null = null

  for (const port of ports) {
    try {
      const entries = await connectForCaps({ port, cookie, roomId, timeoutMs })
      if (entries.length === 0) {
        lastError = new Error(`blst 帧没有解析到任何粉丝牌上限(${port})`)
        continue
      }
      return entries
    } catch (error) {
      if (error instanceof FansCapAuthError) {
        throw error
      }
      lastError = error instanceof Error ? error : new Error(String(error))
      log?.(`上限探测端口 ${port} 失败: ${lastError.message}`)
    }
  }

  throw lastError || new Error('上限探测失败: 所有弹幕端口均不可用')
}
