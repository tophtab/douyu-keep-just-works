const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { loadTypeScriptModule, repoRoot } = require('./helpers/typescript-module-loader')

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

test('src/docker/file-utils.ts uses only async fs.promises primitives', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'src/docker/file-utils.ts'), 'utf8')
  assert.doesNotMatch(
    source,
    /\b(?:writeFileSync|chmodSync|renameSync|rmSync|unlinkSync|mkdirSync|statSync|readFileSync|existsSync)\b/,
    'file-utils.ts must not invoke synchronous filesystem APIs',
  )
  assert.match(source, /import \* as fs from 'node:fs'/)
})

test('writeAtomicFile creates parent dir, sets 0o600 before and after rename, and leaves no .tmp residue', async () => {
  const tmpDir = makeTempDir('douyu-file-utils-ok-')
  const targetPath = path.join(tmpDir, 'nested', 'state.json')
  const ops = []

  const instrumentedFs = {
    ...fs,
    promises: {
      ...fs.promises,
      mkdir: async (dirPath, options) => {
        ops.push(['mkdir', dirPath])
        return await fs.promises.mkdir(dirPath, options)
      },
      chmod: async (filePath, mode) => {
        ops.push(['chmod', filePath, mode])
        return await fs.promises.chmod(filePath, mode)
      },
      rename: async (fromPath, toPath) => {
        ops.push(['rename', fromPath, toPath])
        return await fs.promises.rename(fromPath, toPath)
      },
    },
  }

  const { writeAtomicFile } = loadTypeScriptModule('src/docker/file-utils.ts', {
    'node:fs': instrumentedFs,
  })

  try {
    await writeAtomicFile(targetPath, '{"ok":true}')

    assert.equal(fs.readFileSync(targetPath, 'utf8'), '{"ok":true}')
    assert.equal(fs.statSync(targetPath).mode & 0o777, 0o600)
    assert.deepEqual(fs.readdirSync(path.dirname(targetPath)), ['state.json'])

    const renameIndex = ops.findIndex(op => op[0] === 'rename')
    assert.ok(renameIndex > 0, 'rename should be called')
    const tempPath = ops[renameIndex][1]
    assert.match(path.basename(tempPath), /^state\.json\.\d+\.[0-9a-f-]+\.tmp$/)
    assert.deepEqual(ops[renameIndex - 1], ['chmod', tempPath, 0o600])
    assert.deepEqual(ops[renameIndex + 1], ['chmod', targetPath, 0o600])
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('writeAtomicFile with ensureDir: false skips mkdir when writing into an existing directory', async () => {
  const tmpDir = makeTempDir('douyu-file-utils-nodir-')
  const targetPath = path.join(tmpDir, 'run-history.json')
  let mkdirCalls = 0

  const instrumentedFs = {
    ...fs,
    promises: {
      ...fs.promises,
      mkdir: async (...args) => {
        mkdirCalls += 1
        return await fs.promises.mkdir(...args)
      },
    },
  }

  const { writeAtomicFile } = loadTypeScriptModule('src/docker/file-utils.ts', {
    'node:fs': instrumentedFs,
  })

  try {
    await writeAtomicFile(targetPath, '{"version":1}', { ensureDir: false })
    assert.equal(mkdirCalls, 0)
    assert.equal(fs.readFileSync(targetPath, 'utf8'), '{"version":1}')
    assert.equal(fs.statSync(targetPath).mode & 0o777, 0o600)
    assert.deepEqual(fs.readdirSync(tmpDir), ['run-history.json'])
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('writeAtomicFile removes temporary file and rethrows original error when rename fails', async () => {
  const tmpDir = makeTempDir('douyu-file-utils-rename-fail-')
  const targetPath = path.join(tmpDir, 'config.json')
  const renameError = Object.assign(new Error('simulated rename failure'), { code: 'EXDEV' })

  const failingFs = {
    ...fs,
    promises: {
      ...fs.promises,
      rename: async () => {
        throw renameError
      },
    },
  }

  const { writeAtomicFile } = loadTypeScriptModule('src/docker/file-utils.ts', {
    'node:fs': failingFs,
  })

  try {
    await assert.rejects(
      async () => await writeAtomicFile(targetPath, '{"broken":true}'),
      err => err === renameError,
    )
    assert.deepEqual(fs.readdirSync(tmpDir), [], 'temp file must be unlinked after rename failure')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('ensureFileMode and writeAtomicFile tolerate chmod failures on unsupported mounts', async () => {
  const tmpDir = makeTempDir('douyu-file-utils-chmod-fail-')
  const targetPath = path.join(tmpDir, 'auth.json')
  let chmodCalls = 0

  const noChmodFs = {
    ...fs,
    promises: {
      ...fs.promises,
      chmod: async () => {
        chmodCalls += 1
        throw Object.assign(new Error('operation not supported'), { code: 'EOPNOTSUPP' })
      },
    },
  }

  const { ensureFileMode, writeAtomicFile } = loadTypeScriptModule('src/docker/file-utils.ts', {
    'node:fs': noChmodFs,
  })

  try {
    await writeAtomicFile(targetPath, '{"secret":"hashed"}')
    assert.equal(chmodCalls, 2)
    assert.equal(fs.readFileSync(targetPath, 'utf8'), '{"secret":"hashed"}')
    assert.deepEqual(fs.readdirSync(tmpDir), ['auth.json'])

    await ensureFileMode(targetPath, 0o600)
    assert.equal(chmodCalls, 3)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
