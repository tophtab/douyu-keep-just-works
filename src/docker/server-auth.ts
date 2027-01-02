import crypto from 'node:crypto'
import type express from 'express'
import type { AppContext } from './server-types'

const AUTH_COOKIE_NAME = 'dykw_session'
const AUTH_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30

export const MAX_SESSIONS = 256
export const MAX_LOGIN_FAILURE_ENTRIES = 1024

export interface AuthHandlerOptions {
  cookieSecure?: boolean
  maxSessions?: number
  maxLoginFailureEntries?: number
  now?: () => number
}

export interface AuthHandlers {
  isAuthenticated(req: express.Request): boolean
  registerAuthRoutes(app: express.Express): void
  registerProtectedBoundary(app: express.Express, isPublicPagePath: (path: string) => boolean): void
  getStats(): { sessionCount: number, loginFailureCount: number }
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = Object.create(null)
  if (!cookieHeader) {
    return cookies
  }

  for (const chunk of cookieHeader.split(';')) {
    const [name, ...rest] = chunk.split('=')
    const key = name?.trim()
    if (!key) {
      continue
    }

    try {
      cookies[key] = decodeURIComponent(rest.join('=').trim())
    } catch {
      // 忽略格式错误的 Cookie 条目，且不记录原始 Cookie 内容
    }
  }

  return cookies
}

export function serializeCookie(name: string, value: string, options: {
  maxAge?: number
  httpOnly?: boolean
  sameSite?: 'Strict' | 'Lax'
  secure?: boolean
} = {}): string {
  const segments = [`${name}=${encodeURIComponent(value)}`, 'Path=/']

  if (typeof options.maxAge === 'number') {
    segments.push(`Max-Age=${options.maxAge}`)
  }
  if (options.httpOnly !== false) {
    segments.push('HttpOnly')
  }
  if (options.sameSite) {
    segments.push(`SameSite=${options.sameSite}`)
  }
  if (options.secure) {
    segments.push('Secure')
  }

  return segments.join('; ')
}

const LOGIN_FAIL_WINDOW_MS = 5 * 60 * 1000
const LOGIN_FAIL_LIMIT = 5
const LOGIN_LOCK_MS = 60 * 1000

interface LoginFailureEntry {
  count: number
  inFlight: number
  firstAt: number
  lockedUntil: number
}

interface LoginAttemptReservation {
  key: string
  entry: LoginFailureEntry
}

function isLoginFailureEntryExpired(entry: LoginFailureEntry, currentNow: number): boolean {
  if (entry.inFlight > 0) {
    return false
  }
  if (entry.lockedUntil > currentNow) {
    return false
  }
  if (entry.count === 0) {
    return true
  }
  return currentNow - entry.firstAt > LOGIN_FAIL_WINDOW_MS
}

function evictOldestEntries<K, V>(
  map: Map<K, V>,
  maxSize: number,
  canEvict: (value: V) => boolean = () => true,
): void {
  if (map.size < maxSize) {
    return
  }
  for (const [key, value] of map.entries()) {
    if (map.size < maxSize) {
      break
    }
    if (canEvict(value)) {
      map.delete(key)
    }
  }
}

export function createAuthHandlers(ctx: AppContext, options: AuthHandlerOptions = {}): AuthHandlers {
  const maxSessions = Math.max(1, options.maxSessions ?? MAX_SESSIONS)
  const maxLoginFailureEntries = Math.max(1, options.maxLoginFailureEntries ?? MAX_LOGIN_FAILURE_ENTRIES)
  const now = options.now ?? (() => Date.now())
  const sessions = new Map<string, number>()
  // 简单的暴力破解防护：同一 IP 5 分钟内失败 5 次，锁 60 秒
  const loginFailures = new Map<string, LoginFailureEntry>()

  function isSecureCookie(req: express.Request): boolean {
    if (typeof options.cookieSecure === 'boolean') {
      return options.cookieSecure
    }
    return Boolean(req.secure)
  }

  function cleanupExpiredSessions(currentNow = now()): void {
    for (const [token, expiresAt] of sessions.entries()) {
      if (expiresAt <= currentNow) {
        sessions.delete(token)
      }
    }
  }

  function cleanupExpiredLoginFailures(currentNow = now()): void {
    for (const [key, entry] of loginFailures.entries()) {
      if (isLoginFailureEntryExpired(entry, currentNow)) {
        loginFailures.delete(key)
      }
    }
  }

  function getSessionToken(req: express.Request): string | null {
    const cookies = parseCookies(req.headers.cookie)
    const token = cookies[AUTH_COOKIE_NAME]
    return token || null
  }

  function isAuthenticated(req: express.Request): boolean {
    const currentNow = now()
    cleanupExpiredSessions(currentNow)
    const token = getSessionToken(req)
    if (!token) {
      return false
    }

    const expiresAt = sessions.get(token)
    if (!expiresAt || expiresAt <= currentNow) {
      sessions.delete(token)
      return false
    }

    return true
  }

  function issueSession(req: express.Request, res: express.Response): void {
    const currentNow = now()
    cleanupExpiredSessions(currentNow)
    evictOldestEntries(sessions, maxSessions)
    const token = crypto.randomBytes(24).toString('hex')
    sessions.set(token, currentNow + (AUTH_COOKIE_MAX_AGE_SECONDS * 1000))
    res.setHeader('Set-Cookie', serializeCookie(AUTH_COOKIE_NAME, token, {
      maxAge: AUTH_COOKIE_MAX_AGE_SECONDS,
      sameSite: 'Strict',
      secure: isSecureCookie(req),
    }))
  }

  function clearSession(req: express.Request, res: express.Response): void {
    const token = getSessionToken(req)
    if (token) {
      sessions.delete(token)
    }
    res.setHeader('Set-Cookie', serializeCookie(AUTH_COOKIE_NAME, '', {
      maxAge: 0,
      sameSite: 'Strict',
      secure: isSecureCookie(req),
    }))
  }

  function clientKey(req: express.Request): string {
    return req.ip || req.socket?.remoteAddress || 'unknown'
  }

  function acquireLoginAttempt(req: express.Request): { ok: true, reservation: LoginAttemptReservation } | { ok: false, error: string } {
    const currentNow = now()
    cleanupExpiredLoginFailures(currentNow)
    const key = clientKey(req)
    const existing = loginFailures.get(key)
    if (existing) {
      if (existing.lockedUntil > currentNow) {
        const seconds = Math.ceil((existing.lockedUntil - currentNow) / 1000)
        return { ok: false, error: `密码错误次数过多，请 ${seconds} 秒后再试` }
      }
      if (existing.count > 0 && currentNow - existing.firstAt > LOGIN_FAIL_WINDOW_MS) {
        existing.count = 0
        existing.firstAt = currentNow
      }
      if (existing.count + existing.inFlight >= LOGIN_FAIL_LIMIT) {
        return { ok: false, error: '密码错误次数过多，请稍后再试' }
      }
      existing.inFlight += 1
      // 刷新插入顺序，避免活跃 IP 先于旧条目被淘汰
      loginFailures.delete(key)
      loginFailures.set(key, existing)
      return { ok: true, reservation: { key, entry: existing } }
    }

    evictOldestEntries(loginFailures, maxLoginFailureEntries, item => item.inFlight === 0)
    const entry: LoginFailureEntry = {
      count: 0,
      inFlight: 1,
      firstAt: currentNow,
      lockedUntil: 0,
    }
    loginFailures.set(key, entry)
    return { ok: true, reservation: { key, entry } }
  }

  function recordLoginFailure(reservation: LoginAttemptReservation): void {
    const currentNow = now()
    const { key, entry } = reservation
    if (entry.lockedUntil <= currentNow) {
      if (entry.count > 0 && currentNow - entry.firstAt > LOGIN_FAIL_WINDOW_MS) {
        entry.count = 0
      }
      if (entry.count === 0) {
        entry.firstAt = currentNow
      }
      entry.count += 1
      if (entry.count >= LOGIN_FAIL_LIMIT) {
        entry.lockedUntil = currentNow + LOGIN_LOCK_MS
        entry.count = 0
        entry.firstAt = currentNow
      }
    }
    cleanupExpiredLoginFailures(currentNow)
    if (loginFailures.get(key) === entry) {
      // 刷新插入顺序，避免活跃攻击者 IP 先于旧条目被淘汰
      loginFailures.delete(key)
      loginFailures.set(key, entry)
    }
  }

  function clearLoginFailures(reservation: LoginAttemptReservation): void {
    const currentNow = now()
    const { key, entry } = reservation
    if (entry.lockedUntil > currentNow) {
      return
    }
    entry.count = 0
    if (entry.inFlight === 0 && loginFailures.get(key) === entry) {
      loginFailures.delete(key)
    }
  }

  function releaseLoginAttempt(reservation: LoginAttemptReservation): void {
    const { key, entry } = reservation
    entry.inFlight = Math.max(0, entry.inFlight - 1)
    const currentNow = now()
    if (loginFailures.get(key) !== entry) {
      return
    }
    if (isLoginFailureEntryExpired(entry, currentNow)) {
      loginFailures.delete(key)
      return
    }
    if (loginFailures.size > maxLoginFailureEntries) {
      evictOldestEntries(loginFailures, maxLoginFailureEntries + 1, item => item.inFlight === 0)
    }
  }

  function registerAuthRoutes(app: express.Express): void {
    app.get('/api/auth/status', (req, res) => {
      res.json({ authenticated: isAuthenticated(req) })
    })

    app.post('/api/auth/login', async (req, res) => {
      const password = typeof req.body?.password === 'string' ? req.body.password : ''
      if (!password) {
        return res.status(400).json({ error: '请输入密码' })
      }

      const attempt = acquireLoginAttempt(req)
      if (!attempt.ok) {
        return res.status(429).json({ error: attempt.error })
      }

      try {
        if (!(await ctx.passwordStore.verify(password))) {
          recordLoginFailure(attempt.reservation)
          return res.status(400).json({ error: '密码错误' })
        }

        clearLoginFailures(attempt.reservation)
        issueSession(req, res)
        res.json({ ok: true })
      } finally {
        releaseLoginAttempt(attempt.reservation)
      }
    })

    app.post('/api/auth/logout', (req, res) => {
      clearSession(req, res)
      res.json({ ok: true })
    })

    // 登录页展示的密码提示（未登录可读，只返回提示文本）
    app.get('/api/auth/hint', (_req, res) => {
      res.json({ hint: ctx.passwordStore.hint() })
    })

    // 当前密码来源（是否自定义过、更新时间），不含任何密码内容
    app.get('/api/auth/password-info', (req, res) => {
      if (!isAuthenticated(req)) {
        return res.status(401).json({ error: '请先登录' })
      }
      res.json(ctx.passwordStore.info())
    })

    // 设置密码提示（需登录）；空串表示清除
    app.post('/api/auth/hint', async (req, res) => {
      if (!isAuthenticated(req)) {
        return res.status(401).json({ error: '请先登录' })
      }
      const hint = typeof req.body?.hint === 'string' ? req.body.hint : ''
      const result = await ctx.passwordStore.setHint(hint)
      if (!result.ok) {
        return res.status(400).json({ error: result.error || '保存失败' })
      }
      res.json({ ok: true, hint: result.hint || '' })
    })

    // 修改密码：校验旧密码 → 写 scrypt 哈希 → 注销其他会话，当前会话换新
    app.post('/api/auth/password', async (req, res) => {
      if (!isAuthenticated(req)) {
        return res.status(401).json({ error: '请先登录' })
      }

      const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : ''
      const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : ''
      if (!currentPassword || !newPassword) {
        return res.status(400).json({ error: '请填写当前密码和新密码' })
      }

      const attempt = acquireLoginAttempt(req)
      if (!attempt.ok) {
        return res.status(429).json({ error: attempt.error })
      }

      try {
        const result = await ctx.passwordStore.change(currentPassword, newPassword)
        if (!result.ok) {
          if (result.code === 'INVALID_CURRENT_PASSWORD') {
            recordLoginFailure(attempt.reservation)
          }
          return res.status(400).json({ error: result.error || '修改失败' })
        }

        clearLoginFailures(attempt.reservation)
        // 改密后所有旧会话失效，给当前请求换一个新会话，避免自己被踢下线
        sessions.clear()
        issueSession(req, res)
        res.json({ ok: true, info: ctx.passwordStore.info() })
      } finally {
        releaseLoginAttempt(attempt.reservation)
      }
    })
  }

  function registerProtectedBoundary(app: express.Express, isPublicPagePath: (path: string) => boolean): void {
    app.use((req, res, next) => {
      if (
        isPublicPagePath(req.path)
        || req.path === '/api/auth/status'
        || req.path === '/api/auth/login'
        || req.path === '/api/auth/logout'
        || (req.path === '/api/auth/hint' && req.method === 'GET')
      ) {
        next()
        return
      }

      if (isAuthenticated(req)) {
        next()
        return
      }

      if (req.path.startsWith('/api/')) {
        res.status(401).json({ error: '请先登录' })
        return
      }

      res.redirect('/')
    })
  }

  function getStats(): { sessionCount: number, loginFailureCount: number } {
    return {
      sessionCount: sessions.size,
      loginFailureCount: loginFailures.size,
    }
  }

  return {
    isAuthenticated,
    registerAuthRoutes,
    registerProtectedBoundary,
    getStats,
  }
}
