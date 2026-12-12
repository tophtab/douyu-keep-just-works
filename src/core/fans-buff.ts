import axios from 'axios'
import { makeHeaders } from './api'
import { errorMessage } from './errors'
import type { Logger } from './types'

const ROOM_BUFF_INFO_URL = 'https://www.douyu.com/japi/interactnc/web/fans/userRoomBuffInfo'
const DEFAULT_CONCURRENCY = 4

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function toNumber(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') {
    return undefined
  }
  const parsed = typeof value === 'number' ? value : Number(String(value).trim())
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * 读取每个房间当前的亲密度获取倍率 `fab/100`（`fab<=0` 或缺失按 1 倍）。
 * `flb`（上限倍率）只记日志，不参与计算。
 * 任一房间读取失败返回 null，调用方回退原有分配。
 */
export async function fetchRoomGainMultipliers(
  cookie: string,
  roomIds: number[],
  log?: Logger,
): Promise<Record<string, number> | null> {
  const queue = Array.from(new Set(roomIds.filter(roomId => Number.isInteger(roomId) && roomId > 0)))
  const multipliers: Record<string, number> = {}
  let failed = false

  const worker = async () => {
    while (queue.length > 0 && !failed) {
      const roomId = queue.shift()!
      try {
        const { data } = await axios.get(ROOM_BUFF_INFO_URL, {
          params: { rid: roomId },
          headers: makeHeaders(cookie),
        })
        const errorCode = toNumber(asRecord(data)?.error)
        if (errorCode !== undefined && errorCode !== 0) {
          throw new Error(`接口返回错误码 ${errorCode}`)
        }
        const payload = asRecord(asRecord(data)?.data)
        if (!payload) {
          throw new Error('返回数据格式异常')
        }
        const fab = toNumber(payload.fab)
        const multiplier = fab !== undefined && fab > 0 ? fab / 100 : 1
        multipliers[String(roomId)] = multiplier
        log?.(`房间${roomId}亲密度倍率: fab=${fab ?? '-'}, flb=${toNumber(payload.flb) ?? '-'}`)
      } catch (error) {
        failed = true
        log?.(`读取房间${roomId}亲密度倍率失败，回退原有分配: ${errorMessage(error)}`)
      }
    }
  }

  const workerCount = Math.min(DEFAULT_CONCURRENCY, queue.length)
  await Promise.all(Array.from({ length: workerCount }, worker))
  return failed ? null : multipliers
}
