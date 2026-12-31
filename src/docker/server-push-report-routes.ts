import type express from 'express'
import { validatePushChannelConfig, validatePushChannelUrl } from './config-validation'
import type { AppContext } from './server-types'

export function registerPushReportRoutes(app: express.Express, ctx: AppContext): void {
  app.get('/api/push-report', async (_req, res) => {
    try {
      res.json(await ctx.getPushReportSnapshot())
    } catch (e: unknown) {
      res.status(500).json({ error: e instanceof Error ? e.message : String(e) })
    }
  })

  app.post('/api/push-report/channel', async (req, res) => {
    try {
      const rawBody = req.body
      if (rawBody !== undefined && (typeof rawBody !== 'object' || rawBody === null || Array.isArray(rawBody))) {
        return res.status(400).json({ error: 'pushChannel 配置无效' })
      }
      const body = (rawBody || {}) as { enabled?: unknown, baseUrl?: unknown, token?: unknown, mode?: unknown }
      const currentChannel = ctx.getConfig()?.pushChannel
      const effectiveEnabled = typeof body.enabled === 'boolean'
        ? body.enabled
        : (currentChannel?.enabled ?? false)

      const validationError = validatePushChannelConfig(body, { defaultEnabled: effectiveEnabled })
      if (validationError) {
        return res.status(400).json({ error: validationError })
      }
      if (body.baseUrl === undefined && effectiveEnabled && currentChannel?.baseUrl) {
        const existingUrlError = validatePushChannelUrl(currentChannel.baseUrl, { allowEmpty: false })
        if (existingUrlError) {
          return res.status(400).json({ error: existingUrlError })
        }
      }

      const update: Record<string, unknown> = {}

      if (typeof body.enabled === 'boolean') {
        update.enabled = body.enabled
      }
      if (typeof body.baseUrl === 'string') {
        update.baseUrl = body.baseUrl.trim()
      }
      if (typeof body.mode === 'string') {
        update.mode = body.mode === 'text' ? 'text' : 'card'
      }
      // 令牌留空表示「不修改」，避免界面里回填明文
      if (typeof body.token === 'string' && body.token.trim()) {
        update.token = body.token.trim()
      }

      await ctx.saveTaskConfig({ pushChannel: update } as never)
      const snapshot = await ctx.getPushReportSnapshot()
      res.json({ ok: true, channel: snapshot.channel })
    } catch (e: unknown) {
      res.status(500).json({ error: e instanceof Error ? e.message : String(e) })
    }
  })

  app.post('/api/push-report/test', async (_req, res) => {
    const result = await ctx.sendPushTest()
    if (!result.ok) {
      return res.status(502).json({ error: result.error || '推送失败' })
    }
    res.json({ ok: true })
  })

  app.post('/api/push-report/send', async (_req, res) => {
    const result = await ctx.sendPushReportNow()
    if (!result.ok) {
      return res.status(502).json({ error: result.error || '推送失败' })
    }
    res.json({ ok: true })
  })
}
