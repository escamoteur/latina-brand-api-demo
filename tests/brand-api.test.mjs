import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isConfiguredApiKey, loadEnv, normalizeBaseUrl } from '../lib/env.mjs'

loadEnv()

const RUN_LIVE = process.env.RUN_LIVE_API_TESTS === '1'
const BASE_URL = normalizeBaseUrl(process.env.LATINAUGC_API_BASE_URL || 'https://latinaugc.com')
const API_KEY = (process.env.LATINAUGC_API_KEY || '').trim()
const HAS_API_KEY = isConfiguredApiKey(API_KEY)
const TEST_ORDER_ID = (process.env.LATINAUGC_TEST_ORDER_ID || '').trim()

const SKIP_LIVE_REASON = 'Set RUN_LIVE_API_TESTS=1 (or run npm run test:live) to run live API tests'
const SKIP_AUTH_REASON = 'Set LATINAUGC_API_KEY in .env to run authenticated tests'

async function apiGet(pathname, { auth = API_KEY } = {}) {
  const headers = { Accept: 'application/json' }
  if (auth) {
    headers.Authorization = `Bearer ${auth}`
  }
  const res = await fetch(`${BASE_URL}${pathname}`, { method: 'GET', headers })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = null
  }
  return { res, text, json }
}

function assertRateLimitHeaders(res) {
  const limit = Number(res.headers.get('x-ratelimit-limit'))
  const remaining = Number(res.headers.get('x-ratelimit-remaining'))
  const reset = Number(res.headers.get('x-ratelimit-reset'))
  assert.ok(Number.isFinite(limit) && limit > 0, 'X-RateLimit-Limit should be positive integer')
  assert.ok(Number.isFinite(remaining) && remaining >= 0, 'X-RateLimit-Remaining should be >= 0')
  assert.ok(Number.isFinite(reset) && reset > 0, 'X-RateLimit-Reset should be Unix epoch seconds')
}

test('live: GET /api/v1/openapi returns OpenAPI 3.1.0 JSON', async (t) => {
  if (!RUN_LIVE) return t.skip(SKIP_LIVE_REASON)
  const { res, json } = await apiGet('/api/v1/openapi', { auth: '' })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'private, no-store')
  assert.equal(json?.openapi, '3.1.0')
  assert.ok(json?.paths?.['/api/v1/purchases'], 'spec should document /api/v1/purchases')
  assert.ok(
    json?.paths?.['/api/v1/orders/{orderId}/videos'],
    'spec should document /api/v1/orders/{orderId}/videos'
  )
})

test('live: GET /api/v1/openapi?format=markdown returns Markdown Agent Guide', async (t) => {
  if (!RUN_LIVE) return t.skip(SKIP_LIVE_REASON)
  const res = await fetch(`${BASE_URL}/api/v1/openapi?format=markdown`, {
    headers: { Accept: 'text/markdown' },
  })
  assert.equal(res.status, 200)
  assert.match(res.headers.get('content-type') || '', /text\/markdown/i)
  const md = await res.text()
  assert.match(md, /LatinaUGC/i)
  assert.match(md, /\/api\/v1\/purchases/)
})

test('live: unauthenticated and invalid Bearer requests return 401', async (t) => {
  if (!RUN_LIVE) return t.skip(SKIP_LIVE_REASON)

  const unauth = await apiGet('/api/v1/purchases', { auth: '' })
  assert.equal(unauth.res.status, 401)
  assert.equal(unauth.res.headers.get('cache-control'), 'private, no-store')
  assert.equal(unauth.json?.error?.code, 'unauthorized')

  const invalid = await apiGet('/api/v1/purchases', { auth: 'lugc_live_invalid_key_test' })
  assert.equal(invalid.res.status, 401)
  assert.equal(invalid.json?.error?.code, 'unauthorized')
})

test('live (auth): invalid kind, limit, and cursor return 400', async (t) => {
  if (!RUN_LIVE) return t.skip(SKIP_LIVE_REASON)
  if (!HAS_API_KEY) return t.skip(SKIP_AUTH_REASON)

  const badKind = await apiGet('/api/v1/purchases?kind=bogus')
  assert.equal(badKind.res.status, 400)
  assert.equal(badKind.json?.error?.code, 'invalid_query')
  assertRateLimitHeaders(badKind.res)

  const badLimit = await apiGet('/api/v1/purchases?limit=999')
  assert.equal(badLimit.res.status, 400)
  assert.equal(badLimit.json?.error?.code, 'invalid_query')
  assertRateLimitHeaders(badLimit.res)

  const badCursor = await apiGet('/api/v1/purchases?cursor=not-a-valid-cursor')
  assert.equal(badCursor.res.status, 400)
  assert.equal(badCursor.json?.error?.code, 'invalid_cursor')
  assertRateLimitHeaders(badCursor.res)
})

test('live (auth): GET /api/v1/purchases returns valid schema, headers, and kind filters', async (t) => {
  if (!RUN_LIVE) return t.skip(SKIP_LIVE_REASON)
  if (!HAS_API_KEY) return t.skip(SKIP_AUTH_REASON)

  const allRes = await apiGet('/api/v1/purchases?kind=all&limit=10')
  assert.equal(allRes.res.status, 200)
  assert.equal(allRes.res.headers.get('cache-control'), 'private, no-store')
  assertRateLimitHeaders(allRes.res)
  assert.ok(Array.isArray(allRes.json?.items), 'items should be an array')
  assert.ok('nextCursor' in allRes.json, 'nextCursor field must be present')

  for (const item of allRes.json.items) {
    assert.equal(typeof item.purchaseId, 'string')
    assert.ok(
      item.deliverableKind === 'reaction_hook' || item.deliverableKind === 'order_video',
      `unexpected deliverableKind: ${item.deliverableKind}`
    )
    assert.ok(item.license === 'shared' || item.license === 'exclusive')
    assert.equal(typeof item.filename, 'string')
    assert.equal(typeof item.downloadUrlExpiresInSeconds, 'number')
    assert.ok(item.metadata && typeof item.metadata === 'object')
  }

  const hooksRes = await apiGet('/api/v1/purchases?kind=reaction_hooks&limit=10')
  assert.equal(hooksRes.res.status, 200)
  for (const item of hooksRes.json.items) {
    assert.equal(item.deliverableKind, 'reaction_hook')
  }

  const ordersRes = await apiGet('/api/v1/purchases?kind=orders&limit=10')
  assert.equal(ordersRes.res.status, 200)
  for (const item of ordersRes.json.items) {
    assert.equal(item.deliverableKind, 'order_video')
    assert.equal(typeof item.orderId, 'string')
  }
})

test('live (auth): multi-page cursor pagination yields zero duplicate purchaseIds', async (t) => {
  if (!RUN_LIVE) return t.skip(SKIP_LIVE_REASON)
  if (!HAS_API_KEY) return t.skip(SKIP_AUTH_REASON)

  const seen = new Set()
  let cursor = null
  let pages = 0
  let sawNextCursor = false

  while (pages < 5) {
    pages += 1
    const qs = new URLSearchParams({ kind: 'all', limit: '2' })
    if (cursor) qs.set('cursor', cursor)
    const { res, json } = await apiGet(`/api/v1/purchases?${qs.toString()}`)
    assert.equal(res.status, 200)
    assertRateLimitHeaders(res)

    for (const item of json.items || []) {
      assert.equal(
        seen.has(item.purchaseId),
        false,
        `duplicate purchaseId across pages: ${item.purchaseId}`
      )
      seen.add(item.purchaseId)
    }

    if (!json.nextCursor) break
    sawNextCursor = true
    cursor = json.nextCursor
  }

  if (!sawNextCursor) {
    t.skip('Only one page of purchases available; cannot verify multi-page cursor pagination')
  }
})

test('live (auth): unknown order UUID returns 404', async (t) => {
  if (!RUN_LIVE) return t.skip(SKIP_LIVE_REASON)
  if (!HAS_API_KEY) return t.skip(SKIP_AUTH_REASON)

  const missingUuid = '00000000-0000-4000-8000-000000000000'
  const { res, json } = await apiGet(`/api/v1/orders/${missingUuid}/videos`)
  assert.equal(res.status, 404)
  assert.equal(res.headers.get('cache-control'), 'private, no-store')
  assert.equal(json?.error?.code, 'not_found')
  assertRateLimitHeaders(res)
})

test('live (auth): GET /api/v1/orders/:orderId/videos and signed R2 URL reachability', async (t) => {
  if (!RUN_LIVE) return t.skip(SKIP_LIVE_REASON)
  if (!HAS_API_KEY) return t.skip(SKIP_AUTH_REASON)

  let targetOrderId = TEST_ORDER_ID
  let sampleDownloadUrl = null

  if (!targetOrderId) {
    const ordersRes = await apiGet('/api/v1/purchases?kind=orders&limit=5')
    assert.equal(ordersRes.res.status, 200)
    const firstOrderItem = (ordersRes.json?.items || []).find((x) => x.orderId)
    if (firstOrderItem) {
      targetOrderId = firstOrderItem.orderId
      sampleDownloadUrl = firstOrderItem.downloadUrl || null
    }
  }

  if (targetOrderId) {
    const { res, json } = await apiGet(`/api/v1/orders/${encodeURIComponent(targetOrderId)}/videos`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'private, no-store')
    assertRateLimitHeaders(res)
    assert.equal(json.orderId, targetOrderId)
    assert.equal(typeof json.orderKind, 'string')
    assert.equal(typeof json.status, 'string')
    assert.ok(json.license === 'shared' || json.license === 'exclusive')
    assert.equal(typeof json.totalApprovedVideos, 'number')
    assert.ok(Array.isArray(json.videos))
    if (json.videos.length > 0 && json.videos[0].downloadUrl) {
      sampleDownloadUrl = json.videos[0].downloadUrl
    }
  }

  if (!sampleDownloadUrl) {
    const anyRes = await apiGet('/api/v1/purchases?kind=all&limit=5')
    assert.equal(anyRes.res.status, 200)
    const withUrl = (anyRes.json?.items || []).find((x) => x.downloadUrl)
    sampleDownloadUrl = withUrl?.downloadUrl || null
  }

  if (sampleDownloadUrl) {
    let mediaRes = await fetch(sampleDownloadUrl, { method: 'HEAD' })
    if (mediaRes.status === 405 || mediaRes.status === 403) {
      mediaRes = await fetch(sampleDownloadUrl, {
        method: 'GET',
        headers: { Range: 'bytes=0-0' },
      })
    }
    assert.ok(
      mediaRes.status === 200 || mediaRes.status === 206,
      `expected signed R2 URL to return 200 or 206, got ${mediaRes.status}`
    )
  } else if (!targetOrderId) {
    t.skip('No orders or downloadable items found for this API key')
  } else {
    t.skip('Order schema verified, but no signed downloadUrl available to check R2 reachability')
  }
})
