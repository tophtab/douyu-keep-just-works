const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const { buildDailyReportCard, currentDayKey, previousDayKey, recordTaskRun } = loadTypeScriptModule('src/docker/runtime-notify.ts')
const { buildTaskRunSummary, collectDeliveries } = loadTypeScriptModule('src/docker/runtime-task-summary.ts')
const { createDefaultRawDockerConfig } = loadTypeScriptModule('src/core/task-defaults.ts')

function shanghaiDayKey(date) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

function cardText(card) {
  return [
    card.fallbackText,
    ...card.elements.map(element => (typeof element.content === 'string' ? element.content : '')),
  ].join('\n')
}

/** 只保留一个已启用任务，方便断言单个任务落在哪个桶 */
function onlyKeepalive(cron) {
  const config = createDefaultRawDockerConfig()
  for (const type of ['collectGift', 'doubleCard', 'expiringGift', 'yubaCheckIn']) {
    config[type].enabled = false
  }
  config.keepalive.enabled = true
  config.keepalive.cron = cron
  return config
}

test('collectDeliveries still reads 赠送失败 lines with a space after the comma', () => {
  const logs = [
    '84452房间赠送失败: Error: timeout of 10000ms exceeded, 5个荧光棒(268)自动移交给下一个房间',
    '84453房间赠送失败: Request failed with status code 500, retry later, 3个荧光棒(268)自动移交给下一个房间',
  ]

  assert.deepEqual(collectDeliveries(logs).failed, [
    { roomId: '84452', count: 5 },
    { roomId: '84453', count: 3 },
  ])
})

test('buildTaskRunSummary reports 未送出 rooms when a task only logged failures', () => {
  const summary = buildTaskRunSummary({
    type: 'keepalive',
    label: '保活任务',
    startedAt: '2026-10-24T20:00:00.000Z',
    finishedAt: '2026-10-24T20:00:05.000Z',
    ok: true,
    logs: ['84452房间赠送失败: boom, 5个荧光棒(268)自动移交给下一个房间'],
  })

  assert.ok(summary.rows.some(row => row.item === '未送出' && row.value.includes('84452')))
  assert.match(summary.headline, /5 个未能送出/)
})

test('manual 今日汇总 labels tasks whose cron still fires today as 待执行, not 未执行', () => {
  // 每秒执行：无论当前几点，今天都还有没到点的计划
  const card = buildDailyReportCard(onlyKeepalive('* * * * * *'), undefined, { dayKey: currentDayKey() })
  const text = cardText(card)

  assert.match(text, /待执行/)
  assert.match(text, /保活任务/)
  assert.doesNotMatch(text, /未执行/)
  assert.ok(card.tags.some(tag => /待执行|稍后执行/.test(tag.text)))
})

test('scheduled report defaults to the previous day', () => {
  // 默认 09:00 推送：当天任务还没跑，只有前一天是完整的一天
  const card = buildDailyReportCard(onlyKeepalive('* * * * * *'))
  const text = cardText(card)

  assert.match(text, new RegExp(previousDayKey()))
  assert.match(text, /前一日/)
  assert.match(text, /保活任务：未执行/)
  assert.doesNotMatch(text, /待执行/)
})

test('daily report for a past day treats missing runs as 未执行', () => {
  const yesterday = shanghaiDayKey(new Date(Date.now() - 24 * 60 * 60 * 1000))
  const card = buildDailyReportCard(onlyKeepalive('* * * * * *'), undefined, { dayKey: yesterday })
  const text = cardText(card)

  assert.match(text, /保活任务：未执行/)
  assert.doesNotMatch(text, /待执行/)
  assert.ok(card.tags.some(tag => tag.text.includes('无执行记录')))
})

test('recordTaskRun scrubs secrets before recording', () => {
  const record = recordTaskRun({
    type: 'keepalive',
    ok: false,
    startedAt: '2026-10-24T20:00:00.000Z',
    error: new Error('request failed: dy_did=secretvalue123'),
    logs: ['Authorization: Bearer abcdefghijklmnop'],
  })

  assert.ok(!record.error.includes('secretvalue123'))
  assert.ok(!record.logs[0].includes('abcdefghijklmnop'))
  assert.match(record.logs[0], /\*\*\*/)
})

const {
  validatePushChannelConfig,
  validatePushChannelUrl,
  validatePushTargetIp,
} = loadTypeScriptModule('src/docker/config-validation.ts')
const { createServer } = loadTypeScriptModule('src/docker/server.ts')
const { normalizeDockerConfig } = loadTypeScriptModule('src/core/config-normalization.ts')
const { buildConfigWithPartialUpdate } = loadTypeScriptModule('src/docker/config-store.ts')

function withEnv(key, value, fn) {
  const previous = process.env[key]
  if (value === undefined) {
    delete process.env[key]
  } else {
    process.env[key] = value
  }
  const restore = () => {
    if (previous === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = previous
    }
  }
  try {
    const result = fn()
    if (result && typeof result.then === 'function') {
      return result.finally(restore)
    }
    restore()
    return result
  } catch (error) {
    restore()
    throw error
  }
}

function createPushRouteTestContext() {
  let config = normalizeDockerConfig({})
  const calls = {
    saveTaskConfig: [],
  }
  return {
    calls,
    context: {
      passwordStore: {
        verify: async candidate => candidate === 'secret',
        hint: () => '',
        info: () => ({ source: 'file' }),
        setHint: async () => ({ ok: true, hint: '' }),
        change: async () => ({ ok: true }),
      },
      getConfig: () => config,
      saveCookie: () => {},
      saveTaskConfig: async (updates) => {
        calls.saveTaskConfig.push(updates)
        config = buildConfigWithPartialUpdate(config, updates)
        return { config, fans: [] }
      },
      syncWithFans: async () => ({ config, fans: [] }),
      getStatus: () => ({}),
      getLogs: () => [],
      clearLogs: () => {},
      inspectCookieSource: async () => ({}),
      triggerTask: async () => {},
      fetchFans: async () => [],
      fetchFansStatusBase: async () => ({ fans: [], gift: {} }),
      fetchFansStatusDetails: async () => ({ fans: [], gift: {} }),
      fetchFansStatus: async () => ({ fans: [], gift: {} }),
      fetchYubaStatus: async () => ({ groups: [] }),
      getPushReportSnapshot: () => ({
        enabled: config.pushReport.enabled,
        cron: config.pushReport.cron,
        configured: Boolean(config.pushChannel.enabled && config.pushChannel.baseUrl && config.pushChannel.token),
        cookie: {
          ltp0Present: true,
          mainReady: true,
          mainMissingKeys: [],
          yubaReady: true,
          yubaMissingKeys: [],
          cookieCount: 1,
        },
        channel: {
          enabled: config.pushChannel.enabled,
          baseUrl: config.pushChannel.baseUrl,
          mode: config.pushChannel.mode,
          tokenSet: Boolean(config.pushChannel.token),
          tokenPreview: config.pushChannel.token ? '****' : '',
          source: config.pushChannel.enabled ? 'config' : 'disabled',
        },
        tasks: [],
      }),
      sendPushTest: async () => ({ ok: true }),
      sendPushReportNow: async () => ({ ok: true }),
    },
  }
}

async function withPushServer(app, run) {
  const server = app.listen(0)
  await new Promise(resolve => server.once('listening', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  try {
    await run(`http://127.0.0.1:${address.port}`)
  } finally {
    await new Promise((resolve, reject) => {
      server.close(error => (error ? reject(error) : resolve()))
    })
  }
}

async function loginForPushTests(baseUrl) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'secret' }),
  })
  assert.equal(response.status, 200)
  const setCookie = response.headers.get('set-cookie')
  assert.ok(setCookie)
  return setCookie.split(';')[0]
}

test('validatePushChannelUrl accepts public http/https URLs and blocks unsafe destinations', () => {
  assert.equal(validatePushChannelUrl('https://push.example.com'), null)
  assert.equal(validatePushChannelUrl('https://push.example.com:8443/gateway'), null)
  assert.equal(validatePushChannelUrl('http://93.184.216.34:818'), null)

  const alwaysBlocked = [
    'not-a-url',
    'file:///etc/passwd',
    'ftp://push.example.com',
    'gopher://push.example.com:70/',
    'https://user:pass@push.example.com',
    'https://token-only@push.example.com',
    'http://127.0.0.1:818',
    'http://127.0.0.2/push',
    'http://localhost:818',
    'http://localhost./',
    'http://api.localhost:818',
    'http://[::1]:818',
    'http://[::ffff:127.0.0.1]:818',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://0.0.0.0:818',
    'http://[::]:818',
    'http://[::ffff:0.0.0.0]/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[fe80::1]:818',
    'http://[::ffff:169.254.169.254]/',
  ]

  for (const url of alwaysBlocked) {
    assert.ok(validatePushChannelUrl(url), `expected ${url} to be blocked`)
  }
})

test('MAGICPUSH_ALLOW_PRIVATE_HOSTS opts in to RFC 1918 private LAN while always blocking loopback and metadata', () => {
  const privateUrls = [
    'http://10.0.0.5:818',
    'http://172.16.10.2:818',
    'http://192.168.1.50:818',
    'http://[::ffff:192.168.1.50]:818',
    'http://[fd00::10]:818',
  ]

  withEnv('MAGICPUSH_ALLOW_PRIVATE_HOSTS', undefined, () => {
    for (const url of privateUrls) {
      assert.match(validatePushChannelUrl(url), /内网私有地址/)
    }
  })

  withEnv('MAGICPUSH_ALLOW_PRIVATE_HOSTS', 'true', () => {
    for (const url of privateUrls) {
      assert.equal(validatePushChannelUrl(url), null, `expected ${url} to be allowed with opt-in`)
    }
    // Always blocked even with opt-in enabled
    assert.ok(validatePushChannelUrl('http://127.0.0.1:818'))
    assert.ok(validatePushChannelUrl('http://localhost:818'))
    assert.ok(validatePushChannelUrl('http://[::1]:818'))
    assert.ok(validatePushChannelUrl('http://0.0.0.0:818'))
    assert.ok(validatePushChannelUrl('http://169.254.169.254/latest/meta-data/'))
    assert.ok(validatePushChannelUrl('http://[fe80::1]/'))
    assert.ok(validatePushChannelUrl('https://user:pass@192.168.1.50:818'))
    assert.ok(validatePushChannelUrl('file:///etc/passwd'))
    assert.ok(validatePushTargetIp('fe80::1%eth0'))
  })
})

test('validatePushChannelConfig allows empty baseUrl when disabled and rejects it when enabled', () => {
  assert.equal(validatePushChannelConfig({ enabled: false, baseUrl: '', token: '', mode: 'card' }), null)
  assert.equal(validatePushChannelConfig({ enabled: false, baseUrl: '   ', token: '', mode: 'text' }), null)
  assert.match(validatePushChannelConfig({ enabled: true, baseUrl: '', token: 'tok', mode: 'card' }), /不能为空/)
  // Unsafe non-empty URLs are still rejected even when disabled
  assert.ok(validatePushChannelConfig({ enabled: false, baseUrl: 'http://127.0.0.1:818', token: '', mode: 'card' }))
})

test('POST /api/push-report/channel and POST /api/config enforce push URL validation', async () => {
  const { calls, context } = createPushRouteTestContext()

  await withPushServer(createServer(context), async (baseUrl) => {
    const cookie = await loginForPushTests(baseUrl)
    const headers = { 'Content-Type': 'application/json', Cookie: cookie }

    // Blocked destination on /api/push-report/channel
    const blockedChannel = await fetch(`${baseUrl}/api/push-report/channel`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ enabled: true, baseUrl: 'http://169.254.169.254/latest/meta-data/', token: 'tok' }),
    })
    assert.equal(blockedChannel.status, 400)
    assert.equal(calls.saveTaskConfig.length, 0)

    // Blocked destination on /api/config
    const blockedConfig = await fetch(`${baseUrl}/api/config`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        pushChannel: { enabled: true, baseUrl: 'http://127.0.0.1:818', token: 'tok', mode: 'card' },
      }),
    })
    assert.equal(blockedConfig.status, 400)
    assert.equal(calls.saveTaskConfig.length, 0)

    // Disabled channel with empty baseUrl is allowed on both routes
    const disabledChannel = await fetch(`${baseUrl}/api/push-report/channel`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ enabled: false, baseUrl: '' }),
    })
    assert.equal(disabledChannel.status, 200)

    const disabledConfig = await fetch(`${baseUrl}/api/config`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        pushChannel: { enabled: false, baseUrl: '', token: '', mode: 'card' },
      }),
    })
    assert.equal(disabledConfig.status, 200)

    // Valid public HTTPS URL succeeds on both routes
    const validChannel = await fetch(`${baseUrl}/api/push-report/channel`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ enabled: true, baseUrl: 'https://push.example.com', token: 'tok', mode: 'card' }),
    })
    assert.equal(validChannel.status, 200)

    const validConfig = await fetch(`${baseUrl}/api/config`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        pushChannel: { enabled: true, baseUrl: 'https://push.example.com', token: 'tok', mode: 'text' },
      }),
    })
    assert.equal(validConfig.status, 200)

    // Private LAN host respects MAGICPUSH_ALLOW_PRIVATE_HOSTS
    await withEnv('MAGICPUSH_ALLOW_PRIVATE_HOSTS', undefined, async () => {
      const rejectedPrivate = await fetch(`${baseUrl}/api/push-report/channel`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ enabled: true, baseUrl: 'http://192.168.1.50:818', token: 'tok' }),
      })
      assert.equal(rejectedPrivate.status, 400)
    })

    await withEnv('MAGICPUSH_ALLOW_PRIVATE_HOSTS', '1', async () => {
      const allowedPrivate = await fetch(`${baseUrl}/api/push-report/channel`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ enabled: true, baseUrl: 'http://192.168.1.50:818', token: 'tok' }),
      })
      assert.equal(allowedPrivate.status, 200)
    })
  })
})

test('GET /api/push-report and push action routes handle 200, 502, default error message, and 500 errors', async () => {
  const { context } = createPushRouteTestContext()
  let snapshotHandler = context.getPushReportSnapshot
  let testPushHandler = async () => ({ ok: true })
  let sendPushHandler = async () => ({ ok: true })

  context.getPushReportSnapshot = () => snapshotHandler()
  context.sendPushTest = () => testPushHandler()
  context.sendPushReportNow = () => sendPushHandler()

  await withPushServer(createServer(context), async (baseUrl) => {
    const cookie = await loginForPushTests(baseUrl)
    const headers = { 'Content-Type': 'application/json', Cookie: cookie }

    // GET /api/push-report sync throw -> 500
    snapshotHandler = () => {
      throw new Error('snapshot sync boom')
    }
    const syncErrRes = await fetch(`${baseUrl}/api/push-report`, { headers: { Cookie: cookie } })
    assert.equal(syncErrRes.status, 500)
    assert.deepEqual(await syncErrRes.json(), { error: 'snapshot sync boom' })

    // GET /api/push-report async rejection -> 500
    snapshotHandler = async () => {
      throw new Error('snapshot async boom')
    }
    const asyncErrRes = await fetch(`${baseUrl}/api/push-report`, { headers: { Cookie: cookie } })
    assert.equal(asyncErrRes.status, 500)
    assert.deepEqual(await asyncErrRes.json(), { error: 'snapshot async boom' })

    for (const { path, setHandler } of [
      {
        path: '/api/push-report/test',
        setHandler: (fn) => {
          testPushHandler = fn
        },
      },
      {
        path: '/api/push-report/send',
        setHandler: (fn) => {
          sendPushHandler = fn
        },
      },
    ]) {
      // 200 ok
      setHandler(async () => ({ ok: true }))
      const okRes = await fetch(`${baseUrl}${path}`, { method: 'POST', headers })
      assert.equal(okRes.status, 200)
      assert.deepEqual(await okRes.json(), { ok: true })

      // 502 with explicit error message
      setHandler(async () => ({ ok: false, error: '上游网关超时' }))
      const failRes = await fetch(`${baseUrl}${path}`, { method: 'POST', headers })
      assert.equal(failRes.status, 502)
      assert.deepEqual(await failRes.json(), { error: '上游网关超时' })

      // 502 with undefined / empty error falls back to default message
      setHandler(async () => ({ ok: false }))
      const defaultErrRes = await fetch(`${baseUrl}${path}`, { method: 'POST', headers })
      assert.equal(defaultErrRes.status, 502)
      assert.deepEqual(await defaultErrRes.json(), { error: '推送失败' })

      setHandler(async () => ({ ok: false, error: '' }))
      const emptyErrRes = await fetch(`${baseUrl}${path}`, { method: 'POST', headers })
      assert.equal(emptyErrRes.status, 502)
      assert.deepEqual(await emptyErrRes.json(), { error: '推送失败' })

      // 500 on uncaught exception
      setHandler(async () => {
        throw new Error(`boom on ${path}`)
      })
      const uncaughtRes = await fetch(`${baseUrl}${path}`, { method: 'POST', headers })
      assert.equal(uncaughtRes.status, 500)
      assert.deepEqual(await uncaughtRes.json(), { error: `boom on ${path}` })
    }
  })
})

test('runtime-notify validates DNS-resolved IPs, disables redirects, and sanitizes upstream errors', async () => {
  const axiosCalls = []
  const dnsLookupCalls = []
  let nextAxiosBehavior = async () => ({ data: { success: true } })
  let nextDnsRecords = [{ address: '93.184.216.34', family: 4 }]

  const notify = loadTypeScriptModule('src/docker/runtime-notify.ts', {
    'node:dns': {
      promises: {
        lookup: async (hostname, options) => {
          dnsLookupCalls.push({ hostname, options })
          return nextDnsRecords
        },
      },
    },
    'axios': {
      post: async (url, body, config) => {
        axiosCalls.push({ url, body, config })
        return await nextAxiosBehavior(url, body, config)
      },
    },
  })

  // 1. Valid HTTPS MagicPush URL resolving to a public IP succeeds and passes maxRedirects: 0 + pinned lookup
  notify.setPushChannelConfig({
    enabled: true,
    baseUrl: 'https://push.example.com',
    token: 'secret-push-token-999',
    mode: 'card',
  })
  const okCard = await notify.sendCard({
    title: 'Test Card',
    elements: [{ tag: 'markdown', content: 'hello' }],
    fallbackText: 'hello',
  })
  assert.deepEqual(okCard, { ok: true })
  assert.equal(dnsLookupCalls.length, 1)
  assert.equal(dnsLookupCalls[0].hostname, 'push.example.com')
  assert.deepEqual(dnsLookupCalls[0].options, { all: true, order: 'verbatim' })
  assert.equal(Object.hasOwn(dnsLookupCalls[0].options, 'verbatim'), false)
  assert.equal(axiosCalls.length, 1)
  assert.equal(axiosCalls[0].config.maxRedirects, 0)
  assert.equal(typeof axiosCalls[0].config.lookup, 'function')

  // Verify text mode also succeeds and sets maxRedirects: 0
  notify.setPushChannelConfig({
    enabled: true,
    baseUrl: 'https://push.example.com',
    token: 'secret-push-token-999',
    mode: 'text',
  })
  const okText = await notify.sendCard({
    title: 'Test Text',
    elements: [{ tag: 'markdown', content: 'hello' }],
    fallbackText: 'hello',
  })
  assert.deepEqual(okText, { ok: true })
  assert.equal(axiosCalls.length, 2)
  assert.equal(axiosCalls[1].config.maxRedirects, 0)

  // 2. DNS resolving to loopback or cloud metadata aborts before axios.post
  nextDnsRecords = [
    { address: '93.184.216.34', family: 4 },
    { address: '169.254.169.254', family: 4 },
  ]
  const blockedDns = await notify.sendCard({
    title: 'Blocked DNS',
    elements: [{ tag: 'markdown', content: 'hello' }],
    fallbackText: 'hello',
  })
  assert.equal(blockedDns.ok, false)
  assert.match(blockedDns.error, /169\.254\.0\.0\/16/)
  assert.equal(axiosCalls.length, 2, 'axios.post must not be called when DNS resolves to a blocked IP')

  // 3. DNS resolving to private RFC 1918 IP respects MAGICPUSH_ALLOW_PRIVATE_HOSTS
  nextDnsRecords = [{ address: '192.168.1.50', family: 4 }]
  await withEnv('MAGICPUSH_ALLOW_PRIVATE_HOSTS', undefined, async () => {
    const blockedPrivateDns = await notify.sendCard({
      title: 'Blocked Private DNS',
      elements: [{ tag: 'markdown', content: 'hello' }],
      fallbackText: 'hello',
    })
    assert.equal(blockedPrivateDns.ok, false)
    assert.match(blockedPrivateDns.error, /内网私有地址/)
    assert.equal(axiosCalls.length, 2)
  })

  await withEnv('MAGICPUSH_ALLOW_PRIVATE_HOSTS', 'true', async () => {
    const allowedPrivateDns = await notify.sendCard({
      title: 'Allowed Private DNS',
      elements: [{ tag: 'markdown', content: 'hello' }],
      fallbackText: 'hello',
    })
    assert.deepEqual(allowedPrivateDns, { ok: true })
    assert.equal(axiosCalls.length, 3)
  })

  // 4. Redirect responses are rejected immediately without fallback retry or leaking Location
  nextDnsRecords = [{ address: '93.184.216.34', family: 4 }]
  notify.setPushChannelConfig({
    enabled: true,
    baseUrl: 'https://push.example.com',
    token: 'secret-push-token-999',
    mode: 'card',
  })
  nextAxiosBehavior = async () => {
    const error = new Error('Maximum number of redirects exceeded -> http://169.254.169.254/latest/meta-data/')
    error.code = 'ERR_FR_TOO_MANY_REDIRECTS'
    error.response = { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } }
    throw error
  }
  const redirectResult = await notify.sendCard({
    title: 'Redirect Test',
    elements: [{ tag: 'markdown', content: 'hello' }],
    fallbackText: 'hello',
  })
  assert.equal(redirectResult.ok, false)
  assert.match(redirectResult.error, /重定向/)
  assert.equal(redirectResult.error.includes('169.254.169.254'), false)
  assert.equal(axiosCalls.length, 4, 'redirect must abort immediately without fallback request')

  // 5. Upstream HTTP errors and business failures are sanitized (no token or raw internal body leaked)
  notify.setPushChannelConfig({
    enabled: true,
    baseUrl: 'https://push.example.com',
    token: 'secret-push-token-999',
    mode: 'text',
  })
  nextAxiosBehavior = async () => {
    const error = new Error('Request failed for https://push.example.com/api/push/secret-push-token-999')
    error.response = { status: 500, data: '<html>internal secret-push-token-999 stack trace</html>' }
    throw error
  }
  const upstreamErrorResult = await notify.sendCard({
    title: 'Upstream Error',
    elements: [{ tag: 'markdown', content: 'hello' }],
    fallbackText: 'hello',
  })
  assert.equal(upstreamErrorResult.ok, false)
  assert.equal(upstreamErrorResult.error, '推送网关返回 HTTP 500')
  assert.equal(upstreamErrorResult.error.includes('secret-push-token-999'), false)

  nextAxiosBehavior = async () => ({
    data: { success: false, message: 'invalid token=secret-push-token-999\ninternal detail' },
  })
  const businessErrorResult = await notify.sendCard({
    title: 'Business Error',
    elements: [{ tag: 'markdown', content: 'hello' }],
    fallbackText: 'hello',
  })
  assert.equal(businessErrorResult.ok, false)
  assert.equal(businessErrorResult.error.includes('secret-push-token-999'), false)
  assert.equal(businessErrorResult.error.includes('\n'), false)
})

test('sendCard short-circuits transport timeouts, network failures, and 5xx errors to 1 request while keeping fallback for 400/413/422 and success:false', async () => {
  const axiosCalls = []
  let nextAxiosBehavior = async () => ({ data: { success: true } })

  const notify = loadTypeScriptModule('src/docker/runtime-notify.ts', {
    'node:dns': {
      promises: {
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      },
    },
    'axios': {
      post: async (url, body, config) => {
        axiosCalls.push({ url, body, config })
        return await nextAxiosBehavior(url, body, config)
      },
    },
  })

  notify.setPushChannelConfig({
    enabled: true,
    baseUrl: 'https://push.example.com',
    token: 'secret-token-abc',
    mode: 'card',
  })

  const cardPayload = {
    title: 'Manual Task Card',
    elements: [{ tag: 'markdown', content: 'full card' }],
    retryElements: [{ tag: 'markdown', content: 'simplified card' }],
    fallbackText: 'plain fallback',
  }

  // 1. ECONNABORTED timeout -> 1 request (down from 3), no retryElements or markdown fallback
  axiosCalls.length = 0
  nextAxiosBehavior = async () => {
    const error = new Error('timeout of 15000ms exceeded')
    error.code = 'ECONNABORTED'
    throw error
  }
  const timeoutResult = await notify.sendCard(cardPayload)
  assert.equal(timeoutResult.ok, false)
  assert.equal(timeoutResult.error, '推送请求超时')
  assert.equal(axiosCalls.length, 1)

  // 2. Network error (ECONNREFUSED) -> 1 request
  axiosCalls.length = 0
  nextAxiosBehavior = async () => {
    const error = new Error('connect ECONNREFUSED')
    error.code = 'ECONNREFUSED'
    throw error
  }
  const networkResult = await notify.sendCard(cardPayload)
  assert.equal(networkResult.ok, false)
  assert.match(networkResult.error, /ECONNREFUSED/)
  assert.equal(axiosCalls.length, 1)

  // 3. HTTP 500 -> 1 request
  axiosCalls.length = 0
  nextAxiosBehavior = async () => {
    const error = new Error('Internal Server Error')
    error.response = { status: 500 }
    throw error
  }
  const serverErrResult = await notify.sendCard(cardPayload)
  assert.equal(serverErrResult.ok, false)
  assert.equal(serverErrResult.error, '推送网关返回 HTTP 500')
  assert.equal(axiosCalls.length, 1)

  // 4. HTTP 400 card rejection -> retries simplified card and falls back to markdown (3 requests total)
  axiosCalls.length = 0
  let attempt = 0
  nextAxiosBehavior = async () => {
    attempt += 1
    if (attempt <= 2) {
      const error = new Error('Bad Request')
      error.response = { status: 400 }
      throw error
    }
    return { data: { success: true } }
  }
  const cardRejectResult = await notify.sendCard(cardPayload)
  assert.deepEqual(cardRejectResult, { ok: true })
  assert.equal(axiosCalls.length, 3)
  assert.equal(axiosCalls[2].body.type, 'markdown')

  // 5. Business rejection (success: false) -> retries simplified card and falls back to markdown
  axiosCalls.length = 0
  attempt = 0
  nextAxiosBehavior = async () => {
    attempt += 1
    if (attempt <= 2) {
      return { data: { success: false, message: 'card schema rejected' } }
    }
    return { data: { success: true } }
  }
  const businessRejectResult = await notify.sendCard(cardPayload)
  assert.deepEqual(businessRejectResult, { ok: true })
  assert.equal(axiosCalls.length, 3)
  assert.equal(axiosCalls[2].body.type, 'markdown')
})

test('sendCard markdown fallback reuses pinned DNS lookup and sanitizes business, HTTP, and non-object errors', async () => {
  const axiosCalls = []
  let dnsLookupCalls = 0
  let nextAxiosBehavior = async () => ({ data: { success: true } })

  const notify = loadTypeScriptModule('src/docker/runtime-notify.ts', {
    'node:dns': {
      promises: {
        lookup: async () => {
          dnsLookupCalls += 1
          return [{ address: '93.184.216.34', family: 4 }]
        },
      },
    },
    'axios': {
      post: async (url, body, config) => {
        axiosCalls.push({ url, body, config })
        return await nextAxiosBehavior(url, body, config)
      },
    },
  })

  notify.setPushChannelConfig({
    enabled: true,
    baseUrl: 'https://push.example.com',
    token: 'secret-fallback-token-777',
    mode: 'card',
  })

  const cardPayload = {
    title: 'Fallback Failure Card',
    elements: [{ tag: 'markdown', content: 'full card' }],
    retryElements: [{ tag: 'markdown', content: 'simplified card' }],
    fallbackText: 'plain fallback body',
  }

  // 1. Card rejected -> fallback markdown returns business failure containing token & newline
  axiosCalls.length = 0
  dnsLookupCalls = 0
  let attempt = 0
  nextAxiosBehavior = async () => {
    attempt += 1
    if (attempt <= 2) {
      return { data: { success: false, message: 'card rejected' } }
    }
    return { data: { success: false, message: 'fallback rejected for secret-fallback-token-777\nline2' } }
  }
  const businessFail = await notify.sendCard(cardPayload)
  assert.equal(businessFail.ok, false)
  assert.equal(businessFail.error, 'fallback rejected for *** line2')
  assert.equal(businessFail.error.includes('secret-fallback-token-777'), false)
  assert.equal(axiosCalls.length, 3)
  assert.equal(axiosCalls[2].body.type, 'markdown')
  assert.equal(axiosCalls[2].config.lookup, axiosCalls[0].config.lookup)
  assert.equal(dnsLookupCalls, 1, 'fallback must reuse pinned DNS lookup without extra DNS resolution')

  // 2. Card HTTP 400 -> fallback markdown throws HTTP 500
  axiosCalls.length = 0
  dnsLookupCalls = 0
  attempt = 0
  nextAxiosBehavior = async () => {
    attempt += 1
    if (attempt <= 2) {
      const err = new Error('Bad Request')
      err.response = { status: 400 }
      throw err
    }
    const err = new Error('Internal error with secret-fallback-token-777')
    err.response = { status: 500 }
    throw err
  }
  const httpFail = await notify.sendCard(cardPayload)
  assert.equal(httpFail.ok, false)
  assert.equal(httpFail.error, '推送网关返回 HTTP 500')
  assert.equal(httpFail.error.includes('secret-fallback-token-777'), false)
  assert.equal(axiosCalls.length, 3)
  assert.equal(dnsLookupCalls, 1)

  // 3. Card HTTP 422 -> fallback markdown throws non-object string error containing token
  axiosCalls.length = 0
  dnsLookupCalls = 0
  attempt = 0
  nextAxiosBehavior = async () => {
    attempt += 1
    if (attempt <= 2) {
      const err = new Error('Unprocessable Entity')
      err.response = { status: 422 }
      throw err
    }
    const nonObjectError = 'raw failure token=secret-fallback-token-777\ttrace'
    throw nonObjectError
  }
  const nonObjectFail = await notify.sendCard(cardPayload)
  assert.equal(nonObjectFail.ok, false)
  assert.equal(nonObjectFail.error, 'raw failure token=*** trace')
  assert.equal(nonObjectFail.error.includes('secret-fallback-token-777'), false)
  assert.equal(axiosCalls.length, 3)
  assert.equal(dnsLookupCalls, 1)
})

test('manual runRuntimeTask releases runTaskWithLock before a pending sendTaskRunCard promise settles', async () => {
  let resolvePush
  const pushStarted = new Promise((resolve) => {
    resolvePush = resolve
  })
  let finishPush
  const pushGate = new Promise((resolve) => {
    finishPush = resolve
  })
  let recordedRecord = null

  const { runRuntimeTask } = loadTypeScriptModule('src/docker/runtime-task-runners.ts', {
    '../core/job': {
      executeCollectGiftJob: async (_cookie, log) => {
        log('collect done')
      },
      executeKeepaliveJob: async () => {},
      executeDoubleCardJob: async () => {},
      executeExpiringGiftJob: async () => {},
      executeYubaCheckInJob: async () => {},
    },
    './runtime-notify': {
      recordTaskRun: (args) => {
        recordedRecord = {
          type: args.type,
          label: '领取任务',
          startedAt: args.startedAt,
          finishedAt: new Date().toISOString(),
          ok: args.ok,
          logs: args.logs,
        }
        return recordedRecord
      },
      sendTaskRunCard: async () => {
        resolvePush()
        return await pushGate
      },
    },
  })
  const { DockerTaskScheduler } = loadTypeScriptModule('src/docker/runtime-scheduler.ts')

  const logs = []
  const scheduler = new DockerTaskScheduler({
    logSystem: msg => logs.push(msg),
    taskLoggers: {
      collectGift: msg => logs.push(msg),
      keepalive: msg => logs.push(msg),
      doubleCard: msg => logs.push(msg),
      expiringGift: msg => logs.push(msg),
      yubaCheckIn: msg => logs.push(msg),
    },
    resolveCookieForUrl: () => 'acf_uid=1',
    refreshCookieSourceAfterFailure: async () => false,
    runAndInvalidateStatusCache: async (_scope, run) => await run(),
  })

  const runnerDeps = {
    taskLoggers: {
      collectGift: msg => logs.push(msg),
      keepalive: msg => logs.push(msg),
      doubleCard: msg => logs.push(msg),
      expiringGift: msg => logs.push(msg),
      yubaCheckIn: msg => logs.push(msg),
    },
    resolveCookieForUrl: () => 'acf_uid=1',
    refreshCookieSourceAfterFailure: async () => false,
    runAndInvalidateStatusCache: async (_scope, run) => await run(),
    runTaskWithLock: async (type, run, options) => await scheduler.runTaskWithLock(type, run, options),
  }

  let pushSettled = false
  pushGate.then(() => {
    pushSettled = true
  })

  await scheduler.runTaskWithLock('collectGift', async () => {
    await runRuntimeTask('collectGift', { enabled: true, cron: '0 0 * * * *' }, runnerDeps, 'manual')
  }, { onBusy: 'throw', busyMessage: 'busy' })

  await pushStarted
  assert.ok(recordedRecord, 'task run must be recorded before returning')
  assert.equal(pushSettled, false, 'runTaskWithLock must complete before slow push finishes')

  // Subsequent trigger must immediately acquire lock while previous push is still pending
  let secondLockAcquired = false
  await scheduler.runTaskWithLock('collectGift', async () => {
    secondLockAcquired = true
  }, { onBusy: 'throw', busyMessage: 'busy' })
  assert.equal(secondLockAcquired, true)

  // Resolve pending push cleanly
  finishPush({ ok: false, error: '推送请求超时' })
  await new Promise(resolve => setImmediate(resolve))
})
