# LatinaUGC Brand Agent API

**Programmatic creative pipelines for brands, agencies, and AI coding agents.**

The **LatinaUGC Brand Agent API (`/api/v1/*`)** lets your scripts, FFmpeg/Remotion assemblers, ad-ops pipelines, or AI coding agents (Claude Code, Cursor, Antigravity) pull clean, watermark-free 1080p vertical MP4s and structured English metadata straight from your LatinaUGC account with zero manual browser downloads.

This repository serves two purposes:
1. **Complete API Introduction & Reference** (below) covering authentication, endpoints, response shapes, pagination, rate limits, and AI agent setup.
2. **Ready-to-Run Demo App, CLI Sync Scripts & Test Suite** (zero external npm dependencies; plain Node.js 20+ and Python 3 stdlib) so you can verify your API key and start downloading clips in under two minutes.

---

## Table of Contents

- [What You Can Fetch](#what-you-can-fetch)
- [How It Works](#how-it-works)
- [Using With AI Coding Agents](#using-with-ai-coding-agents)
- [API Reference](#api-reference)
  - [Authentication & Rate Limits](#authentication--rate-limits)
  - [GET /api/v1/purchases](#1-get-apiv1purchases)
  - [GET /api/v1/orders/:orderId/videos](#2-get-apiv1ordersorderidvideos)
  - [GET /api/v1/openapi](#3-get-apiv1openapi)
  - [Error Responses](#error-responses)
  - [Wholesale Post-Pay (Wise) Behavior](#wholesale-post-pay-wise-behavior)
- [Quick Start: Setup, Demo UI & Test Suite](#quick-start-setup-demo-ui--test-suite)
- [CLI Sync Scripts (Node.js, Python, cURL)](#cli-sync-scripts-nodejs-python-curl)
- [Security Defaults](#security-defaults)
- [Troubleshooting](#troubleshooting)

---

## What You Can Fetch

Every deliverable owned by your brand is available through one unified read API with 1-hour signed clean R2 download URLs:

| Deliverable Type | Source in LatinaUGC | `deliverableKind` | Key Metadata Returned |
| --- | --- | --- | --- |
| **Instant Reaction Hooks** | Self-serve curated clips bought in `/library` | `"reaction_hook"` | `contentType`, `emotion`, `durationSeconds`, `aspectRatio`, `width`, `height`, `description`, `sceneDescription`, `sceneActivity`, `creatorAlias`, `license` |
| **Fresh Reaction Packs** | Bespoke shared or exclusive silent hook packs | `"order_video"` | `orderId`, `orderKind` (`reaction_pack_shared` / `reaction_pack_exclusive`), `productName`, `slotIndex`, `blockIndex`, `emotion`, `width`, `height`, `fps`, `creatorAlias` |
| **Custom UGC Orders** | Approved spoken creator deliverables | `"order_video"` | `orderId`, `orderKind` (`custom_ugc`), `productName`, `slotIndex`, `emotion`, `width`, `height`, `fps`, `creatorAlias` |
| **B2B Wholesale Packs** | Multi-creator exclusive wholesale packs | `"order_video"` | Same structured fields as packs, scoped strictly to your brand deliverables (internal catalog extensions are never exposed) |

---

## How It Works

```text
1. Purchase videos or approve an order on https://latinaugc.com
        |
        v
2. Create a scoped Bearer API key (lugc_live_...) in /brand/account
        |
        v
3. Query GET /api/v1/purchases or GET /api/v1/orders/:orderId/videos
        |
        v
4. Stream clean 1080p MP4s via 1-hour signed R2 URLs into your pipeline
```

1. **Get API access:**
   - **Wholesale partners:** API access is enabled automatically.
   - **Standard brand accounts:** Open `/brand/account` -> **API Keys**, click **Request Access for API**, and submit a short note about your pipeline. Once approved, key creation unlocks on the same page.
2. **Create a key:** Name your key (for example `Remotion Pipeline` or `Local Demo`) and copy the `lugc_live_...` secret shown once at creation. LatinaUGC stores only the SHA-256 hash; lost keys can be revoked and replaced anytime (up to 10 active keys per brand).
3. **Pull deliverables:** Call `/api/v1/purchases` to sync everything your brand owns with microsecond cursor pagination, or call `/api/v1/orders/:orderId/videos` to pull all approved clips for a single order.

---

## Using With AI Coding Agents

LatinaUGC serves live, machine-readable specs with no authentication required so you can hand them straight to **Claude Code**, **Cursor**, or **Antigravity**:

- **Markdown Agent Guide:** `https://latinaugc.com/api/v1/openapi?format=markdown`
- **OpenAPI 3.1.0 JSON:** `https://latinaugc.com/api/v1/openapi`

You can also download either file with one click from **Account -> API Keys** (`/brand/account`).

Example prompt for your coding agent:

```text
Read https://latinaugc.com/api/v1/openapi?format=markdown and write a script using
LATINAUGC_API_KEY from the environment to fetch my purchased "surprised" reaction
hooks and assemble them into our Remotion / FFmpeg pipeline.
```

---

## API Reference

**Base URL:** `https://latinaugc.com`

### Authentication & Rate Limits

Pass your brand API key in the `Authorization` header on every authenticated request:

```http
Authorization: Bearer lugc_live_...
```

- **Brand isolation:** Every key is strictly scoped to a single brand. Requesting another brand's order returns `404 not_found`.
- **Rate limit:** `60 requests / minute` sliding window per API key. Every authenticated response returns:
  - `X-RateLimit-Limit`: `60`
  - `X-RateLimit-Remaining`: requests left in the current window
  - `X-RateLimit-Reset`: Unix epoch timestamp (seconds)
- **Throttled (`429 Too Many Requests`):** Includes `Retry-After` (seconds) and JSON:
  ```json
  {
    "error": "rate_limit_exceeded",
    "message": "Too many requests for this API key. Retry shortly.",
    "retryAfterSeconds": 12
  }
  ```
- **Caching:** All endpoints return `Cache-Control: private, no-store`.
- **Signed download URLs:** Every `downloadUrl` is a clean pre-signed R2 URL valid for **3600 seconds (1 hour)**. Download page-by-page or re-query the endpoint if a URL expires.
- **Download audit log:** Requesting signed URLs for approved order videos records server-side download audit entries (even when running CLI examples with `--dry-run`).

---

### 1. `GET /api/v1/purchases`

Returns completed purchases owned by the authenticated brand, ordered newest-first using microsecond keyset pagination so batch-settled orders never skip or duplicate rows.

#### Query Parameters

| Parameter | Type | Default | Description |
| --- | --- | --- | --- |
| `kind` | `all` \| `reaction_hooks` \| `orders` | `all` | Filter to catalog Reaction Hooks, order deliverables, or both. |
| `limit` | integer (`1` to `100`) | `50` | Maximum items returned per page. |
| `cursor` | string | none | Opaque microsecond cursor returned as `nextCursor` (`YYYY-MM-DDTHH:MM:SS.uuuuuuZ\|<uuid>`). |

#### Example Request

```bash
curl -sS -H "Authorization: Bearer $LATINAUGC_API_KEY" \
  "https://latinaugc.com/api/v1/purchases?kind=all&limit=2"
```

#### Example Response (`200 OK`)

```json
{
  "items": [
    {
      "purchaseId": "99999999-9999-4999-8999-999999999901",
      "deliverableKind": "reaction_hook",
      "license": "shared",
      "purchasedAt": "2026-12-12T18:30:00.123Z",
      "priceCents": 360,
      "catalogVideoId": "77777777-7777-4777-8777-777777777701",
      "orderId": null,
      "orderKind": null,
      "slotIndex": null,
      "creatorAlias": "sofia_ugc",
      "filename": "sofia_ugc_hook_77777777.mp4",
      "downloadUrl": "https://...signed-r2-url...",
      "downloadUrlExpiresInSeconds": 3600,
      "metadata": {
        "contentType": "reactions",
        "emotion": "surprised",
        "durationSeconds": 8,
        "aspectRatio": "9:16",
        "width": 1080,
        "height": 1920,
        "description": "Creator reacts with surprise while looking at her phone",
        "sceneDescription": "Bright kitchen counter close-up",
        "sceneActivity": "Looking down at phone then up at camera"
      }
    },
    {
      "purchaseId": "99999999-9999-4999-8999-999999999902",
      "deliverableKind": "order_video",
      "license": "exclusive",
      "purchasedAt": "2026-12-12T18:25:00.000Z",
      "priceCents": 350,
      "catalogVideoId": null,
      "orderId": "88888888-8888-4888-8888-888888888801",
      "orderKind": "reaction_pack_exclusive",
      "slotIndex": 1,
      "creatorAlias": "sofia_ugc",
      "filename": "glow-serum-video-2-sofia_ugc.mp4",
      "downloadUrl": "https://...signed-r2-url...",
      "downloadUrlExpiresInSeconds": 3600,
      "metadata": {
        "productName": "Glow Serum",
        "blockIndex": 0,
        "emotion": "surprised",
        "width": 1080,
        "height": 1920,
        "fps": 30
      }
    }
  ],
  "nextCursor": "2026-12-12T18:25:00.000000Z|99999999-9999-4999-8999-999999999902"
}
```

Pass `nextCursor` as `?cursor=<nextCursor>` until `nextCursor` is `null`.

---

### 2. `GET /api/v1/orders/:orderId/videos`

Returns the order summary and every approved clean brand-deliverable video for a single Custom UGC, Reaction Pack, or Wholesale order owned by your brand.

#### Example Request

```bash
curl -sS -H "Authorization: Bearer $LATINAUGC_API_KEY" \
  "https://latinaugc.com/api/v1/orders/88888888-8888-4888-8888-888888888801/videos"
```

#### Example Response (`200 OK`)

```json
{
  "orderId": "88888888-8888-4888-8888-888888888801",
  "orderKind": "reaction_pack_exclusive",
  "status": "completed",
  "productName": "Glow Serum",
  "license": "exclusive",
  "totalApprovedVideos": 50,
  "videos": [
    {
      "slotId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb0",
      "slotIndex": 0,
      "blockIndex": 0,
      "creatorAlias": "sofia_ugc",
      "filename": "glow-serum-video-1-sofia_ugc.mp4",
      "downloadUrl": "https://...signed-r2-url...",
      "downloadUrlExpiresInSeconds": 3600,
      "approvedAt": "2026-12-12T18:25:00.000Z",
      "metadata": {
        "emotion": "surprised",
        "width": 1080,
        "height": 1920,
        "fps": 30
      }
    }
  ]
}
```

---

### 3. `GET /api/v1/openapi`

Public (no Bearer token needed):
- `GET https://latinaugc.com/api/v1/openapi`: OpenAPI 3.1.0 JSON spec.
- `GET https://latinaugc.com/api/v1/openapi?format=markdown`: Markdown Agent Guide with copy-paste Node.js, Python, and cURL snippets.

---

### Error Responses

Standard errors (`400`, `401`, `403`, `404`, `500`) return:

```json
{
  "error": {
    "code": "unauthorized",
    "message": "Valid Bearer API key required"
  }
}
```

| HTTP Status | `error.code` (or `error`) | Meaning |
| --- | --- | --- |
| `400` | `invalid_query` / `invalid_cursor` | Invalid `kind`, `limit` outside `1..100`, or malformed `cursor`. |
| `401` | `unauthorized` | Missing, malformed, or revoked Bearer key, or API access not enabled on the brand. |
| `404` | `not_found` | Order UUID does not exist or belongs to another brand. |
| `429` | `rate_limit_exceeded` | Exceeded 60 requests / minute; wait `Retry-After` seconds before retrying. |
| `500` | `internal_error` | Temporary server failure; safe to retry with backoff. |

---

### Wholesale Post-Pay (Wise) Behavior

For B2B wholesale orders settled via Wise bank transfer:
- **Before Wise payment confirmation:** `GET /api/v1/orders/:orderId/videos` returns HTTP `200` with `totalApprovedVideos: 0` and `videos: []`, and `GET /api/v1/purchases` omits unpaid clips.
- **After Wise payment confirmation:** All approved brand-deliverable clips unlock immediately across both endpoints with clean 1-hour signed download URLs, even if unrelated catalog piggyback clips are still filming.

---

## Quick Start: Setup, Demo UI & Test Suite

### Prerequisites

- **Node.js 20 or newer** (`node -v`). No `npm install` required; this repo has zero external dependencies.
- **Optional:** Python 3.10+ for the Python sync script (standard library only, no `pip install`), and `bash` + `curl` for the shell cheatsheet.

### 1. Clone and configure `.env`

```bash
git clone https://github.com/escamoteur/latina-brand-api-demo.git
cd latina-brand-api-demo
cp .env.example .env
```

Edit `.env` and add your `lugc_live_...` key from `https://latinaugc.com/brand/account`:

```dotenv
LATINAUGC_API_BASE_URL=https://latinaugc.com
LATINAUGC_API_KEY=lugc_live_your_key_here

# Optional: paste an order UUID to pre-fill in the UI and test suite
# LATINAUGC_TEST_ORDER_ID=00000000-0000-4000-8000-000000000000

PORT=3000
HOST=127.0.0.1
```

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `LATINAUGC_API_KEY` | Yes (for live calls) | none | Brand Bearer API key (`lugc_live_...`). Never commit `.env`. |
| `LATINAUGC_API_BASE_URL` | No | `https://latinaugc.com` | Upstream LatinaUGC origin (`https://` required for remote hosts; `http://` allowed only for loopback). |
| `LATINAUGC_TEST_ORDER_ID` | No | none | Optional order UUID pre-filled in the UI and checked in `npm run test:live`. |
| `PORT` | No | `3000` | Local HTTP port for `npm start`. |
| `HOST` | No | `127.0.0.1` | Local bind host. Keep `127.0.0.1` unless exposing on a trusted private network/tailnet. |

### 2. Run the automated tests

```bash
# Offline test suite (local proxy security + Node & Python CLI suites; no API key required)
npm test

# Live contract & integration test suite against your configured LATINAUGC_API_BASE_URL + key
npm run test:live
```

`npm run test:live` verifies OpenAPI JSON/Markdown, `401` unauthenticated/invalid key rejection, `400` validation, `200` purchases schema + `X-RateLimit-*` headers, kind filters, duplicate-free cursor pagination, `404` unknown order handling, `200` order video lookup, and signed R2 URL reachability. Authenticated tests skip cleanly if `LATINAUGC_API_KEY` is unset.

### 3. Launch the interactive Demo Web UI

```bash
npm start
```

Open `http://127.0.0.1:3000` in your browser:
- **Top connection bar:** Click **Ping / Check Auth** to test your key and view live `X-RateLimit-Remaining` and reset countdown. Optional in-memory session key override (never saved to `localStorage` or URLs).
- **Purchases Explorer:** Filter by `All`, `Reaction Hooks`, or `Orders / Wholesale`, step through cursor pages, search loaded metadata, preview clean MP4s inline, download files, inspect raw JSON, or jump straight to **Inspect Order ->**.
- **Order & Wholesale Lookup:** Paste any order UUID (or click a discovered order chip) to inspect approved deliverables, Wise post-pay status, and a copy-paste `curl` command.
- **API Docs & Agent Spec:** View, copy, or download the live Markdown Agent Guide or OpenAPI 3.1 JSON.

---

## CLI Sync Scripts (Node.js, Python, cURL)

Both CLI downloaders are built for real creative pipelines:
- **Page-by-page downloads:** Files download as each page arrives so long syncs never outlive 1-hour signed URLs.
- **Automatic rate-limit retries:** Respects HTTP `429` + `Retry-After`.
- **Truncation protection:** Writes to `.part`, checks `Content-Length`, and deletes partial files on mid-stream disconnect so corrupt MP4s are never saved as complete.
- **Collision-free output layout:**
  - Order deliverables: `<out>/orders/<orderId>/<filename>` (deduplicates same-order collisions with `_<shortId>`).
  - Reaction Hooks: `<out>/hooks/<shortPurchaseId>-<filename>` (unless the filename already contains the catalog video ID).
- **Resilient batch exit:** Logs individual failures, finishes remaining downloads, prints a final summary, and exits `1` if any download failed.

### Node.js (zero dependencies)

```bash
# Dry-run: list all purchased deliverables without writing files
npm run demo:purchases

# Dry-run: list order / wholesale deliverables only
npm run demo:order

# Download all Reaction Hooks into ./downloads
node examples/node/sync-purchases.mjs --kind reaction_hooks --out ./downloads

# Preview or download a specific Custom UGC, Reaction Pack, or Wholesale order
node examples/node/sync-purchases.mjs --order-id <ORDER_UUID> --dry-run
node examples/node/sync-purchases.mjs --order-id <ORDER_UUID> --out ./downloads

# Full CLI usage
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

---

## Security Defaults

- **Never commit `.env`:** `.gitignore` excludes `.env` and `downloads/`.
- **Loopback bind + DNS rebinding guard:** `server.js` binds to `127.0.0.1` by default and rejects unexpected `Host` headers (`403`) unless you explicitly opt in to `HOST=0.0.0.0`.
- **Scoped `.env` key:** `/api/config` returns only a masked prefix (`lugc_live_12345678...`) to the browser, and `server.js` never sends your `.env` key to any origin other than the configured `LATINAUGC_API_BASE_URL`.
- **No redirect credential leaks:** `server.js` sets `redirect: 'manual'` (blocking `3xx` redirects with `502`), and both CLIs refuse plain `http://` on remote hosts and strip `Authorization` across cross-origin redirects.

---

## Troubleshooting

| Symptom | Likely Cause & Fix |
| --- | --- |
| `401 unauthorized` | Confirm your key starts with `lugc_live_`, is not revoked in `/brand/account`, and API access is enabled on your brand (automatic for wholesale partners). |
| `404 not_found` on order lookup | Verify the UUID belongs to the same brand account that owns the API key. |
| `totalApprovedVideos: 0` | Clips are still filming/in review, or a post-pay Wise wholesale order is awaiting payment confirmation. |
| `403` when downloading an MP4 | Signed R2 URLs expire after 3600 seconds (1 hour). Re-query the API to fetch fresh signed URLs. |
| `429 rate_limit_exceeded` | Wait `Retry-After` seconds (the included Node and Python CLIs handle this automatically). |
