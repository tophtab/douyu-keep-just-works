import { Buffer } from 'node:buffer'
import type { OutgoingHttpHeader, OutgoingHttpHeaders } from 'node:http'
import zlib from 'node:zlib'
import type express from 'express'

export type SupportedEncoding = 'br' | 'gzip'

export interface CompressionOptions {
  threshold?: number
  brotliQuality?: number
  gzipLevel?: number
}

const DEFAULT_THRESHOLD_BYTES = 1024
const DEFAULT_BROTLI_QUALITY = 4
const DEFAULT_GZIP_LEVEL = 6

const QVALUE_PATTERN = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/
const NO_TRANSFORM_PATTERN = /(?:^|,)\s*no-transform(?:\s*=|\s*,|\s*$)/i

const COMPRESSIBLE_EXACT_TYPES = new Set([
  'application/json',
  'application/javascript',
  'application/ecmascript',
  'application/xml',
  'application/xhtml+xml',
  'application/wasm',
])

const NON_COMPRESSIBLE_TEXT_TYPES = new Set([
  'text/event-stream',
])

function normalizeHeaderString(value: string | string[] | number | undefined): string {
  if (typeof value === 'string') {
    return value
  }
  if (typeof value === 'number') {
    return String(value)
  }
  if (Array.isArray(value)) {
    return value.join(', ')
  }
  return ''
}

/**
 * 按 RFC 9110 解析 Accept-Encoding 请求头，优先协商 br，其次 gzip。
 * 缺失或明确拒绝压缩（identity / q=0）时返回 null。
 */
export function negotiateEncoding(acceptEncodingHeader: string | string[] | undefined): SupportedEncoding | null {
  const raw = normalizeHeaderString(acceptEncodingHeader).trim()
  if (!raw) {
    return null
  }

  const explicitQuality = new Map<SupportedEncoding, number>()
  let wildcardQuality: number | null = null

  for (const part of raw.split(',')) {
    const trimmed = part.trim()
    if (!trimmed) {
      continue
    }

    const segments = trimmed.split(';')
    const rawCoding = segments[0]?.trim().toLowerCase() ?? ''
    if (!rawCoding) {
      continue
    }

    let q = 1
    let invalidQ = false
    for (let i = 1; i < segments.length; i += 1) {
      const param = segments[i]?.trim() ?? ''
      const eqIndex = param.indexOf('=')
      if (eqIndex <= 0) {
        continue
      }
      const key = param.slice(0, eqIndex).trim().toLowerCase()
      const value = param.slice(eqIndex + 1).trim()
      if (key === 'q') {
        if (!QVALUE_PATTERN.test(value)) {
          invalidQ = true
          break
        }
        q = Number.parseFloat(value)
      }
    }

    if (invalidQ) {
      continue
    }

    if (rawCoding === '*') {
      wildcardQuality = wildcardQuality === null ? q : Math.max(wildcardQuality, q)
      continue
    }

    const normalizedCoding: SupportedEncoding | null = rawCoding === 'br'
      ? 'br'
      : (rawCoding === 'gzip' || rawCoding === 'x-gzip')
          ? 'gzip'
          : null

    if (normalizedCoding) {
      const prev = explicitQuality.get(normalizedCoding)
      explicitQuality.set(normalizedCoding, prev === undefined ? q : Math.max(prev, q))
    }
  }

  const brQuality = explicitQuality.has('br')
    ? (explicitQuality.get('br') ?? 0)
    : (wildcardQuality ?? 0)
  const gzipQuality = explicitQuality.has('gzip')
    ? (explicitQuality.get('gzip') ?? 0)
    : (wildcardQuality ?? 0)

  if (brQuality <= 0 && gzipQuality <= 0) {
    return null
  }

  return brQuality >= gzipQuality ? 'br' : 'gzip'
}

export function isCompressibleContentType(contentTypeHeader: string | string[] | number | undefined): boolean {
  const raw = normalizeHeaderString(contentTypeHeader)
  if (!raw) {
    return false
  }

  const mediaType = raw.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (!mediaType) {
    return false
  }

  if (NON_COMPRESSIBLE_TEXT_TYPES.has(mediaType)) {
    return false
  }
  if (mediaType.startsWith('text/')) {
    return true
  }
  if (COMPRESSIBLE_EXACT_TYPES.has(mediaType)) {
    return true
  }
  return mediaType.endsWith('+json') || mediaType.endsWith('+xml')
}

export function toWeakEtag(etag: string): string {
  const trimmed = etag.trim()
  if (!trimmed || /^W\//i.test(trimmed)) {
    return trimmed
  }
  return `W/${trimmed}`
}

function appendVaryAcceptEncoding(res: express.Response): void {
  const existing = normalizeHeaderString(res.getHeader('Vary'))
  if (!existing) {
    res.setHeader('Vary', 'Accept-Encoding')
    return
  }

  const tokens = existing
    .split(',')
    .map(token => token.trim().toLowerCase())
    .filter(Boolean)

  if (tokens.includes('*') || tokens.includes('accept-encoding')) {
    return
  }

  res.setHeader('Vary', `${existing}, Accept-Encoding`)
}

function parseContentLength(headerValue: string | string[] | number | undefined): number | null {
  if (typeof headerValue === 'number') {
    return Number.isFinite(headerValue) && headerValue >= 0 ? headerValue : null
  }
  const raw = normalizeHeaderString(headerValue).trim()
  if (!raw || !/^\d+$/.test(raw)) {
    return null
  }
  const parsed = Number.parseInt(raw, 10)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function isNoBodyStatus(statusCode: number): boolean {
  return statusCode < 200 || statusCode === 204 || statusCode === 205 || statusCode === 304
}

function applyWriteHeadHeaders(
  res: express.Response,
  headers: OutgoingHttpHeaders | OutgoingHttpHeader[] | undefined,
): void {
  if (!headers) {
    return
  }

  if (Array.isArray(headers)) {
    for (let i = 0; i + 1 < headers.length; i += 2) {
      const name = String(headers[i])
      const value = headers[i + 1]
      if (value !== undefined) {
        res.setHeader(name, value)
      }
    }
    return
  }

  for (const [name, value] of Object.entries(headers)) {
    if (value !== undefined) {
      res.setHeader(name, value)
    }
  }
}

function toBuffer(chunk: unknown, encoding?: BufferEncoding): Buffer {
  if (Buffer.isBuffer(chunk)) {
    return chunk
  }
  if (chunk instanceof Uint8Array) {
    return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
  }
  return Buffer.from(String(chunk), encoding)
}

function createZlibStream(
  encoding: SupportedEncoding,
  brotliQuality: number,
  gzipLevel: number,
  knownLength: number | null,
): zlib.BrotliCompress | zlib.Gzip {
  if (encoding === 'br') {
    const params: Record<number, number> = {
      [zlib.constants.BROTLI_PARAM_QUALITY]: brotliQuality,
    }
    if (knownLength !== null && knownLength > 0) {
      params[zlib.constants.BROTLI_PARAM_SIZE_HINT] = knownLength
    }
    return zlib.createBrotliCompress({ params })
  }

  return zlib.createGzip({ level: gzipLevel })
}

type WriteCallback = (error?: Error | null) => void
type EndCallback = () => void
type CompressionState = 'pending' | 'buffering' | 'compressing' | 'passthrough'

type RawWriteHead = (
  statusCode: number,
  statusMessageOrHeaders?: string | OutgoingHttpHeaders | OutgoingHttpHeader[],
  headers?: OutgoingHttpHeaders | OutgoingHttpHeader[],
) => express.Response

type RawWrite = (
  chunk: unknown,
  encodingOrCb?: BufferEncoding | WriteCallback,
  cb?: WriteCallback,
) => boolean

type RawEnd = (
  chunkOrCb?: unknown,
  encodingOrCb?: BufferEncoding | EndCallback,
  cb?: EndCallback,
) => express.Response

function normalizeWriteArgs(
  chunk: unknown,
  encodingOrCb?: BufferEncoding | WriteCallback,
  cb?: WriteCallback,
): { chunk: unknown; encoding?: BufferEncoding; callback?: WriteCallback } {
  if (typeof encodingOrCb === 'function') {
    return { chunk, callback: encodingOrCb }
  }
  return { chunk, encoding: encodingOrCb, callback: cb }
}

function normalizeEndArgs(
  chunkOrCb?: unknown,
  encodingOrCb?: BufferEncoding | EndCallback,
  cb?: EndCallback,
): { hasChunk: boolean; chunk?: unknown; encoding?: BufferEncoding; callback?: EndCallback } {
  if (typeof chunkOrCb === 'function') {
    return { hasChunk: false, callback: chunkOrCb as EndCallback }
  }
  if (chunkOrCb === undefined || chunkOrCb === null) {
    return {
      hasChunk: false,
      callback: typeof encodingOrCb === 'function' ? encodingOrCb : cb,
    }
  }
  if (typeof encodingOrCb === 'function') {
    return { hasChunk: true, chunk: chunkOrCb, callback: encodingOrCb }
  }
  return { hasChunk: true, chunk: chunkOrCb, encoding: encodingOrCb, callback: cb }
}

export function createCompressionMiddleware(options: CompressionOptions = {}): express.RequestHandler {
  const threshold = options.threshold ?? DEFAULT_THRESHOLD_BYTES
  const brotliQuality = options.brotliQuality ?? DEFAULT_BROTLI_QUALITY
  const gzipLevel = options.gzipLevel ?? DEFAULT_GZIP_LEVEL

  return (req, res, next) => {
    if (req.method === 'HEAD' || req.headers.range !== undefined) {
      next()
      return
    }

    const negotiated = negotiateEncoding(req.headers['accept-encoding'])

    const origWriteHead = res.writeHead.bind(res) as unknown as RawWriteHead
    const origWrite = res.write.bind(res) as unknown as RawWrite
    const origEnd = res.end.bind(res) as unknown as RawEnd
    const origFlushHeaders = res.flushHeaders.bind(res)

    let state: CompressionState = 'pending'
    let zlibStream: zlib.BrotliCompress | zlib.Gzip | null = null
    let bufferedChunks: Buffer[] = []
    let bufferedBytes = 0
    let endCallback: EndCallback | undefined

    const onResponseDrain = () => {
      if (zlibStream && !zlibStream.destroyed) {
        zlibStream.resume()
      }
    }

    const cleanupStream = () => {
      res.removeListener('drain', onResponseDrain)
      bufferedChunks = []
      bufferedBytes = 0
      if (zlibStream && !zlibStream.destroyed) {
        zlibStream.destroy()
      }
      zlibStream = null
    }

    res.once('close', () => {
      cleanupStream()
    })

    const isEligibleRepresentation = (): boolean => {
      if (isNoBodyStatus(res.statusCode) || res.statusCode === 206) {
        return false
      }
      if (res.getHeader('Content-Encoding') !== undefined) {
        return false
      }
      if (res.getHeader('Content-Range') !== undefined) {
        return false
      }
      const cacheControl = normalizeHeaderString(res.getHeader('Cache-Control'))
      if (cacheControl && NO_TRANSFORM_PATTERN.test(cacheControl)) {
        return false
      }
      return isCompressibleContentType(res.getHeader('Content-Type'))
    }

    const switchToPassthrough = (flushBuffered: boolean): CompressionState => {
      state = 'passthrough'
      if (flushBuffered && bufferedChunks.length > 0) {
        for (const buffered of bufferedChunks) {
          origWrite(buffered)
        }
      }
      bufferedChunks = []
      bufferedBytes = 0
      return state
    }

    const startCompression = (encoding: SupportedEncoding, knownLength: number | null): boolean => {
      state = 'compressing'

      appendVaryAcceptEncoding(res)
      res.setHeader('Content-Encoding', encoding)
      res.removeHeader('Content-Length')

      const rawEtag = res.getHeader('ETag')
      if (typeof rawEtag === 'string') {
        res.setHeader('ETag', toWeakEtag(rawEtag))
      }

      const stream = createZlibStream(encoding, brotliQuality, gzipLevel, knownLength)
      zlibStream = stream

      res.on('drain', onResponseDrain)

      stream.on('data', (compressedChunk: Buffer) => {
        if (!origWrite(compressedChunk)) {
          stream.pause()
        }
      })

      stream.on('drain', () => {
        res.emit('drain')
      })

      stream.on('end', () => {
        res.removeListener('drain', onResponseDrain)
        zlibStream = null
        if (endCallback) {
          const cb = endCallback
          endCallback = undefined
          origEnd(cb)
          return
        }
        origEnd()
      })

      stream.on('error', (error: Error) => {
        cleanupStream()
        if (!res.destroyed) {
          res.destroy(error)
        }
      })

      let canContinue = true
      if (bufferedChunks.length > 0) {
        for (const buffered of bufferedChunks) {
          canContinue = stream.write(buffered) && canContinue
        }
        bufferedChunks = []
        bufferedBytes = 0
      }

      return canContinue
    }

    const decideOnFirstOutput = (firstChunkLength: number | null, isFinalChunk: boolean): CompressionState => {
      if (!isEligibleRepresentation()) {
        return switchToPassthrough(false)
      }

      appendVaryAcceptEncoding(res)

      if (!negotiated) {
        return switchToPassthrough(false)
      }

      const contentLength = parseContentLength(res.getHeader('Content-Length'))
      if (contentLength !== null) {
        if (contentLength < threshold) {
          return switchToPassthrough(false)
        }
        startCompression(negotiated, contentLength)
        return state
      }

      if (isFinalChunk) {
        const finalSize = firstChunkLength ?? 0
        if (finalSize < threshold) {
          return switchToPassthrough(false)
        }
        startCompression(negotiated, finalSize)
        return state
      }

      if (firstChunkLength !== null && firstChunkLength >= threshold) {
        startCompression(negotiated, null)
        return state
      }

      state = 'buffering'
      return state
    }

    res.writeHead = function wrappedWriteHead(
      this: express.Response,
      statusCode: number,
      statusMessageOrHeaders?: string | OutgoingHttpHeaders | OutgoingHttpHeader[],
      maybeHeaders?: OutgoingHttpHeaders | OutgoingHttpHeader[],
    ): express.Response {
      if (state === 'passthrough' || state === 'compressing' || res.headersSent) {
        if (typeof statusMessageOrHeaders === 'string') {
          return origWriteHead(statusCode, statusMessageOrHeaders, maybeHeaders)
        }
        return origWriteHead(statusCode, statusMessageOrHeaders)
      }

      this.statusCode = statusCode
      if (typeof statusMessageOrHeaders === 'string') {
        this.statusMessage = statusMessageOrHeaders
        applyWriteHeadHeaders(this, maybeHeaders)
      } else {
        applyWriteHeadHeaders(this, statusMessageOrHeaders)
      }

      return this
    } as typeof res.writeHead

    res.flushHeaders = function wrappedFlushHeaders(this: express.Response): void {
      if (state === 'pending' || state === 'buffering') {
        if (isEligibleRepresentation()) {
          appendVaryAcceptEncoding(this)
        }
        switchToPassthrough(true)
      }
      origFlushHeaders()
    }

    res.write = function wrappedWrite(
      this: express.Response,
      chunk: unknown,
      encodingOrCb?: BufferEncoding | WriteCallback,
      cb?: WriteCallback,
    ): boolean {
      const normalized = normalizeWriteArgs(chunk, encodingOrCb, cb)

      if (state === 'passthrough') {
        if (normalized.encoding !== undefined) {
          return origWrite(normalized.chunk, normalized.encoding, normalized.callback)
        }
        return origWrite(normalized.chunk, normalized.callback)
      }

      if (state === 'compressing') {
        if (!zlibStream || zlibStream.destroyed) {
          return false
        }
        const buf = toBuffer(normalized.chunk, normalized.encoding)
        return zlibStream.write(buf, normalized.callback)
      }

      const buf = toBuffer(normalized.chunk, normalized.encoding)

      if (state === 'pending') {
        const nextState = decideOnFirstOutput(buf.length, false)
        if (nextState === 'passthrough') {
          return origWrite(buf, normalized.callback)
        }
        if (nextState === 'compressing') {
          if (!zlibStream || zlibStream.destroyed) {
            return false
          }
          return zlibStream.write(buf, normalized.callback)
        }
      }

      // state === 'buffering'
      bufferedChunks.push(buf)
      bufferedBytes += buf.length
      if (bufferedBytes >= threshold && negotiated) {
        const canContinue = startCompression(negotiated, null)
        if (normalized.callback) {
          normalized.callback()
        }
        return canContinue
      }

      if (normalized.callback) {
        normalized.callback()
      }
      return true
    } as typeof res.write

    res.end = function wrappedEnd(
      this: express.Response,
      chunkOrCb?: unknown,
      encodingOrCb?: BufferEncoding | EndCallback,
      cb?: EndCallback,
    ): express.Response {
      const normalized = normalizeEndArgs(chunkOrCb, encodingOrCb, cb)

      if (state === 'passthrough') {
        if (!normalized.hasChunk) {
          return origEnd(normalized.callback)
        }
        if (normalized.encoding !== undefined) {
          return origEnd(normalized.chunk, normalized.encoding, normalized.callback)
        }
        return origEnd(normalized.chunk, normalized.callback)
      }

      const finalBuf = normalized.hasChunk
        ? toBuffer(normalized.chunk, normalized.encoding)
        : null

      if (state === 'pending') {
        const nextState = decideOnFirstOutput(finalBuf ? finalBuf.length : 0, true)
        if (nextState === 'passthrough') {
          if (finalBuf) {
            return origEnd(finalBuf, normalized.callback)
          }
          return origEnd(normalized.callback)
        }
      } else if (state === 'buffering') {
        if (finalBuf) {
          bufferedChunks.push(finalBuf)
          bufferedBytes += finalBuf.length
        }
        if (bufferedBytes >= threshold && negotiated) {
          endCallback = normalized.callback
          startCompression(negotiated, bufferedBytes)
          if (zlibStream && !zlibStream.destroyed) {
            zlibStream.end()
          }
          return this
        }
        switchToPassthrough(true)
        return origEnd(normalized.callback)
      }

      // state === 'compressing'
      endCallback = normalized.callback
      if (!zlibStream || zlibStream.destroyed) {
        return this
      }
      if (finalBuf) {
        zlibStream.end(finalBuf)
      } else {
        zlibStream.end()
      }
      return this
    } as typeof res.end

    next()
  }
}
