#!/bin/sh
# The image's entrypoint. Runs the command line with the arguments it is given.
#
# If nothing says what to serve (no --config or --platform, and none of RANGEFINDER_CONFIG,
# RANGEFINDER_CONFIG_YAML or RANGEFINDER_PLATFORM), it falls back to the demo config baked into the
# image, as the image always has. The demo is NOT set as RANGEFINDER_CONFIG in the image's own
# environment: a platform deployment gives RANGEFINDER_PLATFORM, and giving both is refused
# (docs/multi-tenancy.md), so a baked-in config would make platform mode impossible.
set -e
chosen=
for arg in "$@"; do
  case "$arg" in
    --config | --config=* | --platform | --platform=*) chosen=1 ;;
  esac
done
if [ -z "$chosen" ] && [ -z "${RANGEFINDER_CONFIG:-}" ] && [ -z "${RANGEFINDER_CONFIG_YAML:-}" ] && [ -z "${RANGEFINDER_PLATFORM:-}" ]; then
  RANGEFINDER_CONFIG=/app/config/demo.docker.yaml
  export RANGEFINDER_CONFIG
fi
exec node /app/packages/cli/dist/bin.js "$@"
