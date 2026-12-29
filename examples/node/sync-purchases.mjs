#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { isConfiguredApiKey, loadEnv, normalizeBaseUrl } from '../../lib/env.mjs'

loadEnv()

const VALID_KINDS = new Set(['all', 'reaction_hooks', 'orders'])
const MAX_RATE_LIMIT_RETRIES = 5

function printHelp() {
  console.log(`LatinaUGC Brand Agent API Sync CLI (Node.js)

Usage:
  node examples/node/sync-purchases.mjs [options]

Options:
  --kind <all|reaction_hooks|orders>  Filter purchases (default: all)
  --order-id <uuid>                   Fetch videos for a single order UUID instead of purchases
  --out <dir>                         Output directory for MP4 downloads (default: ./downloads)
  --limit <1..100>                    Page size for /api/v1/purchases (default: 100)
  --dry-run                           List items and metadata without downloading files
  --overwrite                         Re-download files even if they already exist locally
  --help, -h                          Show this help message

Note:
  API listing requests record server-side download audit entries even in --dry-run mode.
  Downloads are saved under orders/<orderId>/ and hooks/<shortId>-<filename> to avoid collisions.
  Remote base URLs must use https:// (plain http:// is allowed only for loopback hosts).

Environment variables (also auto-loaded from .env if present):
  LATINAUGC_API_KEY       Required Bearer key (lugc_live_...)
  LATINAUGC_API_BASE_URL  Base URL (default: https://latinaugc.com)
`)
}

function parseArgs(argv) {
  const args = {
    kind: 'all',
    orderId: null,
    outDir: './downloads',
    limit: 100,
    dryRun: false,
    overwrite: false,
    help: false,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token === '--help' || token === '-h') {
      args.help = true
    } else if (token === '--dry-run') {
      args.dryRun = true
    } else if (token === '--overwrite') {
      args.overwrite = true
    } else if (token === '--kind' && i + 1 < argv.length) {
      args.kind = argv[++i]
    } else if (token.startsWith('--kind=')) {
      args.kind = token.slice('--kind='.length)
    } else if (token === '--order-id' && i + 1 < argv.length) {
      args.orderId = argv[++i]
    } else if (token.startsWith('--order-id=')) {
      args.orderId = token.slice('--order-id='.length)
    } else if (token === '--out' && i + 1 < argv.length) {
      args.outDir = argv[++i]
    } else if (token.startsWith('--out=')) {
      args.outDir = token.slice('--out='.length)
    } else if (token === '--limit' && i + 1 < argv.length) {
      args.limit = Number(argv[++i])
    } else if (token.startsWith('--limit=')) {
      args.limit = Number(token.slice('--limit='.length))
    } else {
      throw new Error(`Unknown argument: ${token}`)
    }
  }

  if (!args.help) {
    if (!VALID_KINDS.has(args.kind)) {
      throw new Error(`Invalid --kind "${args.kind}". Expected all, reaction_hooks, or orders.`)
    }
    if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 100) {
      throw new Error(`Invalid --limit "${args.limit}". Expected an integer between 1 and 100.`)
    }
  }

  return args
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function sanitizeFilename(rawName, fallbackName) {
  const base = path.basename(String(rawName || '')).trim()
  const cleaned = base.replace(/[\0<>:"/\\|?*]+/g, '_')
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallbackName
  }
  return cleaned
}

function sanitizeSegment(rawSegment, fallback) {
  const cleaned = String(rawSegment || '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^\.+$/, '')
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback
  }
  return cleaned
}

function toShortId(rawId) {
  const cleaned = String(rawId || '')
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '')
    .slice(0, 8)
  return cleaned || 'item'
}

function insertSuffixBeforeExt(filename, suffix) {
  const ext = path.extname(filename)
  if (!ext) {
    return `${filename}_${suffix}`
  }
  const stem = filename.slice(0, -ext.length)
  return `${stem}_${suffix}${ext}`
}

function buildRelPath(item, usedPaths) {
  const shortId = toShortId(item.id)
  let folder
  let name

  if (item.deliverableKind === 'order_video') {
    const orderSegment = sanitizeSegment(item.orderId, 'unknown-order')
    folder = path.join('orders', orderSegment)
    name = item.filename
  } else {
    folder = 'hooks'
    const hasCatalogId =
      typeof item.catalogVideoId === 'string' &&
      item.catalogVideoId.length > 0 &&
      item.filename.includes(item.catalogVideoId)
    name = hasCatalogId ? item.filename : `${shortId}-${item.filename}`
  }

  let candidate = path.join(folder, name)
  if (usedPaths.has(candidate)) {
    const dedupedName = insertSuffixBeforeExt(name, shortId)
    candidate = path.join(folder, dedupedName)
    let counter = 2
    while (usedPaths.has(candidate)) {
      candidate = path.join(folder, insertSuffixBeforeExt(name, `${shortId}_${counter}`))
      counter += 1
    }
  }

  usedPaths.add(candidate)
  return candidate
}

async function fetchJsonWithRetry(url, apiKey) {
  for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt += 1) {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
      },
    })

    if (res.status === 429 && attempt < MAX_RATE_LIMIT_RETRIES) {
      let retrySeconds = Number(res.headers.get('retry-after'))
      let body = null
      try {
        body = await res.json()
      } catch {
        // Ignore parse error on retry
      }
      if (!Number.isFinite(retrySeconds) || retrySeconds <= 0) {
        retrySeconds = Number(body?.retryAfterSeconds) || 5
      }
      console.warn(
        `[rate-limit] HTTP 429 received. Sleeping ${retrySeconds}s before retry ${attempt + 1}/${MAX_RATE_LIMIT_RETRIES}...`
      )
      await sleep(retrySeconds * 1000)
      continue
    }

    const text = await res.text()
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = { raw: text }
    }

    if (!res.ok) {
      const msg =
        (typeof data?.error === 'object' ? data.error?.message : data?.message) ||
        res.statusText ||
        'Request failed'
      const code =
        (typeof data?.error === 'object' ? data.error?.code : data?.error) || `http_${res.status}`
      throw new Error(`API error (${res.status} ${code}): ${msg}`)
    }

    return { data, headers: res.headers }
  }

  throw new Error('Exceeded maximum rate-limit retries (HTTP 429).')
}

async function downloadFile(url, destinationPath) {
  const res = await fetch(url, { method: 'GET' })
  if (!res.ok || !res.body) {
    throw new Error(`Download failed (${res.status} ${res.statusText})`)
  }
  const rawLen = res.headers.get('content-length')
  const expectedLen = rawLen && /^\d+$/.test(rawLen) ? Number(rawLen) : null
  fs.mkdirSync(path.dirname(destinationPath), { recursive: true })
  const tmpPath = `${destinationPath}.part`
  const fileStream = fs.createWriteStream(tmpPath)
  try {
    await pipeline(Readable.fromWeb(res.body), fileStream)
    if (expectedLen !== null) {
      const actualSize = fs.statSync(tmpPath).size
      if (actualSize !== expectedLen) {
        throw new Error(`Incomplete download: received ${actualSize} of ${expectedLen} bytes`)
      }
    }
    fs.renameSync(tmpPath, destinationPath)
  } catch (err) {
    if (fs.existsSync(tmpPath)) {
      fs.unlinkSync(tmpPath)
    }
    throw err
  }
}

async function processItems(items, ctx) {
  for (const item of items) {
    ctx.total += 1
    const relPath = buildRelPath(item, ctx.usedPaths)
    const displayPath = relPath.split(path.sep).join('/')

    if (ctx.dryRun) {
      const status = item.downloadUrl ? 'ready' : 'no-url'
      console.log(`  [dry-run] ${displayPath} (${status}) | ${item.summary}`)
      continue
    }

    if (!item.downloadUrl) {
      ctx.missingUrl += 1
      console.log(`  [skip:no-url] ${displayPath}`)
      continue
    }

    const dest = path.resolve(ctx.outDir, relPath)
    if (!dest.startsWith(`${ctx.outDir}${path.sep}`)) {
      ctx.failed += 1
      console.error(`  [error] ${displayPath}: resolved destination escapes output directory`)
      continue
    }

    if (!ctx.overwrite && fs.existsSync(dest)) {
      ctx.skipped += 1
      console.log(`  [skip:exists] ${displayPath}`)
      continue
    }

    try {
      await downloadFile(item.downloadUrl, dest)
      ctx.downloaded += 1
      console.log(`  [downloaded] ${displayPath}`)
    } catch (err) {
      ctx.failed += 1
      console.error(`  [error] ${displayPath}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}

async function syncOrder(baseUrl, apiKey, orderId, ctx) {
  const url = new URL(`/api/v1/orders/${encodeURIComponent(orderId)}/videos`, baseUrl)
  const { data, headers } = await fetchJsonWithRetry(url.toString(), apiKey)
  const remaining = headers.get('x-ratelimit-remaining')
  const limit = headers.get('x-ratelimit-limit')
  console.log(
    `Order ${data.orderId} | kind=${data.orderKind} | status=${data.status} | license=${data.license} | product="${data.productName ?? ''}" | approved=${data.totalApprovedVideos}${remaining !== null ? ` | rate=${remaining}/${limit}` : ''}`
  )
  if (data.totalApprovedVideos === 0) {
    console.log(
      'No approved videos available yet (pending creator delivery or awaiting Wise payment on post-pay wholesale orders).'
    )
  }

  const items = (data.videos || []).map((v) => ({
    id: v.slotId,
    deliverableKind: 'order_video',
    orderId: data.orderId,
    catalogVideoId: null,
    filename: sanitizeFilename(v.filename, `order_${data.orderId}_slot_${v.slotIndex}.mp4`),
    downloadUrl: v.downloadUrl,
    summary: `slot=${v.slotIndex} block=${v.blockIndex ?? '-'} creator=${v.creatorAlias ?? '-'} emotion=${v.metadata?.emotion ?? '-'} ${v.metadata?.width ?? '?'}x${v.metadata?.height ?? '?'}@${v.metadata?.fps ?? '?'}fps`,
  }))

  await processItems(items, ctx)
}

async function syncPurchases(baseUrl, apiKey, args, ctx) {
  let cursor = null
  let page = 0

  while (true) {
    page += 1
    const url = new URL('/api/v1/purchases', baseUrl)
    url.searchParams.set('kind', args.kind)
    url.searchParams.set('limit', String(args.limit))
    if (cursor) {
      url.searchParams.set('cursor', cursor)
    }

    const { data, headers } = await fetchJsonWithRetry(url.toString(), apiKey)
    const pageItems = Array.isArray(data?.items) ? data.items : []
    const remaining = headers.get('x-ratelimit-remaining')
    const limit = headers.get('x-ratelimit-limit')
    console.log(
      `Fetched page ${page}: ${pageItems.length} item(s)${remaining !== null ? ` (rate ${remaining}/${limit})` : ''}`
    )

    const mapped = pageItems.map((item) => {
      const price = typeof item.priceCents === 'number' ? `$${(item.priceCents / 100).toFixed(2)}` : '-'
      return {
        id: item.purchaseId,
        deliverableKind: item.deliverableKind,
        orderId: item.orderId || null,
        catalogVideoId: item.catalogVideoId || null,
        filename: sanitizeFilename(item.filename, `${item.purchaseId}.mp4`),
        downloadUrl: item.downloadUrl,
        summary: `kind=${item.deliverableKind} license=${item.license} orderKind=${item.orderKind ?? '-'} price=${price} creator=${item.creatorAlias ?? '-'}`,
      }
    })

    // Download each page immediately so long syncs do not outlive 1-hour signed URLs.
    await processItems(mapped, ctx)

    if (!data?.nextCursor) {
      break
    }
    cursor = data.nextCursor
  }
}

async function main() {
  let args
  try {
    args = parseArgs(process.argv.slice(2))
  } catch (err) {
    console.error(`Error: ${err.message}`)
    process.exit(1)
  }

  if (args.help) {
    printHelp()
    return
  }

  const apiKey = (process.env.LATINAUGC_API_KEY || '').trim()
  if (!isConfiguredApiKey(apiKey)) {
    console.error(
      'Error: LATINAUGC_API_KEY is missing or still set to lugc_live_replace_me. Copy .env.example to .env and add your key from /brand/account.'
    )
    process.exit(1)
  }

  const baseUrl = normalizeBaseUrl(process.env.LATINAUGC_API_BASE_URL || 'https://latinaugc.com')
  console.log(`Target API: ${baseUrl}`)

  const outDir = path.resolve(args.outDir)
  if (!args.dryRun) {
    fs.mkdirSync(outDir, { recursive: true })
  }

  const ctx = {
    outDir,
    dryRun: args.dryRun,
    overwrite: args.overwrite,
    usedPaths: new Set(),
    total: 0,
    downloaded: 0,
    skipped: 0,
    missingUrl: 0,
    failed: 0,
  }

  if (args.orderId) {
    await syncOrder(baseUrl, apiKey, args.orderId, ctx)
  } else {
    await syncPurchases(baseUrl, apiKey, args, ctx)
  }

  console.log(`Total deliverable(s): ${ctx.total}`)
  if (args.dryRun) {
    return
  }

  console.log(
    `Finished. Downloaded=${ctx.downloaded}, skipped=${ctx.skipped}, missingUrl=${ctx.missingUrl}, failed=${ctx.failed}, outDir=${outDir}`
  )
  if (ctx.failed > 0) {
    process.exitCode = 1
  }
}

main().catch((err) => {
  console.error(`Error: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
