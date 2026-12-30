import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'

/**
 * WebUI 登录密码存储。
 *
 * 优先级：`config/auth.json`（界面里改过） > `WEB_PASSWORD` 环境变量 > 内置默认密码。
 * 落盘只存 scrypt 派生值 + 随机盐，不保存明文；文件权限 0600。
 */
export type PasswordSource = 'file' | 'env' | 'default'

export type PasswordChangeErrorCode
  = | 'LOAD_ERROR'
    | 'INVALID_CURRENT_PASSWORD'
    | 'VALIDATION_ERROR'
    | 'WRITE_ERROR'

export type PasswordChangeResult
  = | { ok: true }
    | { ok: false, code: PasswordChangeErrorCode, error: string }

export interface PasswordInfo {
  source: PasswordSource
  updatedAt?: string
  hint?: string
}

const MAX_HINT_LENGTH = 100

interface PasswordFile {
  version: number
  algo: 'scrypt'
  salt: string
  hash: string
  updatedAt: string
  /** 登录页展示的密码提示（明文，用户自愿填写，不含密码本身） */
  hint?: string
}

const MIN_PASSWORD_LENGTH = 6
const MAX_PASSWORD_LENGTH = 128
const SCRYPT_KEY_LENGTH = 64
const DEFAULT_PASSWORD = 'password'

function derive(password: string, salt: string): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>()
  crypto.scrypt(password, salt, SCRYPT_KEY_LENGTH, (error, derivedKey) => {
    if (error) {
      reject(error)
      return
    }
    resolve(derivedKey.toString('hex'))
  })
  return promise
}

async function writeAtomicFile(filePath: string, payload: string): Promise<void> {
  const dir = path.dirname(filePath)
  await fs.promises.mkdir(dir, { recursive: true })
  const tmp = `${filePath}.${crypto.randomUUID()}.tmp`
  try {
    await fs.promises.writeFile(tmp, payload, { encoding: 'utf-8', mode: 0o600 })
    await fs.promises.rename(tmp, filePath)
  } catch (error) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {})
    throw error
  }
  try {
    await fs.promises.chmod(filePath, 0o600)
  } catch {
    // 某些挂载点不支持 chmod，忽略
  }
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) {
    // 长度不同也要走一次比较，避免明显的时间差
    crypto.timingSafeEqual(bufA, bufA)
    return false
  }
  return crypto.timingSafeEqual(bufA, bufB)
}

export class WebPasswordStore {
  private file: PasswordFile | null = null
  private loadError: string | null = null
  // 提示单独存文件：与「是否改过密码」解耦，未改过密码时也能设置提示
  private hintValue = ''
  private hintPath = ''
  // 环境变量为空或未设置时回落到内置默认密码
  private readonly initialPassword: string
  private hintWriteQueue: Promise<void> = Promise.resolve()
  private fileWriteQueue: Promise<void> = Promise.resolve()

  constructor(private readonly options: { filePath: string, initialPassword?: string }) {
    this.initialPassword = options.initialPassword || DEFAULT_PASSWORD
    this.hintPath = path.join(path.dirname(options.filePath), 'auth-hint.json')
    this.loadFromDisk()
    this.loadHint()
  }

  private enqueueHintWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = this.hintWriteQueue.then(task, task)
    this.hintWriteQueue = run.then(() => undefined, () => undefined)
    return run
  }

  private enqueueFileWrite<T>(task: () => Promise<T>): Promise<T> {
    const run = this.fileWriteQueue.then(task, task)
    this.fileWriteQueue = run.then(() => undefined, () => undefined)
    return run
  }

  private loadHint(): void {
    try {
      if (!fs.existsSync(this.hintPath)) {
        // 兼容：早期把 hint 存在 auth.json 里，读到就迁移出来
        if (this.file?.hint) {
          this.hintValue = this.file.hint
          this.writeHintSync(this.hintValue)
        }
        return
      }
      const parsed = JSON.parse(fs.readFileSync(this.hintPath, 'utf-8')) as { hint?: unknown }
      this.hintValue = typeof parsed.hint === 'string' ? parsed.hint.slice(0, MAX_HINT_LENGTH) : ''
    } catch {
      this.hintValue = ''
    }
  }

  private writeHintSync(hint: string): void {
    const dir = path.dirname(this.hintPath)
    fs.mkdirSync(dir, { recursive: true })
    const tmp = `${this.hintPath}.tmp`
    const payload = JSON.stringify({ hint, updatedAt: new Date().toISOString() }, null, 2)
    fs.writeFileSync(tmp, payload, { encoding: 'utf-8', mode: 0o600 })
    fs.renameSync(tmp, this.hintPath)
    try {
      fs.chmodSync(this.hintPath, 0o600)
    } catch {
      // 某些挂载点不支持 chmod，忽略
    }
  }

  private async writeHint(hint: string): Promise<void> {
    const payload = JSON.stringify({ hint, updatedAt: new Date().toISOString() }, null, 2)
    await writeAtomicFile(this.hintPath, payload)
  }

  private recordLoadFailure(reason: string): void {
    this.file = null
    this.loadError = reason
    console.error(`[auth] 加载密码文件失败（${this.options.filePath}）：${reason}。已拒绝所有登录，请修复或删除损坏的 config/auth.json 后重启服务。`)
  }

  private loadFromDisk(): void {
    this.file = null
    this.loadError = null
    let raw: string
    try {
      raw = fs.readFileSync(this.options.filePath, 'utf-8')
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return
      }
      this.recordLoadFailure(error instanceof Error ? error.message : String(error))
      return
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (error: unknown) {
      this.recordLoadFailure(`JSON 解析失败：${error instanceof Error ? error.message : String(error)}`)
      return
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      this.recordLoadFailure('密码文件格式无效（应为 JSON 对象）')
      return
    }

    const record = parsed as Partial<PasswordFile>
    if (
      record.algo !== 'scrypt'
      || typeof record.salt !== 'string'
      || !record.salt
      || typeof record.hash !== 'string'
      || !record.hash
    ) {
      this.recordLoadFailure('密码文件字段缺失或校验失败')
      return
    }

    this.file = {
      version: typeof record.version === 'number' ? record.version : 1,
      algo: 'scrypt',
      salt: record.salt,
      hash: record.hash,
      updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : '',
      hint: typeof record.hint === 'string' ? record.hint.slice(0, MAX_HINT_LENGTH) : undefined,
    }
  }

  info(): PasswordInfo {
    if (this.file || this.loadError) {
      return {
        source: 'file',
        updatedAt: this.file?.updatedAt || undefined,
        hint: this.hintValue || undefined,
      }
    }
    return {
      source: this.initialPassword === DEFAULT_PASSWORD ? 'default' : 'env',
      hint: this.hintValue || undefined,
    }
  }

  async verify(password: string): Promise<boolean> {
    if (this.loadError) {
      return false
    }
    if (!password) {
      return false
    }
    const currentFile = this.file
    if (currentFile) {
      return safeEqual(await derive(password, currentFile.salt), currentFile.hash)
    }
    return safeEqual(password, this.initialPassword)
  }

  /** 登录页用：只返回提示文本，不暴露任何账号状态 */
  hint(): string {
    return this.hintValue.trim()
  }

  /** 设置/清除密码提示；传空串即清除。不依赖是否改过密码 */
  setHint(hint: string): Promise<{ ok: boolean, error?: string, hint?: string }> {
    const trimmed = hint.trim().slice(0, MAX_HINT_LENGTH)
    return this.enqueueHintWrite(async () => {
      try {
        await this.writeHint(trimmed)
        this.hintValue = trimmed
        return { ok: true, hint: trimmed }
      } catch (error: unknown) {
        return { ok: false, error: `保存提示失败：${error instanceof Error ? error.message : String(error)}` }
      }
    })
  }

  change(currentPassword: string, nextPassword: string): Promise<PasswordChangeResult> {
    return this.enqueueFileWrite(async () => {
      if (this.loadError) {
        return {
          ok: false,
          code: 'LOAD_ERROR',
          error: `密码文件（${this.options.filePath}）加载失败，已拒绝修改密码。请修复或删除损坏的 config/auth.json 后重启服务。`,
        }
      }
      if (!(await this.verify(currentPassword))) {
        return { ok: false, code: 'INVALID_CURRENT_PASSWORD', error: '当前密码不正确' }
      }
      if (nextPassword.length < MIN_PASSWORD_LENGTH) {
        return { ok: false, code: 'VALIDATION_ERROR', error: `新密码至少 ${MIN_PASSWORD_LENGTH} 位` }
      }
      if (nextPassword.length > MAX_PASSWORD_LENGTH) {
        return { ok: false, code: 'VALIDATION_ERROR', error: `新密码不能超过 ${MAX_PASSWORD_LENGTH} 位` }
      }
      if (nextPassword === currentPassword) {
        return { ok: false, code: 'VALIDATION_ERROR', error: '新密码不能与当前密码相同' }
      }

      const salt = crypto.randomBytes(16).toString('hex')
      const next: PasswordFile = {
        version: 1,
        algo: 'scrypt',
        salt,
        hash: await derive(nextPassword, salt),
        updatedAt: new Date().toISOString(),
      }

      try {
        await this.writeFile(next)
        this.file = next
        return { ok: true }
      } catch (error: unknown) {
        return { ok: false, code: 'WRITE_ERROR', error: `保存密码失败：${error instanceof Error ? error.message : String(error)}` }
      }
    })
  }

  private async writeFile(payload: PasswordFile): Promise<void> {
    await writeAtomicFile(this.options.filePath, JSON.stringify(payload, null, 2))
  }
}
