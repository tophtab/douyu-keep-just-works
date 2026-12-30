import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'

export interface LogEntry {
  timestamp: string
  category: string
  message: string
}

export interface LogDeltaResponse {
  cursor: string
  reset: boolean
  logs: LogEntry[]
}

/** 内存里保留的条数（WebUI 实时视图） */
export const MAX_LOGS = 500
/** 磁盘日志保留天数 */
export const MAX_LOG_DAYS = 30
/** 单日文件读取上限，防止异常大的文件把前端撑爆 */
const MAX_READ_ENTRIES = 5000
const READ_CHUNK_SIZE = 64 * 1024
const LOG_TIMEZONE = 'Asia/Shanghai'

type WriteOp
  = | { type: 'append', day: string, line: string }
    | { type: 'clear', day: string, resolve: () => void }

const logs: LogEntry[] = []
const storeId = randomUUID()
let clearGeneration = 0
let firstSeq = 1
let nextSeq = 1
let logDir: string | null = null
/** 已经 chmod 过的日期，避免每写一行都 chmod 一次 */
const chmoddedDays = new Set<string>()
const writeQueue: WriteOp[] = []
let writeFlushPromise: Promise<void> | null = null

/**
 * 这个 NAS 的 btrfs 卷挂载带 trimacl，新建文件/目录的默认权限是 0000，
 * 必须显式 chmod，否则非 root 读不到、备份工具也会跳过。
 */
function ensureFileModeSync(file: string, mode: number): void {
  try {
    fs.chmodSync(file, mode)
  } catch {
    // 某些挂载点不支持 chmod，忽略
  }
}

async function ensureFileMode(file: string, mode: number): Promise<void> {
  try {
    await fs.promises.chmod(file, mode)
  } catch {
    // 某些挂载点不支持 chmod，忽略
  }
}

/**
 * 脱敏：日志会落盘，cookie/token 一类值不能留原文。
 * 只替换「键=值」里的值部分，保留键名便于排障。
 */
const SCRUB_RULES: Array<[RegExp, string]> = [
  // 顺序有讲究：先处理「值里带空格」的形态（Bearer xxx），
  // 否则通用键规则会先把 "Bearer" 这个词当成值替换掉，真正的 token 反而留在明文里。
  [/(Bearer\s+)[\w.-]{12,}/gi, '$1***'],
  [/(github_pat_)\w{10,}/g, '$1***'],
  // 斗鱼各类 cookie：LTP0=xxx; acf_auth=xxx ...
  [/((?:LTP0|dy_did|dy_auth|acf_auth|acf_stk|acf_ltkid|acf_uid|acf_biz|acf_ct|acf_yb_auth|acf_yb_uid|acf_yb_t|acf_dmjwt_token|acf_username)\s*=\s*)([^;,\s"']+)/gi, '$1***'],
  // 通用敏感键
  [/((?:token|password|passwd|secret|api[_-]?key|access[_-]?token|authorization)\s*[=:]\s*)([^\s"',;]{4,})/gi, '$1***'],
]

export function scrubSensitive(text: string): string {
  let next = text
  for (const [pattern, replacement] of SCRUB_RULES) {
    next = next.replace(pattern, replacement)
  }
  return next
}

const SHANGHAI_LOG_FORMATTER = new Intl.DateTimeFormat('sv-SE', {
  timeZone: LOG_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})

function formatShanghai(date: Date): string {
  return SHANGHAI_LOG_FORMATTER.format(date).replace(' ', 'T')
}

function createTimestamp(): string {
  return formatShanghai(new Date())
}

/** timestamp 本身是上海时区的 YYYY-MM-DDTHH:mm:ss，前 10 位即日期键 */
function dayKeyOf(timestamp: string): string {
  return timestamp.slice(0, 10)
}

function todayKey(): string {
  return dayKeyOf(createTimestamp())
}

function fileForDay(day: string): string {
  return path.join(logDir as string, `${day}.jsonl`)
}

function isDayKey(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
}

function parseLogLine(line: string): LogEntry | null {
  if (!line.trim()) {
    return null
  }
  try {
    const parsed = JSON.parse(line) as Partial<LogEntry>
    if (typeof parsed.timestamp === 'string' && typeof parsed.message === 'string') {
      return {
        timestamp: parsed.timestamp,
        category: typeof parsed.category === 'string' ? parsed.category : '系统',
        message: parsed.message,
      }
    }
  } catch {
    // 进程被杀时可能留下半行，跳过
  }
  return null
}

function scheduleWriteFlush(): void {
  if (writeFlushPromise) {
    return
  }
  writeFlushPromise = drainWriteQueue().finally(() => {
    writeFlushPromise = null
    if (writeQueue.length > 0) {
      scheduleWriteFlush()
    }
  })
}

async function drainWriteQueue(): Promise<void> {
  while (writeQueue.length > 0) {
    const head = writeQueue.shift()!
    if (head.type === 'clear') {
      try {
        if (logDir) {
          const file = fileForDay(head.day)
          await fs.promises.writeFile(file, '', 'utf-8')
          await ensureFileMode(file, 0o600)
          chmoddedDays.delete(head.day)
        }
      } catch {
        // 忽略
      } finally {
        head.resolve()
      }
      continue
    }

    const lines: string[] = [head.line]
    while (writeQueue.length > 0) {
      const next = writeQueue[0]
      if (next.type !== 'append' || next.day !== head.day) {
        break
      }
      lines.push(next.line)
      writeQueue.shift()
    }

    if (!logDir) {
      continue
    }
    const file = fileForDay(head.day)
    try {
      await fs.promises.appendFile(file, lines.join(''), 'utf-8')
      if (!chmoddedDays.has(head.day)) {
        await ensureFileMode(file, 0o600)
        chmoddedDays.add(head.day)
      }
    } catch {
      // 磁盘只读/写满时不影响主流程，日志仍可在内存与 docker logs 里看到
    }
  }
}

function appendToFile(entry: LogEntry): void {
  if (!logDir) {
    return
  }
  writeQueue.push({
    type: 'append',
    day: dayKeyOf(entry.timestamp),
    line: `${JSON.stringify(entry)}\n`,
  })
  scheduleWriteFlush()
}

function collectLinesFromChunk(
  chunk: Buffer,
  carry: Buffer,
  entries: LogEntry[],
  maxEntries: number,
): Buffer {
  const combined = carry.length > 0 ? Buffer.concat([chunk, carry]) : chunk
  let end = combined.length
  while (end > 0 && entries.length < maxEntries) {
    const nl = combined.lastIndexOf(0x0A, end - 1)
    if (nl === -1) {
      break
    }
    const lineBuf = combined.subarray(nl + 1, end)
    if (lineBuf.length > 0) {
      const entry = parseLogLine(lineBuf.toString('utf-8'))
      if (entry) {
        entries.push(entry)
      }
    }
    end = nl
  }
  return end > 0 ? Buffer.from(combined.subarray(0, end)) : Buffer.alloc(0)
}

async function readDayFile(day: string, maxEntries = MAX_READ_ENTRIES): Promise<LogEntry[]> {
  if (!logDir) {
    return []
  }
  let handle: fs.promises.FileHandle
  try {
    handle = await fs.promises.open(fileForDay(day), 'r')
  } catch {
    return []
  }
  try {
    const stat = await handle.stat()
    let position = stat.size
    if (position <= 0) {
      return []
    }
    const entries: LogEntry[] = []
    let carry: Buffer = Buffer.alloc(0)
    while (position > 0 && entries.length < maxEntries) {
      const readSize = Math.min(READ_CHUNK_SIZE, position)
      position -= readSize
      const buf = Buffer.allocUnsafe(readSize)
      const { bytesRead } = await handle.read(buf, 0, readSize, position)
      if (bytesRead <= 0) {
        break
      }
      const slice = bytesRead === readSize ? buf : buf.subarray(0, bytesRead)
      carry = collectLinesFromChunk(slice, carry, entries, maxEntries)
    }
    if (position === 0 && carry.length > 0 && entries.length < maxEntries) {
      const entry = parseLogLine(carry.toString('utf-8'))
      if (entry) {
        entries.push(entry)
      }
    }
    entries.reverse()
    return entries
  } catch {
    return []
  } finally {
    await handle.close().catch(() => {})
  }
}

function readDayFileSync(day: string, maxEntries = MAX_LOGS): LogEntry[] {
  if (!logDir) {
    return []
  }
  let fd: number
  try {
    fd = fs.openSync(fileForDay(day), 'r')
  } catch {
    return []
  }
  try {
    const stat = fs.fstatSync(fd)
    let position = stat.size
    if (position <= 0) {
      return []
    }
    const entries: LogEntry[] = []
    let carry: Buffer = Buffer.alloc(0)
    while (position > 0 && entries.length < maxEntries) {
      const readSize = Math.min(READ_CHUNK_SIZE, position)
      position -= readSize
      const buf = Buffer.allocUnsafe(readSize)
      const bytesRead = fs.readSync(fd, buf, 0, readSize, position)
      if (bytesRead <= 0) {
        break
      }
      const slice = bytesRead === readSize ? buf : buf.subarray(0, bytesRead)
      carry = collectLinesFromChunk(slice, carry, entries, maxEntries)
    }
    if (position === 0 && carry.length > 0 && entries.length < maxEntries) {
      const entry = parseLogLine(carry.toString('utf-8'))
      if (entry) {
        entries.push(entry)
      }
    }
    entries.reverse()
    return entries
  } catch {
    return []
  } finally {
    try {
      fs.closeSync(fd)
    } catch {
      // 忽略
    }
  }
}

function pruneOldFiles(): void {
  if (!logDir) {
    return
  }
  const cutoffKey = dayKeyOf(formatShanghai(new Date(Date.now() - (MAX_LOG_DAYS - 1) * 24 * 60 * 60 * 1000)))

  let files: string[]
  try {
    files = fs.readdirSync(logDir)
  } catch {
    return
  }
  for (const name of files) {
    const match = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)
    if (!match) {
      continue
    }
    if (match[1] < cutoffKey) {
      try {
        fs.unlinkSync(path.join(logDir, name))
      } catch {
        // 删除失败不阻断启动
      }
    }
  }
}

/**
 * 初始化日志存储：建目录、清理过期文件、把今天的日志回填进内存。
 * 必须在第一条 addLog 之前调用（runtime 启动时）。
 */
export function initLogStore(dir: string): void {
  logDir = dir
  chmoddedDays.clear()
  try {
    fs.mkdirSync(dir, { recursive: true })
    ensureFileModeSync(dir, 0o700)
  } catch {
    logDir = null
    return
  }
  pruneOldFiles()

  const restored = readDayFileSync(todayKey(), MAX_LOGS)
  if (restored.length) {
    logs.length = 0
    logs.push(...restored.slice(-MAX_LOGS))
  }
  clearGeneration += 1
  firstSeq = 1
  nextSeq = 1 + logs.length
}

export function isLogStoreEnabled(): boolean {
  return logDir !== null
}

export function addLog(category: string, message: string): void {
  const entry: LogEntry = {
    timestamp: createTimestamp(),
    category,
    message: scrubSensitive(message),
  }
  logs.push(entry)
  nextSeq += 1
  if (logs.length > MAX_LOGS) {
    logs.shift()
    firstSeq += 1
  }
  console.log(`[${entry.timestamp}] [${entry.category}] ${entry.message}`)
  appendToFile(entry)
}

/** 等待所有排队中的异步日志落盘完成（测试与退出时使用） */
export async function flushLogs(): Promise<void> {
  if (writeQueue.length > 0 && !writeFlushPromise) {
    scheduleWriteFlush()
  }
  let pending = writeFlushPromise
  while (pending) {
    await pending
    pending = writeFlushPromise
  }
}

/** 内存中的实时日志（今天、最近 MAX_LOGS 条） */
export function getLogs(): LogEntry[] {
  return [...logs]
}

function parseLogCursor(cursor: string): { id: string, generation: number, seq: number } | null {
  const parts = cursor.split(':')
  if (parts.length !== 3) {
    return null
  }
  const [id, genStr, seqStr] = parts
  if (!id || !/^\d+$/.test(genStr) || !/^\d+$/.test(seqStr)) {
    return null
  }
  const generation = Number(genStr)
  const seq = Number(seqStr)
  if (!Number.isSafeInteger(generation) || !Number.isSafeInteger(seq)) {
    return null
  }
  return { id, generation, seq }
}

/** 基于游标获取实时日志增量；游标匹配且无新日志时 O(1) 返回空增量 */
export function getLogsSince(cursor?: string): LogDeltaResponse {
  const latestSeq = nextSeq - 1
  const currentCursor = `${storeId}:${clearGeneration}:${latestSeq}`
  if (!cursor) {
    return {
      cursor: currentCursor,
      reset: true,
      logs: [...logs],
    }
  }
  const parsed = parseLogCursor(cursor)
  if (!parsed || parsed.id !== storeId || parsed.generation !== clearGeneration) {
    return {
      cursor: currentCursor,
      reset: true,
      logs: [...logs],
    }
  }
  if (parsed.seq === latestSeq) {
    return {
      cursor: currentCursor,
      reset: false,
      logs: [],
    }
  }
  if (parsed.seq > latestSeq || parsed.seq < firstSeq - 1) {
    return {
      cursor: currentCursor,
      reset: true,
      logs: [...logs],
    }
  }
  const startIndex = parsed.seq - firstSeq + 1
  return {
    cursor: currentCursor,
    reset: false,
    logs: logs.slice(startIndex),
  }
}

/** 指定日期的日志；传今天时返回内存视图，保证与页面实时一致 */
export async function getLogsForDay(day: string): Promise<LogEntry[]> {
  if (!isDayKey(day)) {
    return []
  }
  if (day === todayKey()) {
    return [...logs]
  }
  return await readDayFile(day)
}

/** 可查看的历史日期（倒序，含今天） */
export async function listLogDays(): Promise<string[]> {
  const days = new Set<string>([todayKey()])
  if (!logDir) {
    return [...days]
  }
  let files: string[]
  try {
    files = await fs.promises.readdir(logDir)
  } catch {
    return [...days]
  }
  for (const name of files) {
    const match = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)
    if (match) {
      days.add(match[1])
    }
  }
  return [...days].sort().reverse()
}

/** 清空内存与今天的文件；历史日期不受影响 */
export async function clearLogs(): Promise<void> {
  logs.length = 0
  clearGeneration += 1
  firstSeq = 1
  nextSeq = 1
  if (!logDir) {
    return
  }
  const day = todayKey()
  for (let i = writeQueue.length - 1; i >= 0; i -= 1) {
    const op = writeQueue[i]
    if (op.type === 'append' && op.day === day) {
      writeQueue.splice(i, 1)
    }
  }
  await new Promise<void>((resolve) => {
    writeQueue.push({ type: 'clear', day, resolve })
    scheduleWriteFlush()
  })
}

export function createLogger(category: string): (msg: string) => void {
  return (msg: string) => addLog(category, msg)
}
