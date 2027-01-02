import type express from 'express'
import { validatePushChannelConfig, validatePushChannelUrl } from './config-validation'
import { sendJsonError, sendJsonResult } from './server-route-utils'
import type { AppContext } from './server-types'

function resolvePushReportErrorStatus(): number {
  return 500
}

async function sendPushActionResult(
  res: express.Response,
  run: () => Promise<{ ok: boolean, error?: string }>,
): Promise<void> {
  try {
    const result = await run()
    if (!result.ok) {
      res.status(502).json({ error: result.error || '推送失败' })
      return
    }
    res.json({ ok: true })
  } catch (error: unknown) {
    sendJsonError(res, error, resolvePushReportErrorStatus)
  }
}

export function registerPushReportRoutes(app: express.Express, ctx: AppContext): void {
  app.get('/api/push-report', async (_req, res) => {
    await sendJsonResult(res, async () => await ctx.getPushReportSnapshot(), resolvePushReportErrorStatus)
  })

  app.post('/api/push-report/channel', async (req, res) => {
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

    await sendJsonResult(res, async () => {
      await ctx.saveTaskConfig({ pushChannel: update } as never)
      const snapshot = await ctx.getPushReportSnapshot()
      return { ok: true, channel: snapshot.channel }
    }, resolvePushReportErrorStatus)
  })

  app.post('/api/push-report/test', async (_req, res) => {
    await sendPushActionResult(res, () => ctx.sendPushTest())
  })

  app.post('/api/push-report/send', async (_req, res) => {
    await sendPushActionResult(res, () => ctx.sendPushReportNow())
  })
}
