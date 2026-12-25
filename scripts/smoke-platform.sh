#!/usr/bin/env bash
# End-to-end check of a running multi-tenant Rangefinder started from docs/examples/multi-tenant
# (tenants acme.rf.example and globex.rf.example, platform admin on platform.rf.example).
# Usage: scripts/smoke-platform.sh http://127.0.0.1:4401
# It sends no sign-in, so it checks that each host reaches the right place and is refused there.
set -euo pipefail
base="${1:?usage: smoke-platform.sh <base-url>}"

fail() { echo "SMOKE (platform) FAILED: $1" >&2; exit 1; }
# status <host> <path>: the HTTP status of a request with the Host header chosen.
status() { curl -s -o /dev/null -w '%{http_code}' -H "Host: $1" "$base$2" || true; }
body() { curl -s -H "Host: $1" "$base$2" || true; }

for _ in $(seq 1 30); do
  if [ "$(status acme.rf.example /readyz)" = "200" ]; then ready=1; break; fi
  sleep 1
done
[ "${ready:-0}" = "1" ] || fail "readyz did not return 200 within 30 seconds"

[ "$(status anything.example /healthz)" = "200" ] || fail "healthz needs no tenant and did not return 200"
[ "$(status acme.rf.example /api/me)" = "401" ] || fail "a tenant host with no sign-in is not a 401"
[ "$(status globex.rf.example /api/me)" = "401" ] || fail "the second tenant host with no sign-in is not a 401"
[ "$(status nobody.rf.example /api/me)" = "404" ] || fail "a host no tenant has is not a 404"
body nobody.rf.example /api/me | grep -q '"unknown_tenant"' || fail "an unknown host does not say unknown_tenant"
[ "$(status platform.rf.example /platform-api/tenants)" = "401" ] || fail "the platform admin host with no sign-in is not a 401"
[ "$(status platform.rf.example /api/me)" = "404" ] || fail "the platform admin host serves a tenant API"
[ "$(status acme.rf.example /platform-api/tenants)" = "404" ] || fail "a tenant host serves the platform API"

echo "smoke (platform) ok"
