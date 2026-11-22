#!/usr/bin/env bash
# End-to-end check of a running Rangefinder demo. Usage: scripts/smoke.sh http://127.0.0.1:4400
# Set EXPECT_VERSION to also check which build is answering.
set -euo pipefail
base="${1:?usage: smoke.sh <base-url>}"

fail() { echo "SMOKE FAILED: $1" >&2; exit 1; }

for _ in $(seq 1 30); do
  if [ "$(curl -s -o /dev/null -w '%{http_code}' "$base/healthz" || true)" = "200" ]; then ready=1; break; fi
  sleep 1
done
[ "${ready:-0}" = "1" ] || fail "healthz did not return 200 within 30 seconds"

curl -fsS "$base/api/slices" | grep -q '"CLAIM-1"' || fail "/api/slices does not contain CLAIM-1"
[ "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/slices/NOPE-1")" = "404" ] || fail "unknown slice is not a 404"
curl -fsS "$base/" | grep -q '<div id="root">' || fail "/ does not serve the web app"
curl -fsS "$base/slices/CLAIM-1" | grep -q '<div id="root">' || fail "a client-side route does not serve the web app"

if [ -n "${EXPECT_VERSION:-}" ]; then
  curl -fsS "$base/healthz" | grep -q "\"version\":\"$EXPECT_VERSION\"" || fail "healthz does not report version $EXPECT_VERSION"
fi

echo "smoke ok"
