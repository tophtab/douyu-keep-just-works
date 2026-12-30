const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const { WebPasswordStore } = loadTypeScriptModule('src/docker/auth-password.ts')

function createTempAuthPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'douyu-auth-password-'))
  return {
    filePath: path.join(dir, 'auth.json'),
    cleanup() {
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

test('WEB_PASSWORD 作为无 auth.json 时的兜底密码', async () => {
  const temp = createTempAuthPath()
  try {
    const store = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'secret123',
    })

    assert.equal(await store.verify('secret123'), true)
    assert.equal(await store.verify('password'), false)
    assert.equal(store.info().source, 'env')

    // Guardrail: info() 只允许暴露来源/提示，绝不能带出明文密码
    const exposed = JSON.parse(JSON.stringify(store.info()))
    assert.deepEqual(Object.keys(exposed).sort(), ['source'])
    assert.equal(JSON.stringify(exposed).includes('secret123'), false)
  } finally {
    temp.cleanup()
  }
})

test('未设置或为空的 WEB_PASSWORD 回落到内置默认密码', async () => {
  const temp = createTempAuthPath()
  try {
    const omitted = new WebPasswordStore({ filePath: temp.filePath })
    assert.equal(await omitted.verify('password'), true)
    assert.equal(await omitted.verify('secret123'), false)
    assert.equal(omitted.info().source, 'default')

    const empty = new WebPasswordStore({ filePath: temp.filePath, initialPassword: '' })
    assert.equal(await empty.verify('password'), true)
    assert.equal(empty.info().source, 'default')
  } finally {
    temp.cleanup()
  }
})

test('界面改过密码后 auth.json 优先于 WEB_PASSWORD', async () => {
  const temp = createTempAuthPath()
  try {
    const store = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'secret123',
    })
    assert.equal((await store.change('secret123', 'newsecret')).ok, true)

    const reloaded = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'secret123',
    })
    assert.equal(await reloaded.verify('newsecret'), true)
    assert.equal(await reloaded.verify('secret123'), false)
    assert.equal(reloaded.info().source, 'file')

    // Guardrail: auth.json 分支只暴露来源/更新时间/hint，不含明文
    const exposed = JSON.parse(JSON.stringify(reloaded.info()))
    assert.deepEqual(Object.keys(exposed).sort(), ['source', 'updatedAt'])
    assert.equal(JSON.stringify(exposed).includes('newsecret'), false)
  } finally {
    temp.cleanup()
  }
})

test('auth.json 优先于新启动时的任意 WEB_PASSWORD 值', async () => {
  const temp = createTempAuthPath()
  try {
    const store = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'secret123',
    })
    assert.equal((await store.change('secret123', 'newsecret')).ok, true)

    const withEnvPassword = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'envpass',
    })
    assert.equal(await withEnvPassword.verify('newsecret'), true)
    assert.equal(await withEnvPassword.verify('envpass'), false)
    assert.equal(withEnvPassword.info().source, 'file')
  } finally {
    temp.cleanup()
  }
})

async function assertFailClosed(store, candidatePasswords) {
  for (const pwd of candidatePasswords) {
    assert.equal(await store.verify(pwd), false)
  }
  assert.equal(store.info().source, 'file')

  const changeResult = await store.change(candidatePasswords[0] || 'password', 'newsecret123')
  assert.equal(changeResult.ok, false)
  assert.match(changeResult.error || '', /auth\.json/)
}

test('auth.json 为损坏 JSON 时 fail-closed，拒绝默认密码与 WEB_PASSWORD', async () => {
  const temp = createTempAuthPath()
  try {
    fs.writeFileSync(temp.filePath, '{not-valid-json', 'utf-8')

    const withDefault = new WebPasswordStore({ filePath: temp.filePath })
    await assertFailClosed(withDefault, ['password', ''])

    const withEnv = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'secret123',
    })
    await assertFailClosed(withEnv, ['secret123', 'password'])
  } finally {
    temp.cleanup()
  }
})

test('auth.json 字段缺失或 schema 无效时 fail-closed', async () => {
  const invalidPayloads = [
    'null',
    '[]',
    JSON.stringify({}),
    JSON.stringify({ algo: 'sha256', salt: 'abc', hash: 'def' }),
    JSON.stringify({ algo: 'scrypt', salt: '', hash: 'def' }),
    JSON.stringify({ algo: 'scrypt', salt: 'abc', hash: '' }),
  ]

  for (const payload of invalidPayloads) {
    const temp = createTempAuthPath()
    try {
      fs.writeFileSync(temp.filePath, payload, 'utf-8')

      const withDefault = new WebPasswordStore({ filePath: temp.filePath })
      await assertFailClosed(withDefault, ['password'])

      const withEnv = new WebPasswordStore({
        filePath: temp.filePath,
        initialPassword: 'secret123',
      })
      await assertFailClosed(withEnv, ['secret123', 'password'])
    } finally {
      temp.cleanup()
    }
  }
})

test('auth.json 不可读（权限不足或路径为目录）时 fail-closed', async () => {
  // 1) auth.json 路径为目录（EISDIR，跨平台/跨用户稳定触发）
  const dirTemp = createTempAuthPath()
  try {
    fs.mkdirSync(dirTemp.filePath)
    const store = new WebPasswordStore({
      filePath: dirTemp.filePath,
      initialPassword: 'secret123',
    })
    await assertFailClosed(store, ['secret123', 'password'])
  } finally {
    dirTemp.cleanup()
  }

  // 2) auth.json 文件无读权限（非 root 用户触发 EACCES）
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    const permTemp = createTempAuthPath()
    try {
      fs.writeFileSync(permTemp.filePath, JSON.stringify({
        version: 1,
        algo: 'scrypt',
        salt: 'abc',
        hash: 'def',
        updatedAt: new Date().toISOString(),
      }), 'utf-8')
      fs.chmodSync(permTemp.filePath, 0o000)

      const store = new WebPasswordStore({
        filePath: permTemp.filePath,
        initialPassword: 'secret123',
      })
      await assertFailClosed(store, ['secret123', 'password'])
    } finally {
      try {
        fs.chmodSync(permTemp.filePath, 0o600)
      } catch {
        // ignore
      }
      permTemp.cleanup()
    }
  }
})

test('setHint 异步落盘并保持 0600 权限与清空语义', async () => {
  const temp = createTempAuthPath()
  try {
    const store = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'secret123',
    })

    const saved = await store.setHint('  常用密码提示  ')
    assert.deepEqual(saved, { ok: true, hint: '常用密码提示' })
    assert.equal(store.hint(), '常用密码提示')
    assert.equal(store.info().hint, '常用密码提示')

    const hintFilePath = path.join(path.dirname(temp.filePath), 'auth-hint.json')
    const stat = fs.statSync(hintFilePath)
    assert.equal(stat.mode & 0o777, 0o600)

    const reloaded = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'secret123',
    })
    assert.equal(reloaded.hint(), '常用密码提示')

    const cleared = await store.setHint('   ')
    assert.deepEqual(cleared, { ok: true, hint: '' })
    assert.equal(store.hint(), '')
    assert.equal(store.info().hint, undefined)
  } finally {
    temp.cleanup()
  }
})

test('并发 setHint 与 change 写入不会发生临时文件冲突且保持状态一致', async () => {
  const temp = createTempAuthPath()
  try {
    const store = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'secret123',
    })

    const hintResults = await Promise.all([
      store.setHint('hint-1'),
      store.setHint('hint-2'),
      store.setHint('hint-3'),
      store.setHint('hint-4'),
    ])
    assert.equal(hintResults.every(result => result.ok), true)

    const changeResults = await Promise.all([
      store.change('secret123', 'newsecret-1'),
      store.change('secret123', 'newsecret-2'),
    ])
    assert.equal(changeResults.filter(result => result.ok).length, 1)
    assert.equal(changeResults.filter(result => !result.ok).length, 1)

    const dirEntries = fs.readdirSync(path.dirname(temp.filePath))
    assert.equal(dirEntries.some(name => name.endsWith('.tmp')), false)

    const authStat = fs.statSync(temp.filePath)
    assert.equal(authStat.mode & 0o777, 0o600)

    const reloaded = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'secret123',
    })
    assert.equal(reloaded.hint(), store.hint())
    assert.equal(await reloaded.verify('newsecret-1'), true)
    assert.equal(await reloaded.verify('newsecret-2'), false)
  } finally {
    temp.cleanup()
  }
})

test('store.verify 异步执行 scrypt 时不会阻塞事件循环定时器', async () => {
  const temp = createTempAuthPath()
  try {
    const store = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'secret123',
    })
    assert.equal((await store.change('secret123', 'newsecret')).ok, true)

    let timerFiredBeforeVerifyResolved = false
    let verifyResolved = false

    const timerPromise = new Promise((resolve) => {
      setTimeout(() => {
        timerFiredBeforeVerifyResolved = !verifyResolved
        resolve()
      }, 1)
    })

    const verifyPromise = store.verify('newsecret').then((matched) => {
      verifyResolved = true
      return matched
    })

    const [matched] = await Promise.all([verifyPromise, timerPromise])
    assert.equal(matched, true)
    assert.equal(timerFiredBeforeVerifyResolved, true)
  } finally {
    temp.cleanup()
  }
})

test('store.change 返回结构化错误码以区分密码错误、策略校验、加载失败与写入失败', async () => {
  const temp = createTempAuthPath()
  try {
    const store = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'secret123',
    })

    const invalidCurrent = await store.change('wrong-pass', 'valid-pass-1')
    assert.equal(invalidCurrent.ok, false)
    assert.equal(invalidCurrent.code, 'INVALID_CURRENT_PASSWORD')

    // 即使新密码也过短，当前密码错误仍应优先返回 INVALID_CURRENT_PASSWORD，避免绕过暴力破解限流
    const invalidCurrentShort = await store.change('wrong-pass', '123')
    assert.equal(invalidCurrentShort.ok, false)
    assert.equal(invalidCurrentShort.code, 'INVALID_CURRENT_PASSWORD')

    const tooShort = await store.change('secret123', '123')
    assert.equal(tooShort.ok, false)
    assert.equal(tooShort.code, 'VALIDATION_ERROR')

    const tooLong = await store.change('secret123', 'a'.repeat(129))
    assert.equal(tooLong.ok, false)
    assert.equal(tooLong.code, 'VALIDATION_ERROR')

    const unchanged = await store.change('secret123', 'secret123')
    assert.equal(unchanged.ok, false)
    assert.equal(unchanged.code, 'VALIDATION_ERROR')

    const succeeded = await store.change('secret123', 'valid-new-pass-456')
    assert.deepEqual(succeeded, { ok: true })
  } finally {
    temp.cleanup()
  }

  const corruptTemp = createTempAuthPath()
  try {
    fs.writeFileSync(corruptTemp.filePath, '{invalid-json', 'utf-8')
    const corruptStore = new WebPasswordStore({
      filePath: corruptTemp.filePath,
      initialPassword: 'secret123',
    })
    const loadFailed = await corruptStore.change('secret123', 'valid-new-pass-456')
    assert.equal(loadFailed.ok, false)
    assert.equal(loadFailed.code, 'LOAD_ERROR')
  } finally {
    corruptTemp.cleanup()
  }
})
