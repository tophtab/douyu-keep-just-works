import path from 'node:path'
import express from 'express'
import { getHtml, WEBUI_ASSET_ROOT } from './webui'
import { DOCKER_WEBUI_PAGE_ROUTES, normalizePagePath } from './webui-routes'
import type { AppContext } from './server-types'

const DOCKER_WEBUI_PAGE_PATHS = new Set<string>(Object.values(DOCKER_WEBUI_PAGE_ROUTES))

export function isDockerWebUiPagePath(routePath: string): boolean {
  return DOCKER_WEBUI_PAGE_PATHS.has(normalizePagePath(routePath))
}

export function registerWebUiRoutes(
  app: express.Express,
  ctx: AppContext,
  isAuthenticated: (req: express.Request) => boolean = () => false,
): void {
  app.use('/assets', express.static(path.join(WEBUI_ASSET_ROOT, 'assets'), {
    maxAge: '1y',
    immutable: true,
    fallthrough: true,
    index: false,
  }))

  app.use(express.static(WEBUI_ASSET_ROOT, {
    fallthrough: true,
    index: false,
  }))

  app.use((req, res, next) => {
    if (req.method !== 'GET' || !isDockerWebUiPagePath(req.path)) {
      next()
      return
    }
    // 页面 HTML 按请求会话注入登录态，不能被共享缓存复用
    res.setHeader('Cache-Control', 'no-store')
    res.type('html').send(getHtml(ctx.getConfig()?.ui?.themeMode, isAuthenticated(req)))
  })
}
