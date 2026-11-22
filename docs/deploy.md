# Deploying Rangefinder

## What CI produces

| Event          | Image tags                                                 | Version reported     |
| :------------- | :--------------------------------------------------------- | :------------------- |
| Push to `main` | `ghcr.io/rangefinder-dev/rangefinder:main`, `:sha-<short>` | `0.0.0-main+<short>` |
| Tag `vX.Y.Z`   | `:X.Y.Z`, `:sha-<short>`                                   | `X.Y.Z`              |

Each image is built once, smoke-tested, and only then pushed. Deploy by `sha-<short>` or a version tag; `main` moves.

## Run it

```bash
docker run -d -p 127.0.0.1:4400:4400 ghcr.io/rangefinder-dev/rangefinder:main
curl http://127.0.0.1:4400/healthz     # {"status":"ok","version":"..."}
```

With no settings the image runs the demo: sample data, everyone signed in as one demo user. The container listens on port 4400, runs as a non-root user, holds no data, and can be replaced at any time.

## Settings

| Setting                  | Meaning                                                                            |
| :----------------------- | :--------------------------------------------------------------------------------- |
| `RANGEFINDER_CONFIG`     | Path to the config file inside the container. Mount your own and point this at it. |
| `RANGEFINDER_STATIC_DIR` | Where the web app lives. Already set in the image.                                 |
| `RANGEFINDER_VERSION`    | Set at build time. Shown by `/healthz` and `--version`.                            |

```bash
docker run -d -p 127.0.0.1:4400:4400 \
  -v /etc/rangefinder/config.json:/config/rangefinder.json:ro \
  -e RANGEFINDER_CONFIG=/config/rangefinder.json \
  ghcr.io/rangefinder-dev/rangefinder:sha-abc1234
```

Start-up fails, with the name of the setting, if the config is wrong. Secrets are never put in the config file; they are passed as environment variables that the config names.

## Health

`GET /healthz` answers without signing in. The image has a built-in health check that calls it.

## Limits today

- The only identity provider is the local one (everyone is one configured user). It is refused on anything but a loopback address unless `demo` is on, so a shared deployment for a real team is not possible yet. The trusted-proxy identity provider is plan 7.
- Do not expose a demo deployment beyond people you would show the sample data to.
