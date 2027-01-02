import { createDefaultDockerConfig, normalizeDockerConfig, reconcileDockerConfig } from '../core/config-normalization'
import type { DockerConfig, Fans, FansStatusResponse } from '../core/types'
import { configsEqual } from './config-store'
import { MAIN_DOUYU_URL } from './runtime-constants'
import type { DockerRuntimeConfigApplyReason } from './runtime-config-service'

export type DockerRuntimeFansSyncReason = Extract<DockerRuntimeConfigApplyReason, 'tasks_saved' | 'medal_synced'>

export interface DockerRuntimeFansSyncDeps {
  getCurrentConfig: () => DockerConfig | null
  getConfigPath: () => string
  resolveCookieForUrlFromConfig: (targetUrl: string, config: DockerConfig | null | undefined) => string
  getFansList: (cookie: string) => Promise<Fans[]>
  getCachedFansStatusSnapshot?: () => FansStatusResponse | null
  invalidateStatusCaches: (scope: 'fans') => void
  saveConfig: (configPath: string, config: DockerConfig) => Promise<void> | void
  applyConfig: (config: DockerConfig, reason: DockerRuntimeFansSyncReason) => void
  runWithCookieSourceRetry: <T>(context: string, run: () => Promise<T>) => Promise<T>
}

function hasFansSnapshotChanged(cachedFans: Fans[], nextFans: Fans[]): boolean {
  if (cachedFans.length !== nextFans.length) {
    return true
  }

  const cachedByRoomId = new Map<number, Fans>()
  for (const fan of cachedFans) {
    cachedByRoomId.set(fan.roomId, fan)
  }
  if (cachedByRoomId.size !== nextFans.length) {
    return true
  }

  const seenRoomIds = new Set<number>()
  for (const fan of nextFans) {
    if (seenRoomIds.has(fan.roomId)) {
      return true
    }
    seenRoomIds.add(fan.roomId)

    const cached = cachedByRoomId.get(fan.roomId)
    if (
      !cached
      || cached.name !== fan.name
      || cached.level !== fan.level
      || cached.rank !== fan.rank
      || cached.intimacy !== fan.intimacy
      || cached.today !== fan.today
    ) {
      return true
    }
  }

  return false
}

export class DockerRuntimeFansSyncService {
  constructor(private readonly deps: DockerRuntimeFansSyncDeps) {}

  async syncConfigWithFans(reason: DockerRuntimeFansSyncReason, baseConfig?: DockerConfig): Promise<{ config: DockerConfig; fans: Fans[] }> {
    return await this.deps.runWithCookieSourceRetry('同步粉丝牌', async () => {
      const sourceConfig = normalizeDockerConfig(baseConfig || this.deps.getCurrentConfig() || createDefaultDockerConfig())
      const cookie = this.deps.resolveCookieForUrlFromConfig(MAIN_DOUYU_URL, sourceConfig)
      const fans = await this.deps.getFansList(cookie)
      const nextConfig = reconcileDockerConfig(sourceConfig, fans)

      if (reason === 'medal_synced') {
        this.deps.invalidateStatusCaches('fans')
      } else {
        const cachedSnapshot = this.deps.getCachedFansStatusSnapshot?.()
        if (cachedSnapshot && hasFansSnapshotChanged(cachedSnapshot.fans, fans)) {
          this.deps.invalidateStatusCaches('fans')
        }
      }

      if (!configsEqual(this.deps.getCurrentConfig(), nextConfig)) {
        await this.deps.saveConfig(this.deps.getConfigPath(), nextConfig)
        this.deps.applyConfig(nextConfig, reason)
      }

      return {
        config: nextConfig,
        fans,
      }
    })
  }
}
