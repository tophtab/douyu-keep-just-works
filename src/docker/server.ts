import express from 'express'
import { createAuthHandlers } from './server-auth'
import { registerConfigRoutes } from './server-config-routes'
import { registerCookieSourceRoutes } from './server-cookie-source-routes'
import { registerFansRoutes } from './server-fans-routes'
import { registerPushReportRoutes } from './server-push-report-routes'
import { registerTaskRoutes } from './server-task-routes'
import type { AppContext, JobStatus } from './server-types'
import { isDockerWebUiPagePath, registerWebUiRoutes } from './server-webui-routes'

export type { AppContext, JobStatus }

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

export function createServer(ctx: AppContext): express.Express {
  const app = express()
  const auth = createAuthHandlers(ctx)

  app.use(express.json())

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
