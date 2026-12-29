#!/usr/bin/env bash
set -euo pipefail

# LatinaUGC Brand Agent API cURL cheatsheet
# Usage:
#   export LATINAUGC_API_KEY="lugc_live_..."
#   export LATINAUGC_API_BASE_URL="https://latinaugc.com"
#   ./examples/curl/cheatsheet.sh [optional-order-uuid]

BASE_URL="${LATINAUGC_API_BASE_URL:-https://latinaugc.com}"
BASE_URL="${BASE_URL%/}"
ORDER_ID="${1:-${LATINAUGC_TEST_ORDER_ID:-}}"

if [[ ! "${BASE_URL}" =~ ^https:// && ! "${BASE_URL}" =~ ^http://(127\.0\.0\.1|localhost|\[::1\])(:[0-9]+)?$ ]]; then
  echo "Error: Remote LATINAUGC_API_BASE_URL must use https:// (http:// is allowed only for loopback)." >&2
  exit 1
fi

if [[ -z "${LATINAUGC_API_KEY:-}" || "${LATINAUGC_API_KEY}" == "lugc_live_replace_me" ]]; then
  echo "Error: Set LATINAUGC_API_KEY in your environment before running this script." >&2
  exit 1
fi

echo "==> 1. Fetch OpenAPI 3.1.0 JSON (no auth required)"
openapi_json="$(curl -sS "${BASE_URL}/api/v1/openapi")"
printf '%s\n' "${openapi_json:0:400}"
echo ""

echo "==> 2. Fetch Markdown Agent Guide (no auth required)"
openapi_md="$(curl -sS "${BASE_URL}/api/v1/openapi?format=markdown")"
awk 'NR<=15' <<< "${openapi_md}"
echo ""

echo "==> 3. List first 10 purchases (with rate-limit headers)"
curl -sS -i \
  -H "Authorization: Bearer ${LATINAUGC_API_KEY}" \
  -H "Accept: application/json" \
  "${BASE_URL}/api/v1/purchases?kind=all&limit=10"
echo -e "\n"

echo "==> 4. Cursor pagination example (pass nextCursor from step 3)"
echo "curl -sS -H \"Authorization: Bearer \$LATINAUGC_API_KEY\" \\"
echo "  \"${BASE_URL}/api/v1/purchases?kind=all&limit=50&cursor=<NEXT_CURSOR>\""
echo ""

echo "==> 5. Filter orders / wholesale deliveries only"
curl -sS \
  -H "Authorization: Bearer ${LATINAUGC_API_KEY}" \
  -H "Accept: application/json" \
  "${BASE_URL}/api/v1/purchases?kind=orders&limit=10"
echo -e "\n"

if [[ -n "${ORDER_ID}" ]]; then
  echo "==> 6. Fetch approved videos for order ${ORDER_ID}"
  curl -sS -i \
    -H "Authorization: Bearer ${LATINAUGC_API_KEY}" \
    -H "Accept: application/json" \
    "${BASE_URL}/api/v1/orders/${ORDER_ID}/videos"
  echo -e "\n"
else
  echo "==> 6. Order video lookup (pass an order UUID as arg 1 or set LATINAUGC_TEST_ORDER_ID)"
  echo "curl -sS -H \"Authorization: Bearer \$LATINAUGC_API_KEY\" \\"
  echo "  \"${BASE_URL}/api/v1/orders/<ORDER_UUID>/videos\""
fi
