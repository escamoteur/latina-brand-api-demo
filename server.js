import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isConfiguredApiKey, loadEnv, maskApiKey, normalizeBaseUrl } from './lib/env.mjs'

loadEnv()

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_PUBLIC_DIR = path.join(__dirname, 'public')
const DEFAULT_ALLOWED_ORIGINS = ['https://latinaugc.com']
const EMPTY_RATE_LIMIT = { limit: null, remaining: null, reset: null, retryAfter: null }

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  })
  res.end(body)
}

function sendProxyError(res, status, code, message) {
  sendJson(res, status, {
    status,
    ok: false,
    rateLimit: { ...EMPTY_RATE_LIMIT },
    data: {
      error: {
        code,
        message,
      },
    },
  })
}

function parseIntHeader(value) {
  if (value === null || value === undefined || value === '') {
    return null
  }
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function extractRateLimit(headers) {
  const limit = parseIntHeader(headers.get('x-ratelimit-limit'))
  const remaining = parseIntHeader(headers.get('x-ratelimit-remaining'))
  const reset = parseIntHeader(headers.get('x-ratelimit-reset'))
  const retryAfter = parseIntHeader(headers.get('retry-after'))

  return { limit, remaining, reset, retryAfter }
}

function parseHostHeaderHostname(hostHeader) {
  if (typeof hostHeader !== 'string' || !hostHeader.trim()) {
    return null
  }
  try {
    return new URL(`http://${hostHeader.trim()}`).hostname.toLowerCase()
  } catch {
    return null
  }
}

function isAllowedHostHeader(hostHeader, configuredHost) {
  const hostname = parseHostHeaderHostname(hostHeader)
  if (!hostname) {
    return false
  }
  const normalizedConfigured = String(configuredHost || '').trim().toLowerCase()
  const allowedHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
  if (normalizedConfigured) {
    allowedHosts.add(normalizedConfigured)
    if (normalizedConfigured.includes(':') && !normalizedConfigured.startsWith('[')) {
      allowedHosts.add(`[${normalizedConfigured}]`)
    }
  }
  return allowedHosts.has(hostname)
}

function resolveRequestBaseUrl(req, defaultBaseUrl, allowedOrigins) {
  const override = req.headers['x-latinaugc-base-url']
  let resolved
  if (override === undefined || override === '') {
    resolved = defaultBaseUrl
  } else if (Array.isArray(override)) {
    resolved = normalizeBaseUrl(override[0])
  } else {
    resolved = normalizeBaseUrl(override)
  }

  if (!allowedOrigins.has(resolved)) {
    throw new Error(`Base URL origin is not allowed by local proxy: ${resolved}`)
  }
  return resolved
}

function resolveRequestApiKey(req, defaultApiKey, resolvedBaseUrl, defaultBaseUrl) {
  const override = req.headers['x-latinaugc-api-key']
  const rawOverride = Array.isArray(override) ? override[0] : override
  if (typeof rawOverride === 'string' && rawOverride.trim()) {
    return rawOverride.trim()
  }
  if (resolvedBaseUrl === defaultBaseUrl && isConfiguredApiKey(defaultApiKey)) {
    return defaultApiKey.trim()
  }
  return null
}

async function parseUpstreamJson(response) {
  const text = await response.text()
  if (!text) {
    return null
  }
  try {
    return JSON.parse(text)
  } catch {
    return { raw: text }
  }
}

function serveStaticFile(res, publicDir, pathname) {
  let decodedPath
  try {
    decodedPath = decodeURIComponent(pathname)
  } catch {
    sendJson(res, 400, { error: { code: 'bad_request', message: 'Invalid URL encoding' } })
    return
  }

  // Reject null bytes and explicit traversal attempts before resolving.
  if (decodedPath.includes('\0')) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Bad Request')
    return
  }

  const relative = decodedPath === '/' ? 'index.html' : decodedPath.replace(/^\/+/, '')
  const resolvedPublicDir = path.resolve(publicDir)
  const resolvedTarget = path.resolve(resolvedPublicDir, relative)

  if (
    resolvedTarget !== resolvedPublicDir &&
    !resolvedTarget.startsWith(`${resolvedPublicDir}${path.sep}`)
  ) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Forbidden')
    return
  }

  let stat
  try {
    stat = fs.statSync(resolvedTarget)
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Not Found')
    return
  }

  if (!stat.isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Not Found')
    return
  }

  const ext = path.extname(resolvedTarget).toLowerCase()
  const contentType = MIME_TYPES[ext] || 'application/octet-stream'

  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  })
  fs.createReadStream(resolvedTarget).pipe(res)
}

export function createAppServer(options = {}) {
  const defaultBaseUrl = normalizeBaseUrl(
    options.baseUrl ?? process.env.LATINAUGC_API_BASE_URL ?? 'https://latinaugc.com'
  )
  const defaultApiKey = options.apiKey ?? process.env.LATINAUGC_API_KEY ?? ''
  const defaultTestOrderId =
    (options.testOrderId ?? process.env.LATINAUGC_TEST_ORDER_ID ?? '').trim() || null
  const publicDir = options.publicDir ?? DEFAULT_PUBLIC_DIR
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const configuredHost = String(options.host ?? process.env.HOST ?? '127.0.0.1').trim()
  const shouldValidateHost = options.validateHost !== false && configuredHost !== '0.0.0.0'

  const allowedOrigins = new Set([...DEFAULT_ALLOWED_ORIGINS, defaultBaseUrl])
  if (options.allowedOrigins) {
    for (const origin of options.allowedOrigins) {
      allowedOrigins.add(normalizeBaseUrl(origin))
    }
  }

  return http.createServer(async (req, res) => {
    try {
      if (shouldValidateHost && !isAllowedHostHeader(req.headers.host, configuredHost)) {
        sendJson(res, 403, {
          error: {
            code: 'invalid_host',
            message: 'Host header is not allowed by local proxy',
          },
        })
        return
      }

      const method = req.method || 'GET'
      const rawUrl = req.url || '/'

      // Inspect raw path before URL normalization so encoded or literal ../ cannot slip past checks.
      const rawPathname = rawUrl.split('?')[0]
      if (!rawPathname.startsWith('/api/')) {
        let decodedRawPath = rawPathname
        try {
          decodedRawPath = decodeURIComponent(rawPathname)
        } catch {
          sendJson(res, 400, { error: { code: 'bad_request', message: 'Invalid URL encoding' } })
          return
        }
        if (decodedRawPath.includes('..')) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('Forbidden')
          return
        }
      }

      const url = new URL(rawUrl, 'http://localhost')

      if (method !== 'GET') {
        sendJson(res, 405, {
          error: { code: 'method_not_allowed', message: 'Only GET requests are supported' },
        })
        return
      }

      if (url.pathname === '/api/config') {
        sendJson(res, 200, {
          baseUrl: defaultBaseUrl,
          hasEnvKey: isConfiguredApiKey(defaultApiKey),
          keyPrefix: maskApiKey(defaultApiKey),
          testOrderId: defaultTestOrderId,
          allowedOrigins: Array.from(allowedOrigins),
        })
        return
      }

      if (
        url.pathname === '/api/purchases' ||
        url.pathname === '/api/openapi' ||
        /^\/api\/orders\/[^/]+\/videos$/.test(url.pathname)
      ) {
        let baseUrl
        try {
          baseUrl = resolveRequestBaseUrl(req, defaultBaseUrl, allowedOrigins)
        } catch (err) {
          sendProxyError(
            res,
            400,
            'invalid_base_url',
            err instanceof Error ? err.message : 'Invalid base URL header'
          )
          return
        }

        if (url.pathname === '/api/openapi') {
          const upstreamUrl = new URL('/api/v1/openapi', baseUrl)
          const format = url.searchParams.get('format')
          if (format) {
            upstreamUrl.searchParams.set('format', format)
          }

          let upstreamRes
          try {
            upstreamRes = await fetchImpl(upstreamUrl.toString(), {
              method: 'GET',
              redirect: 'manual',
              headers: {
                Accept:
                  format === 'markdown' || format === 'md' ? 'text/markdown' : 'application/json',
              },
            })
          } catch (err) {
            sendProxyError(
              res,
              502,
              'upstream_unreachable',
              err instanceof Error ? err.message : 'Failed to reach upstream API'
            )
            return
          }

          if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
            sendProxyError(
              res,
              502,
              'upstream_redirect_blocked',
              'Upstream redirects are not followed by the local proxy'
            )
            return
          }

          const contentType =
            upstreamRes.headers.get('content-type') ||
            (format === 'markdown' || format === 'md'
              ? 'text/markdown; charset=utf-8'
              : 'application/json; charset=utf-8')
          const body = await upstreamRes.text()
          res.writeHead(upstreamRes.status, {
            'Content-Type': contentType,
            'Cache-Control': 'private, no-store',
            'X-Content-Type-Options': 'nosniff',
          })
          res.end(body)
          return
        }

        const apiKey = resolveRequestApiKey(req, defaultApiKey, baseUrl, defaultBaseUrl)
        const upstreamHeaders = { Accept: 'application/json' }
        if (apiKey) {
          upstreamHeaders.Authorization = `Bearer ${apiKey}`
        }

        let upstreamUrl
        if (url.pathname === '/api/purchases') {
          upstreamUrl = new URL('/api/v1/purchases', baseUrl)
          for (const param of ['kind', 'limit', 'cursor']) {
            const val = url.searchParams.get(param)
            if (val !== null && val !== '') {
              upstreamUrl.searchParams.set(param, val)
            }
          }
        } else {
          const match = url.pathname.match(/^\/api\/orders\/([^/]+)\/videos$/)
          let orderId
          try {
            orderId = decodeURIComponent(match[1])
          } catch {
            sendProxyError(res, 400, 'invalid_order_id', 'Malformed order ID encoding')
            return
          }
          upstreamUrl = new URL(`/api/v1/orders/${encodeURIComponent(orderId)}/videos`, baseUrl)
        }

        let upstreamRes
        try {
          upstreamRes = await fetchImpl(upstreamUrl.toString(), {
            method: 'GET',
            redirect: 'manual',
            headers: upstreamHeaders,
          })
        } catch (err) {
          sendProxyError(
            res,
            502,
            'upstream_unreachable',
            err instanceof Error ? err.message : 'Failed to reach upstream API'
          )
          return
        }

        if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
          sendProxyError(
            res,
            502,
            'upstream_redirect_blocked',
            'Upstream redirects are not followed by the local proxy'
          )
          return
        }

        const rateLimit = extractRateLimit(upstreamRes.headers)
        const data = await parseUpstreamJson(upstreamRes)
        const passthroughHeaders = {}
        if (upstreamRes.headers.has('retry-after')) {
          passthroughHeaders['Retry-After'] = upstreamRes.headers.get('retry-after')
        }

        sendJson(
          res,
          upstreamRes.status,
          {
            status: upstreamRes.status,
            ok: upstreamRes.ok,
            rateLimit,
            data,
          },
          passthroughHeaders
        )
        return
      }

      if (url.pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: { code: 'not_found', message: 'Unknown API route' } })
        return
      }

      serveStaticFile(res, publicDir, url.pathname)
    } catch (err) {
      sendJson(res, 500, {
        error: {
          code: 'internal_error',
          message: err instanceof Error ? err.message : 'Unexpected server error',
        },
      })
    }
  })
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isMain) {
  const port = Number(process.env.PORT || 3000)
  const host = process.env.HOST || '127.0.0.1'
  const server = createAppServer({ host })

  server.listen(port, host, () => {
    const baseUrl = normalizeBaseUrl(process.env.LATINAUGC_API_BASE_URL || 'https://latinaugc.com')
    const keyInfo = maskApiKey(process.env.LATINAUGC_API_KEY)
    console.log(`LatinaUGC Brand Agent API Demo running at http://${host}:${port}`)
    console.log(`Upstream base URL: ${baseUrl}`)
    console.log(
      `Env API key: ${keyInfo ? `loaded (${keyInfo})` : 'not configured (enter a session key in the UI or set LATINAUGC_API_KEY in .env)'}`
    )
  })
}
