# Serving several organisations

One deployment can serve many organisations ("tenants"), each with its own Jira, GitHub and Confluence connections, settings, secrets, admins and sign-in, and strict walls between them. The reasoning is in [design/multi-tenancy.md](design/multi-tenancy.md). **A deployment with one config file is unchanged, and never needs anything here.**

What is built so far: the platform config file, the platform store, the `tenants` commands, the move of an existing deployment in as a tenant, and the **platform admin**: a page and an API, on a host of their own, to make, change, suspend, resume and delete tenants (below).

## Choose one mode

| Mode          | You give                                 | What it is                                                                                  |
| :------------ | :--------------------------------------- | :------------------------------------------------------------------------------------------ |
| Single tenant | `--config` (or `RANGEFINDER_CONFIG`)     | The config file is the one tenant "default", and answers every host name. As it always was. |
| Many tenants  | `--platform` (or `RANGEFINDER_PLATFORM`) | A platform config file lists the tenants. Each is found by the host name of the request.    |

Giving both is refused: a platform file lists each tenant's own config file, so there is nothing for a second one to mean. (The Docker image does not set `RANGEFINDER_CONFIG` itself, so `RANGEFINDER_PLATFORM` alone is enough there.)

To see it work, run [the local walk-through](multi-tenant-quickstart.md) (two hosts, `*.localhost`, no Docker). To deploy it, see [deploy-multi-tenant.md](deploy-multi-tenant.md) and the generic example in [examples/multi-tenant/](examples/multi-tenant/). An end-to-end test of the whole flow, through a real listening server with fakes, is `packages/cli/src/platform-e2e.test.ts`.

## The platform config file

YAML or JSON, like the config file.

```yaml
server: { host: 0.0.0.0, port: 4400 } # as server in a config file; the tenants' own server settings are not used
maxHeld: 50 # tenants held in memory at once; the one idle longest is let go (default 50)
limits: # optional; on by default for a platform deployment (see operations-multi-tenant.md); "limits: off" applies none
  perTenantRequestsPerMinute: 1200 # also platformRequestsPerMinute, adminRequestsPerMinute, unknownHostPerMinute,
  outboundPerHour: 20000 #   modelCallsPerDay, pinConnections and allowHosts: all optional, each with a default
store: # the platform store (below); leave out to serve only the tenants listed here
  path: /var/lib/rangefinder/platform.db
  keyEnv: RANGEFINDER_PLATFORM_KEY # the NAME of the variable that holds the platform key
platform: # the platform admin (below); leave out to manage tenants from the command line only
  adminHost: platform.rf.example # the one host the platform admin answers on; no tenant may have it
  admins: [pat@example.com] # who may use it, by the address their sign-in gives (letter case is ignored)
  identity: # how platform admins sign in: the same kinds as a tenant's identity, with its own provider settings and secrets
    kind: oidc
    issuer: https://login.example
    clientId: platform-admin
    clientSecretEnv: PLATFORM_CLIENT_SECRET
    sessionSecretEnv: PLATFORM_SESSION_SECRET
    redirectUri: https://platform.rf.example/auth/callback # needed here: there is no server.publicUrl
tenants: # tenants served exactly as written here
  - id: acme # lower case letters, digits and hyphens, starting with a letter; at most 40
    name: Acme # optional
    hosts: [acme.rf.example] # lower case, no port, no wildcard
    config: tenants/acme.yaml # this tenant's own config file (relative to this file)
    passEnv: [ACME_JIRA_TOKEN] # the NAMES of platform variables this tenant may read
```

- Each tenant's config file is the ordinary config file: its connections, identity, `admins`, modules. Its `server` section is not used. A request finds its tenant by host name before anything else, and a host no tenant has gets `404 {"error":"unknown_tenant"}`. There is no fallback tenant.
- **A tenant reads only the variables in its `passEnv`**, and none of the rest of the platform's environment. If its config has a `store`, the variable named by `store.keyEnv` must be listed there. This file is written by whoever runs the deployment, so it is not held to `platform.passableEnv` (below), which limits what the platform admin page, the API and `tenants import` may pass. Prefer to keep a tenant's secrets in its own vault (the Settings page) and not in the platform's environment.
- The file is checked when the server starts: two tenants may not share an id, a host or a store file, and a tenant may not ask for what reaches the machine itself (`demo`, `identity.kind: local`, `plan.draft`, `plan.serverDraft`, `handoff`). The server does not start otherwise.
- Tenants listed here are changed by editing the file and restarting. They are not touched by the `tenants` commands.
- **Scheduled posts** (the morning board summary) run for each tenant that sets `schedule.boardSummary`, from that tenant's own notifier and settings, in a timer of its own. The server builds such tenants when it starts and looks through the registry every minute, so a tenant added, edited, suspended or removed from the store is brought up to date without a restart. A tenant with running work is kept in memory (never let go to make room), so **`maxHeld` must be above the number of tenants that have a schedule**; the server refuses to start otherwise and says so. `/readyz` and `/healthz` are described in [operations-multi-tenant.md](operations-multi-tenant.md).

## The platform store and the platform key

Tenants kept in the platform store (not listed in the file) are made with `rangefinder tenants import`. The store is one SQLite file, apart from every tenant's own store. It holds each tenant's id, name, status, host names and config, and **each tenant's data key, sealed**. It holds no tenant's work, settings values or secrets.

- Each tenant has its own settings store file and its own **data key**. The tenant's vault is opened with its data key only. The data key is sealed (AES-256-GCM) under the **platform key** and kept in the platform store: envelope encryption.
- The platform key is 32 bytes in base64, like a store key: `rangefinder store new-key` prints one. It is read from the variable named by `store.keyEnv` in the platform file. The key is **never written in a file, a log or an error**; only the variable's name is.
- Lose the platform key and every tenant's data key is lost with it: keep it somewhere safe, apart from the platform store.
- A tenant is given its own data key under the name its config uses for `store.keyEnv`, in its own environment. It is never given the platform key.
- Rotating the platform key is `rangefinder tenants rotate-key` (below). It seals the tenants' data keys again and touches no tenant data.

## The `tenants` commands

All take `--platform <file>` (or `RANGEFINDER_PLATFORM`).

```bash
rangefinder tenants import <config-file> --id acme --host acme.rf.example [--host more.example] [--name Acme]
rangefinder tenants list
rangefinder tenants suspend acme
rangefinder tenants resume acme
rangefinder tenants rotate-key --new-key-env RANGEFINDER_PLATFORM_KEY_NEXT [--old-key-env NAME] [--dry-run]
```

- **import** takes an existing config file in as a tenant. It needs the platform key. If the config has a `store` and the store file exists, set the old key's variable (the one `store.keyEnv` names) for this one command: it is read, **checked against the file**, and sealed under the platform key. The store file stays where it is. After this the variable is no longer needed for that tenant. If the store file does not exist yet, a new key is made and sealed. It refuses an id, host or store file another tenant has, and the same things the platform file refuses.
- The platform environment variables the config names (Jira token, sign-in secrets and so on) are recorded **by name** as the tenant's `passEnv`, and the command lists them, so that the tenant keeps working. Move them into its vault when it suits.
- **Which variables an import may pass.** An import never passes the platform's own variables (the platform key, the platform admin's sign-in and session secrets): it stops and names the variable. Where the platform file has a `platform` section, an import may also pass only what `platform.passableEnv` lists (see below), and otherwise it stops with an error that names the variable. A platform file with no `platform` section has no admin page or API and no list, so only the first rule applies and the person running the command is trusted with the rest.
- **list** prints each tenant: id, status, hosts, then in brackets its name (where it differs from the id), where it is kept (`config file` or `platform store`) and whether it has its own store (`own store` or `no store`). It reads only the tenant's record: no health, no config and no tenant data, and it needs no key.
- There is no command to change a tenant's host names from here. That change needs the same checks as the platform admin makes (host syntax, the admin host, clashes, an audit entry), so it is done on the Platform page or with `PATCH /platform-api/tenants/:id`, where it is recorded in the audit log.
- **rotate-key** seals every tenant's data key again under a new platform key, in one transaction, then opens each one again with the new key to prove it. `--new-key-env` names the variable holding the new key; `--old-key-env` names the one holding the current key (default: the platform file's `store.keyEnv`). `--dry-run` does and checks everything and then rolls it back. Only names of variables are ever printed. Stop the server first and restart it with the new key in `store.keyEnv` afterwards. The full, tested procedure, with backups and what to do if it fails, is in [operations-multi-tenant.md](operations-multi-tenant.md).
- **suspend** and **resume** need no key. A running server sees the change on the next request, with no restart. **A suspended tenant answers `503 {"error":"tenant_suspended"}` to everything but the health check**, and keeps all its data. Its held runtime is let go at once.

### Moving a single-tenant deployment to a tenant

1. Make a platform file (a `store` and nothing else is enough) and a platform key.
2. Run `rangefinder tenants import` on the deployment's config file with the tenant's host (the one people use now) and the old store key's variable set.
3. Serve with `--platform` in place of `--config`.

People who were signed in stay signed in. For a tenant, sign-in cookies carry the tenant in their name and key, so the cookie of a deployment that was one config has a different name. Import keeps accepting the **old cookie** for one session length (`identity.sessionHours`, default 8) from the time of the import, and only for this tenant. Sessions made after the move use the tenant's own name. When the time is up the old cookie is ignored, and nothing needs to be cleaned up. `tenants list` shows until when.

## The platform admin

A separate role, on its own host, for the people who run the deployment. It makes and manages tenants and **sees nothing of any tenant's work**: no slices, no settings values, no secrets, no keys, no admin addresses, and no config. It sees a tenant's id, name, status, host names, the kind of sign-in it uses, how many admins it has, the **names** (never values) of the environment variables it is passed, and error classes.

### Set up

Add the `platform` section to the platform file (above). It needs `store`: tenants made here are kept in the platform store. Then:

1. Give the platform admin its own sign-in. It is not a tenant's: its own provider settings, its own secrets (named by environment variable), and its own cookie, which no tenant's sign-in accepts, and the other way round. `identity.kind: local` is not allowed. For OIDC, `identity.redirectUri` is the callback registered with the provider, on the admin host.
2. Point the admin host name at the server, as any tenant's.
3. Serve with `--platform` as before. Requests to `platform.adminHost` reach the platform admin before any tenant is looked for. The page and `/platform-api` are served **only** on that host: on any other host `/platform-api` answers `404 {"error":"not_found"}`, and on the admin host there is no `/api` at all, so no tenant's runtime is built to answer it.

4. Say which platform variables a tenant may be passed, in `platform.passableEnv` (next section). Left out, none can be.

Platform admins are the addresses in `platform.admins`, and no one else: a tenant's own admin signed in on the admin host is refused (`403 {"error":"forbidden"}`). The list is in the file and not editable from the page. As with tenant admins, an address counts only when the provider says it is verified, unless `identity.adminsNeedVerifiedEmail` is false.

### Which variables a tenant may be passed

A tenant's config names the environment variables that hold its secrets (every setting that ends in `Env`, such as `tokenEnv`). Anyone who can make or change a tenant can name any variable, and a token variable is sent to the address the tenant chose, so the platform keeps a list:

```yaml
platform:
  # ...
  passableEnv: [TENANT_, ACME_JIRA_TOKEN] # names, or a prefix that ends in "_"
```

- **Default: empty, so a tenant made or changed through the page or the API can be passed no variable at all.** A name is passable when it is listed, or when it starts with a listed entry that ends in an underscore (`TENANT_` allows `TENANT_ACME_TOKEN`; it is a prefix, not a substring, and the match is exact in letter case). An entry is a name of an environment variable, nothing else, and a prefix needs at least 3 characters.
- **The platform's own variables are refused whatever the list says**: the platform key (`store.keyEnv`), and every `...Env` name in the platform's `server`, `store` and `platform` settings, which includes the platform admin's own sign-in and session secrets. A list that names one of them exactly stops the server at start-up. A prefix that happens to cover one does not stop it, and the variable is refused all the same.
- **Make and change are both checked.** `POST /platform-api/tenants` and `PATCH /platform-api/tenants/:id` look at every `...Env` name in the tenant's resulting config and refuse the request (`422 invalid_config`) at the first that is not passable. The reason is plain and names only that variable, for example `The variable ACME_TOKEN is not one a tenant may be passed: ...`. The tenant's own data key is the platform's to hand over and needs no listing. A change that leaves the sign-in and admins alone does not read the config again, so it is not held up by an older name.
- **A tenant that already has a now-refused variable** (made before this rule) is not given it any more: a stored tenant is built without any of the platform's own variables. Its record is changed by the next edit of its sign-in or admins, which names the variable to remove.
- **The create form shows the list**: the names and prefixes that may be used, or a plain line that none can. The page gets them from `GET /platform-api/me` (`passableEnv: { names, prefixes }`).
- **Choose prefixes with care.** All tenants share the platform's one environment: a tenant allowed `TENANT_` could name another tenant's `TENANT_...` variable. Give each tenant its own prefix and list exactly that (`ACME_`), or list names, and keep other tenants' secrets outside every listed prefix. A platform admin can already change any tenant, so this is about what a tenant's own config can read, not about who may sign in as the platform admin.

### The page

The Platform page (the same web app, marked by the server as the platform surface on that host) has three parts: **Tenants** (each tenant with its status, host names, sign-in, admin count and how it is running, and Suspend or Resume), **a tenant's page** (its facts, a form to change it, and the acts that delete or bring back), and the **Audit log**.

- **New tenant** takes an id, a name, host names, the first admins (by address), the sign-in as JSON (the same as `identity` in a config file) and the other settings as JSON (the same as the rest of a config file). Left out or empty, a tenant has no tracker (`tracker.kind: none`) and every module off, so it starts with nothing connected. All of it is checked as a config file is, and a refusal says where a setting is wrong. The platform gives the tenant its own settings file (`tenants/<id>.db` beside the platform store) and its own data key, sealed under the platform key. **You cannot set `store` yourself, and the key is never shown to anyone.**
- **A new tenant's first admin is guided.** On first sign-in the first admin is offered the **first-run checklist** ([setup-walkthrough.md](setup-walkthrough.md)): connections, status map, admins, sign-in and the checks, each done or not done as read from the tenant's own settings, each linking to the Settings page on the tenant's host. It is put away per tenant, with a flag in the tenant's own settings store. Connections are in the tenant's config, which the platform admin sets and a tenant admin cannot change, so for those steps the list says to ask whoever runs the deployment.
- **Secrets are never typed.** A setting names the environment variable that holds its secret, such as `tokenEnv: ACME_JIRA_TOKEN`, and the variable is set on the server. The tenant is passed exactly the variables its config names, and the page shows each name and whether it is set. A tenant is passed only the variables `platform.passableEnv` lists, and never one of the platform's own. (Writing a tenant's vault secrets at creation, which the design allows, is not built: a tenant admin puts them in the vault from the Settings page on the tenant's host.)
- **Changing** a tenant: its name, host names, sign-in and tenant admins. Leaving the sign-in or admins empty keeps what is set. The tenant is built again from what it is now on its next request.
- **Suspend and resume** act at once, as from the command line.
- **Delete is two steps.** The first (type the tenant's id to confirm) stops the tenant and marks it deleted, keeping everything (its record, host names, key and settings file). A deleted tenant can be **restored** (it comes back suspended). **Purge** (type the id again) then removes the record, the host names and the sealed key, so the settings file can never be opened again. The file itself is left on the server for an operator to remove: the platform admin does not delete files. A purged id can be used again only once that file is gone.
- Tenants listed in the platform file are shown, and are changed in the file, not here.

### The API

All under `/platform-api`, on the admin host, as JSON. Writes must be sent as JSON, and a write from another site is refused.

| Route                                                         | What it does                                                                                                                                                      |
| :------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /platform-api/me`                                        | Who is signed in, and which variable names a tenant may name (`passableEnv`).                                                                                     |
| `GET /platform-api/tenants`, `.../tenants/:id`                | The tenants, as described above.                                                                                                                                  |
| `POST /platform-api/tenants`                                  | Make one: `{ id, name?, hosts, admins, identity, config? }`.                                                                                                      |
| `PATCH /platform-api/tenants/:id`                             | Change one: any of `{ name, hosts, identity, admins }`.                                                                                                           |
| `POST /platform-api/tenants/:id/suspend`, `resume`, `restore` | Suspend, resume, or undo a delete.                                                                                                                                |
| `DELETE /platform-api/tenants/:id`                            | The first delete: `{ confirm: "<id>" }`.                                                                                                                          |
| `POST /platform-api/tenants/:id/purge`                        | The permanent one, after a delete: `{ confirm: "<id>" }`.                                                                                                         |
| `GET /platform-api/health`                                    | Per tenant: whether its runtime is held, its schedule running, the class and time of its last error, and the variables it is passed that are not set. No content. |
| `GET /platform-api/audit?tenant=&action=&limit=`              | The platform audit log, newest first.                                                                                                                             |

A refusal is `{ error, reason, problems? }` with a fixed `error` code (`invalid`, `invalid_config`, `not_found`, `conflict`, `listed_in_file`, `deleted`, `not_deleted`, `confirm_mismatch`, `audit_failed`) and a `reason` in plain words that names no secret. The route list is recorded in `platform-route-authorization.test.ts`, which fails when a route is added without a decision.

### The audit log

Every act is written to the platform audit log, a file next to the platform store (`platform-audit.jsonl`, one JSON entry a line, appended): who (the platform admin's name and address), which act, which tenant, and a small detail of counts and short words (how many host names, which kind of sign-in). Never a setting value, an address of a tenant's admin, a secret or anything of a tenant's work. It is written after the act is done; if it cannot be written the answer is `500 audit_failed` and says the act was done, so look at the log file and then at the tenant. A platform admin's sign-in is recorded as `platform.signed-in` (no tenant): once at the start of a spell of use, which is the first request after an hour without one, not on every request. If that entry cannot be written the error is logged and the admin is not locked out (every write they make is audited on its own). A key rotation from the command line is recorded as `platform.key-rotated` when the log file already exists (see [operations-multi-tenant.md](operations-multi-tenant.md)).

### What was not checked

Everything here is checked against fakes and stand-ins: no real identity provider, and no browser beyond the component tests. The OIDC sign-in of the platform admin is the same code as a tenant's (with its own cookie name and key), and was not run against a provider. Scheduled work for tenants served from a platform file was checked with fakes (a fake notifier and an injected timer), not by waiting for a real morning post.

## Known gaps

- **Tier 1 settings from the app and self-service sign-up are in progress.** Today the platform admin makes a tenant and sets its connections, identity and admins; a tenant admin cannot yet change them from the app, and nobody can sign up on their own.
- **Limits are one set for the platform.** They are on by default with `serve --platform` (`limits: off` applies none) but cannot be set per tenant, are kept in memory per process, and do not apply to a single-config deployment. See [operations-multi-tenant.md](operations-multi-tenant.md).
- **No usage view.** Neither a tenant nor the platform admin can see how much of a limit a tenant has used.
- **Untried against live systems.** See the next section.

## What was not checked

Everything here is checked against fakes and stand-ins. Nothing was run against a live Jira, GitHub, Confluence or identity provider, and no multi-host deployment (a wildcard certificate, a proxy sending many hosts) has been tried: that is phase 9 of the design. What has been run: the built command line serving two tenants and the platform admin on `*.localhost` names with a stand-in sign-in ([multi-tenant-quickstart.md](multi-tenant-quickstart.md)), and the end-to-end test above. The image itself in platform mode is run only by the CI job "image" (the place this was written had no Docker).
