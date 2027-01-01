import process from 'node:process'
import express from 'express'
import { createAuthHandlers } from './server-auth'
import { createCompressionMiddleware } from './server-compression'
import { registerConfigRoutes } from './server-config-routes'
import { registerCookieSourceRoutes } from './server-cookie-source-routes'
import { registerFansRoutes } from './server-fans-routes'
import { registerPushReportRoutes } from './server-push-report-routes'
import { registerTaskRoutes } from './server-task-routes'
import type { AppContext, JobStatus } from './server-types'
import { isDockerWebUiPagePath, registerWebUiRoutes } from './server-webui-routes'

export type { AppContext, JobStatus }

export type TrustProxySetting = boolean | number | string | string[]

export interface ServerOptions {
  trustProxy?: TrustProxySetting
  cookieSecure?: boolean | string
}

export function parseTrustProxy(raw: TrustProxySetting | undefined): TrustProxySetting {
  if (raw === undefined) {
    return false
  }
  if (typeof raw === 'boolean' || typeof raw === 'number' || Array.isArray(raw)) {
    return raw
  }

  const trimmed = raw.trim()
  if (!trimmed) {
    return false
  }

  const lower = trimmed.toLowerCase()
  if (lower === 'true') {
    return true
  }
  if (lower === 'false' || lower === '0') {
    return false
  }
  if (/^\d+$/.test(trimmed)) {
    return Number.parseInt(trimmed, 10)
  }

  return trimmed
}

export function parseCookieSecure(raw: boolean | string | undefined): boolean | undefined {
  if (typeof raw === 'boolean') {
    return raw
  }
  if (typeof raw !== 'string') {
    return undefined
  }

  const lower = raw.trim().toLowerCase()
  if (lower === 'true' || lower === '1' || lower === 'yes' || lower === 'on') {
    return true
  }
  if (lower === 'false' || lower === '0' || lower === 'no' || lower === 'off') {
    return false
  }

  return undefined
}

function resolveErrorStatus(err: unknown): number {
  if (typeof err === 'object' && err !== null) {
    const candidate = 'status' in err && typeof err.status === 'number'
      ? err.status
      : 'statusCode' in err && typeof err.statusCode === 'number'
        ? err.statusCode
        : 500
    if (candidate >= 400 && candidate < 600) {
      return candidate
    }
  }
  return 500
}

export function createServer(ctx: AppContext, options: ServerOptions = {}): express.Express {
  const app = express()
  const trustProxy = parseTrustProxy(options.trustProxy ?? process.env.TRUST_PROXY)
  const cookieSecure = parseCookieSecure(options.cookieSecure ?? process.env.COOKIE_SECURE)

  app.set('trust proxy', trustProxy)
  const auth = createAuthHandlers(ctx, { cookieSecure })

  app.use(express.json())
  app.use(createCompressionMiddleware())

  registerWebUiRoutes(app, ctx, auth.isAuthenticated)
  auth.registerAuthRoutes(app)
  auth.registerProtectedBoundary(app, isDockerWebUiPagePath)
  registerConfigRoutes(app, ctx)
  registerFansRoutes(app, ctx)
  registerCookieSourceRoutes(app, ctx)
  registerTaskRoutes(app, ctx)
  registerPushReportRoutes(app, ctx)

  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      next(err)
      return
    }

    const status = resolveErrorStatus(err)
    if (req.path.startsWith('/api/')) {
      res.status(status).json({
        error: status >= 500 ? '服务器内部错误' : '请求无效',
      })
      return
    }

    res.status(status).type('text/plain').send(
      status >= 500 ? 'Internal Server Error' : 'Bad Request',
    )
  })

  return app
}
