import axios from 'axios'
import { makeHeaders, withHttpTimeout } from './api'
import { errorMessage } from './errors'
import type { DoubleCardInfo } from './types'

interface DoubleCardApiItem {
  expireTime?: unknown
  type?: unknown
}

interface ActiveDoubleCardApiItem {
  expireTime: number
  type: 1
}

function isActiveDoubleCard(item: DoubleCardApiItem, now: number): item is ActiveDoubleCardApiItem {
  return item.type === 1
    && typeof item.expireTime === 'number'
    && item.expireTime > now
}

export async function checkDoubleCard(roomId: number, cookie: string): Promise<DoubleCardInfo> {
  try {
    const { data } = await axios.get(
      `https://www.douyu.com/japi/interact/cdn/pocket/effective?rid=${roomId}`,
      withHttpTimeout({
        headers: makeHeaders(cookie),
      }),
    )
    if (data.error === 0 && data.data?.list?.length > 0) {
      const now = Math.floor(Date.now() / 1000)
      const list = data.data.list as DoubleCardApiItem[]
      const doubleCard = list.find(
        item => isActiveDoubleCard(item, now),
      )
      if (doubleCard) {
        return { active: true, expireTime: doubleCard.expireTime }
      }
    }
    return { active: false }
  } catch (error: unknown) {
    throw new Error(`检查房间${roomId}双倍卡失败: ${errorMessage(error)}`)
  }
}
