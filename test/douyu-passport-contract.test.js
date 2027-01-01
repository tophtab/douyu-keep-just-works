const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const { normalizeDockerConfig } = loadTypeScriptModule('src/core/config-normalization.ts')

const REFRESHED_MAIN_COOKIE = [
  'dy_did=did-redacted',
  'acf_uid=uid-redacted',
  'acf_auth=auth-redacted',
  'acf_stk=stk-redacted',
  'acf_ltkid=ltk-redacted',
  'acf_username=user-redacted',
  'acf_biz=biz-redacted',
  'acf_ct=ct-redacted',
].join('; ')

function createManualRecoveryDeps(overrides) {
  return {
    getCurrentMainCookie: () => '',
    getCurrentYubaCookie: () => '',
    getManualPassportCookie: () => '',
    persistManualCookieSnapshot: () => {
      throw new Error('should not persist')
    },
    validateMainCookie: async (mainCookie) => {
      if (mainCookie.includes('uid-old')) {
        throw new Error('请检查主站 Cookie')
      }
    },
    log: () => {},
    ...overrides,
  }
}

function createDockerConfig(input = {}) {
  return normalizeDockerConfig(input)
}

function recordManualCookieSnapshot(persisted) {
  return (mainCookie, yubaCookie) => {
    persisted.push({ mainCookie, yubaCookie })
    return createDockerConfig({
      loginCookies: { passport: '', main: mainCookie, yuba: yubaCookie },
    })
  }
}

function createCookieSourceManagerHarness(DockerCookieSourceManager, initialConfig, options = {}) {
  let config = initialConfig
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), options.prefix ?? 'douyu-cookie-source-'))
  const configPath = path.join(tempDir, 'config.json')
  const manager = new DockerCookieSourceManager({
    getConfig: () => config,
    setConfig: (nextConfig) => {
      config = nextConfig
    },
    getConfigPath: () => configPath,
    applyConfig: (nextConfig) => {
      config = nextConfig
    },
    clearFansListCache: options.clearFansListCache ?? (() => {}),
    invalidateStatusCaches: options.invalidateCache ?? (() => {}),
  })

  return {
    cleanup: () => {
      fs.rmSync(tempDir, { recursive: true, force: true })
    },
    configPath,
    getConfig: () => config,
    manager,
  }
}

test('local cookie diagnostics report required keys without exposing values', () => {
  const { createCookieDiagnostics } = loadTypeScriptModule('src/core/cookie-diagnostics.ts')

  const diagnostics = createCookieDiagnostics({
    cookies: {
      passportCookie: 'dy_did=did-redacted; LTP0=redacted-ltp0',
      mainCookie: 'acf_uid=u; dy_did=d; acf_auth=a; acf_stk=s',
      yubaCookie: 'acf_yb_uid=yb-uid; acf_yb_t=yb-t',
    },
    snapshot: {
      cookieCount: 3,
    },
  })

  assert.equal(diagnostics.passport.ltp0Present, true)
  assert.equal(diagnostics.main.ready, true)
  assert.deepEqual(diagnostics.main.missingKeys, [])
  assert.equal(diagnostics.yuba.cookieReady, false)
  assert.deepEqual(diagnostics.yuba.missingCookieKeys, ['acf_yb_auth'])
  assert.equal(diagnostics.yuba.dyTokenReady, false)
  assert.deepEqual(diagnostics.yuba.missingDyTokenKeys, ['acf_biz', 'acf_ct', 'acf_ltkid'])
  assert.deepEqual(diagnostics.snapshot, { cookieCount: 3 })
  assert.equal(JSON.stringify(diagnostics).includes('redacted-ltp0'), false)
})

test('safeAuth helper sends dy_did and LTP0 and merges returned main-site auth fields', async () => {
  let request
  const axiosMock = {
    get: async (url, options) => {
      request = { url, options }
      return {
        headers: {
          'set-cookie': [
            'acf_uid=uid-new; Path=/; Domain=.douyu.com',
            'acf_auth=auth-new; Path=/; Domain=.douyu.com',
            'acf_stk=stk-new; Path=/; Domain=.douyu.com',
            'acf_ltkid=ltk-new; Path=/; Domain=.douyu.com',
            'acf_username=user-new; Path=/; Domain=.douyu.com',
            'acf_biz=biz-new; Path=/; Domain=.douyu.com',
            'acf_ct=ct-new; Path=/; Domain=.douyu.com',
            'dy_auth=dy-auth-new; Path=/; Domain=.douyu.com',
            'acf_yb_t=ignored-yuba; Path=/; Domain=.douyu.com',
          ],
        },
      }
    },
  }
  const { refreshDouyuMainCookiesWithSafeAuth } = loadTypeScriptModule('src/core/douyu-passport.ts', { axios: axiosMock })

  const result = await refreshDouyuMainCookiesWithSafeAuth({
    mainCookie: 'dy_did=did-redacted; acf_uid=old; keep=kept',
    dyDid: 'did-redacted',
    ltp0: 'ltp0-redacted',
  })

  assert.equal(request.url, 'https://passport.douyu.com/lapi/passport/iframe/safeAuth')
  assert.equal(request.options.headers.Cookie, 'dy_did=did-redacted; LTP0=ltp0-redacted')
  assert.equal(request.options.params.client_id, '1')
  assert.equal(request.options.params.callback, 'axiosJsonpCallback')
  assert.notEqual(request.options.maxRedirects, 0)
  assert.deepEqual(JSON.parse(JSON.stringify(result.returnedKeys)), [
    'acf_auth',
    'acf_biz',
    'acf_ct',
    'acf_ltkid',
    'acf_stk',
    'acf_uid',
    'acf_username',
    'dy_auth',
  ])
  assert.match(result.refreshedCookie, /keep=kept/)
  assert.match(result.refreshedCookie, /acf_uid=uid-new/)
  assert.match(result.refreshedCookie, /acf_ct=ct-new/)
  assert.doesNotMatch(result.refreshedCookie, /acf_yb_t=ignored-yuba/)
})

test('safeAuth helper rejects responses without usable main-site auth fields', () => {
  const { mergeMainCookieWithSetCookieHeaders } = loadTypeScriptModule('src/core/douyu-passport.ts')

  assert.throws(
    () => mergeMainCookieWithSetCookieHeaders('dy_did=did-redacted', ['acf_yb_t=ignored; Path=/']),
    /safeAuth 未返回可用主站登录字段/,
  )
})

test('createDouyuPassportDeviceCookie without arguments generates a b-prefixed 32-char lowercase alphanumeric device ID', () => {
  const { createDouyuPassportDeviceCookie } = loadTypeScriptModule('src/core/douyu-passport.ts')

  const cookie = createDouyuPassportDeviceCookie()
  const match = /^dy_did=(b[0-9a-z]{31}); acf_did=(b[0-9a-z]{31}); game_did=(b[0-9a-z]{31})$/.exec(cookie)
  assert.ok(match, `unexpected device cookie format: ${cookie}`)
  assert.equal(match[1], match[2])
  assert.equal(match[2], match[3])
})

test('Set-Cookie merge deduplicates repeated keys, ignores non-whitelisted keys, and rejects empty overwrite of required keys', () => {
  const { mergeMainCookieWithSetCookieHeaders, mergePassportCookieWithSetCookieHeaders } = loadTypeScriptModule('src/core/douyu-passport.ts')

  const merged = mergeMainCookieWithSetCookieHeaders('keep=1; acf_uid=old', [
    'acf_uid=first; Path=/',
    'acf_auth=auth-1; Path=/',
    'acf_stk=stk-1; Path=/',
    'acf_ltkid=ltk-1; Path=/',
    'acf_biz=biz-1; Path=/',
    'acf_ct=ct-1; Path=/',
    'acf_uid=second; Path=/',
    'non_whitelisted=ignored; Path=/',
    'malformed-header-without-equals',
  ])

  assert.deepEqual(JSON.parse(JSON.stringify(merged.returnedKeys)), [
    'acf_auth',
    'acf_biz',
    'acf_ct',
    'acf_ltkid',
    'acf_stk',
    'acf_uid',
  ])
  assert.match(merged.refreshedCookie, /keep=1/)
  assert.match(merged.refreshedCookie, /acf_uid=second/)
  assert.doesNotMatch(merged.refreshedCookie, /acf_uid=first/)
  assert.doesNotMatch(merged.refreshedCookie, /non_whitelisted/)

  assert.throws(
    () => mergeMainCookieWithSetCookieHeaders(
      'acf_uid=u; acf_auth=a; acf_stk=s; acf_ltkid=l; acf_biz=b; acf_ct=c',
      ['acf_auth=; Path=/; Max-Age=0'],
    ),
    /safeAuth 未返回可用主站登录字段，缺少 acf_auth/,
  )

  assert.throws(
    () => mergePassportCookieWithSetCookieHeaders('LTP0=valid; dy_did=did', ['LTP0=; Path=/']),
    /扫码登录 passport 未返回可用字段，缺少 LTP0/,
  )
})

test('QR challenge carries backend-owned passport device cookie', async () => {
  let request
  const axiosMock = {
    post: async (url, body, options) => {
      request = { url, body, options }
      return {
        data: {
          error: 0,
          data: {
            code: 'scan-code-redacted',
            url: 'https://m.douyu.com/topic/scan-login-middle-page?scan_code=scan-code-redacted',
            expire: 300,
          },
        },
      }
    },
  }
  const { createDouyuPassportDeviceCookie, generateDouyuPassportQrChallenge } = loadTypeScriptModule('src/core/douyu-passport.ts', { axios: axiosMock })
  const passportDeviceCookie = createDouyuPassportDeviceCookie('did-redacted')

  const challenge = await generateDouyuPassportQrChallenge(1000, passportDeviceCookie)

  assert.equal(passportDeviceCookie, 'dy_did=did-redacted; acf_did=did-redacted; game_did=did-redacted')
  assert.equal(request.url, 'https://passport.douyu.com/scan/generateCode')
  assert.equal(request.body, 'client_id=1&isMultiAccount=0')
  assert.equal(request.options.headers.Cookie, passportDeviceCookie)
  assert.equal(challenge.code, 'scan-code-redacted')
  assert.equal(challenge.expiresAt, 301000)
})

test('QR auth poll exposes scanned and cancelled states without login material', async () => {
  const requests = []
  const responses = [
    { data: { error: 1, msg: '客户端已扫码' }, headers: {} },
    { data: { error: -1, msg: '客户端取消登录' }, headers: {} },
  ]
  const axiosMock = {
    get: async (url, options) => {
      requests.push({ url, options })
      return responses.shift()
    },
  }
  const { pollDouyuPassportQrAuth } = loadTypeScriptModule('src/core/douyu-passport.ts', { axios: axiosMock })

  const scanned = await pollDouyuPassportQrAuth('scan-code-redacted', 'dy_did=did-redacted')
  const cancelled = await pollDouyuPassportQrAuth('scan-code-redacted', 'dy_did=did-redacted')

  assert.equal(requests[0].url, 'https://passport.douyu.com/japi/scan/auth')
  assert.equal(requests[0].options.headers.Cookie, 'dy_did=did-redacted')
  assert.equal(requests[0].options.params.code, 'scan-code-redacted')
  assert.equal(scanned.status, 'scanned')
  assert.equal(scanned.message, '客户端已扫码')
  assert.equal(scanned.passportCookie, undefined)
  assert.equal(scanned.loginUrl, undefined)
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.message, '客户端取消登录')
})

test('QR main login exchange adds JSONP parameters and merges main-site auth fields', async () => {
  let request
  const axiosMock = {
    get: async (url, options) => {
      request = { url, options }
      return {
        data: 'appClient_json_callback({"error":0,"msg":"ok","data":[]})',
        headers: {
          'set-cookie': [
            'acf_uid=uid-new; Path=/; Domain=.douyu.com',
            'acf_auth=auth-new; Path=/; Domain=.douyu.com',
            'acf_stk=stk-new; Path=/; Domain=.douyu.com',
            'acf_ltkid=ltk-new; Path=/; Domain=.douyu.com',
            'acf_biz=biz-new; Path=/; Domain=.douyu.com',
            'acf_ct=ct-new; Path=/; Domain=.douyu.com',
            'dy_auth=dy-auth-new; Path=/; Domain=.douyu.com',
          ],
        },
      }
    },
  }
  const { fetchDouyuMainCookiesFromLoginUrl } = loadTypeScriptModule('src/core/douyu-passport.ts', { axios: axiosMock })

  const result = await fetchDouyuMainCookiesFromLoginUrl({
    loginUrl: 'https://www.douyu.com/api/passport/login?uid=uid-redacted&code=login-ticket-redacted&loginType=scanCheck&state=&client_id=1',
    mainCookie: 'existing=kept',
    passportCookie: 'LTP0=passport-ltp0-redacted',
  })

  const requestedUrl = new URL(request.url)
  assert.equal(requestedUrl.origin, 'https://www.douyu.com')
  assert.equal(requestedUrl.pathname, '/api/passport/login')
  assert.equal(requestedUrl.searchParams.get('code'), 'login-ticket-redacted')
  assert.equal(requestedUrl.searchParams.get('callback'), 'appClient_json_callback')
  assert.ok(requestedUrl.searchParams.get('_'))
  assert.equal(request.options.headers.Cookie, 'LTP0=passport-ltp0-redacted; existing=kept')
  assert.deepEqual(JSON.parse(JSON.stringify(result.returnedKeys)), [
    'acf_auth',
    'acf_biz',
    'acf_ct',
    'acf_ltkid',
    'acf_stk',
    'acf_uid',
    'dy_auth',
  ])
  assert.match(result.refreshedCookie, /existing=kept/)
  assert.match(result.refreshedCookie, /acf_auth=auth-new/)
})

test('QR main login exchange reports QR-specific missing main-site auth fields', async () => {
  const axiosMock = {
    get: async () => ({
      data: 'appClient_json_callback({"error":0,"msg":"ok","data":[]})',
      headers: {
        'set-cookie': ['acf_yb_t=ignored-yuba; Path=/; Domain=.douyu.com'],
      },
    }),
  }
  const { fetchDouyuMainCookiesFromLoginUrl } = loadTypeScriptModule('src/core/douyu-passport.ts', { axios: axiosMock })

  await assert.rejects(
    async () => await fetchDouyuMainCookiesFromLoginUrl({
      loginUrl: 'https://www.douyu.com/api/passport/login?code=login-ticket-redacted',
      passportCookie: 'LTP0=passport-ltp0-redacted',
    }),
    (error) => {
      assert.match(error.message, /扫码登录主站未返回可用登录字段/)
      assert.doesNotMatch(error.message, /safeAuth/)
      return true
    },
  )
})

test('Yuba SSO follows passport safeAuth bridge location and merges full Yuba cookies', async () => {
  const requests = []
  const axiosMock = {
    get: async (url, options) => {
      requests.push({ url, options })
      if (url === 'https://yuba.douyu.com/mygroups') {
        return {
          headers: {
            'set-cookie': ['dy_did=did-redacted; Path=/; Domain=.douyu.com'],
          },
        }
      }
      if (url === 'https://yuba.douyu.com/wbapi/web/leaderboardTop') {
        return {
          headers: {
            'set-cookie': ['acf_yb_t=yb-t-redacted; Path=/; Domain=yuba.douyu.com'],
          },
        }
      }
      if (url === 'https://passport.douyu.com/lapi/passport/iframe/safeAuth') {
        return {
          headers: {
            location: '//yuba.douyu.com/ybapi/authlogin?callback=axiosJsonpCallback&code=bridge-code-redacted&loginType=safeAuth&uid=uid-redacted',
          },
        }
      }
      if (url === 'https://yuba.douyu.com/ybapi/authlogin?callback=axiosJsonpCallback&code=bridge-code-redacted&loginType=safeAuth&uid=uid-redacted') {
        return {
          headers: {
            'set-cookie': [
              'acf_yb_auth=yb-auth-redacted; Path=/; Domain=yuba.douyu.com',
              'acf_yb_uid=yb-uid-redacted; Path=/; Domain=yuba.douyu.com',
              'acf_yb_new_uid=yb-new-uid-redacted; Path=/; Domain=yuba.douyu.com',
              'acf_jwt_token=jwt-redacted; Path=/; Domain=yuba.douyu.com',
              'acf_dmjwt_token=dmjwt-redacted; Path=/; Domain=yuba.douyu.com',
            ],
          },
        }
      }
      throw new Error(`unexpected url: ${url}`)
    },
  }
  const { fetchDouyuYubaCookiesWithPassport } = loadTypeScriptModule('src/core/douyu-passport.ts', { axios: axiosMock })

  const result = await fetchDouyuYubaCookiesWithPassport({
    passportCookie: 'dy_did=did-redacted; LTP0=ltp0-redacted',
    mainCookie: 'acf_uid=uid-redacted; acf_auth=main-auth-redacted; acf_stk=stk-redacted; acf_ltkid=ltk-redacted; acf_biz=biz-redacted; acf_ct=ct-redacted',
    yubaCookie: 'acf_yb_auth=stale-yb-auth-redacted; acf_yb_uid=stale-yb-uid-redacted; acf_yb_t=stale-yb-t-redacted',
  })

  assert.deepEqual(requests.map(request => request.url), [
    'https://yuba.douyu.com/mygroups',
    'https://yuba.douyu.com/wbapi/web/leaderboardTop',
    'https://passport.douyu.com/lapi/passport/iframe/safeAuth',
    'https://yuba.douyu.com/ybapi/authlogin?callback=axiosJsonpCallback&code=bridge-code-redacted&loginType=safeAuth&uid=uid-redacted',
  ])
  assert.equal(requests[2].options.maxRedirects, 0)
  assert.equal(requests[2].options.params.client_id, '5')
  assert.equal(requests[2].options.params.did, 'did-redacted')
  assert.doesNotMatch(requests[2].options.headers.Cookie, /stale-yb-auth-redacted/)
  assert.doesNotMatch(requests[3].options.headers.Cookie, /stale-yb-auth-redacted/)
  assert.notEqual(requests[3].url, 'https://yuba.douyu.com/ybapi/authlogin')
  assert.deepEqual(JSON.parse(JSON.stringify(result.returnedKeys)), [
    'acf_dmjwt_token',
    'acf_jwt_token',
    'acf_yb_auth',
    'acf_yb_new_uid',
    'acf_yb_uid',
  ])
  assert.match(result.yubaCookie, /acf_yb_t=yb-t-redacted/)
  assert.match(result.yubaCookie, /acf_yb_auth=yb-auth-redacted/)
  assert.match(result.yubaCookie, /acf_yb_uid=yb-uid-redacted/)
  assert.match(result.yubaCookie, /acf_jwt_token=jwt-redacted/)
  assert.match(result.yubaCookie, /acf_dmjwt_token=dmjwt-redacted/)
  assert.doesNotMatch(result.yubaCookie, /stale-yb-auth-redacted/)
})

test('Yuba SSO rejects missing passport bridge location with a Yuba-specific error', async () => {
  const axiosMock = {
    get: async (url) => {
      if (url === 'https://yuba.douyu.com/mygroups' || url === 'https://yuba.douyu.com/wbapi/web/leaderboardTop') {
        return {
          headers: {
            'set-cookie': ['acf_yb_t=yb-t-redacted; Path=/; Domain=yuba.douyu.com'],
          },
        }
      }
      if (url === 'https://passport.douyu.com/lapi/passport/iframe/safeAuth') {
        return { headers: {} }
      }
      throw new Error(`unexpected url: ${url}`)
    },
  }
  const { fetchDouyuYubaCookiesWithPassport } = loadTypeScriptModule('src/core/douyu-passport.ts', { axios: axiosMock })

  await assert.rejects(
    async () => await fetchDouyuYubaCookiesWithPassport({
      passportCookie: 'dy_did=did-redacted; LTP0=ltp0-redacted',
      mainCookie: 'acf_uid=uid-redacted; acf_auth=main-auth-redacted; acf_stk=stk-redacted',
    }),
    /鱼吧 SSO 未返回 authlogin 跳转地址/,
  )
})

test('Docker config normalizes passport cookie as optional recovery material', () => {
  assert.equal(normalizeDockerConfig({
    loginCookies: { passport: '  dy_did=did-redacted; LTP0=ltp0-redacted  ' },
  }).loginCookies.passport, 'dy_did=did-redacted; LTP0=ltp0-redacted')

  assert.equal(normalizeDockerConfig({
    loginCookies: { passport: '   ' },
  }).loginCookies.passport, '')
})

test('manual passport cookie is returned by authenticated config without a raw alias', () => {
  const { registerConfigRoutes } = loadTypeScriptModule('src/docker/server-config-routes.ts')
  const passportCookie = 'dy_did=did-redacted; LTP0=manual-ltp0-redacted-secret-value'
  const config = createDockerConfig({
    loginCookies: {
      passport: passportCookie,
      main: 'acf_uid=uid-redacted; dy_did=did-redacted; acf_auth=auth-redacted; acf_stk=stk-redacted',
      yuba: '',
    },
  })
  const routes = new Map()
  const app = {
    get: (pathname, handler) => {
      routes.set(`GET ${pathname}`, handler)
    },
    post: (pathname, handler) => {
      routes.set(`POST ${pathname}`, handler)
    },
    delete: () => {},
  }
  registerConfigRoutes(app, {
    getConfig: () => config,
    saveCookie: () => {},
    saveTaskConfig: async () => ({ config, fans: [] }),
    syncWithFans: async () => ({ config, fans: [] }),
    getStatus: () => ({}),
    getLogs: () => [],
    clearLogs: () => {},
    inspectCookieSource: async () => ({}),
    triggerTask: async () => {},
    fetchFans: async () => [],
    fetchFansStatusBase: async () => ({}),
    fetchFansStatusDetails: async () => ({}),
    fetchFansStatus: async () => ({}),
    fetchYubaStatus: async () => ({}),
  })

  function readRoute(method, pathname, requestBody = {}) {
    let responseBody
    const handler = routes.get(`${method} ${pathname}`)
    assert.equal(typeof handler, 'function')
    const result = handler({ body: requestBody }, {
      json: (value) => {
        responseBody = value
      },
      status: () => ({
        json: (value) => {
          responseBody = value
        },
      }),
    })
    if (result && typeof result.then === 'function') {
      return result.then(() => responseBody)
    }
    return responseBody
  }

  const editableConfig = readRoute('GET', '/api/config')
  assert.equal(routes.has('GET /api/config/raw'), false)
  return readRoute('POST', '/api/config', {
    loginCookies: {
      passport: passportCookie,
    },
  }).then((postConfig) => {
    assert.equal(editableConfig.data.loginCookies.passport, passportCookie)
    assert.equal(postConfig.data.config.loginCookies.passport, passportCookie)
  })
})

test('credential recovery uses manual passport cookie to refresh main and Yuba cookies', async () => {
  let safeAuthArgs
  let yubaSsoArgs
  const { recoverCredentialSnapshot } = loadTypeScriptModule('src/docker/runtime-cookie-recovery.ts', {
    '../core/douyu-passport': {
      refreshDouyuMainCookiesWithSafeAuth: async (args) => {
        safeAuthArgs = args
        return {
          refreshedCookie: REFRESHED_MAIN_COOKIE,
          returnedKeys: ['acf_auth', 'acf_uid'],
        }
      },
      fetchDouyuYubaCookiesWithPassport: async (args) => {
        yubaSsoArgs = args
        return {
          yubaCookie: 'acf_yb_auth=yb-auth-redacted; acf_yb_uid=yb-uid-redacted; acf_yb_t=yb-t-redacted',
          returnedKeys: ['acf_yb_auth', 'acf_yb_uid', 'acf_yb_t'],
        }
      },
    },
  })
  const persisted = []

  const result = await recoverCredentialSnapshot(createManualRecoveryDeps({
    getCurrentMainCookie: () => 'acf_uid=uid-old; acf_auth=auth-old; acf_stk=stk-old; acf_ltkid=ltk-old; acf_username=user-old; acf_biz=biz-old; acf_ct=ct-old',
    getCurrentYubaCookie: () => 'yuba=kept',
    getManualPassportCookie: () => 'dy_did=did-from-passport; LTP0=manual-ltp0-redacted',
    persistManualCookieSnapshot: recordManualCookieSnapshot(persisted),
    recoverYubaCookie: true,
  }))

  assert.equal(result.recovered, true)
  assert.equal(result.refreshedBy, 'safeAuth')
  assert.match(result.reason, /鱼吧 SSO 已刷新鱼吧 Cookie/)
  assert.deepEqual(JSON.parse(JSON.stringify(safeAuthArgs)), {
    mainCookie: 'dy_did=did-from-passport; acf_uid=uid-old; acf_auth=auth-old; acf_stk=stk-old; acf_ltkid=ltk-old; acf_username=user-old; acf_biz=biz-old; acf_ct=ct-old',
    dyDid: 'did-from-passport',
    ltp0: 'manual-ltp0-redacted',
  })
  assert.deepEqual(JSON.parse(JSON.stringify(yubaSsoArgs)), {
    passportCookie: 'dy_did=did-from-passport; LTP0=manual-ltp0-redacted',
    mainCookie: REFRESHED_MAIN_COOKIE,
  })
  assert.equal(persisted.length, 1)
  assert.equal(persisted[0].yubaCookie, 'acf_yb_auth=yb-auth-redacted; acf_yb_uid=yb-uid-redacted; acf_yb_t=yb-t-redacted')
})

test('credential recovery refreshes Yuba from a valid local main cookie without invoking safeAuth', async () => {
  let safeAuthCalls = 0
  let yubaSsoArgs
  const localMain = 'dy_did=did-redacted; acf_uid=uid-redacted; acf_auth=auth-redacted; acf_stk=stk-redacted; acf_ltkid=ltk-redacted; acf_username=user-redacted; acf_biz=biz-redacted; acf_ct=ct-redacted'
  const { recoverCredentialSnapshot } = loadTypeScriptModule('src/docker/runtime-cookie-recovery.ts', {
    '../core/douyu-passport': {
      refreshDouyuMainCookiesWithSafeAuth: async () => {
        safeAuthCalls += 1
        throw new Error('safeAuth should not be called when the local main cookie is valid')
      },
      fetchDouyuYubaCookiesWithPassport: async (args) => {
        yubaSsoArgs = args
        return {
          yubaCookie: 'acf_yb_auth=yb-auth-redacted; acf_yb_uid=yb-uid-redacted; acf_yb_t=yb-t-redacted',
          returnedKeys: ['acf_yb_auth', 'acf_yb_uid', 'acf_yb_t'],
        }
      },
    },
  })
  const persisted = []

  const result = await recoverCredentialSnapshot(createManualRecoveryDeps({
    getCurrentMainCookie: () => localMain,
    getCurrentYubaCookie: () => 'acf_yb_auth=old-yuba; acf_yb_uid=old-uid; acf_yb_t=old-t',
    getManualPassportCookie: () => 'dy_did=did-redacted; LTP0=manual-ltp0-redacted',
    persistManualCookieSnapshot: recordManualCookieSnapshot(persisted),
    recoverYubaCookie: true,
  }))

  assert.equal(safeAuthCalls, 0)
  assert.equal(result.recovered, true)
  assert.equal(result.refreshedBy, null)
  assert.match(result.reason, /鱼吧 SSO 已刷新鱼吧 Cookie/)
  assert.deepEqual(JSON.parse(JSON.stringify(yubaSsoArgs)), {
    passportCookie: 'dy_did=did-redacted; LTP0=manual-ltp0-redacted',
    mainCookie: localMain,
  })
  assert.deepEqual(JSON.parse(JSON.stringify(persisted)), [{
    mainCookie: localMain,
    yubaCookie: 'acf_yb_auth=yb-auth-redacted; acf_yb_uid=yb-uid-redacted; acf_yb_t=yb-t-redacted',
  }])
})

test('credential recovery keeps existing Yuba cookie when Yuba SSO fails after main recovery', async () => {
  const { recoverCredentialSnapshot } = loadTypeScriptModule('src/docker/runtime-cookie-recovery.ts', {
    '../core/douyu-passport': {
      refreshDouyuMainCookiesWithSafeAuth: async () => ({
        refreshedCookie: REFRESHED_MAIN_COOKIE,
        returnedKeys: ['acf_auth', 'acf_uid'],
      }),
      fetchDouyuYubaCookiesWithPassport: async () => {
        throw new Error('鱼吧 SSO 未返回 authlogin 跳转地址')
      },
    },
  })
  const persisted = []

  const result = await recoverCredentialSnapshot(createManualRecoveryDeps({
    getCurrentMainCookie: () => 'dy_did=did-redacted; acf_uid=uid-old; acf_auth=auth-old; acf_stk=stk-old; acf_ltkid=ltk-old; acf_username=user-old; acf_biz=biz-old; acf_ct=ct-old',
    getCurrentYubaCookie: () => 'acf_yb_auth=old-yuba; acf_yb_uid=old-uid; acf_yb_t=old-t',
    getManualPassportCookie: () => 'dy_did=did-redacted; LTP0=manual-ltp0-redacted',
    persistManualCookieSnapshot: recordManualCookieSnapshot(persisted),
    recoverYubaCookie: true,
  }))

  assert.equal(result.recovered, true)
  assert.equal(result.refreshedBy, 'safeAuth')
  assert.match(result.reason, /鱼吧 SSO 恢复失败/)
  assert.equal(persisted.length, 1)
  assert.equal(persisted[0].yubaCookie, 'acf_yb_auth=old-yuba; acf_yb_uid=old-uid; acf_yb_t=old-t')
})

test('credential recovery reports missing dy_did when passport and main cookies lack dy_did', async () => {
  const { recoverCredentialSnapshot } = loadTypeScriptModule('src/docker/runtime-cookie-recovery.ts', {
    '../core/douyu-passport': {
      refreshDouyuMainCookiesWithSafeAuth: async () => {
        throw new Error('safeAuth should not be called')
      },
    },
  })

  const result = await recoverCredentialSnapshot({
    getCurrentMainCookie: () => 'acf_uid=uid-redacted; acf_auth=auth-redacted; acf_stk=stk-redacted; acf_ltkid=ltk-redacted; acf_username=user-redacted; acf_biz=biz-redacted; acf_ct=ct-redacted',
    getCurrentYubaCookie: () => '',
    getManualPassportCookie: () => 'LTP0=manual-ltp0-redacted',
    persistManualCookieSnapshot: () => {
      throw new Error('should not persist')
    },
    validateMainCookie: async () => {
      throw new Error('请检查主站 Cookie')
    },
    log: () => {},
  })

  assert.equal(result.recovered, false)
  assert.match(result.reason, /均缺少 dy_did/)
})

test('passport QR login session persists passport and main before retryable Yuba success without public secrets', async () => {
  const secretScanCode = 'scan-code-redacted-secret-value'
  const secretLoginTicket = 'login-ticket-redacted-secret-value'
  const secretPassport = 'passport-ltp0-redacted-secret-value'
  const secretMainAuth = 'main-auth-redacted-secret-value'
  const secretYubaAuth = 'yuba-auth-redacted-secret-value'
  let pollAttempts = 0
  let yubaAttempts = 0
  const initialConfig = createDockerConfig({
    loginCookies: {
      passport: '',
      main: '',
      yuba: 'acf_yb_auth=old-yuba; acf_yb_uid=old-uid; acf_yb_t=old-t',
    },
  })
  const { DockerCookieSourceManager } = loadTypeScriptModule('src/docker/runtime-cookie-source.ts', {
    qrcode: {
      __esModule: true,
      default: {
        toDataURL: async (url) => {
          assert.match(url, new RegExp(secretScanCode))
          return 'data:image/png;base64,qr-redacted'
        },
      },
    },
    '../core/douyu-passport': {
      createDouyuPassportDeviceCookie: () => 'dy_did=did-redacted; acf_did=did-redacted; game_did=did-redacted',
      generateDouyuPassportQrChallenge: async (_now, passportCookie) => {
        assert.equal(passportCookie, 'dy_did=did-redacted; acf_did=did-redacted; game_did=did-redacted')
        return {
          code: secretScanCode,
          qrUrl: `https://m.douyu.com/topic/scan-login-middle-page?scan_code=${secretScanCode}`,
          expiresIn: 300,
          expiresAt: Date.now() + 300000,
        }
      },
      pollDouyuPassportQrAuth: async (_code, currentPassportCookie) => {
        assert.equal(currentPassportCookie, 'dy_did=did-redacted; acf_did=did-redacted; game_did=did-redacted')
        pollAttempts += 1
        if (pollAttempts === 1) {
          return {
            status: 'scanned',
            message: '客户端已扫码',
          }
        }
        return {
          status: 'confirmed',
          message: 'success',
          passportCookie: `${currentPassportCookie}; LTP0=${secretPassport}`,
          loginUrl: `https://www.douyu.com/api/passport/login?code=${secretLoginTicket}`,
        }
      },
      fetchDouyuMainCookiesFromLoginUrl: async (args) => {
        assert.match(args.loginUrl, new RegExp(secretLoginTicket))
        assert.match(args.passportCookie, /dy_did=did-redacted/)
        assert.match(args.passportCookie, new RegExp(secretPassport))
        return {
          refreshedCookie: `dy_did=did-redacted; acf_uid=uid-redacted; acf_auth=${secretMainAuth}; acf_stk=stk-redacted; acf_ltkid=ltk-redacted; acf_biz=biz-redacted; acf_ct=ct-redacted`,
          returnedKeys: ['acf_auth'],
        }
      },
      fetchDouyuYubaCookiesWithPassport: async () => {
        yubaAttempts += 1
        if (yubaAttempts === 1) {
          throw new Error('Yuba SSO failed once')
        }
        return {
          yubaCookie: `acf_yb_auth=${secretYubaAuth}; acf_yb_uid=yb-uid-redacted; acf_yb_t=yb-t-redacted`,
          returnedKeys: ['acf_yb_auth', 'acf_yb_uid', 'acf_yb_t'],
        }
      },
    },
  })
  const harness = createCookieSourceManagerHarness(DockerCookieSourceManager, initialConfig, {
    prefix: 'douyu-qr-login-',
  })

  try {
    const { manager } = harness

    const started = await manager.startPassportQrLogin()
    assert.equal(started.status, 'waiting')
    assert.equal(started.passportSaved, false)
    assert.equal(started.qrImageDataUrl, 'data:image/png;base64,qr-redacted')
    assert.equal(JSON.stringify(started).includes(secretScanCode), false)
    assert.equal(JSON.stringify(started).includes('did-redacted'), false)

    const scanned = await manager.pollPassportQrLogin()
    assert.equal(scanned.status, 'scanned')
    assert.equal(scanned.message, '已扫码，等待确认')
    assert.equal(scanned.passportSaved, false)
    assert.equal(scanned.qrImageDataUrl, 'data:image/png;base64,qr-redacted')
    assert.equal(JSON.stringify(scanned).includes(secretScanCode), false)

    const passportConfirmed = await manager.pollPassportQrLogin()
    assert.equal(passportConfirmed.status, 'passport_confirmed')
    assert.equal(passportConfirmed.passportSaved, true)
    assert.equal(JSON.stringify(passportConfirmed).includes(secretPassport), false)
    assert.equal(JSON.stringify(passportConfirmed).includes(secretLoginTicket), false)

    const mainSaved = await manager.pollPassportQrLogin()
    assert.equal(mainSaved.status, 'main_saved')
    assert.equal(mainSaved.mainSaved, true)
    const config = harness.getConfig()
    assert.equal(config.loginCookies.passport.includes(secretPassport), true)
    assert.equal(config.loginCookies.passport.includes('dy_did=did-redacted'), true)
    assert.equal(config.loginCookies.main.includes(secretMainAuth), true)
    assert.equal(config.loginCookies.main.includes('dy_did=did-redacted'), true)
    assert.equal(config.loginCookies.yuba.includes('old-yuba'), true)
    assert.equal(JSON.stringify(mainSaved).includes(secretMainAuth), false)

    const yubaFailed = await manager.pollPassportQrLogin()
    assert.equal(yubaFailed.status, 'yuba_failed')
    assert.equal(yubaFailed.canRetryYuba, true)
    assert.equal(config.loginCookies.yuba.includes('old-yuba'), true)

    const yubaSaved = await manager.retryPassportQrLoginYuba()
    assert.equal(yubaSaved.status, 'yuba_saved')
    assert.equal(yubaSaved.yubaSaved, true)
    assert.equal(harness.getConfig().loginCookies.yuba.includes(secretYubaAuth), true)
    assert.equal(JSON.stringify(yubaSaved).includes(secretYubaAuth), false)
  } finally {
    harness.cleanup()
  }
})

test('DockerPassportQrLoginService deduplicates concurrent polls and ignores stale responses after cancel', async () => {
  let upstreamPollCalls = 0
  let resolvePoll = null
  const { DockerPassportQrLoginService } = loadTypeScriptModule('src/docker/runtime-passport-qr-login.ts', {
    qrcode: {
      __esModule: true,
      default: {
        toDataURL: async () => 'data:image/png;base64,qr-dedup',
      },
    },
    './runtime-notify': {
      notifyLoginSuccess: async () => {},
    },
    '../core/douyu-passport': {
      createDouyuPassportDeviceCookie: () => 'dy_did=did-dedup',
      generateDouyuPassportQrChallenge: async () => ({
        code: 'scan-code-dedup',
        qrUrl: 'https://m.douyu.com/qr',
        expiresIn: 300,
        expiresAt: Date.now() + 300000,
      }),
      pollDouyuPassportQrAuth: async () => {
        upstreamPollCalls += 1
        return await new Promise((resolve) => {
          resolvePoll = resolve
        })
      },
      fetchDouyuMainCookiesFromLoginUrl: async () => {
        throw new Error('should not be called')
      },
      fetchDouyuYubaCookiesWithPassport: async () => {
        throw new Error('should not be called')
      },
    },
  })

  const service = new DockerPassportQrLoginService({
    getCurrentMainCookie: () => '',
    getCurrentYubaCookie: () => '',
    getManualPassportCookie: () => '',
    persistCookieSnapshot: () => createDockerConfig(),
  })

  await service.start()
  const poll1 = service.poll()
  const poll2 = service.poll()
  const poll3 = service.poll()
  assert.equal(upstreamPollCalls, 1)

  resolvePoll({ status: 'scanned', message: '客户端已扫码' })
  const [res1, res2, res3] = await Promise.all([poll1, poll2, poll3])
  assert.equal(res1.status, 'scanned')
  assert.deepEqual(res2, res1)
  assert.deepEqual(res3, res1)

  // Cancel while another poll is in flight; stale upstream result must not overwrite cancelled status
  const inFlightPoll = service.poll()
  assert.equal(upstreamPollCalls, 2)
  const cancelled = service.cancel()
  assert.equal(cancelled.status, 'cancelled')
  resolvePoll({ status: 'scanned', message: '客户端已扫码' })
  const staleResult = await inFlightPoll
  assert.equal(staleResult.status, 'cancelled')
  assert.equal(service.getStatus().status, 'cancelled')
})

test('DockerRuntimeCookieRecoveryService coalesces five concurrent failing requests into one recovery, persistence, and cache invalidation', async () => {
  let safeAuthCalls = 0
  let recoverCalls = 0
  let clearFansListCalls = 0
  let invalidateCacheCalls = 0
  const oldMain = 'dy_did=did-redacted; acf_uid=uid-old; acf_auth=auth-old; acf_stk=stk-old; acf_ltkid=ltk-old; acf_username=user-old; acf_biz=biz-old; acf_ct=ct-old'
  const initialConfig = createDockerConfig({
    loginCookies: {
      passport: 'dy_did=did-redacted; LTP0=manual-ltp0-redacted',
      main: oldMain,
      yuba: 'acf_yb_auth=old-yuba; acf_yb_uid=old-uid; acf_yb_t=old-t',
    },
  })

  const { DockerCookieSourceManager } = loadTypeScriptModule('src/docker/runtime-cookie-source.ts', {
    '../core/douyu-passport': {
      refreshDouyuMainCookiesWithSafeAuth: async () => {
        safeAuthCalls += 1
        await new Promise(resolve => setTimeout(resolve, 30))
        return {
          refreshedCookie: REFRESHED_MAIN_COOKIE,
          returnedKeys: ['acf_auth', 'acf_uid'],
        }
      },
    },
  })
  const { DockerRuntimeCookieRecoveryService } = loadTypeScriptModule('src/docker/runtime-cookie-recovery.ts')

  const harness = createCookieSourceManagerHarness(DockerCookieSourceManager, initialConfig, {
    prefix: 'douyu-single-flight-',
    clearFansListCache: () => {
      clearFansListCalls += 1
    },
    invalidateCache: () => {
      invalidateCacheCalls += 1
    },
  })

  try {
    const recoveryService = new DockerRuntimeCookieRecoveryService({
      hasLocalPassportCookie: () => harness.manager.hasLocalPassportCookie(),
      getCurrentCookies: () => ({
        main: harness.getConfig().loginCookies.main,
        yuba: harness.getConfig().loginCookies.yuba,
      }),
      recoverCredentialSnapshot: async (options) => {
        recoverCalls += 1
        return await harness.manager.recoverCredentialSnapshot(options)
      },
      validateMainCookie: async (mainCookie) => {
        if (mainCookie.includes('uid-old')) {
          throw new Error('请检查主站 Cookie')
        }
      },
      logSystem: () => {},
    })

    const results = await Promise.all(Array.from({ length: 5 }, (_, index) => {
      return recoveryService.runWithCookieSourceRetry(`请求-${index}`, async () => {
        const currentMain = harness.getConfig().loginCookies.main
        if (currentMain.includes('uid-old')) {
          throw new Error('请检查主站 Cookie')
        }
        return `ok-${index}`
      })
    }))

    assert.deepEqual(results, ['ok-0', 'ok-1', 'ok-2', 'ok-3', 'ok-4'])
    assert.equal(recoverCalls, 1)
    assert.equal(safeAuthCalls, 1)
    assert.equal(clearFansListCalls, 1)
    assert.equal(invalidateCacheCalls, 1)
    assert.equal(harness.getConfig().loginCookies.main, REFRESHED_MAIN_COOKIE)
    const persistedJson = JSON.parse(fs.readFileSync(harness.configPath, 'utf-8'))
    assert.equal(persistedJson.loginCookies.main, REFRESHED_MAIN_COOKIE)
  } finally {
    harness.cleanup()
  }
})

test('DockerRuntimeCookieRecoveryService upgrades Yuba callers waiting on an in-flight main-only recovery without repeating safeAuth', async () => {
  let safeAuthCalls = 0
  let yubaSsoCalls = 0
  let recoverCalls = 0
  const oldMain = 'dy_did=did-redacted; acf_uid=uid-old; acf_auth=auth-old; acf_stk=stk-old; acf_ltkid=ltk-old; acf_username=user-old; acf_biz=biz-old; acf_ct=ct-old'
  const oldYuba = 'acf_yb_auth=old-yuba; acf_yb_uid=old-uid; acf_yb_t=old-t'
  const refreshedYuba = 'acf_yb_auth=new-yuba; acf_yb_uid=new-uid; acf_yb_t=new-t'
  const initialConfig = createDockerConfig({
    loginCookies: {
      passport: 'dy_did=did-redacted; LTP0=manual-ltp0-redacted',
      main: oldMain,
      yuba: oldYuba,
    },
  })

  const { DockerCookieSourceManager } = loadTypeScriptModule('src/docker/runtime-cookie-source.ts', {
    '../core/douyu-passport': {
      refreshDouyuMainCookiesWithSafeAuth: async () => {
        safeAuthCalls += 1
        await new Promise(resolve => setTimeout(resolve, 35))
        return {
          refreshedCookie: REFRESHED_MAIN_COOKIE,
          returnedKeys: ['acf_auth', 'acf_uid'],
        }
      },
      fetchDouyuYubaCookiesWithPassport: async () => {
        yubaSsoCalls += 1
        await new Promise(resolve => setTimeout(resolve, 25))
        return {
          yubaCookie: refreshedYuba,
          returnedKeys: ['acf_yb_auth', 'acf_yb_uid', 'acf_yb_t'],
        }
      },
    },
  })
  const { DockerRuntimeCookieRecoveryService } = loadTypeScriptModule('src/docker/runtime-cookie-recovery.ts')

  const harness = createCookieSourceManagerHarness(DockerCookieSourceManager, initialConfig, {
    prefix: 'douyu-scope-upgrade-',
  })

  try {
    const recoveryService = new DockerRuntimeCookieRecoveryService({
      hasLocalPassportCookie: () => harness.manager.hasLocalPassportCookie(),
      getCurrentCookies: () => ({
        main: harness.getConfig().loginCookies.main,
        yuba: harness.getConfig().loginCookies.yuba,
      }),
      recoverCredentialSnapshot: async (options) => {
        recoverCalls += 1
        return await harness.manager.recoverCredentialSnapshot(options)
      },
      validateMainCookie: async (mainCookie) => {
        if (mainCookie.includes('uid-old')) {
          throw new Error('请检查主站 Cookie')
        }
      },
      logSystem: () => {},
    })

    const mainPromise = recoveryService.refreshCookieSourceAfterFailure(
      new Error('请检查主站 Cookie'),
      '加载粉丝牌列表',
      { main: oldMain, yuba: oldYuba },
    )
    const yubaPromise1 = recoveryService.refreshCookieSourceAfterFailure(
      new Error('请检查鱼吧登录态'),
      '加载鱼吧状态',
      { main: oldMain, yuba: oldYuba },
    )
    const yubaPromise2 = recoveryService.refreshCookieSourceAfterFailure(
      new Error('请检查鱼吧登录态'),
      '鱼吧签到',
      { main: oldMain, yuba: oldYuba },
    )

    const [mainOk, yubaOk1, yubaOk2] = await Promise.all([mainPromise, yubaPromise1, yubaPromise2])
    assert.equal(mainOk, true)
    assert.equal(yubaOk1, true)
    assert.equal(yubaOk2, true)
    assert.equal(recoverCalls, 2)
    assert.equal(safeAuthCalls, 1)
    assert.equal(yubaSsoCalls, 1)
    assert.equal(harness.getConfig().loginCookies.main, REFRESHED_MAIN_COOKIE)
    assert.equal(harness.getConfig().loginCookies.yuba, refreshedYuba)
  } finally {
    harness.cleanup()
  }
})

test('DockerRuntimeCookieRecoveryService short-circuits stale failedCookies and cleans up after errors', async () => {
  const { DockerRuntimeCookieRecoveryService } = loadTypeScriptModule('src/docker/runtime-cookie-recovery.ts')
  let recoverCalls = 0
  let currentCookies = { main: 'main-v2', yuba: 'yuba-v1' }
  let behavior = 'throw'

  const service = new DockerRuntimeCookieRecoveryService({
    hasLocalPassportCookie: () => true,
    getCurrentCookies: () => currentCookies,
    recoverCredentialSnapshot: async () => {
      recoverCalls += 1
      if (behavior === 'throw') {
        throw new Error('transient network failure')
      }
      if (behavior === 'fail') {
        return { recovered: false, refreshedBy: null, reason: 'recovery failed' }
      }
      return { recovered: true, refreshedBy: 'safeAuth', reason: 'ok' }
    },
    validateMainCookie: async () => {},
    logSystem: () => {},
  })

  // Stale main cookie already changed -> short-circuit without calling recoverCredentialSnapshot
  const staleMain = await service.refreshCookieSourceAfterFailure(
    new Error('请检查主站 Cookie'),
    '加载粉丝牌列表',
    { main: 'main-v1', yuba: 'yuba-v1' },
  )
  assert.equal(staleMain, true)
  assert.equal(recoverCalls, 0)

  // Yuba cookie has NOT changed yet -> must run recovery, and throwing cleans up activeRecovery
  const yubaThrown = await service.refreshCookieSourceAfterFailure(
    new Error('请检查鱼吧登录态'),
    '加载鱼吧状态',
    { main: 'main-v1', yuba: 'yuba-v1' },
  )
  assert.equal(yubaThrown, false)
  assert.equal(recoverCalls, 1)

  // Returned recovered: false also cleans up activeRecovery
  behavior = 'fail'
  const yubaFailed = await service.refreshCookieSourceAfterFailure(
    new Error('请检查鱼吧登录态'),
    '加载鱼吧状态',
    { main: 'main-v2', yuba: 'yuba-v1' },
  )
  assert.equal(yubaFailed, false)
  assert.equal(recoverCalls, 2)

  // Subsequent retry succeeds after cleanup
  behavior = 'succeed'
  const yubaRecovered = await service.refreshCookieSourceAfterFailure(
    new Error('请检查鱼吧登录态'),
    '加载鱼吧状态',
    { main: 'main-v2', yuba: 'yuba-v1' },
  )
  assert.equal(yubaRecovered, true)
  assert.equal(recoverCalls, 3)

  // Once yuba cookie changes, stale Yuba failure short-circuits immediately
  currentCookies = { main: 'main-v2', yuba: 'yuba-v2' }
  const staleYuba = await service.refreshCookieSourceAfterFailure(
    new Error('请检查鱼吧登录态'),
    '加载鱼吧状态',
    { main: 'main-v2', yuba: 'yuba-v1' },
  )
  assert.equal(staleYuba, true)
  assert.equal(recoverCalls, 3)
})

test('saveConfigToDiskAsync writes atomically without leaving temp files and persistLocalCookieSnapshot skips cache clear when unchanged', async () => {
  const { saveConfigToDiskAsync, loadConfigFromDisk } = loadTypeScriptModule('src/docker/config-store.ts')
  const { DockerCookieSnapshotStore } = loadTypeScriptModule('src/docker/runtime-cookie-snapshot-store.ts')
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'douyu-atomic-config-'))
  const configPath = path.join(tempDir, 'nested', 'config.json')

  try {
    const initialConfig = createDockerConfig({
      loginCookies: {
        passport: 'dy_did=did-redacted; LTP0=ltp0-redacted',
        main: 'acf_uid=u1',
        yuba: 'acf_yb_t=y1',
      },
    })
    await saveConfigToDiskAsync(configPath, initialConfig)
    assert.deepEqual(loadConfigFromDisk(configPath), initialConfig)

    let currentConfig = initialConfig
    let clearFansListCalls = 0
    let invalidateStatusCalls = 0
    const store = new DockerCookieSnapshotStore({
      getConfig: () => currentConfig,
      setConfig: (nextConfig) => {
        currentConfig = nextConfig
      },
      getConfigPath: () => configPath,
      applyConfig: (nextConfig) => {
        currentConfig = nextConfig
      },
      clearFansListCache: () => {
        clearFansListCalls += 1
      },
      invalidateStatusCaches: () => {
        invalidateStatusCalls += 1
      },
    })

    // Unchanged cookies should neither clear caches nor write
    await store.persistLocalCookieSnapshot('acf_uid=u1', 'acf_yb_t=y1')
    assert.equal(clearFansListCalls, 0)
    assert.equal(invalidateStatusCalls, 0)

    // Changed cookies should persist atomically and clear caches once
    await store.persistLocalCookieSnapshot('acf_uid=u2', 'acf_yb_t=y2')
    assert.equal(clearFansListCalls, 1)
    assert.equal(invalidateStatusCalls, 1)
    assert.equal(loadConfigFromDisk(configPath).loginCookies.main, 'acf_uid=u2')
    assert.equal(loadConfigFromDisk(configPath).loginCookies.yuba, 'acf_yb_t=y2')

    const files = fs.readdirSync(path.dirname(configPath))
    assert.deepEqual(files, ['config.json'])
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true })
  }
})
