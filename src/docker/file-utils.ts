import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import process from 'node:process'

export interface WriteAtomicFileOptions {
  mode?: number
  ensureDir?: boolean
}

export async function ensureFileMode(filePath: string, mode = 0o600): Promise<void> {
  try {
    await fs.promises.chmod(filePath, mode)
  } catch {
    // 某些挂载点不支持 chmod，忽略
  }
}

export async function writeAtomicFile(
  filePath: string,
  content: string,
  options?: WriteAtomicFileOptions,
): Promise<void> {
  const mode = options?.mode ?? 0o600
  const ensureDir = options?.ensureDir ?? true
  if (ensureDir) {
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true })
  }
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  try {
    await fs.promises.writeFile(tempPath, content, { encoding: 'utf-8', mode })
    // 本卷（btrfs+trimacl）新建文件默认 0000，写模式参数不生效，必须显式 chmod 后再改名
    await ensureFileMode(tempPath, mode)
    await fs.promises.rename(tempPath, filePath)
    await ensureFileMode(filePath, mode)
  } catch (error: unknown) {
    await fs.promises.unlink(tempPath).catch(() => {})
    throw error
  }
}
