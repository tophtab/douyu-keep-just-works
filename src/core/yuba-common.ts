import { getCookieValue, makeHeaders } from './api'

export { mapWithConcurrency } from './async'
export { errorMessage } from './errors'

export const YUBA_HOST = 'https://yuba.douyu.com'
export const YUBA_MAPI_HOST = 'https://mapi-yuba.douyu.com'

const DOUYU_DY_TOKEN_COOKIE_KEYS = ['acf_uid', 'acf_biz', 'acf_stk', 'acf_ct', 'acf_ltkid']

export type YubaBody = Record<string, unknown>

export function readNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

export function readString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function hasAnyPayloadField(payload: YubaBody, names: string[]): boolean {
  return names.some(name => Object.hasOwn(payload, name) && payload[name] !== null && payload[name] !== undefined)
}

export function assertYubaPayloadFields(payload: YubaBody, fields: Array<{ label: string; names: string[] }>, messagePrefix: string): void {
  const missingLabels = fields
    .filter(group => !hasAnyPayloadField(payload, group.names))
    .map(group => group.label)

  if (missingLabels.length > 0) {
    throw new Error(`${messagePrefix}: ${missingLabels.join(', ')}`)
  }
}

export function parseYubaBody(response: unknown, fallbackMessage: string): YubaBody {
  if (typeof response !== 'object' || response === null) {
    throw new Error(fallbackMessage)
  }
  return response as YubaBody
}

export function getYubaErrorCode(body: YubaBody): number {
  return readNumber(body.error ?? body.status_code, 0)
}

export function getYubaErrorMessage(body: YubaBody, fallbackMessage: string): string {
  return readString(body.msg ?? body.message, fallbackMessage) || fallbackMessage
}

export function makeYubaHeaders(cookie: string, referer: string, extraHeaders: Record<string, string> = {}) {
  return makeHeaders(cookie, {
    referer,
    origin: YUBA_HOST,
    extraHeaders,
  })
}

export function createDouyuDyToken(cookie: string): string {
  const parts = DOUYU_DY_TOKEN_COOKIE_KEYS.map(key => getCookieValue(cookie, key))
  const missingKeys = DOUYU_DY_TOKEN_COOKIE_KEYS.filter((_, index) => !parts[index])
  if (missingKeys.length > 0) {
    throw new Error(`Cookie中没有找到${missingKeys.join(', ')}，鱼吧 dy-token 签到需要完整主站登录态`)
  }

  return parts.join('_')
}

export function makeYubaDyTokenHeaders(yubaCookie: string, mainCookie: string, referer: string, extraHeaders: Record<string, string> = {}) {
  return makeYubaHeaders(yubaCookie, referer, {
    'Content-Type': 'application/x-www-form-urlencoded',
    'dy-client': 'pc',
    'dy-token': createDouyuDyToken(mainCookie),
    ...extraHeaders,
  })
}

export function makeYubaMobileTokenHeaders(yubaCookie: string, mainCookie: string, referer: string, extraHeaders: Record<string, string> = {}) {
  return makeHeaders(yubaCookie, {
    referer,
    origin: YUBA_HOST,
    extraHeaders: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'client': 'android',
      'token': createDouyuDyToken(mainCookie),
      ...extraHeaders,
    },
  })
}
