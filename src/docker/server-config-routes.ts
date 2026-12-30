import type express from 'express'
import type { DockerConfig } from '../core/types'
import type { DockerConfigUpdate } from './config-store'
import { validatePushChannelConfig } from './config-validation'
import { getNextCronRuns, validateCronExpression } from './cron'
import { sendJsonOk, sendJsonResult } from './server-route-utils'
import type { AppContext } from './server-types'
import { getTaskOverviewSummary, hasEnabledTaskConfig, TASK_TYPES, validateTaskConfig } from './task-metadata'

function hasConfiguredCookieSource(config: DockerConfig | null | undefined): boolean {
  return Boolean(
    config?.loginCookies.main.trim()
    || config?.loginCookies.yuba.trim(),
  )
}

function summarizeCookieSource(config: DockerConfig | null | undefined): string {
  return hasConfiguredCookieSource(config) ? 'local' : 'none'
}

function summarizeConfig(config: DockerConfig | null) {
  return {
    cookieSaved: hasConfiguredCookieSource(config),
    cookieSource: summarizeCookieSource(config),
    passportConfigured: Boolean(config?.loginCookies.passport.trim()),
    ...getTaskOverviewSummary(config),
  }
}

function validateConfigPayload(payload: DockerConfigUpdate, currentConfig?: DockerConfig | null): string | null {
  for (const type of TASK_TYPES) {
    const taskConfig = payload[type]
    if (!taskConfig) {
      continue
    }
    const error = validateTaskConfig(type, taskConfig)
    if (error) {
      return error
    }
  }
  if (payload.loginCookies && (typeof payload.loginCookies !== 'object' || Array.isArray(payload.loginCookies))) {
    return 'loginCookies 配置无效'
  }
  if (payload.ui && typeof payload.ui !== 'object') {
    return 'ui 配置无效'
  }
  if (payload.pushChannel !== undefined) {
    const pushChannelError = validatePushChannelConfig(payload.pushChannel, {
      defaultEnabled: currentConfig?.pushChannel?.enabled ?? false,
    })
    if (pushChannelError) {
      return pushChannelError
    }
  }
  return null
}

function resolveConfigRouteErrorStatus(): number {
  return 500
}

export function registerConfigRoutes(app: express.Express, ctx: AppContext): void {
  app.get('/api/config', (_req, res) => {
    const config = ctx.getConfig()
    if (!config) {
      return res.json({ exists: false })
    }
    res.json({
      exists: true,
      data: config,
    })
  })

  app.get('/api/overview', (_req, res) => {
    const config = ctx.getConfig()
    const status = ctx.getStatus()
    const recentLogs = ctx.getLogs().slice(-10)
    res.json({
      ...summarizeConfig(config),
      timezone: 'Asia/Shanghai',
      ready: Boolean(hasConfiguredCookieSource(config) && hasEnabledTaskConfig(config)),
      status,
      recentLogs,
    })
  })

  app.post('/api/cookie', async (req, res) => {
    const mainCookie = String(req.body?.mainCookie ?? '').trim()
    const yubaCookie = String(req.body?.yubaCookie || '').trim()
    if (!mainCookie && !yubaCookie) {
      return res.status(400).json({ error: '缺少 cookie' })
    }

    await sendJsonOk(res, () => ctx.saveCookie({ main: mainCookie, yuba: yubaCookie }), resolveConfigRouteErrorStatus)
  })

  app.post('/api/config', async (req, res) => {
    const payload = req.body as DockerConfigUpdate
    const validationError = validateConfigPayload(payload, ctx.getConfig())
    if (validationError) {
      return res.status(400).json({ error: validationError })
    }

    await sendJsonOk(
      res,
      () => ctx.saveTaskConfig(payload),
      resolveConfigRouteErrorStatus,
    )
  })

  app.get('/api/status', (_req, res) => {
    res.json(ctx.getStatus())
  })

  app.get('/api/cron-preview', (req, res) => {
    const cron = String(req.query.value || '').trim()
    const error = validateCronExpression('cron 表达式', cron)
    if (error) {
      return res.status(400).json({ error })
    }
    res.json({ runs: getNextCronRuns(cron) })
  })

  app.get('/api/logs', async (req, res) => {
    // 不传 date：返回内存里的实时日志（今天），传 after 时返回游标增量
    // 传 date=YYYY-MM-DD：读对应日期的落盘文件，供「运行日志」页看历史
    const date = typeof req.query.date === 'string' ? req.query.date.trim() : ''
    if (!date) {
      if (typeof req.query.after === 'string') {
        const after = req.query.after.trim()
        if (ctx.getLogsSince) {
          res.json(ctx.getLogsSince(after || undefined))
          return
        }
        res.json({
          cursor: '',
          reset: true,
          logs: ctx.getLogs(),
        })
        return
      }
      res.json(ctx.getLogs())
      return
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      res.status(400).json({ error: '日期格式应为 YYYY-MM-DD' })
      return
    }
    await sendJsonResult(res, async () => await ctx.getLogsForDay(date), resolveConfigRouteErrorStatus)
  })

  app.get('/api/logs/days', async (_req, res) => {
    await sendJsonResult(res, async () => ({ days: await ctx.listLogDays() }), resolveConfigRouteErrorStatus)
  })

  app.delete('/api/logs', async (_req, res) => {
    await sendJsonResult(res, async () => {
      await ctx.clearLogs()
      return { ok: true }
    }, resolveConfigRouteErrorStatus)
  })
}
