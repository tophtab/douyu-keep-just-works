const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const repoRoot = path.resolve(__dirname, '..')

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

test('active runtime request, QR login, report, and task-completion modules avoid synchronous file I/O', () => {
  const checkedFiles = [
    'src/docker/runtime-app-context.ts',
    'src/docker/runtime-fans-sync.ts',
    'src/docker/runtime-cookie-snapshot-store.ts',
    'src/docker/runtime-cookie-status.ts',
    'src/docker/server-push-report-routes.ts',
    'src/docker/runtime-report.ts',
  ]
  const forbiddenPattern = /\b(?:saveConfigToDisk|statSync|writeFileSync|chmodSync|renameSync|rmSync)\b/

  for (const relPath of checkedFiles) {
    const content = fs.readFileSync(path.join(repoRoot, relPath), 'utf8')
    assert.doesNotMatch(content, forbiddenPattern, `${relPath} must not invoke synchronous disk I/O`)
  }

  const notifySource = fs.readFileSync(path.join(repoRoot, 'src/docker/runtime-notify.ts'), 'utf8')
  assert.doesNotMatch(
    notifySource,
    /\b(?:writeFileSync|chmodSync|renameSync|rmSync|statSync)\b/,
    'runtime-notify.ts must not invoke synchronous write/chmod/rename/rm/stat syscalls',
  )
  assert.match(notifySource, /export async function flushRunHistory/, 'runtime-notify.ts must export flushRunHistory')

  const runtimeSource = fs.readFileSync(path.join(repoRoot, 'src/docker/runtime.ts'), 'utf8')
  assert.match(runtimeSource, /saveConfig:\s*saveConfigToDiskAsync/)
  assert.doesNotMatch(runtimeSource, /saveConfig:\s*saveConfigToDisk\b/)
  assert.match(runtimeSource, /flushRunHistory\(\)/)
})

test('saveConfigToDiskAsync serializes concurrent writes per path, preserves latest config, leaves no .tmp files, and sets 0o600', async () => {
  const tmpDir = makeTempDir('douyu-config-queue-')
  const configPath = path.join(tmpDir, 'config.json')
  const { normalizeDockerConfig } = loadTypeScriptModule('src/core/config-normalization.ts')

  let writeIndex = 0
  const writeStartOrder = []
  const writeEndOrder = []
  const delayedFs = {
    ...fs,
    promises: {
      ...fs.promises,
      writeFile: async (filePath, data, options) => {
        const current = ++writeIndex
        writeStartOrder.push(current)
        // Make earlier writes slower so unserialized writes would race and clobber newer configs
        const delayMs = current === 1 ? 60 : current === 2 ? 25 : 5
        await new Promise(resolve => setTimeout(resolve, delayMs))
        await fs.promises.writeFile(filePath, data, options)
        writeEndOrder.push(current)
      },
    },
  }

  const { saveConfigToDiskAsync, loadConfigFromDisk } = loadTypeScriptModule('src/docker/config-store.ts', {
    'node:fs': delayedFs,
  })

  try {
    const configs = [1, 2, 3].map(n => normalizeDockerConfig({
      loginCookies: { main: `acf_uid=${n}`, yuba: '', passport: '' },
    }))

    await Promise.all(configs.map(cfg => saveConfigToDiskAsync(configPath, cfg)))

    assert.deepEqual(writeStartOrder, [1, 2, 3])
    assert.deepEqual(writeEndOrder, [1, 2, 3])

    const persisted = loadConfigFromDisk(configPath)
    assert.equal(persisted.loginCookies.main, 'acf_uid=3')

    const entries = fs.readdirSync(tmpDir)
    assert.deepEqual(entries, ['config.json'], 'no temporary files should remain after serialized writes')

    const mode = fs.statSync(configPath).mode & 0o777
    assert.equal(mode, 0o600)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('run-history async queue coalesces rapid recordTaskRun/clearRunHistory calls and flushes cleanly', async () => {
  const tmpDir = makeTempDir('douyu-run-history-')
  const historyPath = path.join(tmpDir, 'run-history.json')

  let writeCalls = 0
  const instrumentedFs = {
    ...fs,
    promises: {
      ...fs.promises,
      writeFile: async (filePath, data, options) => {
        writeCalls += 1
        await new Promise(resolve => setTimeout(resolve, 15))
        await fs.promises.writeFile(filePath, data, options)
      },
    },
  }

  const notify = loadTypeScriptModule('src/docker/runtime-notify.ts', {
    'node:fs': instrumentedFs,
  })

  try {
    notify.initRunHistory(tmpDir)

    const records = []
    for (let i = 1; i <= 5; i += 1) {
      const rec = notify.recordTaskRun({
        type: 'keepalive',
        ok: true,
        startedAt: `2026-10-24T20:00:0${i}.000Z`,
        logs: [`run ${i}`],
      })
      assert.equal(typeof rec.finishedAt, 'string', 'recordTaskRun must remain synchronous')
      records.push(rec)
    }

    await notify.flushRunHistory()

    assert.ok(writeCalls < 5, `expected coalesced writes (< 5), got ${writeCalls}`)
    assert.ok(fs.existsSync(historyPath), 'run-history.json should exist after flushRunHistory')

    const saved = JSON.parse(fs.readFileSync(historyPath, 'utf8'))
    assert.equal(saved.version, 1)
    assert.equal(saved.records.length, 5)
    assert.deepEqual(
      saved.records.map(r => r.logs[0]),
      ['run 1', 'run 2', 'run 3', 'run 4', 'run 5'],
    )
    assert.equal(fs.statSync(historyPath).mode & 0o777, 0o600)
    assert.deepEqual(fs.readdirSync(tmpDir), ['run-history.json'])

    // Clear and flush removes the file asynchronously
    notify.clearRunHistory()
    await notify.flushRunHistory()
    assert.equal(fs.existsSync(historyPath), false)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('buildCookieStatus uses async fs.promises.stat without blocking concurrent event-loop ticks', async () => {
  const tmpDir = makeTempDir('douyu-cookie-status-')
  const configPath = path.join(tmpDir, 'config.json')
  const { normalizeDockerConfig } = loadTypeScriptModule('src/core/config-normalization.ts')

  const config = normalizeDockerConfig({
    loginCookies: {
      passport: 'LTP0=ok',
      main: 'acf_uid=1; acf_auth=a; acf_stk=s; acf_ltkid=l; acf_biz=1; acf_ct=0; dy_did=d',
      yuba: 'acf_yb_auth=a; acf_yb_uid=1; acf_yb_t=t',
    },
  })
  fs.writeFileSync(configPath, JSON.stringify(config), 'utf8')

  const slowStatFs = {
    ...fs,
    promises: {
      ...fs.promises,
      stat: async (target) => {
        await new Promise(resolve => setTimeout(resolve, 40))
        return await fs.promises.stat(target)
      },
    },
  }

  const { buildCookieStatus } = loadTypeScriptModule('src/docker/runtime-cookie-status.ts', {
    'node:fs': slowStatFs,
  })

  try {
    let ticksDuringStat = 0
    const interval = setInterval(() => {
      ticksDuringStat += 1
    }, 5)

    const status = await buildCookieStatus(config, configPath)
    clearInterval(interval)

    assert.equal(status.ltp0Present, true)
    assert.equal(status.mainReady, true)
    assert.equal(typeof status.updatedAt, 'string')
    assert.equal(status.updatedAt, fs.statSync(configPath).mtime.toISOString())
    assert.ok(ticksDuringStat >= 2, `event loop should remain responsive during async stat (ticks=${ticksDuringStat})`)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
