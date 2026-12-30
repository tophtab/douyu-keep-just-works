const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const { test } = require('node:test')

const repoRoot = path.resolve(__dirname, '..')

function loadApiModule(axiosMock) {
  const source = fs.readFileSync(path.join(repoRoot, 'src/core/api.ts'), 'utf8')
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText
  const exports = {}
  const module = { exports }
  function localRequire(name) {
    if (name === 'axios') {
      return axiosMock
    }
    return require(name)
  }
  vm.runInNewContext(output, { exports, module, require: localRequire }, { filename: 'api.js' })
  return module.exports
}

function fansRow({ name, roomId, level, rank, intimacy, today }) {
  return `<tr data-anchor_name="${name}" data-fans-room="${roomId}" data-fans-level="${level}" data-fans-rank="${rank}">
    <td>${name}</td><td>${roomId}</td><td>${intimacy}</td><td>${today}</td>
  </tr>`
}

test('getFansList sorts fans by current intimacy descending', async () => {
  const axiosMock = {
    get: async () => ({
      data: `<table class="fans-badge-list">
        <tr><th>name</th><th>room</th><th>intimacy</th><th>today</th></tr>
        ${fansRow({ name: 'high-level-low-intimacy', roomId: 1001, level: 30, rank: 1, intimacy: '10/999', today: 0 })}
        ${fansRow({ name: 'low-level-high-intimacy', roomId: 1002, level: 1, rank: 2, intimacy: '200/999', today: 0 })}
        ${fansRow({ name: 'middle', roomId: 1003, level: 10, rank: 3, intimacy: '50/999', today: 0 })}
      </table>`,
    }),
  }
  const { getFansList } = loadApiModule(axiosMock)

  const fans = await getFansList('cookie')

  assert.deepEqual(JSON.parse(JSON.stringify(fans.map(fan => fan.roomId))), [1002, 1003, 1001])
})

test('getBackpackStatus sorts backpack rows by count descending', async () => {
  const axiosMock = {
    get: async () => ({
      data: {
        error: 0,
        data: {
          list: [
            { id: 268, name: 'small', count: 1 },
            { id: 999, name: 'large', count: '9' },
            { id: 268, name: 'middle', count: 3 },
          ],
        },
      },
    }),
  }
  const { getBackpackStatus } = loadApiModule(axiosMock)

  const status = await getBackpackStatus('cookie')

  assert.deepEqual(JSON.parse(JSON.stringify(status.rows.map(row => row.count))), [9, 3, 1])
  assert.equal(status.glowStickCount, 4)
})

test('getBackpackStatus fast-fails on error 9 with missing or expired cookies across 20 candidate rooms', async () => {
  const candidateRoomIds = Array.from({ length: 20 }, (_, index) => 10000 + index)

  const missingCookieRequests = []
  const missingCookieApi = loadApiModule({
    get: async (url, options) => {
      missingCookieRequests.push({ url, options })
      return { data: { error: 9, msg: '未登录' } }
    },
  })

  await assert.rejects(
    () => missingCookieApi.getBackpackStatus('acf_uid=123', candidateRoomIds),
    (error) => {
      assert.ok(error instanceof missingCookieApi.BackpackAuthError)
      assert.match(error.message, /主站 Cookie 缺少 acf_auth, acf_stk/)
      return true
    },
  )
  assert.equal(missingCookieRequests.length, 1)
  assert.equal(missingCookieRequests[0].options.timeout, missingCookieApi.BACKPACK_REQUEST_TIMEOUT_MS)

  const expiredCookieRequests = []
  const expiredCookieApi = loadApiModule({
    get: async (url, options) => {
      expiredCookieRequests.push({ url, options })
      return { data: { error: 9, msg: '请重新登录' } }
    },
  })

  await assert.rejects(
    () => expiredCookieApi.getBackpackStatus('acf_auth=expired; acf_stk=expired', candidateRoomIds),
    (error) => {
      assert.ok(error instanceof expiredCookieApi.BackpackAuthError)
      assert.match(error.message, /接口返回错误码 9: 请重新登录/)
      return true
    },
  )
  assert.equal(expiredCookieRequests.length, 1)
})

test('getBackpackStatus fast-fails on login-state messages and HTTP 401/403 responses', async () => {
  const candidateRoomIds = Array.from({ length: 20 }, (_, index) => 20000 + index)

  for (const msg of ['用户未登录', '登录态已失效']) {
    const requests = []
    const api = loadApiModule({
      get: async (url) => {
        requests.push(url)
        return { data: { error: 100, msg } }
      },
    })

    await assert.rejects(
      () => api.getBackpackStatus('acf_auth=a; acf_stk=b', candidateRoomIds),
      error => error instanceof api.BackpackAuthError && error.message.includes(msg),
    )
    assert.equal(requests.length, 1)
  }

  for (const status of [401, 403]) {
    const requests = []
    const api = loadApiModule({
      get: async (url) => {
        requests.push(url)
        const error = new Error(`Request failed with status code ${status}`)
        error.response = { status }
        throw error
      },
    })

    await assert.rejects(
      () => api.getBackpackStatus('acf_auth=a; acf_stk=b', candidateRoomIds),
      error => error.response?.status === status,
    )
    assert.equal(requests.length, 1)
  }
})

test('buildBackpackEndpoints caps 20 candidate rooms to 10 endpoints and non-auth errors still fall back', async () => {
  const candidateRoomIds = Array.from({ length: 20 }, (_, index) => 30000 + index)
  const outageRequests = []
  const outageApi = loadApiModule({
    get: async (url) => {
      outageRequests.push(url)
      const error = new Error('Request failed with status code 502')
      error.response = { status: 502 }
      throw error
    },
  })

  const endpoints = outageApi.buildBackpackEndpoints(candidateRoomIds)
  assert.equal(endpoints.length, 10)
  assert.deepEqual(JSON.parse(JSON.stringify(endpoints)), [
    'https://www.douyu.com/japi/prop/backpack/web/v5?rid=217331',
    'https://www.douyu.com/japi/prop/backpack/web/v1?rid=217331',
    'https://www.douyu.com/japi/prop/backpack/web/v5?rid=557171',
    'https://www.douyu.com/japi/prop/backpack/web/v1?rid=557171',
    'https://www.douyu.com/japi/prop/backpack/web/v5?rid=30000',
    'https://www.douyu.com/japi/prop/backpack/web/v1?rid=30000',
    'https://www.douyu.com/japi/prop/backpack/web/v5?rid=30001',
    'https://www.douyu.com/japi/prop/backpack/web/v1?rid=30001',
    'https://www.douyu.com/japi/prop/backpack/web/v5?rid=30002',
    'https://www.douyu.com/japi/prop/backpack/web/v1?rid=30002',
  ])

  await assert.rejects(
    () => outageApi.getBackpackStatus('acf_auth=a; acf_stk=b', candidateRoomIds),
    /502/,
  )
  assert.equal(outageRequests.length, 10)

  const fallbackRequests = []
  const fallbackApi = loadApiModule({
    get: async (url) => {
      fallbackRequests.push(url)
      if (fallbackRequests.length < 3) {
        return { data: { error: 1001, msg: '房间异常' } }
      }
      return {
        data: {
          error: 0,
          data: {
            list: [{ id: 268, name: '荧光棒', count: 7 }],
          },
        },
      }
    },
  })

  const status = await fallbackApi.getBackpackStatus('acf_auth=a; acf_stk=b', candidateRoomIds)
  assert.equal(fallbackRequests.length, 3)
  assert.equal(status.glowStickCount, 7)
})
