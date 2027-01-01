import * as fs from 'node:fs'
import * as path from 'node:path'
import { normalizeDockerConfig } from '../core/config-normalization'
import type { DockerConfig, LoginCookiesConfig } from '../core/types'
import { asRecord } from '../core/value-coercion'
import type { UnknownRecord } from '../core/value-coercion'
import { jsonEquals } from './config-equality'
import { writeAtomicFile } from './file-utils'
import { TASK_TYPES } from './task-metadata'

export type DockerConfigUpdate = Partial<DockerConfig>

function hasOwn(record: UnknownRecord | undefined, key: string): boolean {
  return Boolean(record && Object.hasOwn(record, key))
}

export function loadConfigFromDisk(configPath: string): DockerConfig | null {
  const resolvedConfigPath = path.resolve(configPath)
  if (!fs.existsSync(resolvedConfigPath)) {
    return null
  }
  const raw = fs.readFileSync(resolvedConfigPath, 'utf-8')
  return normalizeDockerConfig(JSON.parse(raw) as unknown)
}

export function saveConfigToDisk(configPath: string, config: DockerConfig): void {
  const resolvedConfigPath = path.resolve(configPath)
  const dir = path.dirname(resolvedConfigPath)
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true })
  }
  fs.writeFileSync(resolvedConfigPath, JSON.stringify(config, null, 2), 'utf-8')
}

const configWriteQueues = new Map<string, Promise<void>>()

export async function saveConfigToDiskAsync(configPath: string, config: DockerConfig): Promise<void> {
  const resolvedConfigPath = path.resolve(configPath)
  const previous = configWriteQueues.get(resolvedConfigPath) ?? Promise.resolve()
  const current = previous.then(async () => {
    await writeAtomicFile(resolvedConfigPath, JSON.stringify(config, null, 2))
  })
  const queueTail = current.catch(() => {}).finally(() => {
    if (configWriteQueues.get(resolvedConfigPath) === queueTail) {
      configWriteQueues.delete(resolvedConfigPath)
    }
  })
  configWriteQueues.set(resolvedConfigPath, queueTail)
  return await current
}

export function configsEqual(a: DockerConfig | null, b: DockerConfig): boolean {
  return Boolean(a && jsonEquals(a, b))
}

function mergeLoginCookies(current: LoginCookiesConfig, updates: UnknownRecord): LoginCookiesConfig {
  const loginCookies = asRecord(updates.loginCookies)
  return {
    passport: hasOwn(loginCookies, 'passport')
      ? String(loginCookies?.passport ?? '')
      : current.passport,
    main: hasOwn(loginCookies, 'main')
      ? String(loginCookies?.main ?? '')
      : current.main,
    yuba: hasOwn(loginCookies, 'yuba')
      ? String(loginCookies?.yuba ?? '')
      : current.yuba,
  }
}

function mergeConfigSection(current: unknown, update: unknown): unknown {
  if (update === undefined) {
    return current
  }
  const currentRecord = asRecord(current)
  const updateRecord = asRecord(update)
  if (!updateRecord) {
    return update
  }
  return { ...(currentRecord || {}), ...updateRecord }
}

export function buildConfigWithPartialUpdate(current: DockerConfig | null, updates: DockerConfigUpdate): DockerConfig {
  const base = current || normalizeDockerConfig({})
  const updateRecord = updates as UnknownRecord
  const merged: UnknownRecord = {
    loginCookies: mergeLoginCookies(base.loginCookies, updateRecord),
    ui: mergeConfigSection(base.ui, updates.ui),
    pushChannel: mergeConfigSection(base.pushChannel, updateRecord.pushChannel),
    pushReport: mergeConfigSection(base.pushReport, updateRecord.pushReport),
  }

  for (const type of TASK_TYPES) {
    merged[type] = mergeConfigSection(base[type], updateRecord[type])
  }
  return normalizeDockerConfig(merged)
}
