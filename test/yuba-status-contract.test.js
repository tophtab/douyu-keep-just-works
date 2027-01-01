const assert = require('node:assert/strict')
const { test } = require('node:test')
const { loadTypeScriptModule } = require('./helpers/typescript-module-loader')

const MAIN_COOKIE = 'acf_uid=uid; acf_biz=biz; acf_stk=stk; acf_ct=ct; acf_ltkid=ltk'
const YUBA_COOKIE = 'acf_yb_t=yuba-token'

function loadYubaStatus(axiosGet) {
  return loadTypeScriptModule('src/core/yuba-status.ts', {
    axios: { __esModule: true, default: { get: axiosGet } },
  })
}

test('getFollowedYubaGroupsWithDyToken fails before any HTTP request when dy-token keys are missing', async () => {
  const requests = []
  const { getFollowedYubaGroupsWithDyToken } = loadYubaStatus(async (url, options) => {
    requests.push({ url, options })
    return { data: { status_code: 200, data: { list: [], count_page: 1 } } }
  })

  await assert.rejects(
    () => getFollowedYubaGroupsWithDyToken(YUBA_COOKIE, 'acf_uid=only-uid'),
    /Cookie中没有找到.*dy-token/,
  )
  assert.equal(requests.length, 0)
})

test('getFollowedYubaGroupsWithDyToken fetches remaining pages concurrently with limit 5 and preserves ascending order', async () => {
  const totalPages = 10
  let inFlight = 0
  let maxInFlight = 0
  const requestedPages = []

  const { getFollowedYubaGroupsWithDyToken } = loadYubaStatus(async (_url, options) => {
    const page = options.params.page
    requestedPages.push(page)
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    const delayMs = page === 1 ? 20 : 20 + (totalPages - page)
    await new Promise(resolve => setTimeout(resolve, delayMs))
    inFlight -= 1

    return {
      data: {
        status_code: 200,
        data: {
          count_page: totalPages,
          list: [
            { group_id: page * 10, group_name: `group-${page}`, unread: page },
            { group_id: 10, group_name: `dup-${page}`, unread: 999 },
          ],
        },
      },
    }
  })

  const startedAt = Date.now()
  const groups = await getFollowedYubaGroupsWithDyToken(YUBA_COOKIE, MAIN_COOKIE, { requireStatusFields: true })
  const elapsedMs = Date.now() - startedAt

  assert.equal(requestedPages[0], 1)
  assert.equal(maxInFlight, 5)
  assert.ok(elapsedMs < 160, `Expected concurrent 10-page Yuba fetch to finish under 160ms, got ${elapsedMs}ms`)
  assert.deepEqual(
    JSON.parse(JSON.stringify(groups)),
    Array.from({ length: totalPages }, (_, index) => ({
      groupId: (index + 1) * 10,
      name: `group-${index + 1}`,
      unreadFeedNum: index + 1,
    })),
  )
})

test('getFollowedYubaGroupsWithDyToken stops on first empty page and ignores later page errors', async () => {
  const { getFollowedYubaGroupsWithDyToken } = loadYubaStatus(async (_url, options) => {
    const page = options.params.page
    if (page === 1) {
      return {
        data: {
          status_code: 200,
          data: {
            count_page: 5,
            list: [{ group_id: 1, group_name: 'first', unread: 0 }],
          },
        },
      }
    }
    if (page === 2) {
      return {
        data: {
          status_code: 200,
          data: {
            count_page: 5,
            list: [{ group_id: 2, group_name: 'second', unread: 1 }],
          },
        },
      }
    }
    if (page === 3) {
      return {
        data: {
          status_code: 200,
          data: {
            count_page: 5,
            list: [],
          },
        },
      }
    }
    if (page === 4) {
      return {
        data: {
          status_code: 200,
          data: {
            count_page: 5,
            list: [{ group_id: 4, group_name: 'ignored-after-empty', unread: 0 }],
          },
        },
      }
    }
    throw new Error('page 5 boom')
  })

  const groups = await getFollowedYubaGroupsWithDyToken(YUBA_COOKIE, MAIN_COOKIE)
  assert.deepEqual(JSON.parse(JSON.stringify(groups)), [
    { groupId: 1, name: 'first', unreadFeedNum: 0 },
    { groupId: 2, name: 'second', unreadFeedNum: 1 },
  ])
})

test('getFollowedYubaGroupsWithDyToken enforces requireStatusFields across concurrent pages', async () => {
  const { getFollowedYubaGroupsWithDyToken } = loadYubaStatus(async (_url, options) => {
    const page = options.params.page
    if (page === 1) {
      return {
        data: {
          status_code: 200,
          data: {
            count_page: 2,
            list: [{ group_id: 1, group_name: 'ok', unread: 0 }],
          },
        },
      }
    }
    return {
      data: {
        status_code: 200,
        data: {
          count_page: 2,
          list: [{ group_id: 2, group_name: 'missing-unread' }],
        },
      },
    }
  })

  await assert.rejects(
    () => getFollowedYubaGroupsWithDyToken(YUBA_COOKIE, MAIN_COOKIE, { requireStatusFields: true }),
    /dy-token 鱼吧列表缺少当前列表字段: unreadFeedNum/,
  )
})

test('getFollowedYubaStatusesWithDyToken falls back to cookie pagination when a dy-token page fails', async () => {
  const urls = []
  const { getFollowedYubaStatusesWithDyToken } = loadYubaStatus(async (url, options) => {
    urls.push(url)
    if (url.endsWith('/wbapi/web/group/myFollow')) {
      if (options.params.page === 1) {
        return {
          data: {
            status_code: 200,
            data: {
              count_page: 2,
              list: [{ group_id: 1, group_name: 'g1', unread: 0 }],
            },
          },
        }
      }
      return {
        data: {
          status_code: 500,
          msg: 'dy-token page 2 failed',
        },
      }
    }
    if (url.endsWith('/wgapi/yubanc/api/user/getUserFollowGroupList')) {
      return {
        data: {
          error: 0,
          data: {
            next_offset: 0,
            list: [{ id: 99, name: 'fallback-group', unread_feed_num: 3 }],
          },
        },
      }
    }
    if (url.endsWith('/wbapi/web/group/head')) {
      return {
        data: {
          status_code: 200,
          data: {
            group_name: 'fallback-group',
            group_level: 5,
            level_score: 120,
            next_level_exp: 300,
            group_title: '粉丝',
            rank: 10,
            sign: 1,
          },
        },
      }
    }
    throw new Error(`Unexpected url: ${url}`)
  })

  const statuses = await getFollowedYubaStatusesWithDyToken(YUBA_COOKIE, MAIN_COOKIE)
  assert.deepEqual(JSON.parse(JSON.stringify(statuses)), [
    {
      groupId: 99,
      groupName: 'fallback-group',
      unreadFeedNum: 3,
      groupLevel: 5,
      groupExp: 120,
      nextLevelExp: 300,
      groupTitle: '粉丝',
      rank: 10,
      isSigned: 1,
    },
  ])
  assert.ok(urls.some(url => url.endsWith('/wgapi/yubanc/api/user/getUserFollowGroupList')))
})

test('getFollowedYubaGroups stops on stagnant next_offset', async () => {
  let requests = 0
  const { getFollowedYubaGroups } = loadYubaStatus(async (_url, options) => {
    requests += 1
    const offset = options.params.offset
    if (offset === 0) {
      return {
        data: {
          error: 0,
          data: {
            next_offset: 50,
            list: [{ id: 1, name: 'g1', unread_feed_num: 1 }],
          },
        },
      }
    }
    return {
      data: {
        error: 0,
        data: {
          next_offset: 50,
          list: [{ id: 2, name: 'g2', unread_feed_num: 2 }],
        },
      },
    }
  })

  const groups = await getFollowedYubaGroups(YUBA_COOKIE)
  assert.equal(requests, 2)
  assert.deepEqual(JSON.parse(JSON.stringify(groups)), [
    { groupId: 1, name: 'g1', unreadFeedNum: 1 },
    { groupId: 2, name: 'g2', unreadFeedNum: 2 },
  ])
})

test('getFollowedYubaGroups stops when a page adds no new groups', async () => {
  let requests = 0
  const { getFollowedYubaGroups } = loadYubaStatus(async (_url, options) => {
    requests += 1
    const offset = options.params.offset
    return {
      data: {
        error: 0,
        data: {
          next_offset: offset + 50,
          list: [{ id: 1, name: 'dup-group', unread_feed_num: 0 }],
        },
      },
    }
  })

  const groups = await getFollowedYubaGroups(YUBA_COOKIE)
  assert.equal(requests, 2)
  assert.deepEqual(JSON.parse(JSON.stringify(groups)), [
    { groupId: 1, name: 'dup-group', unreadFeedNum: 0 },
  ])
})

test('getFollowedYubaGroups caps pagination at 20 pages', async () => {
  let requests = 0
  const { getFollowedYubaGroups } = loadYubaStatus(async (_url, options) => {
    requests += 1
    const offset = options.params.offset
    return {
      data: {
        error: 0,
        data: {
          next_offset: offset + 50,
          list: [{ id: requests, name: `g-${requests}`, unread_feed_num: 0 }],
        },
      },
    }
  })

  const groups = await getFollowedYubaGroups(YUBA_COOKIE)
  assert.equal(requests, 20)
  assert.equal(groups.length, 20)
})

test('getFollowedYubaGroupsWithDyToken caps excessive count_page at 20 pages', async () => {
  const requestedPages = []
  const { getFollowedYubaGroupsWithDyToken } = loadYubaStatus(async (_url, options) => {
    const page = options.params.page
    requestedPages.push(page)
    return {
      data: {
        status_code: 200,
        data: {
          count_page: 500,
          list: [{ group_id: page, group_name: `g-${page}`, unread: 0 }],
        },
      },
    }
  })

  const groups = await getFollowedYubaGroupsWithDyToken(YUBA_COOKIE, MAIN_COOKIE)
  assert.equal(requestedPages.length, 20)
  assert.equal(Math.max(...requestedPages), 20)
  assert.equal(groups.length, 20)
})

test('getFollowedYubaGroupsWithDyToken stops merging when a page adds no new groups', async () => {
  const { getFollowedYubaGroupsWithDyToken } = loadYubaStatus(async (_url, options) => {
    const page = options.params.page
    if (page === 1 || page === 2) {
      return {
        data: {
          status_code: 200,
          data: {
            count_page: 4,
            list: [{ group_id: 1, group_name: 'first', unread: 0 }],
          },
        },
      }
    }
    if (page === 3) {
      return {
        data: {
          status_code: 200,
          data: {
            count_page: 4,
            list: [{ group_id: 3, group_name: 'ignored-after-dup', unread: 0 }],
          },
        },
      }
    }
    throw new Error('page 4 boom')
  })

  const groups = await getFollowedYubaGroupsWithDyToken(YUBA_COOKIE, MAIN_COOKIE)
  assert.deepEqual(JSON.parse(JSON.stringify(groups)), [
    { groupId: 1, name: 'first', unreadFeedNum: 0 },
  ])
})

test('getFollowedYubaStatusesWithDyToken makes zero cookie fallback requests when yubaCookie is empty', async () => {
  const listUrls = []
  const { getFollowedYubaStatusesWithDyToken: loadListFailure } = loadYubaStatus(async (url) => {
    listUrls.push(url)
    return {
      data: {
        status_code: 500,
        msg: 'dy-token list failed',
      },
    }
  })

  await assert.rejects(
    () => loadListFailure('   ', MAIN_COOKIE),
    /dy-token list failed/,
  )
  assert.equal(listUrls.filter(url => url.endsWith('/wgapi/yubanc/api/user/getUserFollowGroupList')).length, 0)

  const headRequests = []
  const { getFollowedYubaStatusesWithDyToken: loadHeadFailure } = loadYubaStatus(async (url, options) => {
    if (url.endsWith('/wbapi/web/group/myFollow')) {
      return {
        data: {
          status_code: 200,
          data: {
            count_page: 1,
            list: [
              { group_id: 1, group_name: 'g1', unread: 0 },
              { group_id: 2, group_name: 'g2', unread: 1 },
            ],
          },
        },
      }
    }
    if (url.endsWith('/wbapi/web/group/head')) {
      headRequests.push({
        groupId: options.params.group_id,
        isDyToken: Boolean(options.headers['dy-token']),
      })
      return {
        data: {
          status_code: 500,
          msg: 'dy-token head failed',
        },
      }
    }
    throw new Error(`Unexpected url: ${url}`)
  })

  const statuses = await loadHeadFailure('', MAIN_COOKIE)
  assert.equal(headRequests.length, 2)
  assert.equal(headRequests.filter(req => !req.isDyToken).length, 0)
  assert.deepEqual(statuses.map(item => item.error), ['dy-token head failed', 'dy-token head failed'])
})

test('getFollowedYubaStatusesWithDyToken short-circuits cookie fallback across groups after first fallback failure', async () => {
  const groupCount = 12
  let dyTokenHeadCalls = 0
  let cookieFallbackHeadCalls = 0

  const { getFollowedYubaStatusesWithDyToken } = loadYubaStatus(async (url, options) => {
    if (url.endsWith('/wbapi/web/group/myFollow')) {
      return {
        data: {
          status_code: 200,
          data: {
            count_page: 1,
            list: Array.from({ length: groupCount }, (_, index) => ({
              group_id: index + 1,
              group_name: `g-${index + 1}`,
              unread: 0,
            })),
          },
        },
      }
    }
    if (url.endsWith('/wbapi/web/group/head')) {
      if (options.headers['dy-token']) {
        dyTokenHeadCalls += 1
        await new Promise(resolve => setTimeout(resolve, 5))
        return {
          data: {
            status_code: 500,
            msg: 'dy-token head error',
          },
        }
      }
      cookieFallbackHeadCalls += 1
      await new Promise(resolve => setTimeout(resolve, 5))
      return {
        data: {
          status_code: 500,
          msg: 'cookie fallback error',
        },
      }
    }
    throw new Error(`Unexpected url: ${url}`)
  })

  const statuses = await getFollowedYubaStatusesWithDyToken(YUBA_COOKIE, MAIN_COOKIE)
  assert.equal(statuses.length, groupCount)
  assert.equal(dyTokenHeadCalls, groupCount)
  assert.ok(cookieFallbackHeadCalls >= 1 && cookieFallbackHeadCalls <= 5, `Expected 1..5 fallback calls, got ${cookieFallbackHeadCalls}`)
  assert.ok(dyTokenHeadCalls + cookieFallbackHeadCalls < 2 * groupCount)
  assert.ok(statuses.some(item => item.error && item.error.includes('已跳过鱼吧 Cookie 兜底')))
})
