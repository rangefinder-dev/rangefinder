# Deploying Rangefinder

## What CI produces

| Event          | Image tags                                                 | Version reported     |
| :------------- | :--------------------------------------------------------- | :------------------- |
| Push to `main` | `ghcr.io/rangefinder-dev/rangefinder:main`, `:sha-<short>` | `0.0.0-main+<short>` |
| Tag `vX.Y.Z`   | `:X.Y.Z`, `:sha-<short>`                                   | `X.Y.Z`              |

Each image is built once, smoke-tested, and only then pushed. Deploy by `sha-<short>` or a version tag; `main` moves.

To check an image's signature, provenance and SBOM before you run it, see [supply-chain.md](supply-chain.md).

## Run it

```bash
docker run -d -p 127.0.0.1:4400:4400 ghcr.io/rangefinder-dev/rangefinder:main
curl http://127.0.0.1:4400/healthz     # {"status":"ok","version":"..."}
```

With no settings the image runs the demo: sample data, everyone signed in as one demo user. The container listens on port 4400, runs as a non-root user, holds no data, and can be replaced at any time.

## Settings

| Setting                   | Meaning                                                                                                                                                                                                  |
| :------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RANGEFINDER_CONFIG`      | Path to the config file inside the container. Mount your own and point this at it.                                                                                                                       |
| `RANGEFINDER_CONFIG_YAML` | The config itself, as YAML text, for a host that sets variables more easily than it mounts files. Wins over `RANGEFINDER_CONFIG`.                                                                        |
| `RANGEFINDER_PLATFORM`    | Path to a platform config file, to serve several organisations in place of one config. Not with a config. See [multi-tenancy.md](multi-tenancy.md) and [deploy-multi-tenant.md](deploy-multi-tenant.md). |
| `RANGEFINDER_LOG_FORMAT`  | `plain` (the default: lines as they are), `text` (the time and level first) or `json` (one object a line, for a log collector). Every request answered with a 5xx is a line in all three.                |
| `RANGEFINDER_STATIC_DIR`  | Where the web app lives. Already set in the image.                                                                                                                                                       |
| `RANGEFINDER_VERSION`     | Set at build time. Shown by `/healthz` and `--version`.                                                                                                                                                  |

```bash
docker run -d -p 127.0.0.1:4400:4400 \
  -v /etc/rangefinder/config.yaml:/config/rangefinder.yaml:ro \
  -e RANGEFINDER_CONFIG=/config/rangefinder.yaml \
  ghcr.io/rangefinder-dev/rangefinder:sha-abc1234
```

The image sets no `RANGEFINDER_CONFIG` itself: with none of `RANGEFINDER_CONFIG`, `RANGEFINDER_CONFIG_YAML` or `RANGEFINDER_PLATFORM` (and no `--config` or `--platform`), its entrypoint serves the demo. So a platform deployment needs nothing cleared first.

Start-up fails, with the name of the setting, if the config is wrong. Secrets are never put in the config file; they are passed as environment variables that the config names.

## A private repo for your site

Keep your own config out of the Rangefinder repo: make a small private repo that holds only `rangefinder.yaml` and a compose file that pulls the published image (`ghcr.io/<owner>/rangefinder:<tag>`, with a version tag such as `0.1.0`, or `sha-<7 characters>` of a main build), mounts the config at `/config/rangefinder.yaml` and sets `RANGEFINDER_CONFIG` to it. Secrets stay in the host's environment variables, named in the config. Deploy that repo as a Docker Compose application on Coolify ([deploy-coolify.md](deploy-coolify.md)); a push to it redeploys, and an upgrade is a change of the tag. If the image package is private, the host needs a registry login that can read packages. The repo's own README should say how its config is changed and checked (`rangefinder check --config rangefinder.yaml`).

## Hardening the container

The image already runs as the unprivileged user `node`, holds no secret and no config of yours. These flags take away what it still need not have:

```bash
docker run -d -p 127.0.0.1:4400:4400 \
  --read-only --tmpfs /tmp \
  --cap-drop ALL --security-opt no-new-privileges:true \
  -v rangefinder-data:/data -v rangefinder-clones:/clones \
  ghcr.io/rangefinder-dev/rangefinder:main
```

- `--read-only` and `--tmpfs /tmp`: the server writes only to `/data` (the store, and with several organisations the platform files) and `/clones` (copies of repos for plan drafting), both volumes, and to `/tmp`. Nothing in the image can then be changed while it runs.
- `--cap-drop ALL`: it binds a port above 1024 and needs no capability.
- `no-new-privileges`: a program started inside cannot gain privilege through a setuid file.

`compose.yaml` and `compose.coolify.yaml` set all of these. The demo `compose.yaml` is built and smoke-tested with them in CI. The Coolify file has not been run on Coolify (see [deploy-coolify.md](deploy-coolify.md)). If a feature you turn on writes somewhere else, the server says so in its log with the path: add a volume or a `tmpfs` for that path rather than dropping `--read-only`.

Also worth doing: run a version tag or a `sha-` tag, not `main`, and let your own scanner look at the image (it is `node:26-slim` plus `git`, so the base image's own advisories are the likely findings). The Dockerfile names its base image by tag and digest once the owner has run `scripts/pin-base-images` (until then the Dockerfile says `base-image-pins: pending`); see [supply-chain.md](supply-chain.md). A fork that wants its own digest runs the same script.

## Machines that call it: tokens, SCIM and the audit webhook

Three kinds of caller are not a person with a browser, and each has a credential of its own: a script or dashboard with an access token (`Authorization: Bearer rft_...`, only the `GET` routes under `/api/v1/`, off unless `api.tokens` is set: [api.md](api.md)), an identity provider with a SCIM token (`rfs_...`, only `/scim/v2`, off unless `scim.enabled` is set: [scim.md](scim.md)), and, going the other way, Rangefinder posting the audit log to a webhook you run (optional: [audit-log.md](audit-log.md)). An identity-aware proxy or load balancer in front of the container will turn a caller with no browser sign-in away, so a path that machines use has to be let through by the proxy for those callers (a service credential of the proxy's own, or a rule for that path); the token is then the whole of the authentication there. Nothing here has been run behind a real proxy. The audit webhook and telemetry ([telemetry.md](telemetry.md)) go out from the container, so an egress rule you run has to allow their hosts.

## Health

`GET /healthz` answers without signing in, on any host, once the process listens. The image has a built-in health check that calls it: it means "restart if this fails". `GET /readyz` answers 200 once the server is ready to take traffic (with several tenants: once the scheduled ones are built) and 503 before that and while closing: use it where a proxy or orchestrator routes by readiness.

## For a team

For Coolify behind Cloudflare Access, step by step: [deploy-coolify.md](deploy-coolify.md).

A shared deployment needs three things beyond the above:

1. **Sign-in** through an identity-aware proxy, and a network that lets only the proxy reach the container: [sign-in.md](sign-in.md). With the local identity the server refuses to listen on anything but a loopback address.
2. **A config file** mounted into the container, and the secrets it names passed as environment variables: [configuration.md](configuration.md).
3. **The morning summary**, if wanted: set `schedule.boardSummary` and the server posts it itself (in one instance only), or run `rangefinder board --send` from your own scheduler. See [board.md](board.md).

The same image is the web app, the API and the command line, so there is one thing to deploy:

```bash
docker run --rm -v /etc/rangefinder/config.yaml:/config/rangefinder.yaml:ro \
  -e RANGEFINDER_CONFIG=/config/rangefinder.yaml -e RANGEFINDER_JIRA_EMAIL -e RANGEFINDER_JIRA_TOKEN \
  ghcr.io/rangefinder-dev/rangefinder:sha-abc1234 board --send
```

The image does not contain an agent. For the model part of the plan check and the review, build an image from this one that adds your agent's command line.

**Drafting a plan on a shared server** is its own setting, `plan.serverDraft` ([plan-check.md](plan-check.md)). The server keeps its own clones of the repos and asks a model over its API, offering it three read-only tools of Rangefinder's own; no agent is started. It needs a `store`, `git` in the image (the published one has it) and a directory for clones apart from the store's. It means the server holds copies of the repos, the file contents the model asks for go to the model's provider, and the token used to clone acts for every signed-in person, so use a read-only deploy token. The other setting, `plan.draft`, starts an agent on the machine Rangefinder runs on, as the user it runs as: that is for a person's own machine, and `rangefinder serve` refuses to start with it unless identity is local, the host is a loopback address and demo is off. With neither set, the page says drafting is not set up and offers the context pack to copy.

**Several organisations from one container:** [deploy-multi-tenant.md](deploy-multi-tenant.md) (volumes, variables, a compose file, a proxy and a wildcard certificate), and [multi-tenant-quickstart.md](multi-tenant-quickstart.md) to try it on your own machine first.

Do not expose a demo deployment beyond people you would show the sample data to.
