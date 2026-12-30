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

test('WEB_PASSWORD 作为无 auth.json 时的兜底密码', () => {
  const temp = createTempAuthPath()
  try {
    const store = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'secret123',
    })

    assert.equal(store.verify('secret123'), true)
    assert.equal(store.verify('password'), false)
    assert.equal(store.info().source, 'env')

    // Guardrail: info() 只允许暴露来源/提示，绝不能带出明文密码
    const exposed = JSON.parse(JSON.stringify(store.info()))
    assert.deepEqual(Object.keys(exposed).sort(), ['source'])
    assert.equal(JSON.stringify(exposed).includes('secret123'), false)
  } finally {
    temp.cleanup()
  }
})

test('未设置或为空的 WEB_PASSWORD 回落到内置默认密码', () => {
  const temp = createTempAuthPath()
  try {
    const omitted = new WebPasswordStore({ filePath: temp.filePath })
    assert.equal(omitted.verify('password'), true)
    assert.equal(omitted.verify('secret123'), false)
    assert.equal(omitted.info().source, 'default')

    const empty = new WebPasswordStore({ filePath: temp.filePath, initialPassword: '' })
    assert.equal(empty.verify('password'), true)
    assert.equal(empty.info().source, 'default')
  } finally {
    temp.cleanup()
  }
})

test('界面改过密码后 auth.json 优先于 WEB_PASSWORD', () => {
  const temp = createTempAuthPath()
  try {
    const store = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'secret123',
    })
    assert.equal(store.change('secret123', 'newsecret').ok, true)

    const reloaded = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'secret123',
    })
    assert.equal(reloaded.verify('newsecret'), true)
    assert.equal(reloaded.verify('secret123'), false)
    assert.equal(reloaded.info().source, 'file')

    // Guardrail: auth.json 分支只暴露来源/更新时间/hint，不含明文
    const exposed = JSON.parse(JSON.stringify(reloaded.info()))
    assert.deepEqual(Object.keys(exposed).sort(), ['source', 'updatedAt'])
    assert.equal(JSON.stringify(exposed).includes('newsecret'), false)
  } finally {
    temp.cleanup()
  }
})

test('auth.json 优先于新启动时的任意 WEB_PASSWORD 值', () => {
  const temp = createTempAuthPath()
  try {
    const store = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'secret123',
    })
    assert.equal(store.change('secret123', 'newsecret').ok, true)

    const withEnvPassword = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'envpass',
    })
    assert.equal(withEnvPassword.verify('newsecret'), true)
    assert.equal(withEnvPassword.verify('envpass'), false)
    assert.equal(withEnvPassword.info().source, 'file')
  } finally {
    temp.cleanup()
  }
})

function assertFailClosed(store, candidatePasswords) {
  for (const pwd of candidatePasswords) {
    assert.equal(store.verify(pwd), false)
  }
  assert.equal(store.info().source, 'file')

  const changeResult = store.change(candidatePasswords[0] || 'password', 'newsecret123')
  assert.equal(changeResult.ok, false)
  assert.match(changeResult.error || '', /auth\.json/)
}

test('auth.json 为损坏 JSON 时 fail-closed，拒绝默认密码与 WEB_PASSWORD', () => {
  const temp = createTempAuthPath()
  try {
    fs.writeFileSync(temp.filePath, '{not-valid-json', 'utf-8')

    const withDefault = new WebPasswordStore({ filePath: temp.filePath })
    assertFailClosed(withDefault, ['password', ''])

    const withEnv = new WebPasswordStore({
      filePath: temp.filePath,
      initialPassword: 'secret123',
    })
    assertFailClosed(withEnv, ['secret123', 'password'])
  } finally {
    temp.cleanup()
  }
})

test('auth.json 字段缺失或 schema 无效时 fail-closed', () => {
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
      assertFailClosed(withDefault, ['password'])

      const withEnv = new WebPasswordStore({
        filePath: temp.filePath,
        initialPassword: 'secret123',
      })
      assertFailClosed(withEnv, ['secret123', 'password'])
    } finally {
      temp.cleanup()
    }
  }
})

test('auth.json 不可读（权限不足或路径为目录）时 fail-closed', () => {
  // 1) auth.json 路径为目录（EISDIR，跨平台/跨用户稳定触发）
  const dirTemp = createTempAuthPath()
  try {
    fs.mkdirSync(dirTemp.filePath)
    const store = new WebPasswordStore({
      filePath: dirTemp.filePath,
      initialPassword: 'secret123',
    })
    assertFailClosed(store, ['secret123', 'password'])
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
      assertFailClosed(store, ['secret123', 'password'])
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
