import axios from 'axios'
import { withHttpTimeout } from './api'
import {
  YUBA_HOST,
  assertYubaPayloadFields,
  errorMessage,
  getYubaErrorCode,
  getYubaErrorMessage,
  makeYubaDyTokenHeaders,
  makeYubaHeaders,
  mapWithConcurrency,
  parseYubaBody,
  readNumber,
  readString,
} from './yuba-common'
import type { YubaFollowedGroup, YubaGroupHead, YubaGroupStatus } from './types'
import type { YubaBody } from './yuba-common'

const FOLLOWED_GROUP_PAGE_LIMIT = 50
const MAX_YUBA_FOLLOW_PAGES = 20
const FOLLOWED_YUBA_PAGE_CONCURRENCY = 5

const YUBA_GROUP_HEAD_STATUS_FIELDS: Array<{ label: string; names: string[] }> = [
  { label: 'groupName', names: ['group_name', 'groupName'] },
  { label: 'groupLevel', names: ['group_level', 'groupLevel'] },
  { label: 'groupExp', names: ['level_score', 'levelScore', 'group_exp', 'groupExp'] },
  { label: 'nextLevelExp', names: ['next_level_exp', 'nextLevelExp', 'max_score', 'maxScore'] },
  { label: 'groupTitle', names: ['group_title', 'groupTitle'] },
  { label: 'rank', names: ['rank'] },
  { label: 'isSigned', names: ['sign', 'is_signed', 'isSigned'] },
]

const YUBA_FOLLOWED_GROUP_STATUS_FIELDS: Array<{ label: string; names: string[] }> = [
  { label: 'groupId', names: ['group_id', 'id'] },
  { label: 'groupName', names: ['group_name', 'name'] },
  { label: 'unreadFeedNum', names: ['unread', 'unread_feed_num', 'unreadFeedNum'] },
]

export async function getFollowedYubaGroups(cookie: string): Promise<YubaFollowedGroup[]> {
  const groups: YubaFollowedGroup[] = []
  const seen = new Set<number>()
  let offset = 0

  for (let page = 0; page < MAX_YUBA_FOLLOW_PAGES; page += 1) {
    const { data } = await axios.get(`${YUBA_HOST}/wgapi/yubanc/api/user/getUserFollowGroupList`, withHttpTimeout({
      headers: makeYubaHeaders(cookie, `${YUBA_HOST}/mygroups`),
      params: {
        limit: FOLLOWED_GROUP_PAGE_LIMIT,
        offset,
        type: 3,
      },
    }))
    const body = parseYubaBody(data, '获取关注鱼吧列表失败，返回数据格式异常')
    const errorCode = getYubaErrorCode(body)
    if (errorCode !== 0) {
      throw new Error(getYubaErrorMessage(body, '获取关注鱼吧列表失败'))
    }

    const payload = typeof body.data === 'object' && body.data !== null
      ? body.data as YubaBody
      : {}
    const list = Array.isArray(payload.list) ? payload.list : []

    let added = 0
    for (const item of list) {
      const groupId = readNumber(item?.id)
      if (!groupId || seen.has(groupId)) {
        continue
      }

      seen.add(groupId)
      groups.push({
        groupId,
        name: readString(item?.name, String(groupId)),
        unreadFeedNum: readNumber(item?.unread_feed_num ?? item?.unreadFeedNum),
      })
      added += 1
    }

    const nextOffset = readNumber(payload.next_offset ?? payload.nextOffset)
    if (list.length === 0 || added === 0 || nextOffset <= offset) {
      break
    }
    offset = nextOffset
  }

  return groups
}

interface YubaDyTokenFollowPage {
  list: unknown[]
  totalPages: number
}

async function fetchYubaDyTokenFollowPage(
  headers: Record<string, string>,
  page: number,
  fallbackTotalPages: number,
): Promise<YubaDyTokenFollowPage> {
  const { data } = await axios.get(`${YUBA_HOST}/wbapi/web/group/myFollow`, withHttpTimeout({
    headers,
    params: {
      page,
      limit: 30,
    },
  }))
  const body = parseYubaBody(data, '获取关注鱼吧列表失败，返回数据格式异常')
  const statusCode = readNumber(body.status_code)
  if (statusCode !== 200) {
    throw new Error(getYubaErrorMessage(body, '获取关注鱼吧列表失败'))
  }

  const payload = typeof body.data === 'object' && body.data !== null
    ? body.data as YubaBody
    : {}
  const list = Array.isArray(payload.list) ? payload.list : []
  const totalPages = Math.max(1, Math.floor(readNumber(payload.count_page ?? payload.countPage, fallbackTotalPages)))
  return { list, totalPages }
}

function appendYubaDyTokenGroups(
  list: unknown[],
  seen: Set<number>,
  groups: YubaFollowedGroup[],
  requireStatusFields?: boolean,
): number {
  let added = 0
  for (const item of list) {
    if (typeof item !== 'object' || item === null) {
      continue
    }

    const itemPayload = item as YubaBody
    if (requireStatusFields) {
      assertYubaPayloadFields(itemPayload, YUBA_FOLLOWED_GROUP_STATUS_FIELDS, 'dy-token 鱼吧列表缺少当前列表字段')
    }

    const groupId = readNumber(itemPayload.group_id ?? itemPayload.id)
    if (!groupId || seen.has(groupId)) {
      continue
    }

    seen.add(groupId)
    groups.push({
      groupId,
      name: readString(itemPayload.group_name ?? itemPayload.name, String(groupId)),
      unreadFeedNum: readNumber(itemPayload.unread ?? itemPayload.unread_feed_num ?? itemPayload.unreadFeedNum),
    })
    added += 1
  }
  return added
}

export async function getFollowedYubaGroupsWithDyToken(yubaCookie: string, mainCookie: string, options: {
  requireStatusFields?: boolean
} = {}): Promise<YubaFollowedGroup[]> {
  const groups: YubaFollowedGroup[] = []
  const seen = new Set<number>()
  const headers = makeYubaDyTokenHeaders(yubaCookie, mainCookie, `${YUBA_HOST}/mygroups`)

  const firstPage = await fetchYubaDyTokenFollowPage(headers, 1, 1)
  const addedFirst = appendYubaDyTokenGroups(firstPage.list, seen, groups, options.requireStatusFields)
  const targetPages = Math.min(firstPage.totalPages, MAX_YUBA_FOLLOW_PAGES)
  if (firstPage.list.length === 0 || addedFirst === 0 || targetPages <= 1) {
    return groups
  }

  const remainingPages = Array.from({ length: targetPages - 1 }, (_, index) => index + 2)
  const results = await mapWithConcurrency(
    remainingPages,
    FOLLOWED_YUBA_PAGE_CONCURRENCY,
    async (page): Promise<{ ok: true; data: YubaDyTokenFollowPage } | { ok: false; error: unknown }> => {
      try {
        return { ok: true, data: await fetchYubaDyTokenFollowPage(headers, page, targetPages) }
      } catch (error) {
        return { ok: false, error }
      }
    },
  )

  for (const result of results) {
    if (!result.ok) {
      throw result.error
    }
    const added = appendYubaDyTokenGroups(result.data.list, seen, groups, options.requireStatusFields)
    if (result.data.list.length === 0 || added === 0) {
      break
    }
  }

  return groups
}

export async function getYubaGroupHead(groupId: number, cookie: string): Promise<YubaGroupHead> {
  const { data } = await axios.get(`${YUBA_HOST}/wbapi/web/group/head`, withHttpTimeout({
    headers: makeYubaHeaders(cookie, `${YUBA_HOST}/discussion/${groupId}/posts`),
    params: { group_id: groupId },
  }))
  return parseYubaGroupHead(groupId, data)
}

async function getYubaGroupHeadWithDyToken(groupId: number, yubaCookie: string, mainCookie: string): Promise<YubaGroupHead> {
  const { data } = await axios.get(`${YUBA_HOST}/wbapi/web/group/head`, withHttpTimeout({
    headers: makeYubaDyTokenHeaders(yubaCookie, mainCookie, `${YUBA_HOST}/discussion/${groupId}/posts`),
    params: { group_id: groupId },
  }))
  return parseYubaGroupHead(groupId, data, { requireRenderedFields: true })
}

function assertYubaGroupHeadRenderedFields(payload: YubaBody): void {
  assertYubaPayloadFields(payload, YUBA_GROUP_HEAD_STATUS_FIELDS, 'dy-token 鱼吧状态缺少当前列表字段')
}

function parseYubaGroupHead(groupId: number, data: unknown, options: {
  requireRenderedFields?: boolean
} = {}): YubaGroupHead {
  const body = parseYubaBody(data, '获取鱼吧信息失败，返回数据格式异常')
  const statusCode = readNumber(body.status_code)
  if (statusCode !== 200 || typeof body.data !== 'object' || body.data === null) {
    throw new Error(getYubaErrorMessage(body, `获取鱼吧${groupId}信息失败`))
  }

  const payload = body.data as YubaBody
  if (options.requireRenderedFields) {
    assertYubaGroupHeadRenderedFields(payload)
  }
  return {
    groupId,
    groupName: readString(payload.group_name ?? payload.groupName, String(groupId)),
    groupLevel: readNumber(payload.group_level ?? payload.groupLevel),
    groupExp: readNumber(payload.level_score ?? payload.levelScore ?? payload.group_exp ?? payload.groupExp),
    nextLevelExp: readNumber(payload.next_level_exp ?? payload.nextLevelExp ?? payload.max_score ?? payload.maxScore),
    groupTitle: readString(payload.group_title ?? payload.groupTitle),
    rank: readNumber(payload.rank),
    isSigned: readNumber(payload.sign ?? payload.is_signed ?? payload.isSigned),
  }
}

async function getYubaStatusesForGroups(
  groups: YubaFollowedGroup[],
  getHead: (groupId: number) => Promise<YubaGroupHead>,
): Promise<YubaGroupStatus[]> {
  return await mapWithConcurrency(groups, 5, async (group) => {
    try {
      const head = await getHead(group.groupId)
      return {
        groupId: group.groupId,
        groupName: head.groupName || group.name,
        unreadFeedNum: group.unreadFeedNum,
        groupLevel: head.groupLevel,
        groupExp: head.groupExp,
        nextLevelExp: head.nextLevelExp,
        groupTitle: head.groupTitle,
        rank: head.rank,
        isSigned: head.isSigned,
      }
    } catch (error) {
      return {
        groupId: group.groupId,
        groupName: group.name,
        unreadFeedNum: group.unreadFeedNum,
        error: errorMessage(error),
      }
    }
  })
}

export async function getFollowedYubaStatuses(cookie: string): Promise<YubaGroupStatus[]> {
  const groups = await getFollowedYubaGroups(cookie)
  return await getYubaStatusesForGroups(groups, groupId => getYubaGroupHead(groupId, cookie))
}

export async function getFollowedYubaStatusesWithDyToken(yubaCookie: string, mainCookie: string): Promise<YubaGroupStatus[]> {
  const hasYubaCookie = yubaCookie.trim().length > 0
  let groups: YubaFollowedGroup[]
  try {
    groups = await getFollowedYubaGroupsWithDyToken(yubaCookie, mainCookie, { requireStatusFields: true })
  } catch (dyTokenError) {
    const message = errorMessage(dyTokenError)
    if (!hasYubaCookie || (message.includes('Cookie中没有找到') && message.includes('dy-token'))) {
      throw dyTokenError
    }

    try {
      return await getFollowedYubaStatuses(yubaCookie)
    } catch (fallbackError) {
      throw new Error(`${message}；鱼吧 Cookie 兜底也失败: ${errorMessage(fallbackError)}`)
    }
  }

  let fallbackFailed = false
  return await getYubaStatusesForGroups(groups, async (groupId) => {
    try {
      return await getYubaGroupHeadWithDyToken(groupId, yubaCookie, mainCookie)
    } catch (dyTokenError) {
      if (!hasYubaCookie) {
        throw dyTokenError
      }
      if (fallbackFailed) {
        throw new Error(`${errorMessage(dyTokenError)}；已跳过鱼吧 Cookie 兜底（同批次兜底已失败）`)
      }
      try {
        return await getYubaGroupHead(groupId, yubaCookie)
      } catch (fallbackError) {
        fallbackFailed = true
        throw new Error(`${errorMessage(dyTokenError)}；鱼吧 Cookie 兜底也失败: ${errorMessage(fallbackError)}`)
      }
    }
  })
}
