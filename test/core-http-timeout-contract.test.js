const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { test } = require('node:test')
const ts = require('typescript')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const repoRoot = path.resolve(__dirname, '..')
const coreDir = path.join(repoRoot, 'src/core')

function getConfigArgumentIndex(methodName) {
  if (methodName === 'post' || methodName === 'put' || methodName === 'patch') {
    return 2
  }
  return 1
}

function isPositiveTimeoutExpression(expr) {
  if (!expr) {
    return false
  }
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression) && expr.expression.text === 'withHttpTimeout') {
    return true
  }
  if (ts.isObjectLiteralExpression(expr)) {
    for (const prop of expr.properties) {
      if (ts.isPropertyAssignment(prop)) {
        const name = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : ''
        if (name === 'timeout') {
          if (ts.isNumericLiteral(prop.initializer)) {
            return Number(prop.initializer.text) > 0
          }
          return true
        }
      }
    }
  }
  return false
}

test('every outbound axios call in src/core/ passes an explicit positive timeout', () => {
  const files = fs.readdirSync(coreDir).filter(file => file.endsWith('.ts')).sort()
  const untimedCalls = []
  let totalAxiosCalls = 0

  for (const file of files) {
    const filePath = path.join(coreDir, file)
    const sourceText = fs.readFileSync(filePath, 'utf8')
    const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ES2022, true)

    const visit = (node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const target = node.expression.expression
        const method = node.expression.name.text
        if (
          ts.isIdentifier(target)
          && target.text === 'axios'
          && ['get', 'post', 'put', 'delete', 'patch', 'request'].includes(method)
        ) {
          totalAxiosCalls += 1
          const configArg = node.arguments[getConfigArgumentIndex(method)]
          if (!isPositiveTimeoutExpression(configArg)) {
            const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
            untimedCalls.push(`${file}:${line + 1} (axios.${method})`)
          }
        }
      }
      ts.forEachChild(node, visit)
    }

    visit(sourceFile)
  }

  assert.ok(totalAxiosCalls >= 23, `expected at least 23 outbound axios calls in src/core/, found ${totalAxiosCalls}`)
  assert.deepEqual(untimedCalls, [], `found untimed axios calls in src/core/: ${untimedCalls.join(', ')}`)
})

test('core modules pass 10000ms timeout for standard Douyu APIs and 15000ms for passport/SSO calls', async () => {
  const observedTimeouts = []
  const axiosMock = {
    get: async (url, config) => {
      observedTimeouts.push({ method: 'get', url, timeout: config?.timeout, headers: config?.headers })
      if (url.includes('getFansBadgeList')) {
        return {
          data: '<table class="fans-badge-list"><tr><th>h</th></tr></table>',
        }
      }
      if (url.includes('pocket/effective')) {
        return { data: { error: 0, data: { list: [] } } }
      }
      if (url.includes('userRoomBuffInfo')) {
        return { data: { error: 0, data: { fab: 100, flb: 100 } } }
      }
      if (url.includes('follow/list')) {
        return { data: { error: 0, data: { list: [], pageCount: 1 } } }
      }
      if (url.includes('getHistoryList')) {
        return { data: { error: 0, data: [] } }
      }
      if (url.includes('getUserFollowGroupList')) {
        return { data: { error: 0, data: { list: [], next_offset: 0 } } }
      }
      if (url.includes('scan/auth')) {
        return { data: { error: -2, msg: 'waiting' }, headers: {} }
      }
      if (url.includes('safeAuth')) {
        return {
          data: 'axiosJsonpCallback({})',
          headers: {
            'set-cookie': [
              'acf_uid=1',
              'acf_auth=a',
              'acf_stk=s',
              'acf_ltkid=l',
              'acf_biz=1',
              'acf_ct=0',
            ],
          },
        }
      }
      return { data: 'owner_uid = 12345;' }
    },
    post: async (url, _body, config) => {
      observedTimeouts.push({ method: 'post', url, timeout: config?.timeout })
      if (url.includes('generateCode')) {
        return { data: { error: 0, data: { code: 'qr1', url: 'https://passport.douyu.com/qr', expire: 300 } } }
      }
      return { data: { error: 0, msg: 'ok' } }
    },
  }

  const api = loadTypeScriptModule('src/core/api.ts', { axios: axiosMock })
  const roomDiscovery = loadTypeScriptModule('src/core/room-discovery.ts', { axios: axiosMock })
  const doubleCard = loadTypeScriptModule('src/core/double-card.ts', { axios: axiosMock })
  const fansBuff = loadTypeScriptModule('src/core/fans-buff.ts', { axios: axiosMock })
  const yubaStatus = loadTypeScriptModule('src/core/yuba-status.ts', { axios: axiosMock })
  const passport = loadTypeScriptModule('src/core/douyu-passport.ts', { axios: axiosMock })

  assert.equal(api.DEFAULT_HTTP_TIMEOUT_MS, 10000)
  assert.equal(api.PASSPORT_HTTP_TIMEOUT_MS, 15000)
  assert.equal(api.BACKPACK_REQUEST_TIMEOUT_MS, 10000)

  await api.getDid('9999', 'acf_uid=1')
  await api.getFansList('acf_uid=1')
  await api.sendGift({ sid: '1', did: '2', dy: '3' }, { roomId: 9999, giftId: 268, count: 1 }, 'acf_uid=1')
  await roomDiscovery.getFollowedRooms('acf_uid=1')
  await roomDiscovery.getWatchHistory('acf_uid=1')
  await doubleCard.checkDoubleCard(9999, 'acf_uid=1')
  await fansBuff.fetchRoomGainMultipliers('acf_uid=1', [9999])
  await yubaStatus.getFollowedYubaGroups('acf_yb_t=1')

  const standardCallsCount = observedTimeouts.length
  assert.ok(standardCallsCount >= 8)
  for (const call of observedTimeouts.slice(0, standardCallsCount)) {
    assert.equal(call.timeout, 10000, `expected 10000ms timeout for ${call.method} ${call.url}`)
  }

  const doubleCardCall = observedTimeouts.find(call => call.url.includes('pocket/effective'))
  assert.ok(doubleCardCall, 'expected checkDoubleCard request to be recorded')
  assert.equal(doubleCardCall.timeout, 10000)
  assert.deepEqual(doubleCardCall.headers, api.makeHeaders('acf_uid=1'))

  await passport.generateDouyuPassportQrChallenge(Date.now(), '')
  await passport.pollDouyuPassportQrAuth('qr1', '')
  await passport.refreshDouyuMainCookiesWithSafeAuth({ mainCookie: '', dyDid: 'did1', ltp0: 'ltp1' })

  for (const call of observedTimeouts.slice(standardCallsCount)) {
    assert.equal(call.timeout, 15000, `expected 15000ms timeout for ${call.method} ${call.url}`)
  }
})

test('timed-out core request settles cleanly and DockerTaskScheduler.runTaskWithLock releases lock for subsequent runs', async () => {
  const axiosMock = {
    get: async (_url, config) => {
      assert.equal(typeof config?.timeout, 'number')
      assert.ok(config.timeout > 0)
      return await new Promise((_resolve, reject) => {
        // Simulate bounded timeout rejection honoring the configured timeout option
        const simulatedMs = Math.min(config.timeout, 25)
        setTimeout(() => {
          const err = new Error(`timeout of ${config.timeout}ms exceeded`)
          err.code = 'ECONNABORTED'
          reject(err)
        }, simulatedMs)
      })
    },
  }

  const { checkDoubleCard } = loadTypeScriptModule('src/core/double-card.ts', { axios: axiosMock })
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

  const startedAt = Date.now()
  await assert.rejects(
    async () => {
      await scheduler.runTaskWithLock('doubleCard', async () => {
        await checkDoubleCard(1001, 'acf_uid=1')
      }, { onBusy: 'throw', busyMessage: 'busy' })
    },
    /timeout of 10000ms exceeded/,
  )
  assert.ok(Date.now() - startedAt < 1000, 'timed-out request should settle promptly')

  // Lock must be released so the next run executes normally
  let secondRunExecuted = false
  const ran = await scheduler.runTaskWithLock('doubleCard', async () => {
    secondRunExecuted = true
  }, { onBusy: 'skip', busyMessage: 'busy' })
  assert.equal(ran, true)
  assert.equal(secondRunExecuted, true)
})
