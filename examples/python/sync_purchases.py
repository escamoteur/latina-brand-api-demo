#!/usr/bin/env python3
"""Zero-dependency Python 3 sync CLI for the LatinaUGC Brand Agent API (/api/v1/*)."""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

MAX_RATE_LIMIT_RETRIES = 5
INVALID_FILENAME_RE = re.compile(r'[\x00<>:"/\\|?*]+')
INVALID_SEGMENT_RE = re.compile(r"[^A-Za-z0-9._-]+")
SHORT_ID_RE = re.compile(r"[^A-Za-z0-9_-]+")
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1"}


def _url_origin(url: str) -> tuple[str, str, int | None]:
    parsed = urllib.parse.urlparse(url)
    scheme = parsed.scheme.lower()
    host = (parsed.hostname or "").lower()
    port = parsed.port
    if port is None:
        if scheme == "https":
            port = 443
        elif scheme == "http":
            port = 80
    return (scheme, host, port)


class _StripAuthRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Strip Authorization header when a redirect crosses origins."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        new_req = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new_req is None:
            return None
        resolved_new_url = urllib.parse.urljoin(req.full_url, newurl)
        if _url_origin(req.full_url) != _url_origin(resolved_new_url):
            new_req.remove_header("Authorization")
            for hdr_map in (new_req.headers, new_req.unredirected_hdrs):
                for key in list(hdr_map.keys()):
                    if key.lower() == "authorization":
                        del hdr_map[key]
        return new_req


_API_OPENER = urllib.request.build_opener(_StripAuthRedirectHandler())


def load_dotenv(env_path: Path) -> None:
    """Load key=value pairs from .env without overwriting existing environment vars."""
    if not env_path.is_file():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, raw_value = line.split("=", 1)
        key = key.strip()
        if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", key):
            continue
        value = raw_value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ('"', "'"):
            value = value[1:-1]
        if key not in os.environ:
            os.environ[key] = value


def is_configured_key(key: str) -> bool:
    trimmed = key.strip()
    return bool(trimmed) and trimmed != "lugc_live_replace_me"


def normalize_base_url(raw_url: str) -> str:
    candidate = raw_url.strip() or "https://latinaugc.com"
    parsed = urllib.parse.urlparse(candidate)
    scheme = parsed.scheme.lower()
    hostname = (parsed.hostname or "").lower()
    if scheme not in ("http", "https") or not hostname:
        raise ValueError(f"Invalid LATINAUGC_API_BASE_URL: {candidate}")
    if scheme == "http" and hostname not in LOOPBACK_HOSTS:
        raise ValueError("Remote base URLs must use https://")
    port = parsed.port
    host_display = f"[{hostname}]" if ":" in hostname else hostname
    netloc = f"{host_display}:{port}" if port is not None else host_display
    return f"{scheme}://{netloc}"


def sanitize_filename(raw_name: str | None, fallback: str) -> str:
    base = Path(str(raw_name or "")).name.strip()
    cleaned = INVALID_FILENAME_RE.sub("_", base)
    if not cleaned or cleaned in (".", ".."):
        return fallback
    return cleaned


def sanitize_segment(raw_segment: str | None, fallback: str) -> str:
    cleaned = INVALID_SEGMENT_RE.sub("_", str(raw_segment or "").strip()).strip(".")
    if not cleaned or cleaned in (".", ".."):
        return fallback
    return cleaned


def to_short_id(raw_id: str | None) -> str:
    cleaned = SHORT_ID_RE.sub("", str(raw_id or "").strip())[:8]
    return cleaned or "item"


def insert_suffix_before_ext(filename: str, suffix: str) -> str:
    path = Path(filename)
    if not path.suffix:
        return f"{filename}_{suffix}"
    stem = filename[: -len(path.suffix)]
    return f"{stem}_{suffix}{path.suffix}"


def build_rel_path(item: dict, used_paths: set[str]) -> Path:
    short_id = to_short_id(item.get("id"))
    base_name = item["filename"]

    if item.get("deliverableKind") == "order_video":
        order_segment = sanitize_segment(item.get("orderId"), "unknown-order")
        folder = Path("orders") / order_segment
        name = base_name
    else:
        folder = Path("hooks")
        catalog_id = item.get("catalogVideoId")
        has_catalog_id = isinstance(catalog_id, str) and bool(catalog_id) and catalog_id in base_name
        name = base_name if has_catalog_id else f"{short_id}-{base_name}"

    candidate = folder / name
    key = candidate.as_posix()
    if key in used_paths:
        candidate = folder / insert_suffix_before_ext(name, short_id)
        key = candidate.as_posix()
        counter = 2
        while key in used_paths:
            candidate = folder / insert_suffix_before_ext(name, f"{short_id}_{counter}")
            key = candidate.as_posix()
            counter += 1

    used_paths.add(key)
    return candidate


def fetch_json_with_retry(url: str, api_key: str) -> tuple[dict, dict[str, str]]:
    for attempt in range(MAX_RATE_LIMIT_RETRIES + 1):
        req = urllib.request.Request(
            url,
            method="GET",
            headers={
                "Authorization": f"Bearer {api_key}",
                "Accept": "application/json",
            },
        )
        try:
            with _API_OPENER.open(req, timeout=60) as resp:
                raw = resp.read().decode("utf-8")
                headers = {k.lower(): v for k, v in resp.headers.items()}
                return json.loads(raw) if raw else {}, headers
        except urllib.error.HTTPError as exc:
            headers = {k.lower(): v for k, v in exc.headers.items()}
            raw = exc.read().decode("utf-8", errors="replace")
            try:
                body = json.loads(raw) if raw else {}
            except json.JSONDecodeError:
                body = {"raw": raw}

            if exc.code == 429 and attempt < MAX_RATE_LIMIT_RETRIES:
                retry_after = headers.get("retry-after")
                try:
                    sleep_s = int(retry_after) if retry_after else int(body.get("retryAfterSeconds", 5))
                except (TypeError, ValueError):
                    sleep_s = 5
                sleep_s = max(1, sleep_s)
                print(
                    f"[rate-limit] HTTP 429 received. Sleeping {sleep_s}s before retry "
                    f"{attempt + 1}/{MAX_RATE_LIMIT_RETRIES}...",
                    file=sys.stderr,
                )
                time.sleep(sleep_s)
                continue

            err = body.get("error")
            if isinstance(err, dict):
                code = err.get("code", f"http_{exc.code}")
                msg = err.get("message", exc.reason)
            else:
                code = err or f"http_{exc.code}"
                msg = body.get("message", exc.reason)
            raise RuntimeError(f"API error ({exc.code} {code}): {msg}") from exc

    raise RuntimeError("Exceeded maximum rate-limit retries (HTTP 429).")


def download_file(url: str, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = destination.with_suffix(destination.suffix + ".part")
    req = urllib.request.Request(url, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=120) as resp, tmp_path.open("wb") as handle:
            raw_len = resp.headers.get("Content-Length")
            expected_len = int(raw_len) if raw_len and raw_len.isdigit() else None
            bytes_written = 0
            while True:
                chunk = resp.read(1024 * 1024)
                if not chunk:
                    break
                handle.write(chunk)
                bytes_written += len(chunk)
        if expected_len is not None and bytes_written != expected_len:
            raise RuntimeError(
                f"Incomplete download: received {bytes_written} of {expected_len} bytes"
            )
        tmp_path.replace(destination)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink()
        raise


def process_items(items: list[dict], ctx: dict) -> None:
    out_dir: Path = ctx["out_dir"]
    used_paths: set[str] = ctx["used_paths"]

    for item in items:
        ctx["total"] += 1
        rel_path = build_rel_path(item, used_paths)
        display_path = rel_path.as_posix()

        if ctx["dry_run"]:
            status = "ready" if item["downloadUrl"] else "no-url"
            print(f"  [dry-run] {display_path} ({status}) | {item['summary']}")
            continue

        if not item["downloadUrl"]:
            ctx["missing_url"] += 1
            print(f"  [skip:no-url] {display_path}")
            continue

        dest = (out_dir / rel_path).resolve()
        if not dest.is_relative_to(out_dir):
            ctx["failed"] += 1
            print(
                f"  [error] {display_path}: resolved destination escapes output directory",
                file=sys.stderr,
            )
            continue

        if not ctx["overwrite"] and dest.exists():
            ctx["skipped"] += 1
            print(f"  [skip:exists] {display_path}")
            continue

        try:
            download_file(item["downloadUrl"], dest)
            ctx["downloaded"] += 1
            print(f"  [downloaded] {display_path}")
        except Exception as exc:
            ctx["failed"] += 1
            print(f"  [error] {display_path}: {exc}", file=sys.stderr)


def sync_order(base_url: str, api_key: str, order_id: str, ctx: dict) -> None:
    encoded = urllib.parse.quote(order_id, safe="")
    url = f"{base_url}/api/v1/orders/{encoded}/videos"
    data, headers = fetch_json_with_retry(url, api_key)
    remaining = headers.get("x-ratelimit-remaining")
    limit = headers.get("x-ratelimit-limit")
    rate_suffix = f" | rate={remaining}/{limit}" if remaining is not None else ""
    print(
        f"Order {data.get('orderId')} | kind={data.get('orderKind')} | "
        f"status={data.get('status')} | license={data.get('license')} | "
        f"product=\"{data.get('productName') or ''}\" | "
        f"approved={data.get('totalApprovedVideos', 0)}{rate_suffix}"
    )
    if data.get("totalApprovedVideos", 0) == 0:
        print(
            "No approved videos available yet (pending creator delivery or awaiting Wise "
            "payment on post-pay wholesale orders)."
        )

    results = []
    for video in data.get("videos") or []:
        meta = video.get("metadata") or {}
        block_index = video.get("blockIndex")
        block_label = str(block_index) if block_index is not None else "-"
        fallback = f"order_{data.get('orderId')}_slot_{video.get('slotIndex')}.mp4"
        results.append(
            {
                "id": video.get("slotId"),
                "deliverableKind": "order_video",
                "orderId": data.get("orderId"),
                "catalogVideoId": None,
                "filename": sanitize_filename(video.get("filename"), fallback),
                "downloadUrl": video.get("downloadUrl"),
                "summary": (
                    f"slot={video.get('slotIndex')} block={block_label} "
                    f"creator={video.get('creatorAlias') or '-'} "
                    f"emotion={meta.get('emotion') or '-'} "
                    f"{meta.get('width') or '?'}x{meta.get('height') or '?'}@{meta.get('fps') or '?'}fps"
                ),
            }
        )

    process_items(results, ctx)


def sync_purchases(base_url: str, api_key: str, args: argparse.Namespace, ctx: dict) -> None:
    cursor: str | None = None
    page = 0

    while True:
        page += 1
        params = {"kind": args.kind, "limit": str(args.limit)}
        if cursor:
            params["cursor"] = cursor
        url = f"{base_url}/api/v1/purchases?{urllib.parse.urlencode(params)}"
        data, headers = fetch_json_with_retry(url, api_key)
        page_items = data.get("items") or []
        remaining = headers.get("x-ratelimit-remaining")
        limit = headers.get("x-ratelimit-limit")
        rate_suffix = f" (rate {remaining}/{limit})" if remaining is not None else ""
        print(f"Fetched page {page}: {len(page_items)} item(s){rate_suffix}")

        mapped = []
        for item in page_items:
            cents = item.get("priceCents")
            price = f"${cents / 100:.2f}" if isinstance(cents, (int, float)) else "-"
            fallback = f"{item.get('purchaseId', 'video')}.mp4"
            mapped.append(
                {
                    "id": item.get("purchaseId"),
                    "deliverableKind": item.get("deliverableKind"),
                    "orderId": item.get("orderId"),
                    "catalogVideoId": item.get("catalogVideoId"),
                    "filename": sanitize_filename(item.get("filename"), fallback),
                    "downloadUrl": item.get("downloadUrl"),
                    "summary": (
                        f"kind={item.get('deliverableKind')} license={item.get('license')} "
                        f"orderKind={item.get('orderKind') or '-'} price={price} "
                        f"creator={item.get('creatorAlias') or '-'}"
                    ),
                }
            )

        # Download each page immediately so long syncs do not outlive 1-hour signed URLs.
        process_items(mapped, ctx)

        cursor = data.get("nextCursor")
        if not cursor:
            break


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description=(
            "Sync purchased clips and order deliverables from the LatinaUGC Brand Agent API. "
            "Downloads are saved under orders/<orderId>/ and hooks/<shortId>-<filename> to avoid collisions."
        ),
        epilog=(
            "Note: API listing requests record server-side download audit entries even in --dry-run mode. "
            "Remote base URLs must use https:// (plain http:// is allowed only for loopback hosts)."
        ),
    )
    parser.add_argument(
        "--kind",
        choices=("all", "reaction_hooks", "orders"),
        default="all",
        help="Filter purchases (default: all)",
    )
    parser.add_argument(
        "--order-id",
        default=None,
        help="Fetch approved videos for a single order UUID instead of listing purchases",
    )
    parser.add_argument(
        "--out",
        default="./downloads",
        help="Output directory for downloaded MP4 files (default: ./downloads)",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=100,
        help="Page size for /api/v1/purchases, between 1 and 100 (default: 100)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="List matching files and metadata without downloading (API requests still record audit rows)",
    )
    parser.add_argument(
        "--overwrite",
        action="store_true",
        help="Re-download files even if they already exist locally",
    )
    args = parser.parse_args()
    if args.limit < 1 or args.limit > 100:
        parser.error("--limit must be an integer between 1 and 100")
    return args


def main() -> int:
    repo_root = Path(__file__).resolve().parents[2]
    load_dotenv(repo_root / ".env")
    args = parse_args()

    api_key = os.environ.get("LATINAUGC_API_KEY", "").strip()
    if not is_configured_key(api_key):
        print(
            "Error: LATINAUGC_API_KEY is missing or still set to lugc_live_replace_me. "
            "Copy .env.example to .env and add your key from /brand/account.",
            file=sys.stderr,
        )
        return 1

    base_url = normalize_base_url(os.environ.get("LATINAUGC_API_BASE_URL", "https://latinaugc.com"))
    print(f"Target API: {base_url}")

    out_dir = Path(args.out).resolve()
    if not args.dry_run:
        out_dir.mkdir(parents=True, exist_ok=True)

    ctx = {
        "out_dir": out_dir,
        "dry_run": args.dry_run,
        "overwrite": args.overwrite,
        "used_paths": set(),
        "total": 0,
        "downloaded": 0,
        "skipped": 0,
        "missing_url": 0,
        "failed": 0,
    }

    if args.order_id:
        sync_order(base_url, api_key, args.order_id, ctx)
    else:
        sync_purchases(base_url, api_key, args, ctx)

    print(f"Total deliverable(s): {ctx['total']}")
    if args.dry_run:
        return 0

    print(
        f"Finished. Downloaded={ctx['downloaded']}, skipped={ctx['skipped']}, "
        f"missingUrl={ctx['missing_url']}, failed={ctx['failed']}, outDir={out_dir}"
    )
    return 1 if ctx["failed"] > 0 else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        raise SystemExit(1)
