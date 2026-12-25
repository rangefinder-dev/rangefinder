#!/usr/bin/env bash
# Runs an image in platform mode on the example in docs/examples/multi-tenant, with throwaway keys
# and a throwaway volume, checks it with scripts/smoke-platform.sh, and removes everything it made.
# Usage: scripts/smoke-platform-image.sh rangefinder:dev
set -euo pipefail
image="${1:?usage: smoke-platform-image.sh <image>}"
root="$(cd "$(dirname "$0")/.." && pwd)"
example="$root/docs/examples/multi-tenant"
name="rf-platform-smoke-$$"
volume="$name-data"

cleanup() {
  docker logs "$name" 2>&1 | tail -n 30 || true
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
}
trap cleanup EXIT

key() { docker run --rm "$image" store new-key; }

# The Jira and GitHub values are dummies: nothing is contacted until someone signs in.
docker run -d --name "$name" -p 127.0.0.1:4401:4400 \
  -v "$example/platform.yaml:/config/platform.yaml:ro" \
  -v "$example/tenants:/config/tenants:ro" \
  -v "$volume:/data" \
  -e RANGEFINDER_PLATFORM=/config/platform.yaml \
  -e RANGEFINDER_PLATFORM_KEY="$(key)" -e ACME_STORE_KEY="$(key)" -e GLOBEX_STORE_KEY="$(key)" \
  -e ACME_JIRA_EMAIL=smoke@example.com -e ACME_JIRA_TOKEN=smoke -e ACME_GITHUB_TOKEN=smoke \
  -e GLOBEX_JIRA_EMAIL=smoke@example.com -e GLOBEX_JIRA_TOKEN=smoke \
  "$image" >/dev/null

"$root/scripts/smoke-platform.sh" http://127.0.0.1:4401

# The files land on the volume, where they outlive the container.
files="$(docker exec "$name" ls /data)"
for expected in platform.db acme.db globex.db; do
  grep -qx "$expected" <<<"$files" || { echo "SMOKE (platform) FAILED: /data has no $expected" >&2; exit 1; }
done

# The built-in health check agrees (it calls /healthz).
for _ in $(seq 1 40); do
  state="$(docker inspect --format '{{.State.Health.Status}}' "$name")"
  [ "$state" = "healthy" ] && break
  sleep 2
done
[ "$state" = "healthy" ] || { echo "SMOKE (platform) FAILED: the container is $state, not healthy" >&2; exit 1; }
echo "smoke (platform image) ok"
