import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const NODE_CLI = path.join(REPO_ROOT, 'examples/node/sync-purchases.mjs')
const PYTHON_CLI = path.join(REPO_ROOT, 'examples/python/sync_purchases.py')

const CLI_RUNNERS = [
  { name: 'node', cmd: process.execPath, args: [NODE_CLI] },
  { name: 'python', cmd: 'python3', args: [PYTHON_CLI] },
]

const ORDER_A = '11111111-1111-4111-8111-111111111111'
const ORDER_B = '22222222-2222-4222-8222-222222222222'
const HOOK_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const TEST_KEY = 'lugc_live_clitestkey12345'

let server
let baseUrl
let tempRoot
let requestLog = []
let remaining429s = 0
let failFileKey = null
let truncateFileKey = null
let secondaryServer
let secondaryBaseUrl
let secondaryAuthSeen = null

function listen(srv) {
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      resolve(`http://127.0.0.1:${addr.port}`)
    })
  })
}

function close(srv) {
  return new Promise((resolve) => srv.close(() => resolve()))
}

async function runCli(runner, cliArgs, envOverrides = {}) {
  const env = {
    ...process.env,
    LATINAUGC_API_BASE_URL: baseUrl,
    LATINAUGC_API_KEY: TEST_KEY,
    ...envOverrides,
  }
  try {
    const { stdout, stderr } = await execFileAsync(runner.cmd, [...runner.args, ...cliArgs], {
      cwd: REPO_ROOT,
      env,
      timeout: 15000,
    })
    return { code: 0, stdout, stderr }
  } catch (err) {
    return {
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: err.stdout || '',
      stderr: err.stderr || '',
    }
  }
}

before(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'latina-cli-sync-test-'))

  secondaryServer = http.createServer((req, res) => {
    secondaryAuthSeen = req.headers.authorization || null
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ items: [], nextCursor: null }))
  })
  secondaryBaseUrl = await listen(secondaryServer)

  server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    requestLog.push(url.pathname + url.search)

    if (url.pathname === '/api/v1/redirect-test') {
      res.writeHead(302, { Location: `${secondaryBaseUrl}/target` })
      res.end()
      return
    }

    if (url.pathname === '/api/v1/purchases') {
      if (remaining429s > 0) {
        remaining429s -= 1
        res.writeHead(429, {
          'Content-Type': 'application/json',
          'Retry-After': '1',
          'X-RateLimit-Limit': '60',
          'X-RateLimit-Remaining': '0',
        })
        res.end(
          JSON.stringify({
            error: 'rate_limit_exceeded',
            message: 'Slow down',
            retryAfterSeconds: 1,
          })
        )
        return
      }

      const cursor = url.searchParams.get('cursor')
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'X-RateLimit-Limit': '60',
        'X-RateLimit-Remaining': '58',
      })

      if (!cursor) {
        res.end(
          JSON.stringify({
            items: [
              {
                purchaseId: 'aaaa0001-0000-4000-8000-000000000001',
                deliverableKind: 'order_video',
                license: 'exclusive',
                orderId: ORDER_A,
                orderKind: 'custom_ugc',
                priceCents: 5000,
                creatorAlias: 'sofia_ugc',
                filename: 'clip.mp4',
                downloadUrl: `${baseUrl}/files/order-a-clip.mp4`,
              },
            ],
            nextCursor: 'page-2',
          })
        )
        return
      }

      if (cursor === 'page-2') {
        res.end(
          JSON.stringify({
            items: [
              {
                purchaseId: 'bbbb0002-0000-4000-8000-000000000002',
                deliverableKind: 'order_video',
                license: 'exclusive',
                orderId: ORDER_B,
                orderKind: 'custom_ugc',
                priceCents: 5000,
                creatorAlias: 'camila_ugc',
                filename: 'clip.mp4',
                downloadUrl: `${baseUrl}/files/order-b-clip.mp4`,
              },
              {
                purchaseId: HOOK_ID,
                deliverableKind: 'reaction_hook',
                license: 'shared',
                orderId: null,
                orderKind: null,
                catalogVideoId: 'cat-9999',
                priceCents: 360,
                creatorAlias: 'valentina_ugc',
                filename: 'hook.mp4',
                downloadUrl: `${baseUrl}/files/hook.mp4`,
              },
            ],
            nextCursor: null,
          })
        )
        return
      }
    }

    const orderMatch = url.pathname.match(/^\/api\/v1\/orders\/([^/]+)\/videos$/)
    if (orderMatch) {
      const orderId = decodeURIComponent(orderMatch[1])
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'X-RateLimit-Limit': '60',
        'X-RateLimit-Remaining': '55',
      })
      res.end(
        JSON.stringify({
          orderId,
          orderKind: 'reaction_pack_exclusive',
          status: 'completed',
          license: 'exclusive',
          productName: 'Test Pack',
          totalApprovedVideos: 2,
          videos: [
            {
              slotId: 'slot0001-0000-4000-8000-000000000001',
              slotIndex: 1,
              blockIndex: 0,
              creatorAlias: 'sofia_ugc',
              filename: 'shared_name.mp4',
              downloadUrl: `${baseUrl}/files/slot-1.mp4`,
              metadata: { emotion: 'excited', width: 1080, height: 1920, fps: 30 },
            },
            {
              slotId: 'slot0002-0000-4000-8000-000000000002',
              slotIndex: 2,
              blockIndex: 1,
              creatorAlias: 'camila_ugc',
              filename: 'shared_name.mp4',
              downloadUrl: `${baseUrl}/files/slot-2.mp4`,
              metadata: { emotion: 'curious', width: 1080, height: 1920, fps: 30 },
            },
          ],
        })
      )
      return
    }

    if (url.pathname.startsWith('/files/')) {
      const key = url.pathname.slice('/files/'.length)
      if (failFileKey && key === failFileKey) {
        res.writeHead(500, { 'Content-Type': 'text/plain' })
        res.end('boom')
        return
      }
      if (truncateFileKey && key === truncateFileKey) {
        res.writeHead(200, {
          'Content-Type': 'video/mp4',
          'Content-Length': '1000',
        })
        res.write('PARTIAL')
        setTimeout(() => res.socket?.destroy(), 10)
        return
      }
      res.writeHead(200, { 'Content-Type': 'video/mp4' })
      res.end(`VIDEO:${key}`)
      return
    }

    res.writeHead(404, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ error: { code: 'not_found', message: 'Not found' } }))
  })

  baseUrl = await listen(server)
})

after(async () => {
  await Promise.all([close(server), close(secondaryServer)])
  fs.rmSync(tempRoot, { recursive: true, force: true })
})

for (const runner of CLI_RUNNERS) {
  test(`${runner.name} CLI: multi-page sync downloads page-by-page without collisions`, async () => {
    requestLog = []
    remaining429s = 0
    failFileKey = null
    const outDir = path.join(tempRoot, `${runner.name}-multipage`)

    const res = await runCli(runner, ['--limit', '1', '--out', outDir])
    assert.equal(res.code, 0, res.stderr || res.stdout)
    assert.match(res.stdout, /Downloaded=3, skipped=0, missingUrl=0, failed=0/)

    // Verify page-by-page order: page 1 item downloads before page 2 is fetched.
    const idxPage1 = requestLog.findIndex((p) => p === '/api/v1/purchases?kind=all&limit=1')
    const idxFile1 = requestLog.findIndex((p) => p === '/files/order-a-clip.mp4')
    const idxPage2 = requestLog.findIndex((p) => p.includes('cursor=page-2'))
    assert.ok(idxPage1 >= 0 && idxFile1 > idxPage1 && idxPage2 > idxFile1, JSON.stringify(requestLog))

    const orderAPath = path.join(outDir, 'orders', ORDER_A, 'clip.mp4')
    const orderBPath = path.join(outDir, 'orders', ORDER_B, 'clip.mp4')
    const hookPath = path.join(outDir, 'hooks', `${HOOK_ID.slice(0, 8)}-hook.mp4`)

    assert.equal(fs.readFileSync(orderAPath, 'utf8'), 'VIDEO:order-a-clip.mp4')
    assert.equal(fs.readFileSync(orderBPath, 'utf8'), 'VIDEO:order-b-clip.mp4')
    assert.equal(fs.readFileSync(hookPath, 'utf8'), 'VIDEO:hook.mp4')
  })

  test(`${runner.name} CLI: retries HTTP 429 using Retry-After`, async () => {
    requestLog = []
    remaining429s = 1
    failFileKey = null
    const outDir = path.join(tempRoot, `${runner.name}-retry429`)

    const res = await runCli(runner, ['--limit', '1', '--out', outDir])
    assert.equal(res.code, 0, res.stderr || res.stdout)
    assert.match(res.stderr, /HTTP 429/)
    assert.match(res.stdout, /Downloaded=3/)
  })

  test(`${runner.name} CLI: continues on individual 500 download failure and exits 1`, async () => {
    requestLog = []
    remaining429s = 0
    failFileKey = 'order-b-clip.mp4'
    const outDir = path.join(tempRoot, `${runner.name}-partial-fail`)

    const res = await runCli(runner, ['--limit', '1', '--out', outDir])
    assert.equal(res.code, 1, `expected exit code 1, got ${res.code}`)
    assert.match(res.stderr, /\[error\].*clip\.mp4/)
    assert.match(res.stdout, /Downloaded=2, skipped=0, missingUrl=0, failed=1/)
    assert.equal(fs.existsSync(path.join(outDir, 'orders', ORDER_A, 'clip.mp4')), true)
    assert.equal(fs.existsSync(path.join(outDir, 'hooks', `${HOOK_ID.slice(0, 8)}-hook.mp4`)), true)
    assert.equal(fs.existsSync(path.join(outDir, 'orders', ORDER_B, 'clip.mp4')), false)
    failFileKey = null
  })

  test(`${runner.name} CLI: rejects truncated download and removes .part file`, async () => {
    requestLog = []
    remaining429s = 0
    failFileKey = null
    truncateFileKey = 'order-b-clip.mp4'
    const outDir = path.join(tempRoot, `${runner.name}-truncated`)

    const res = await runCli(runner, ['--limit', '1', '--out', outDir])
    truncateFileKey = null
    assert.equal(res.code, 1, `expected exit code 1, got ${res.code}`)
    assert.match(res.stderr, /\[error\].*clip\.mp4/)
    assert.match(res.stdout, /Downloaded=2, skipped=0, missingUrl=0, failed=1/)
    const brokenPath = path.join(outDir, 'orders', ORDER_B, 'clip.mp4')
    assert.equal(fs.existsSync(brokenPath), false, 'truncated download must not be saved as .mp4')
    assert.equal(fs.existsSync(`${brokenPath}.part`), false, 'partial .part file must be removed')
  })

  test(`${runner.name} CLI: --order-id downloads deliverables, deduplicates same-order names, and prints block=0`, async () => {
    requestLog = []
    remaining429s = 0
    failFileKey = null
    const outDir = path.join(tempRoot, `${runner.name}-order`)

    const dry = await runCli(runner, ['--order-id', ORDER_A, '--dry-run', '--out', outDir])
    assert.equal(dry.code, 0, dry.stderr || dry.stdout)
    assert.match(dry.stdout, /block=0/, `expected block=0 in dry-run output, got:\n${dry.stdout}`)
    assert.equal(fs.existsSync(outDir), false, '--dry-run must not create output dir or files')

    const res = await runCli(runner, ['--order-id', ORDER_A, '--out', outDir])
    assert.equal(res.code, 0, res.stderr || res.stdout)
    assert.match(res.stdout, /Downloaded=2, skipped=0, missingUrl=0, failed=0/)

    const firstFile = path.join(outDir, 'orders', ORDER_A, 'shared_name.mp4')
    const secondFile = path.join(outDir, 'orders', ORDER_A, 'shared_name_slot0002.mp4')
    assert.equal(fs.readFileSync(firstFile, 'utf8'), 'VIDEO:slot-1.mp4')
    assert.equal(fs.readFileSync(secondFile, 'utf8'), 'VIDEO:slot-2.mp4')
  })

  test(`${runner.name} CLI: --dry-run writes zero files and rejects remote plain http://`, async () => {
    const outDir = path.join(tempRoot, `${runner.name}-dryrun`)
    const dry = await runCli(runner, ['--limit', '1', '--dry-run', '--out', outDir])
    assert.equal(dry.code, 0, dry.stderr || dry.stdout)
    assert.equal(fs.existsSync(outDir), false, '--dry-run must write zero files')
    assert.match(dry.stdout, /Total deliverable\(s\): 3/)

    const badHttp = await runCli(runner, ['--dry-run'], {
      LATINAUGC_API_BASE_URL: 'http://example.com',
    })
    assert.equal(badHttp.code, 1)
    assert.match(badHttp.stderr, /https:\/\//)
  })
}

test('python CLI: strips Authorization header on cross-origin redirect', async () => {
  secondaryAuthSeen = 'SENTINEL'
  const pyCode = [
    'import importlib.util',
    `spec = importlib.util.spec_from_file_location("sync_purchases", ${JSON.stringify(PYTHON_CLI)})`,
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    `data, _ = mod.fetch_json_with_retry(${JSON.stringify(`${baseUrl}/api/v1/redirect-test`)}, ${JSON.stringify(TEST_KEY)})`,
    'print(data)',
  ].join('\n')

  const { stdout } = await execFileAsync('python3', ['-B', '-c', pyCode], {
    cwd: REPO_ROOT,
    timeout: 10000,
  })
  assert.match(stdout, /items/)
  assert.equal(secondaryAuthSeen, null, 'Authorization header must be stripped on cross-origin redirect')
})
