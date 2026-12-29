# Deploying many tenants from the image

For a deployment that serves several organisations ("tenants") from one container. Read [multi-tenancy.md](multi-tenancy.md) first for the ideas and [operations-multi-tenant.md](operations-multi-tenant.md) for limits, the proxy and key rotation. To try the whole flow on your own machine first, see [multi-tenant-quickstart.md](multi-tenant-quickstart.md).

**Nothing here was run with Docker.** The place this was written has no Docker daemon. The image's start-up in platform mode, the volume layout and the example compose file follow from the Dockerfile and were checked by running the built command line directly (the same code the image runs), and the CI job "image" runs the image in platform mode on the example below ([scripts/smoke-platform-image.sh](../scripts/smoke-platform-image.sh)). Treat the proxy and certificate parts as unverified: they were written from memory of the tools' documentation.

## The example

[examples/multi-tenant/](examples/multi-tenant/) holds a generic deployment, with no real values:

| File                    | What it is                                                                                          |
| :---------------------- | :-------------------------------------------------------------------------------------------------- |
| `platform.yaml`         | The platform file: the platform store, the platform admin, and one listed tenant per entry.         |
| `tenants/acme.yaml`     | A tenant's own config file: Jira, GitHub, sign-in, admins, its own store, and a commented schedule. |
| `tenants/globex.yaml`   | A second tenant, with nothing in common with the first.                                             |
| `env.example`           | The names of the environment variables, with no values.                                             |
| `compose.yaml`          | The image, the config mounted read-only, one data volume, and a reverse proxy.                      |
| `Caddyfile`             | The reverse proxy with a wildcard certificate (notes at the top).                                   |
| `local/`, `dev-idp.mjs` | For the local walk-through only.                                                                    |

## Starting it: what the image does

- Give `RANGEFINDER_PLATFORM` (or `--platform`), pointing at the platform file inside the container. **Do not also give `RANGEFINDER_CONFIG`, `RANGEFINDER_CONFIG_YAML` or `--config`**: a platform file lists each tenant's own config file, so giving both is refused at start.
- The image's own environment does not set `RANGEFINDER_CONFIG`. (An earlier image did, which made platform mode impossible to start without clearing it.) With nothing set, the entrypoint (`scripts/docker-entrypoint.sh`) serves the demo, as before. With `RANGEFINDER_PLATFORM`, `RANGEFINDER_CONFIG` or `RANGEFINDER_CONFIG_YAML` set, or a `--config` or `--platform` argument, it serves what you named.
- The container runs as the user `node` (uid 1000) and listens on 4400. Set `server.host: 0.0.0.0` in the platform file, as the example does: tenants' own `server` sections are not used.
- The platform file, the tenant config files and the web app are the only things read from outside `/data`. The web app is already in the image (`RANGEFINDER_STATIC_DIR`).

## Volumes and files

| Path in the container        | What is there                                                                                                                                         | Back it up? |
| :--------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------- | :---------- |
| `/data` (a volume)           | Everything below. Made for the user `node` in the image, so a named volume is writable at once.                                                       | Yes         |
| `/data/platform.db`          | The platform store: tenant records and each tenant's sealed data key. Set by `store.path` in the platform file.                                       | Yes         |
| `/data/platform-audit.jsonl` | The platform audit log, beside the platform store, appended to and kept to `platform.auditRetentionDays` (365). Made by the first platform admin act. | Yes         |
| `/data/platform.db.lock`     | A lock file the server takes at start, so that a second server on the same store refuses to start. Safe to remove when no server runs.                | No          |
| `/data/tenants/<id>.db`      | The settings store of each tenant made on the Platform page. Made by the server beside the platform store.                                            | Yes         |
| `/data/<name>.db`            | The store of a tenant listed in the platform file: whatever its own config says in `store.path`.                                                      | Yes         |
| `/config/platform.yaml`      | The platform file (a read-only mount).                                                                                                                | In git      |
| `/config/tenants/*.yaml`     | Listed tenants' config files, found relative to the platform file (a read-only mount).                                                                | In git      |
| `/clones` (a volume)         | Only for `plan.serverDraft`; a tenant may not use it. Leave it out.                                                                                   | No          |

The tenants made on the Platform page keep their stores under the directory of `store.path`, so keep `store.path` on `/data` and every store file is on the one volume. A bind mount instead of a named volume must be writable by uid 1000 (`chown 1000:1000 <dir>`), and mode 700 is right. Keep the platform key apart from the volume: a backup of the volume without it cannot be opened.

### One process, and the Postgres store that is being built

The platform runs as **one process**, with its stores as files on one volume, and a deploy must stop the old container before the new one starts (under Coolify, turn rolling updates off for this application: the lock file cannot see a replacement container, as [operations-multi-tenant.md](operations-multi-tenant.md) says). That has not changed.

What has been added is the foundation for more than one process: a store kept in Postgres (`store.kind: postgres`, [settings.md](settings.md)), for a **single-tenant** server for now, and the leases that will replace the lock file. The platform server does not use either yet, so a platform deployment is the same as before, needs no Postgres, and has no new variable or volume. [design/clustering.md](design/clustering.md) says what comes next and what was not tested. The "rolling updates off" requirement is removed in the change that makes it untrue, and is not removed by this one.

## Environment variables

| Variable                                        | Needed           | Meaning                                                                                                                                                 |
| :---------------------------------------------- | :--------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `RANGEFINDER_PLATFORM`                          | Yes              | Path of the platform file inside the container.                                                                                                         |
| `RANGEFINDER_PLATFORM_KEY` (any name)           | With `store`     | The platform key, 32 bytes in base64 (`rangefinder store new-key`). The name is whatever `store.keyEnv` says. Seals every tenant's data key.            |
| One store key per listed tenant with a `store`  | If it has one    | Named by that tenant's `store.keyEnv`, and listed in its `passEnv`.                                                                                     |
| The tokens a tenant's config names              | If it names them | For example `ACME_JIRA_EMAIL`, `ACME_JIRA_TOKEN`, `ACME_GITHUB_TOKEN`. Listed in that tenant's `passEnv`. A tenant reads only what its `passEnv` lists. |
| The sign-in secrets the platform file names     | If OIDC          | For example `clientSecretEnv` and `sessionSecretEnv` of the platform admin's identity.                                                                  |
| `SIGNUP_SECRET`, `SIGNUP_INVITES` (any names)   | With sign-up     | The secret `signup.secretEnv` names (32 characters or more), and the invitation codes `signup.inviteCodesEnv` names. Not in any tenant's `passEnv`.     |
| `RANGEFINDER_STATIC_DIR`, `RANGEFINDER_VERSION` | No               | Set by the image.                                                                                                                                       |

A tenant whose named variable is not set answers `503 {"error":"tenant_unavailable"}` and is shown with the variable's name under "missing" in the platform health view. The other tenants are not held back.

## Health and readiness

- The image's own `HEALTHCHECK` calls `GET /healthz`: the process is up. A failing check means restart.
- `GET /readyz` says traffic may be sent: the registry has been read and every scheduled tenant has been built. Point a proxy's or orchestrator's health check at `/readyz`, not the container's own. Both answer on any host, with no sign-in, and say nothing of any tenant.

## Steps

1. Copy `docs/examples/multi-tenant/` and edit `platform.yaml` and the tenant files. Use your own host names where they say `rf.example`, and your own tracker, repos and sign-in. Check each tenant file with `rangefinder check --config tenants/acme.yaml` on your own machine, with its variables set. Once the platform is running, `rangefinder check --platform platform.yaml --tenant acme` checks a tenant as the server serves it, through its own guarded fetch (see [first-contact.md](first-contact.md#checking-one-tenant-of-a-shared-server)).
2. Make the keys on a machine you control: `docker run --rm <image> store new-key` once for the platform and once for each listed tenant's store. Put them in your host's secret store, and copy the platform key somewhere safe and apart.
3. Put the values in `.env` (from `env.example`), which is never committed.
4. Point a wildcard DNS name (`*.rf.example`) at the proxy, and get a wildcard certificate ([operations-multi-tenant.md](operations-multi-tenant.md), "Host names, a wildcard certificate and the proxy", and the notes in the `Caddyfile`).
5. `docker compose up -d`. Check `curl -H "Host: acme.rf.example" https://acme.rf.example/readyz` and, from the machine, `docker compose exec rangefinder ls /data`.
6. Sign in on the platform host as a platform admin, and make the next tenant on the Platform page.
7. Optional, to let people make their own tenants: add a `signup` section to `platform.yaml` (a commented one is in the example), set its secret in `.env`, and make the sign-up host (`join.rf.example` in the example) and `*.<baseDomain>` resolve to the proxy and be covered by the certificate. For an OIDC platform sign-in, register `https://<sign-up host>/auth/callback` with the provider. Approve waiting tenants on the Platform page or with `rangefinder tenants approve <id>`. See [multi-tenancy.md](multi-tenancy.md), "Self-service sign-up". Wildcard DNS and the certificate are yours to set up.

## What was not checked

No Docker, no real proxy, certificate authority or DNS zone, no real Jira, GitHub or sign-in provider. The compose file was not run. The `Caddyfile` directives are from memory. Self-service sign-up was not run through the image, a real provider or a wildcard certificate.
