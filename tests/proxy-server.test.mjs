import assert from 'node:assert/strict'
import http from 'node:http'
import { after, before, test } from 'node:test'
import { createAppServer } from '../server.js'

const TEST_ENV_KEY = 'lugc_live_supersecret1234567890'
const TEST_SESSION_KEY = 'lugc_live_sessionoverride987654'
const TEST_ORDER_ID = '11111111-2222-4333-8444-555555555555'

let mockUpstream
let mockBaseUrl
let appServer
let appBaseUrl
let lastUpstreamRequest = null

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve(`http://127.0.0.1:${addr.port}`)
    })
  })
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()))
}

/**
 * Raw HTTP helper so path traversal tests send literal "../" without URL normalization.
 */
function rawGet(baseUrl, rawPath, headers = {}) {
  const parsed = new URL(baseUrl)
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: rawPath,
        method: 'GET',
        headers,
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          body += chunk
        })
        res.on('end', () => {
          resolve({ status: res.statusCode, headers: res.headers, body })
        })
      }
    )
    req.on('error', reject)
    req.end()
  })
}

before(async () => {
  mockUpstream = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    lastUpstreamRequest = {
      method: req.method,
      path: url.pathname,
      search: url.search,
      query: Object.fromEntries(url.searchParams.entries()),
      authorization: req.headers.authorization || null,
    }

    const commonRateHeaders = {
      'Cache-Control': 'private, no-store',
      'X-RateLimit-Limit': '60',
      'X-RateLimit-Remaining': '57',
      'X-RateLimit-Reset': String(Math.floor(Date.now() / 1000) + 45),
    }

    if (url.pathname === '/api/v1/openapi') {
      const fmt = url.searchParams.get('format')
      if (fmt === 'markdown' || fmt === 'md') {
        res.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Cache-Control': 'private, no-store',
        })
        res.end('# LatinaUGC Brand Agent API\n\nMarkdown guide.')
        return
      }
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'private, no-store',
      })
      res.end(JSON.stringify({ openapi: '3.1.0', info: { title: 'LatinaUGC Brand Agent API' } }))
      return
    }

    if (url.pathname === '/api/v1/purchases') {
      const auth = req.headers.authorization
      if (auth === 'Bearer bad_key' || !auth) {
        res.writeHead(401, {
          'Content-Type': 'application/json',
          'Cache-Control': 'private, no-store',
        })
        res.end(
          JSON.stringify({
            error: { code: 'unauthorized', message: 'Valid Bearer API key required' },
          })
        )
        return
      }

      if (auth === 'Bearer trigger_429') {
        res.writeHead(429, {
          'Content-Type': 'application/json',
          ...commonRateHeaders,
          'X-RateLimit-Remaining': '0',
          'Retry-After': '17',
        })
        res.end(
          JSON.stringify({
            error: 'rate_limit_exceeded',
            message: 'Too many requests for this API key. Retry shortly.',
            retryAfterSeconds: 17,
          })
        )
        return
      }

      if (url.searchParams.get('kind') === 'invalid_kind') {
        res.writeHead(400, {
          'Content-Type': 'application/json',
          ...commonRateHeaders,
        })
        res.end(
          JSON.stringify({
            error: {
              code: 'invalid_query',
              message: 'Invalid kind parameter; expected all, reaction_hooks, or orders',
            },
          })
        )
        return
      }

      res.writeHead(200, {
        'Content-Type': 'application/json',
        ...commonRateHeaders,
      })
      res.end(
        JSON.stringify({
          items: [
            {
              purchaseId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
              deliverableKind: 'reaction_hook',
              license: 'shared',
              purchasedAt: '2026-12-20T12:00:00.000000Z',
              priceCents: 360,
              catalogVideoId: '99999999-8888-4777-8666-555555555555',
              orderId: null,
              orderKind: null,
              slotIndex: null,
              creatorAlias: 'sofia_ugc',
              filename: 'sofia_ugc_hook.mp4',
              downloadUrl: 'https://r2.example.com/signed/sofia_ugc_hook.mp4',
              downloadUrlExpiresInSeconds: 3600,
              metadata: {
                contentType: 'reactions',
                emotion: 'surprised',
                durationSeconds: 8,
                aspectRatio: '9:16',
                width: 1080,
                height: 1920,
                description: 'Surprised hook',
                sceneDescription: null,
                sceneActivity: null,
              },
            },
          ],
          nextCursor: '2026-12-20T12:00:00.000000Z|aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        })
      )
      return
    }

    const orderMatch = url.pathname.match(/^\/api\/v1\/orders\/([^/]+)\/videos$/)
    if (orderMatch) {
      const orderId = decodeURIComponent(orderMatch[1])
      if (orderId !== TEST_ORDER_ID) {
        res.writeHead(404, {
          'Content-Type': 'application/json',
          ...commonRateHeaders,
        })
        res.end(JSON.stringify({ error: { code: 'not_found', message: 'Order not found' } }))
        return
      }

      res.writeHead(200, {
        'Content-Type': 'application/json',
        ...commonRateHeaders,
      })
      res.end(
        JSON.stringify({
          orderId: TEST_ORDER_ID,
          orderKind: 'reaction_pack_exclusive',
          status: 'completed',
          productName: 'Wholesale Launch Pack',
          license: 'exclusive',
          totalApprovedVideos: 1,
          videos: [
            {
              slotId: '22222222-3333-4444-8555-666666666666',
              slotIndex: 1,
              blockIndex: 0,
              creatorAlias: 'camila_ugc',
              filename: 'pack_slot_1_camila_ugc.mp4',
              downloadUrl: 'https://r2.example.com/signed/pack_slot_1.mp4',
              downloadUrlExpiresInSeconds: 3600,
              approvedAt: '2026-12-21T10:00:00.000Z',
              metadata: { emotion: 'excited', width: 1080, height: 1920, fps: 30 },
            },
          ],
        })
      )
      return
    }

    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { code: 'not_found', message: 'Unknown route' } }))
  })

  mockBaseUrl = await listen(mockUpstream)
  appServer = createAppServer({
    baseUrl: mockBaseUrl,
    apiKey: TEST_ENV_KEY,
    testOrderId: TEST_ORDER_ID,
  })
  appBaseUrl = await listen(appServer)
})

after(async () => {
  await Promise.all([close(appServer), close(mockUpstream)])
})

test('GET /api/config masks API key and never leaks raw secret', async () => {
  const res = await fetch(`${appBaseUrl}/api/config`)
  assert.equal(res.status, 200)
  const text = await res.text()
  assert.equal(text.includes(TEST_ENV_KEY), false, 'raw API key must never appear in /api/config')
  const json = JSON.parse(text)
  assert.equal(json.baseUrl, mockBaseUrl)
  assert.equal(json.hasEnvKey, true)
  assert.equal(json.keyPrefix, 'lugc_live_supersec...')
  assert.equal(json.testOrderId, TEST_ORDER_ID)
})

test('GET /api/purchases forwards auth, query params, cursor, and exposes rateLimit', async () => {
  const cursor = '2026-12-19T12:00:00.000000Z|00000000-0000-4000-8000-000000000001'
  const res = await fetch(
    `${appBaseUrl}/api/purchases?kind=reaction_hooks&limit=10&cursor=${encodeURIComponent(cursor)}`
  )
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.rateLimit.limit, 60)
  assert.equal(body.rateLimit.remaining, 57)
  assert.equal(typeof body.rateLimit.reset, 'number')
  assert.equal(body.data.items.length, 1)
  assert.equal(lastUpstreamRequest.path, '/api/v1/purchases')
  assert.equal(lastUpstreamRequest.query.kind, 'reaction_hooks')
  assert.equal(lastUpstreamRequest.query.limit, '10')
  assert.equal(lastUpstreamRequest.query.cursor, cursor)
  assert.equal(lastUpstreamRequest.authorization, `Bearer ${TEST_ENV_KEY}`)
})

test('GET /api/purchases forwards session key override header without leaking to URL', async () => {
  const res = await fetch(`${appBaseUrl}/api/purchases?kind=all&limit=5`, {
    headers: { 'x-latinaugc-api-key': TEST_SESSION_KEY },
  })
  assert.equal(res.status, 200)
  assert.equal(lastUpstreamRequest.authorization, `Bearer ${TEST_SESSION_KEY}`)
  assert.equal(lastUpstreamRequest.search.includes(TEST_SESSION_KEY), false)
})

test('GET /api/purchases passes through 401, 400, and 429 with Retry-After', async () => {
  const res401 = await fetch(`${appBaseUrl}/api/purchases`, {
    headers: { 'x-latinaugc-api-key': 'bad_key' },
  })
  assert.equal(res401.status, 401)
  const body401 = await res401.json()
  assert.equal(body401.ok, false)
  assert.equal(body401.data.error.code, 'unauthorized')

  const res400 = await fetch(`${appBaseUrl}/api/purchases?kind=invalid_kind`)
  assert.equal(res400.status, 400)
  const body400 = await res400.json()
  assert.equal(body400.ok, false)
  assert.equal(body400.data.error.code, 'invalid_query')

  const res429 = await fetch(`${appBaseUrl}/api/purchases`, {
    headers: { 'x-latinaugc-api-key': 'trigger_429' },
  })
  assert.equal(res429.status, 429)
  assert.equal(res429.headers.get('retry-after'), '17')
  const body429 = await res429.json()
  assert.equal(body429.ok, false)
  assert.equal(body429.rateLimit.retryAfter, 17)
  assert.equal(body429.rateLimit.remaining, 0)
  assert.equal(body429.data.error, 'rate_limit_exceeded')
})

test('GET /api/orders/:orderId/videos proxies order videos and 404 cleanly', async () => {
  const resOk = await fetch(`${appBaseUrl}/api/orders/${TEST_ORDER_ID}/videos`)
  assert.equal(resOk.status, 200)
  const bodyOk = await resOk.json()
  assert.equal(bodyOk.ok, true)
  assert.equal(bodyOk.data.orderId, TEST_ORDER_ID)
  assert.equal(bodyOk.data.totalApprovedVideos, 1)
  assert.equal(bodyOk.data.videos[0].creatorAlias, 'camila_ugc')

  const missingId = '00000000-0000-4000-8000-999999999999'
  const res404 = await fetch(`${appBaseUrl}/api/orders/${missingId}/videos`)
  assert.equal(res404.status, 404)
  const body404 = await res404.json()
  assert.equal(body404.ok, false)
  assert.equal(body404.data.error.code, 'not_found')
})

test('GET /api/openapi proxies both JSON and ?format=markdown', async () => {
  const resJson = await fetch(`${appBaseUrl}/api/openapi`)
  assert.equal(resJson.status, 200)
  assert.match(resJson.headers.get('content-type') || '', /application\/json/i)
  const spec = await resJson.json()
  assert.equal(spec.openapi, '3.1.0')

  const resMd = await fetch(`${appBaseUrl}/api/openapi?format=markdown`)
  assert.equal(resMd.status, 200)
  assert.match(resMd.headers.get('content-type') || '', /text\/markdown/i)
  const md = await resMd.text()
  assert.match(md, /# LatinaUGC Brand Agent API/)
})

test('static file handler serves index.html and blocks path traversal', async () => {
  const home = await rawGet(appBaseUrl, '/')
  assert.equal(home.status, 200)
  assert.match(home.body, /LatinaUGC Brand Agent API/)

  const traversalLiteral = await rawGet(appBaseUrl, '/../package.json')
  assert.equal(traversalLiteral.status, 403)

  const traversalEncoded = await rawGet(appBaseUrl, '/%2e%2e/package.json')
  assert.equal(traversalEncoded.status, 403)

  const traversalDeep = await rawGet(appBaseUrl, '/styles.css/../../.env')
  assert.equal(traversalDeep.status, 403)
})

test('rejects invalid, remote http, and non-allowlisted x-latinaugc-base-url headers', async () => {
  lastUpstreamRequest = null
  for (const badBaseUrl of [
    'javascript:alert(1)',
    'file:///etc/passwd',
    'not-a-url',
    'http://example.com',
    'https://evil.example',
  ]) {
    const res = await fetch(`${appBaseUrl}/api/purchases`, {
      headers: { 'x-latinaugc-base-url': badBaseUrl },
    })
    assert.equal(res.status, 400, `expected 400 for ${badBaseUrl}`)
    const body = await res.json()
    assert.equal(body.status, 400)
    assert.equal(body.ok, false)
    assert.ok(body.rateLimit && typeof body.rateLimit === 'object')
    assert.equal(body.data.error.code, 'invalid_base_url')
  }
  assert.equal(lastUpstreamRequest, null, 'disallowed base URL must never reach upstream')
})

test('does not send .env API key to an allowlisted alternate origin', async () => {
  const seenCalls = []
  const altServer = createAppServer({
    baseUrl: 'https://latinaugc.com',
    allowedOrigins: ['https://alt.latinaugc.example'],
    apiKey: TEST_ENV_KEY,
    fetchImpl: async (url, init) => {
      seenCalls.push({ url, headers: init.headers, redirect: init.redirect })
      return new Response(JSON.stringify({ items: [], nextCursor: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    },
  })
  const altBaseUrl = await listen(altServer)
  try {
    const resWithoutOverride = await fetch(`${altBaseUrl}/api/purchases`, {
      headers: { 'x-latinaugc-base-url': 'https://alt.latinaugc.example' },
    })
    assert.equal(resWithoutOverride.status, 200)
    assert.equal(seenCalls.length, 1)
    assert.equal(seenCalls[0].redirect, 'manual')
    assert.equal(
      seenCalls[0].headers.Authorization,
      undefined,
      '.env key must never be sent to a different origin'
    )

    const resWithOverride = await fetch(`${altBaseUrl}/api/purchases`, {
      headers: {
        'x-latinaugc-base-url': 'https://alt.latinaugc.example',
        'x-latinaugc-api-key': TEST_SESSION_KEY,
      },
    })
    assert.equal(resWithOverride.status, 200)
    assert.equal(seenCalls[1].headers.Authorization, `Bearer ${TEST_SESSION_KEY}`)
  } finally {
    await close(altServer)
  }
})

test('blocks upstream 3xx redirects with 502 upstream_redirect_blocked', async () => {
  const redirectServer = createAppServer({
    baseUrl: 'https://latinaugc.com',
    apiKey: TEST_ENV_KEY,
    fetchImpl: async (_url, init) => {
      assert.equal(init.redirect, 'manual')
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://evil.example/steal' },
      })
    },
  })
  const redirectBaseUrl = await listen(redirectServer)
  try {
    for (const route of [
      '/api/openapi',
      '/api/purchases',
      `/api/orders/${TEST_ORDER_ID}/videos`,
    ]) {
      const res = await fetch(`${redirectBaseUrl}${route}`)
      assert.equal(res.status, 502, `expected 502 for redirect on ${route}`)
      const body = await res.json()
      assert.equal(body.status, 502)
      assert.equal(body.ok, false)
      assert.equal(body.data.error.code, 'upstream_redirect_blocked')
    }
  } finally {
    await close(redirectServer)
  }
})

test('rejects unexpected Host headers (DNS rebinding guard) on loopback', async () => {
  const res = await rawGet(appBaseUrl, '/api/config', { Host: 'evil.example' })
  assert.equal(res.status, 403)
  const body = JSON.parse(res.body)
  assert.equal(body.error.code, 'invalid_host')

  const okLocalhost = await rawGet(appBaseUrl, '/api/config', { Host: 'localhost:3000' })
  assert.equal(okLocalhost.status, 200)
})
