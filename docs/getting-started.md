# Getting started: from zero to a running deployment

This takes you from nothing to a running shared deployment that reads your own tracker, using the published image and a private repo for your own configuration. Use your own values wherever the page says "your". Nothing here is specific to any organisation.

A shorter, printable version of the setup and the first week of use, for a system admin and a tenant admin signing an organisation up, is [the setup and use guide as a PDF](../site/public/rangefinder/downloads/Rangefinder-setup-and-use-guide.pdf). It is built from these docs at one point in time, so where they differ these docs are newer.

If you only want to look around first, run the sample data: `docker run -d -p 127.0.0.1:4400:4400 ghcr.io/rangefinder-dev/rangefinder:main`, then open http://127.0.0.1:4400. It needs no config and holds no data.

## 1. What you need

- A host that runs Docker (or Docker Compose), such as a small server or a Coolify host ([deploy-coolify.md](deploy-coolify.md)).
- A Jira Cloud project and a dedicated account with an API token that can browse it ([jira.md](jira.md)). Read-only is enough.
- Optionally a GitHub token or App that can read your repos ([github.md](github.md)).
- A way to sign people in ([sign-in.md](sign-in.md)).
- A private git repo for your own configuration. Your config never goes in the Rangefinder repo.

## 2. The image

CI publishes `ghcr.io/rangefinder-dev/rangefinder`. Deploy by a version tag (`:X.Y.Z`) or `:sha-<short>`; `:main` moves ([deploy.md](deploy.md)). If the package is private, log the host in to the registry with an account that can read packages.

## 3. Make the private config repo

The repo holds two files:

```
rangefinder.yaml     the config (no secrets in it)
compose.yaml         pulls the image and mounts the config
```

A minimal `compose.yaml`:

```yaml
services:
  rangefinder:
    image: ghcr.io/rangefinder-dev/rangefinder:X.Y.Z # a version tag, not main
    restart: unless-stopped
    volumes:
      - ./rangefinder.yaml:/config/rangefinder.yaml:ro
      - rangefinder-data:/data
    environment:
      RANGEFINDER_CONFIG: /config/rangefinder.yaml
      RANGEFINDER_JIRA_EMAIL:
      RANGEFINDER_JIRA_TOKEN:
      RANGEFINDER_GITHUB_TOKEN:
      RANGEFINDER_STORE_KEY:
      RANGEFINDER_OIDC_CLIENT_SECRET:
      RANGEFINDER_SESSION_SECRET:
volumes:
  rangefinder-data:
```

Variables listed with no value are passed through from the host's environment. Publish no port directly; put your sign-in in front (step 5).

## 4. Write the config

Start from `config/example.jira.yaml` in the Rangefinder repo. A small shared config:

```yaml
server:
  host: 0.0.0.0
  port: 4400
  publicUrl: https://rangefinder.your-company.example
modules:
  plan: false
  review: false
  boardSummary: true
tracker:
  kind: jira
  baseUrl: https://your-site.atlassian.net
  projectKey: KEY
  auth:
    emailEnv: RANGEFINDER_JIRA_EMAIL
    tokenEnv: RANGEFINDER_JIRA_TOKEN
  statusMap:
    To Do: planning
    In Progress: in-build
    Done: released
sourceControl:
  kind: github
  tokenEnv: RANGEFINDER_GITHUB_TOKEN
  repos:
    - your-org/your-repo
```

Statuses you do not map yet can be filled in from the Settings page later ([setup-walkthrough.md](setup-walkthrough.md)). Every setting is in [configuration.md](configuration.md). Check the file on your own machine first: `rangefinder check --config rangefinder.yaml`.

## 5. Choose how people sign in

Pick one `identity.kind` ([sign-in.md](sign-in.md)):

| Option          | Use it when                                                       | Secrets (env var names)                                        |
| :-------------- | :---------------------------------------------------------------- | :------------------------------------------------------------- |
| `oidc`          | No proxy. Rangefinder signs people in itself.                     | `RANGEFINDER_OIDC_CLIENT_SECRET`, `RANGEFINDER_SESSION_SECRET` |
| `trusted-proxy` | An identity-aware proxy (for example Cloudflare Access) in front. | none: the proxy's signature is checked against its public keys |
| `aws-alb`       | An AWS load balancer signs people in.                             | none                                                           |
| `local`         | One person, on their own machine. Loopback only.                  | none                                                           |

The names above are the ones used in the examples; the config chooses the real names with `clientSecretEnv`, `sessionSecretEnv` and so on. With a proxy, make sure the container accepts traffic only from the proxy. For Coolify behind Cloudflare Access, step by step: [deploy-coolify.md](deploy-coolify.md).

## 6. Admins, the store and the secrets

So that admins can change some settings from the Settings page, add:

```yaml
admins:
  - you@your-company.example
store:
  path: /data/rangefinder-store.db
  keyEnv: RANGEFINDER_STORE_KEY
```

Make the key once with `rangefinder store new-key` (for example `docker run --rm ghcr.io/rangefinder-dev/rangefinder:X.Y.Z store new-key`), put it in `RANGEFINDER_STORE_KEY`, and keep a copy in your password manager. Losing it loses the vault's secrets. See [settings.md](settings.md).

Secrets are only ever environment variables named in the config, or values entered in the vault. Never put one in the file.

| Purpose          | Variable the example config names                              |
| :--------------- | :------------------------------------------------------------- |
| Jira account     | `RANGEFINDER_JIRA_EMAIL`, `RANGEFINDER_JIRA_TOKEN`             |
| GitHub           | `RANGEFINDER_GITHUB_TOKEN` (or an App key variable)            |
| Store master key | `RANGEFINDER_STORE_KEY`                                        |
| OIDC sign-in     | `RANGEFINDER_OIDC_CLIENT_SECRET`, `RANGEFINDER_SESSION_SECRET` |
| A model's key    | `RANGEFINDER_MODEL_KEY`                                        |

## 7. Start it and check it

```bash
docker compose up -d
curl http://127.0.0.1:4400/healthz      # {"status":"ok","version":"..."}
docker compose exec rangefinder node /app/packages/cli/dist/bin.js check
```

If the config is wrong, start-up fails and names the setting. If the store cannot be used, the log says why in one line ([settings.md](settings.md), "When the store cannot be used").

## 8. Finish on the Settings page

Sign in as an admin and follow [setup-walkthrough.md](setup-walkthrough.md): the "Suggest" buttons, "Find sign-in details", "Who could be an admin", the unlinked-slices check and "Check against Jira and GitHub". Then read [the guide](guide.md).

## 9. Upgrading and backing up

- Upgrade by changing the image tag in your config repo and redeploying. Roll back by changing it back (a store from a newer version is refused by an older one; restore a backup made before).
- Back up the store file (the `rangefinder-data` volume) and keep the key elsewhere.
- Everything else lives in Jira and GitHub. Rangefinder holds no work state.

## Not yet proved

This path has been written from the repo's own documents and tests, not run end to end on a fresh host. The compose file above is an example to adapt.
