# Deploying to Coolify, behind Cloudflare Access

For a shared deployment that reads a real tracker. For the general rules see [deploy.md](deploy.md) and [sign-in.md](sign-in.md).

## What you are deploying

`compose.coolify.yaml` has two services:

| Service       | What it is                                                                                                                         |
| :------------ | :--------------------------------------------------------------------------------------------------------------------------------- |
| `rangefinder` | The whole app. The web pages, the API and the command line are one image, so there is no separate front end. It publishes no port. |
| `cloudflared` | A Cloudflare Tunnel: the only way in. People reach the app through Cloudflare, which makes them sign in first.                     |

Rangefinder has no sign-in page of its own. Cloudflare Access signs each request once a person is signed in; Rangefinder checks that signature and refuses anything without it. A request that reaches the container some other way gets a 401.

Prefer the config in git? Use a private site repo with a compose file that pulls the published image and mounts `rangefinder.yaml` instead of passing `RANGEFINDER_CONFIG_YAML` ([deploy.md](deploy.md), "A private repo for your site"). The mounted file arriving whole on Coolify has not been run.

## Before you start

- A domain on Cloudflare, and Cloudflare Zero Trust (the free plan covers a small team).
- Your Rangefinder config file, working on your own machine first (`rangefinder check`).
- The secrets that config names: the tracker's account and token, and any others.

## 1. Cloudflare: the tunnel and the sign-in

1. **Zero Trust > Networks > Tunnels: create a tunnel** (type Cloudflared). Copy its token.
2. Give the tunnel a **public hostname**, such as `rangefinder.your-domain.example`, with the service `http://rangefinder:4400`.
3. **Zero Trust > Access > Applications: add a self-hosted application** for that hostname. Add a policy that allows only the people who should see the tracker (for example, emails ending in your domain). Keep the session short: Rangefinder cannot sign someone out before Cloudflare's token expires.
4. From the application, note its **Application Audience (AUD) tag**. From Zero Trust settings, note your **team domain**, `https://<your-team>.cloudflareaccess.com`.

Do this before the first deploy. A hostname with no Access application in front of it is open to anyone.

## 2. The config

Add this to your config (the rest stays as it is on your machine):

```yaml
server:
  host: 0.0.0.0
  port: 4400
identity:
  kind: trusted-proxy
  header: cf-access-jwt-assertion
  jwksUrl: https://<your-team>.cloudflareaccess.com/cdn-cgi/access/certs
  issuer: https://<your-team>.cloudflareaccess.com
  audience: <the application's AUD tag>
  allowedEmailDomains:
    - your-domain.example
```

To let admins change some settings from the app, and to keep secrets in a vault, also add ([settings.md](settings.md)):

```yaml
admins:
  - you@your-domain.example
store:
  path: /data/rangefinder-store.db
  keyEnv: RANGEFINDER_STORE_KEY
```

Cloudflare Access is not known to put `email_verified` in its assertion (this is from memory of its documented claims, not from a run). An admin needs that claim unless the config says otherwise, so with Cloudflare Access also set, under `identity`:

```yaml
adminsNeedVerifiedEmail: false
```

Do that deliberately: it means a listed address is enough, so the Access policy in front must only let in addresses Cloudflare has itself checked (its one-time PIN and its identity providers do). `rangefinder check` says which way it is set.

`/data` is the named volume `rangefinder-data` in `compose.coolify.yaml`, so the store outlives a redeploy. Leave `store` out and there is no store; the volume is then simply empty.

To draft plans on the server, also add `plan.serverDraft` (`config/example.server-draft.yaml` has it whole):

```yaml
modules:
  plan: true
plan:
  serverDraft:
    dir: /clones
    allowedModelHosts: [api.anthropic.com]
    allowedGitHosts: [github.com]
    allowedRepos: ["your-org/*"]
```

`demo` must be absent or `false`. With `identity.kind: local` the server refuses to start on anything but a loopback address, so a deployment without this section does not come up.

## 3. Coolify

1. **New resource > from your Git repository**, build pack **Docker Compose**, compose location `/compose.coolify.yaml`. The repo is public, so Coolify can read it without a key; for a private fork, use Coolify's GitHub app or a deploy key.
2. **Environment variables.** Coolify lists the ones the compose file names:

   | Variable                                           | Value                                                                                                                                                                                                                                                                                                                 |
   | :------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `RANGEFINDER_CONFIG_YAML`                          | The whole config file, pasted in. Mark it multiline. It holds no secrets: it names the variables below.                                                                                                                                                                                                               |
   | `CLOUDFLARE_TUNNEL_TOKEN`                          | The tunnel's token.                                                                                                                                                                                                                                                                                                   |
   | `RANGEFINDER_STORE_KEY`                            | Only when your config sets `store`: the store's master key. Make it once, on any machine with Rangefinder: `rangefinder store new-key`. Mark it a secret in Coolify, and keep a copy in your password manager: without it the secrets in the store cannot be read by anyone. Leave it unset when there is no `store`. |
   | `RANGEFINDER_JIRA_EMAIL`, `RANGEFINDER_JIRA_TOKEN` | The tracker account, if your config names these.                                                                                                                                                                                                                                                                      |
   | others                                             | Whatever else your config names (`RANGEFINDER_GITHUB_TOKEN`, `RANGEFINDER_MODEL_KEY`, ...). A name that is not in the compose file must be added to the `rangefinder` service's `environment:` there.                                                                                                                 |

3. **Do not give either service a domain in Coolify, and do not publish a port.** The tunnel is the way in.
4. Deploy. `rangefinder` is healthy when `/healthz` answers inside the container; `cloudflared` starts after it.

## 4. Check it

- Open the hostname: Cloudflare asks you to sign in, then the app shows your name at the top right.
- In a private window, a person outside the policy is stopped at Cloudflare.
- The container's log says, in a short fixed phrase, why a request was refused (for example "trusted-proxy identity: token expired"). Tokens are never logged.
- Run the setup check inside the container from Coolify's terminal: `node /app/packages/cli/dist/bin.js check`.

## What to know

- **Everyone reads Jira as one account.** The tracker credentials are the deployment's, so use a dedicated read-only account. What each person may see is decided at Cloudflare, not in Jira.
- **Moving work is each person's own.** With `tracker.moves.enabled: true` ([moves.md](moves.md)), which needs the `store` above, each person pastes a Jira API token of their own on the Settings page and moves work as themselves; what they may move is decided in Jira, by their own account's permissions. The shared read-only account is never used for a move, so it can stay read-only.
- **The config is in an environment variable** because Coolify sets variables more easily than it mounts files. `RANGEFINDER_CONFIG_YAML` wins over `RANGEFINDER_CONFIG`; `--config` wins over both.
- **The model.** The image contains no agent command line. For the plan check and the review to use a model on a server, use the API kind of agent ([agents.md](agents.md)) and pass its key as a variable.
- **Drafting a plan** works here with `plan.serverDraft` ([plan-check.md](plan-check.md), "Drafting a plan on a shared server"), which needs the `store` above. Set `plan.serverDraft.dir: /clones`: that is the named volume `rangefinder-clones` in `compose.coolify.yaml`, a volume of its own because the clones must be apart from the store. Then, as an admin on the Settings page: add two secrets, each saved for what it is (the model's key as "A model's key", the token as "A token for cloning repos"), choose the model, and choose the secret that holds the token. Each draft costs money at the model's provider: `plan.serverDraft.limits` says how many a person and everyone may have in a day. Know what it means before you switch it on: **the server holds copies of your repos; the file contents the model asks for are sent to the model's provider; and the token you give it acts for everyone who can sign in**, so make it a read-only deploy token scoped to the owner you allow, not a person's own. `plan.draft`, the other way of drafting, is for a person's own machine and the server refuses to start with it here.
- **The container is locked down.** `compose.coolify.yaml` runs `rangefinder` with a read-only filesystem (writable only on the two volumes and `/tmp`), no Linux capabilities and `no-new-privileges`, and `cloudflared` without capabilities or new privileges ([deploy.md](deploy.md), "Hardening the container"). Set `CLOUDFLARED_VERSION` to a release you have chosen: the default, `latest`, takes whatever Cloudflare published last. Not run on Coolify: if `cloudflared` will not start with `cap_drop`, remove that one block rather than the others.
- **One instance.** If `schedule.boardSummary` is set, run one container, or the summary is posted more than once.
- **The clones volume needs room and no backup.** About `plan.serverDraft.maxRepos` times `plan.serverDraft.maxRepoBytes`, and some more: the size cap is checked as git runs, not enforced by git, and a refresh holds the old and the new copy of one repo for a moment. A repo at two refs is two clones. It can be emptied at any time; clones are made again as plans are drafted.
- **The store is the one thing to back up.** It is the file at `store.path`, on the `rangefinder-data` volume. The file and the key restore it; losing the key loses the secrets, though not the settings or their history ([settings.md](settings.md), "Backup and restore"). A deployment with no `store` needs no key and deploys without one.
- **A store that cannot be used stops the container from starting**, with one line in its log saying why (the key is missing or is not the store's, the file is damaged). Run `node /app/packages/cli/dist/bin.js check` from Coolify's terminal: its "Settings and store" section says the same and what to do.
- **Without a tunnel.** You can instead give `rangefinder` a domain in Coolify and put Cloudflare's proxy and Access in front of that. Remove the `cloudflared` service. The container is then reachable at the server's own address too; Rangefinder still refuses requests without Cloudflare's signature, but the tunnel is the tighter arrangement.

## Not yet proved

This file has not been deployed to a real Coolify or run behind a real Cloudflare Access. The `rangefinder-data` volume and the image's `/data` directory, owned by the user the app runs as, have not been run either: if the store "cannot be made", the volume's directory is not writable by that user. The Cloudflare header, key address and issuer above are Cloudflare's documented ones; Coolify's handling of a multiline variable passed through a compose file is from its documentation, not from a run. If the config does not arrive whole, mount it as a file instead and set `RANGEFINDER_CONFIG` ([deploy.md](deploy.md)). The image now installs `git` and makes `/clones`, for drafting plans on the server; the image has not been built or run since, and no plan has been drafted on a real deployment.
