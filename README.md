# LatinaUGC Brand Agent API Demo & Test Suite

Official zero-dependency demo app, CLI sync scripts, and automated test suite for the **LatinaUGC Brand Agent API (`/api/v1/*`)**.

Use this repository to:
- Verify your Brand or Wholesale API key in minutes.
- Browse purchased Reaction Hooks, Reaction Packs, Custom UGC orders, and Wholesale packs in a local web UI.
- Download clean 1080p MP4 deliverables via ready-to-run Node.js, Python, or cURL scripts.
- Run automated contract and integration tests against your account.

## Prerequisites

- **Node.js 20 or newer** (check with `node -v`). No `npm install` step is needed; the project uses only Node.js built-in modules.
- **Optional:** Python 3.10+ for `examples/python/sync_purchases.py` (standard library only, no `pip install`), and `bash` + `curl` for `examples/curl/cheatsheet.sh`.

## Step-by-Step Setup

### 1. Clone the repository

```bash
git clone https://github.com/escamoteur/latina-brand-api-demo.git
cd latina-brand-api-demo
```

### 2. Create a LatinaUGC Brand API key

1. Sign in to your LatinaUGC brand account and open **Account -> API Keys** (`/brand/account`).
2. **Enable access:**
   - **Wholesale partners:** API access is enabled automatically.
   - **Standard brand accounts:** click **Request Access for API** and submit a short note. Once approved, the key creation form unlocks on `/brand/account`.
3. Enter a descriptive name (for example `Local Demo` or `Ad Ops Sync`) and click **Create API Key**.
4. Copy the generated key (`lugc_live_...`) immediately. For security, LatinaUGC hashes the key and never displays the full secret again.

### 3. Configure `.env`

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Edit `.env` and paste your key:

```dotenv
LATINAUGC_API_BASE_URL=https://latinaugc.com
LATINAUGC_API_KEY=lugc_live_your_key_here

# Optional: paste a specific order UUID to inspect in the UI and test suite
# LATINAUGC_TEST_ORDER_ID=00000000-0000-4000-8000-000000000000

PORT=3000
HOST=127.0.0.1
```

**Environment variable reference:**

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `LATINAUGC_API_KEY` | Yes (for auth calls) | none | Brand Bearer API key (`lugc_live_...`). Never commit `.env` to git. |
| `LATINAUGC_API_BASE_URL` | No | `https://latinaugc.com` | Target LatinaUGC server origin (`https://` required for remote hosts; `http://` allowed only for loopback). |
| `LATINAUGC_TEST_ORDER_ID` | No | none | Optional order UUID pre-filled in the UI and verified during `npm run test:live`. |
| `PORT` | No | `3000` | Local HTTP port for `npm start`. |
| `HOST` | No | `127.0.0.1` | Local bind address. Keep `127.0.0.1` unless exposing on a trusted private network/tailnet. |

### 4. Verify your setup

Run the offline self-tests first (no API key required):

```bash
npm test
```

Then run the live contract tests against your API key:

```bash
npm run test:live
```

What `npm run test:live` verifies:
- `GET /api/v1/openapi` (OpenAPI 3.1.0 JSON) and `?format=markdown` (Markdown Agent Guide).
- Unauthenticated and invalid keys return HTTP `401`.
- Malformed `kind`, `limit`, and `cursor` parameters return HTTP `400`.
- `GET /api/v1/purchases` returns valid schema, `Cache-Control: private, no-store`, `X-RateLimit-*` headers, kind filtering, and duplicate-free cursor pagination.
- `GET /api/v1/orders/:orderId/videos` returns `404` for an unknown UUID and `200` for your `LATINAUGC_TEST_ORDER_ID` (or the first order found in purchases).
- Signed R2 download URL reachability (`HEAD` / byte-range check returning `200`/`206`).

### 5. Launch the interactive Demo Web UI

```bash
npm start
```

Open `http://127.0.0.1:3000` in your browser.

The demo UI has three tabs:
1. **Purchases Explorer (`GET /api/v1/purchases`):** Filter by `All`, `Reaction Hooks`, or `Orders / Wholesale`, paginate with microsecond cursors, preview clean MP4s inline, download files, inspect raw JSON, or click **Inspect Order ->** on any order clip.
2. **Order & Wholesale Lookup (`GET /api/v1/orders/:orderId/videos`):** Enter any order UUID (or pick one discovered from Purchases) to view order metadata, approved clips, a copyable `curl` command, and Wise post-pay status.
3. **API Docs & Agent Spec (`GET /api/v1/openapi`):** Fetch, copy, or download the live Markdown Agent Guide (ready to hand to Claude Code, Cursor, or Antigravity) or OpenAPI 3.1.0 JSON.

You can also click **Ping / Check Auth** in the top bar to test connectivity and inspect your remaining rate-limit budget.

## CLI Sync Examples

Both the Node.js and Python scripts:
- Download **page-by-page** so long syncs never outlive 1-hour signed download URLs.
- Retry HTTP `429` automatically using the `Retry-After` header.
- Verify `Content-Length` before moving `.part` files into place (preventing truncated MP4s from being saved as complete).
- Save into **collision-free paths**:
  - Order deliverables: `<out>/orders/<orderId>/<filename>` (with `_<shortId>` inserted if two slots share a filename).
  - Reaction Hooks: `<out>/hooks/<shortPurchaseId>-<filename>` (unless the filename already contains the catalog ID).
- Continue past individual download errors, print a summary, and exit with status `1` if any file failed.

### Node.js (zero dependencies)

```bash
# Dry-run: list all purchased deliverables without downloading files
npm run demo:purchases

# Dry-run: list order / wholesale deliverables only
npm run demo:order

# Download all Reaction Hooks into ./downloads
node examples/node/sync-purchases.mjs --kind reaction_hooks --out ./downloads

# Preview or download a specific Custom UGC, Reaction Pack, or Wholesale order
node examples/node/sync-purchases.mjs --order-id <ORDER_UUID> --dry-run
node examples/node/sync-purchases.mjs --order-id <ORDER_UUID> --out ./downloads

# Show all CLI flags
node examples/node/sync-purchases.mjs --help
```

### Python 3 (standard library only)

```bash
python3 examples/python/sync_purchases.py --dry-run
python3 examples/python/sync_purchases.py --kind orders --out ./downloads
python3 examples/python/sync_purchases.py --order-id <ORDER_UUID> --out ./downloads
python3 examples/python/sync_purchases.py --help
```

### cURL Cheatsheet

```bash
export LATINAUGC_API_KEY="lugc_live_your_key_here"
export LATINAUGC_API_BASE_URL="https://latinaugc.com"

./examples/curl/cheatsheet.sh
# Or inspect a specific order:
./examples/curl/cheatsheet.sh <ORDER_UUID>
```

## API Reference Summary

| Endpoint | Auth | Description |
| --- | --- | --- |
| `GET /api/v1/openapi` | None | OpenAPI 3.1.0 JSON (`?format=markdown` returns the Markdown Agent Guide). |
| `GET /api/v1/purchases` | Bearer | Paginated completed purchases (`kind=all\|reaction_hooks\|orders`, `limit=1..100`, `cursor`). |
| `GET /api/v1/orders/:orderId/videos` | Bearer | Order metadata and all approved brand-deliverable videos for a brand-owned order UUID. |

### Rate limits, signed URLs, and audit logs
- **Rate limit:** `60 requests / minute` sliding window per API key. Responses include `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset` (Unix epoch seconds). Exceeding the limit returns HTTP `429` with `Retry-After` and JSON `{ "error": "rate_limit_exceeded", "message": "...", "retryAfterSeconds": <int> }`.
- **Signed URL lifetime:** Every `downloadUrl` is a clean pre-signed R2 URL valid for **3600 seconds (1 hour)**. Re-query the API to refresh expired URLs.
- **Caching:** Every response sets `Cache-Control: private, no-store`.
- **Download audit log:** Calling `/api/v1/orders/:orderId/videos` or `/api/v1/purchases` for approved order videos records server-side download audit entries even when running CLI scripts with `--dry-run`.

### Wholesale Post-Pay (Wise) Behavior
For B2B wholesale orders using post-pay Wise settlement:
- Before Wise payment is confirmed, `GET /api/v1/orders/:orderId/videos` returns HTTP `200` with `totalApprovedVideos: 0` and `videos: []`, and `GET /api/v1/purchases` omits unpaid clips.
- Once Wise payment is confirmed, all approved brand-deliverable clips unlock immediately across both endpoints with clean 1-hour signed download URLs.

## Security Notes

- **Never commit `.env`:** `.gitignore` excludes `.env` and `downloads/`.
- **Loopback default:** `server.js` binds to `127.0.0.1` and enforces a `Host` header check (DNS rebinding guard) unless you explicitly set `HOST=0.0.0.0` on a trusted private network.
- **Key isolation:** `/api/config` returns only a masked key prefix (`lugc_live_12345678...`) to the browser, and `server.js` never sends your `.env` key to any origin other than the configured `LATINAUGC_API_BASE_URL`.
- **No redirect forwarding:** The local proxy blocks upstream `3xx` redirects (`redirect: 'manual'`), and both CLIs refuse plain `http://` for remote hosts (and strip `Authorization` on cross-origin redirects).

## Troubleshooting

- **`401 unauthorized`:** Confirm your key starts with `lugc_live_`, has not been revoked in `/brand/account`, and that API access is enabled for your brand (automatic for wholesale partners).
- **`404 not_found` on `/api/v1/orders/:orderId/videos`:** Check that the UUID matches an order owned by the same brand as the API key.
- **`totalApprovedVideos: 0`:** The order is either still in production/review or (for post-pay Wise wholesale) awaiting payment confirmation.
- **Expired download URL (`403` from storage):** Signed URLs expire after 1 hour; re-run the API call to get fresh URLs.
