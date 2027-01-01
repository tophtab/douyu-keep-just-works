const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const zlib = require('node:zlib')
const express = require('express')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const {
  createCompressionMiddleware,
  isCompressibleContentType,
  negotiateEncoding,
  toWeakEtag,
} = loadTypeScriptModule('src/docker/server-compression.ts')
const { normalizeDockerConfig } = loadTypeScriptModule('src/core/config-normalization.ts')

function rawRequest(baseUrl, pathname, options = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, baseUrl)
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: `${url.pathname}${url.search}`,
      method: options.method ?? 'GET',
      headers: options.headers ?? {},
    }, (res) => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks),
        })
      })
    })
    req.on('error', reject)
    if (options.body) {
      req.write(options.body)
    }
    req.end()
  })
}

async function withServer(app, run) {
  const server = app.listen(0)
  await new Promise(resolve => server.once('listening', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')

  try {
    await run(`http://127.0.0.1:${address.port}`)
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error)
          return
        }
        resolve()
      })
    })
  }
}

function createTempWebUiFixture() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dykw-webui-cache-'))
  const assetsDir = path.join(rootDir, 'assets')
  fs.mkdirSync(assetsDir, { recursive: true })

  const jsContent = `export const payload = ${JSON.stringify('douyu-keep-webui-bundle-'.repeat(120))};\n`
  const cssContent = `.panel { display: block; }\n${'/* webui-style-padding-token */\n'.repeat(80)}`
  const pngBytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    Buffer.alloc(4096, 0xAB),
  ])
  const htmlContent = `<!doctype html><html lang="zh-CN"><body>${'<!-- webui-shell-markup -->'.repeat(80)}</body></html>`

  fs.writeFileSync(path.join(assetsDir, 'index-a1b2c3d4.js'), jsContent, 'utf8')
  fs.writeFileSync(path.join(assetsDir, 'index-e5f60718.css'), cssContent, 'utf8')
  fs.writeFileSync(path.join(rootDir, 'icon.png'), pngBytes)
  fs.writeFileSync(path.join(rootDir, 'index.html'), htmlContent, 'utf8')

  return {
    rootDir,
    jsContent,
    cssContent,
    pngBytes,
    htmlContent,
    cleanup: () => fs.rmSync(rootDir, { recursive: true, force: true }),
  }
}

function createTestServerContext(logEntries = []) {
  const config = normalizeDockerConfig({})
  const idleJob = { running: false, lastRun: null, nextRun: null }
  return {
    passwordStore: {
      verify: async candidate => candidate === 'secret',
      hint: () => '',
      info: () => ({ source: 'file' }),
      setHint: async () => ({ ok: true, hint: '' }),
      change: async () => ({ ok: true }),
    },
    getConfig: () => config,
    saveCookie: () => {},
    saveTaskConfig: async () => ({ config, fans: [] }),
    syncWithFans: async () => ({ config, fans: [] }),
    getStatus: () => ({
      collectGift: idleJob,
      keepalive: idleJob,
      doubleCard: idleJob,
      expiringGift: idleJob,
      yubaCheckIn: idleJob,
    }),
    getLogs: () => logEntries,
    getLogsForDay: async () => logEntries,
    listLogDays: async () => ['2026-01-15'],
    clearLogs: () => {},
    inspectCookieSource: async () => ({}),
    triggerTask: async () => {},
    fetchFans: async () => [],
    fetchFansStatusBase: async () => ({ fans: [], gift: {} }),
    fetchFansStatusDetails: async () => ({ fans: [], gift: {} }),
    fetchFansStatus: async () => ({ fans: [], gift: {} }),
    fetchYubaStatus: async () => ({ groups: [] }),
  }
}

test('negotiateEncoding follows RFC 9110 q-values, br preference, and identity/q=0 rejections', () => {
  assert.equal(negotiateEncoding(undefined), null)
  assert.equal(negotiateEncoding(''), null)
  assert.equal(negotiateEncoding('identity'), null)
  assert.equal(negotiateEncoding('gzip, deflate, br'), 'br')
  assert.equal(negotiateEncoding('gzip, br'), 'br')
  assert.equal(negotiateEncoding('gzip'), 'gzip')
  assert.equal(negotiateEncoding('x-gzip'), 'gzip')
  assert.equal(negotiateEncoding('gzip;q=1.0, br;q=0.5'), 'gzip')
  assert.equal(negotiateEncoding('br;q=0.8, gzip;q=0.8'), 'br')
  assert.equal(negotiateEncoding('br;q=0, gzip'), 'gzip')
  assert.equal(negotiateEncoding('br;q=0, gzip;q=0'), null)
  assert.equal(negotiateEncoding('br;q=0, *'), 'gzip')
  assert.equal(negotiateEncoding('*'), 'br')
  assert.equal(negotiateEncoding('*;q=0'), null)
  assert.equal(negotiateEncoding('br;q=invalid, gzip;q=0.5'), 'gzip')
})

test('isCompressibleContentType and toWeakEtag classify media types and weaken strong ETags', () => {
  assert.equal(isCompressibleContentType('text/html; charset=utf-8'), true)
  assert.equal(isCompressibleContentType('text/css'), true)
  assert.equal(isCompressibleContentType('text/javascript; charset=utf-8'), true)
  assert.equal(isCompressibleContentType('application/javascript'), true)
  assert.equal(isCompressibleContentType('application/json; charset=utf-8'), true)
  assert.equal(isCompressibleContentType('image/svg+xml'), true)
  assert.equal(isCompressibleContentType('application/problem+json'), true)

  assert.equal(isCompressibleContentType('image/png'), false)
  assert.equal(isCompressibleContentType('image/jpeg'), false)
  assert.equal(isCompressibleContentType('image/webp'), false)
  assert.equal(isCompressibleContentType('application/octet-stream'), false)
  assert.equal(isCompressibleContentType('text/event-stream'), false)
  assert.equal(isCompressibleContentType(undefined), false)

  assert.equal(toWeakEtag('"abc123"'), 'W/"abc123"')
  assert.equal(toWeakEtag('W/"abc123"'), 'W/"abc123"')
})

test('createServer compresses WebUI HTML, /assets bundles, and large /api/logs while enforcing immutable /assets caching', async () => {
  const fixture = createTempWebUiFixture()
  const largeLogs = Array.from({ length: 300 }, (_, index) => ({
    timestamp: `2026-01-15T10:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}`,
    category: '保活任务',
    message: `房间 ${10000 + index} 荧光棒保活完成，当前亲密度稳定增长`,
  }))

  try {
    const mockedWebUi = {
      WEBUI_ASSET_ROOT: fixture.rootDir,
      getHtml: () => fixture.htmlContent,
      DOCKER_WEBUI_PAGE_ROUTES: loadTypeScriptModule('src/docker/webui-routes.ts').DOCKER_WEBUI_PAGE_ROUTES,
    }
    const { createServer } = loadTypeScriptModule('src/docker/server.ts', {
      './webui': mockedWebUi,
    })

    const app = createServer(createTestServerContext(largeLogs))

    await withServer(app, async (baseUrl) => {
      // 1. WebUI HTML with br+gzip -> br compressed, Vary: Accept-Encoding, Cache-Control: no-store
      const htmlBr = await rawRequest(baseUrl, '/', {
        headers: { 'Accept-Encoding': 'br, gzip' },
      })
      assert.equal(htmlBr.statusCode, 200)
      assert.equal(htmlBr.headers['content-encoding'], 'br')
      assert.equal(htmlBr.headers['content-length'], undefined)
      assert.match(String(htmlBr.headers.vary ?? ''), /Accept-Encoding/i)
      assert.equal(htmlBr.headers['cache-control'], 'no-store')
      assert.equal(zlib.brotliDecompressSync(htmlBr.body).toString('utf8'), fixture.htmlContent)

      // /Logs HTML also keeps Cache-Control: no-store
      const logsPage = await rawRequest(baseUrl, '/Logs', {
        headers: { 'Accept-Encoding': 'gzip' },
      })
      assert.equal(logsPage.statusCode, 200)
      assert.equal(logsPage.headers['cache-control'], 'no-store')
      assert.equal(logsPage.headers['content-encoding'], 'gzip')
      assert.equal(zlib.gunzipSync(logsPage.body).toString('utf8'), fixture.htmlContent)

      // 2. /assets/*.js with br+gzip -> br compressed + immutable 1y Cache-Control
      const jsBr = await rawRequest(baseUrl, '/assets/index-a1b2c3d4.js', {
        headers: { 'Accept-Encoding': 'br, gzip' },
      })
      assert.equal(jsBr.statusCode, 200)
      assert.equal(jsBr.headers['content-encoding'], 'br')
      assert.equal(jsBr.headers['content-length'], undefined)
      assert.match(String(jsBr.headers.vary ?? ''), /Accept-Encoding/i)
      assert.match(String(jsBr.headers['cache-control'] ?? ''), /public/i)
      assert.match(String(jsBr.headers['cache-control'] ?? ''), /max-age=31536000/i)
      assert.match(String(jsBr.headers['cache-control'] ?? ''), /immutable/i)
      assert.equal(zlib.brotliDecompressSync(jsBr.body).toString('utf8'), fixture.jsContent)

      // /assets/*.css with gzip only -> gzip compressed + immutable 1y Cache-Control
      const cssGzip = await rawRequest(baseUrl, '/assets/index-e5f60718.css', {
        headers: { 'Accept-Encoding': 'gzip' },
      })
      assert.equal(cssGzip.statusCode, 200)
      assert.equal(cssGzip.headers['content-encoding'], 'gzip')
      assert.match(String(cssGzip.headers.vary ?? ''), /Accept-Encoding/i)
      assert.match(String(cssGzip.headers['cache-control'] ?? ''), /max-age=31536000/i)
      assert.match(String(cssGzip.headers['cache-control'] ?? ''), /immutable/i)
      assert.equal(zlib.gunzipSync(cssGzip.body).toString('utf8'), fixture.cssContent)

      // 3. identity and omitted Accept-Encoding -> uncompressed + Vary: Accept-Encoding preserved
      for (const headers of [{ 'Accept-Encoding': 'identity' }, {}]) {
        const plainJs = await rawRequest(baseUrl, '/assets/index-a1b2c3d4.js', { headers })
        assert.equal(plainJs.statusCode, 200)
        assert.equal(plainJs.headers['content-encoding'], undefined)
        assert.match(String(plainJs.headers.vary ?? ''), /Accept-Encoding/i)
        assert.equal(plainJs.body.toString('utf8'), fixture.jsContent)
      }

      // 4. /icon.png -> uncompressed image/png + default max-age=0 without immutable
      const icon = await rawRequest(baseUrl, '/icon.png', {
        headers: { 'Accept-Encoding': 'br, gzip' },
      })
      assert.equal(icon.statusCode, 200)
      assert.equal(icon.headers['content-encoding'], undefined)
      assert.match(String(icon.headers['cache-control'] ?? ''), /max-age=0/i)
      assert.doesNotMatch(String(icon.headers['cache-control'] ?? ''), /immutable/i)
      assert.deepEqual(icon.body, fixture.pngBytes)

      // 5. Missing /assets/missing.js falls through cleanly (not intercepted as 200)
      const missingAsset = await rawRequest(baseUrl, '/assets/missing.js', {
        headers: { 'Accept-Encoding': 'br, gzip' },
      })
      assert.notEqual(missingAsset.statusCode, 200)

      // 6. HEAD and 304 on static assets are not compressed or corrupted
      const headJs = await rawRequest(baseUrl, '/assets/index-a1b2c3d4.js', {
        method: 'HEAD',
        headers: { 'Accept-Encoding': 'br, gzip' },
      })
      assert.equal(headJs.statusCode, 200)
      assert.equal(headJs.headers['content-encoding'], undefined)
      assert.equal(headJs.body.length, 0)

      const etag = jsBr.headers.etag
      assert.ok(etag, 'static asset should expose an ETag')
      const notModified = await rawRequest(baseUrl, '/assets/index-a1b2c3d4.js', {
        headers: {
          'Accept-Encoding': 'br, gzip',
          'If-None-Match': etag,
        },
      })
      assert.equal(notModified.statusCode, 304)
      assert.equal(notModified.headers['content-encoding'], undefined)
      assert.equal(notModified.body.length, 0)

      // 7. Short JSON API response (< 1024 B) is not compressed
      const shortStatus = await rawRequest(baseUrl, '/api/auth/status', {
        headers: { 'Accept-Encoding': 'br, gzip' },
      })
      assert.equal(shortStatus.statusCode, 200)
      assert.equal(shortStatus.headers['content-encoding'], undefined)
      assert.deepEqual(JSON.parse(shortStatus.body.toString('utf8')), { authenticated: false })

      // 8. Large /api/logs?date=2026-01-15 JSON compresses cleanly with br and gzip
      const login = await rawRequest(baseUrl, '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'secret' }),
      })
      assert.equal(login.statusCode, 200)
      const cookie = String(login.headers['set-cookie']?.[0] ?? '').split(';')[0]
      assert.ok(cookie)

      const rawLogsJson = JSON.stringify(largeLogs)
      assert.ok(Buffer.byteLength(rawLogsJson) > 20_000)

      const logsBr = await rawRequest(baseUrl, '/api/logs?date=2026-01-15', {
        headers: {
          Cookie: cookie,
          'Accept-Encoding': 'br, gzip',
        },
      })
      assert.equal(logsBr.statusCode, 200)
      assert.equal(logsBr.headers['content-encoding'], 'br')
      assert.match(String(logsBr.headers.vary ?? ''), /Accept-Encoding/i)
      assert.ok(logsBr.body.length < Buffer.byteLength(rawLogsJson) * 0.25)
      assert.deepEqual(JSON.parse(zlib.brotliDecompressSync(logsBr.body).toString('utf8')), largeLogs)

      const logsGzip = await rawRequest(baseUrl, '/api/logs?date=2026-01-15', {
        headers: {
          Cookie: cookie,
          'Accept-Encoding': 'gzip',
        },
      })
      assert.equal(logsGzip.statusCode, 200)
      assert.equal(logsGzip.headers['content-encoding'], 'gzip')
      assert.deepEqual(JSON.parse(zlib.gunzipSync(logsGzip.body).toString('utf8')), largeLogs)
    })
  } finally {
    fixture.cleanup()
  }
})

test('createCompressionMiddleware enforces threshold, strong ETag weakening, streaming, and protocol skip boundaries', async () => {
  const app = express()
  app.use(createCompressionMiddleware())

  app.get('/exact-1023', (_req, res) => {
    res.type('text/plain').send('a'.repeat(1023))
  })

  app.get('/exact-1024', (_req, res) => {
    res.setHeader('ETag', '"strong-etag-1024"')
    res.type('text/plain').send('a'.repeat(1024))
  })

  app.get('/no-transform', (_req, res) => {
    res.setHeader('Cache-Control', 'public, no-transform, max-age=60')
    res.type('application/json').send(JSON.stringify({ data: 'x'.repeat(2048) }))
  })

  app.get('/pre-encoded', (_req, res) => {
    const preCompressed = zlib.gzipSync(Buffer.from('pre-compressed-body-'.repeat(100)))
    res.setHeader('Content-Encoding', 'gzip')
    res.type('text/plain').send(preCompressed)
  })

  app.get('/no-content', (_req, res) => {
    res.status(204).end()
  })

  app.get('/range-bytes', (req, res) => {
    const full = Buffer.from('0123456789'.repeat(200))
    if (req.headers.range) {
      res.status(206)
      res.setHeader('Content-Range', `bytes 0-1023/${full.length}`)
      res.type('text/plain').send(full.subarray(0, 1024))
      return
    }
    res.type('text/plain').send(full)
  })

  app.get('/chunked-large', (_req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.write('chunk-one-'.repeat(60))
    res.write('chunk-two-'.repeat(60))
    res.end('chunk-end')
  })

  app.get('/chunked-small', (_req, res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.write('tiny-1-')
    res.end('tiny-2')
  })

  await withServer(app, async (baseUrl) => {
    // 1023 B stays uncompressed
    const below = await rawRequest(baseUrl, '/exact-1023', {
      headers: { 'Accept-Encoding': 'br, gzip' },
    })
    assert.equal(below.statusCode, 200)
    assert.equal(below.headers['content-encoding'], undefined)
    assert.equal(below.body.toString('utf8'), 'a'.repeat(1023))

    // 1024 B compresses and weakens strong ETag
    const atThreshold = await rawRequest(baseUrl, '/exact-1024', {
      headers: { 'Accept-Encoding': 'br, gzip' },
    })
    assert.equal(atThreshold.statusCode, 200)
    assert.equal(atThreshold.headers['content-encoding'], 'br')
    assert.equal(atThreshold.headers.etag, 'W/"strong-etag-1024"')
    assert.equal(atThreshold.headers['content-length'], undefined)
    assert.equal(zlib.brotliDecompressSync(atThreshold.body).toString('utf8'), 'a'.repeat(1024))

    // Cache-Control: no-transform skips compression
    const noTransform = await rawRequest(baseUrl, '/no-transform', {
      headers: { 'Accept-Encoding': 'br, gzip' },
    })
    assert.equal(noTransform.statusCode, 200)
    assert.equal(noTransform.headers['content-encoding'], undefined)
    assert.deepEqual(JSON.parse(noTransform.body.toString('utf8')), { data: 'x'.repeat(2048) })

    // Pre-encoded response is not double-compressed
    const preEncoded = await rawRequest(baseUrl, '/pre-encoded', {
      headers: { 'Accept-Encoding': 'br, gzip' },
    })
    assert.equal(preEncoded.statusCode, 200)
    assert.equal(preEncoded.headers['content-encoding'], 'gzip')
    assert.equal(zlib.gunzipSync(preEncoded.body).toString('utf8'), 'pre-compressed-body-'.repeat(100))

    // 204 No Content skips compression
    const noContent = await rawRequest(baseUrl, '/no-content', {
      headers: { 'Accept-Encoding': 'br, gzip' },
    })
    assert.equal(noContent.statusCode, 204)
    assert.equal(noContent.headers['content-encoding'], undefined)
    assert.equal(noContent.body.length, 0)

    // Range request skips compression
    const rangeRes = await rawRequest(baseUrl, '/range-bytes', {
      headers: {
        'Accept-Encoding': 'br, gzip',
        Range: 'bytes=0-1023',
      },
    })
    assert.equal(rangeRes.statusCode, 206)
    assert.equal(rangeRes.headers['content-encoding'], undefined)
    assert.equal(rangeRes.body.length, 1024)

    // Chunked streaming without Content-Length: large compresses, small passes through
    const chunkedLarge = await rawRequest(baseUrl, '/chunked-large', {
      headers: { 'Accept-Encoding': 'br, gzip' },
    })
    assert.equal(chunkedLarge.statusCode, 200)
    assert.equal(chunkedLarge.headers['content-encoding'], 'br')
    assert.equal(
      zlib.brotliDecompressSync(chunkedLarge.body).toString('utf8'),
      `${'chunk-one-'.repeat(60)}${'chunk-two-'.repeat(60)}chunk-end`,
    )

    const chunkedSmall = await rawRequest(baseUrl, '/chunked-small', {
      headers: { 'Accept-Encoding': 'br, gzip' },
    })
    assert.equal(chunkedSmall.statusCode, 200)
    assert.equal(chunkedSmall.headers['content-encoding'], undefined)
    assert.equal(chunkedSmall.body.toString('utf8'), 'tiny-1-tiny-2')
  })
})
