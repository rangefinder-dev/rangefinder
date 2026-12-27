# Serving several organisations

One deployment can serve many organisations ("tenants"), each with its own Jira, GitHub (or GitLab) and Confluence connections, settings, secrets, admins and sign-in, and strict walls between them. The reasoning is in [design/multi-tenancy.md](design/multi-tenancy.md). **A deployment with one config file is unchanged, and never needs anything here.**

What is built so far: the platform config file, the platform store, the `tenants` commands, the move of an existing deployment in as a tenant, the **platform admin**: a page and an API, on a host of their own, to make, change, suspend, resume and delete tenants (below), optional **self-service sign-up**, so a person can make a tenant of their own and become its first admin ([below](#self-service-sign-up)), and **tenant settings**: a tenant's own admins change their connections, admins, sign-in and modules from the app, with no config file and no environment variables ([below](#a-tenants-own-settings)).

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
signup: # optional, and OFF unless enabled: true (see "Self-service sign-up" below)
  enabled: true
  mode: approval # open, approval or invite
  baseDomain: rf.example # a tenant made by sign-up is served at <address>.rf.example
  host: join.rf.example # the public host of the sign-up page
  secretEnv: SIGNUP_SECRET # the NAME of a variable holding a random secret of 32 characters or more
```

- Each tenant's config file is the ordinary config file: its connections, identity, `admins`, modules. Its `server` section is not used. A request finds its tenant by host name before anything else, and a host no tenant has gets `404 {"error":"unknown_tenant"}`. There is no fallback tenant.
- **A tenant reads only the variables in its `passEnv`**, and none of the rest of the platform's environment. If its config has a `store`, the variable named by `store.keyEnv` must be listed there. This file is written by whoever runs the deployment, so it is not held to `platform.passableEnv` (below), which limits what the platform admin page, the API and `tenants import` may pass. Prefer to keep a tenant's secrets in its own vault (the Settings page) and not in the platform's environment.
- The file is checked when the server starts: two tenants may not share an id, a host or a store file, and a tenant may not ask for what reaches the machine itself (`demo`, `identity.kind: local`, `plan.draft`, `plan.serverDraft`, `handoff`). The server does not start otherwise.
- Tenants listed here are changed by editing the file and restarting. They are not touched by the `tenants` commands.
- **Scheduled posts** (the morning board summary) run for each tenant that sets `schedule.boardSummary`, from that tenant's own notifier and settings, in a timer of its own. The server builds such tenants when it starts and looks through the registry every minute, so a tenant added, edited, suspended or removed from the store is brought up to date without a restart. A tenant with running work is kept in memory (never let go to make room), so **`maxHeld` must be above the number of tenants that have a schedule**; the server refuses to start otherwise and says so. `/readyz` and `/healthz` are described in [operations-multi-tenant.md](operations-multi-tenant.md).

## Self-service sign-up

Off unless the platform file has a `signup` section with `enabled: true`. When it is on, a person visits the **sign-up host**, signs in, gives the name of their organisation and an address (a subdomain), and gets a new tenant with themselves as its first admin, landing on the first-run checklist. Without it only platform admins make tenants, as before. It needs `store` and `platform` in the platform file.

```yaml
signup:
  enabled: true
  mode: approval # open | approval | invite (default approval)
  baseDomain: rf.example # tenants are served at <address>.<baseDomain>
  host: join.rf.example # the public host of the sign-up page; not the platform admin host, and no tenant's
  secretEnv: SIGNUP_SECRET # NAME of a variable holding a random secret, 32 characters or more
  scheme: https # "http" only to try it on one machine
  reservedSlugs: [careers] # addresses nobody may take, besides the built-in ones
  maxTenants: 100 # the most tenants sign-up may have made, waiting ones included (until they expire)
  maxTenantsPerPerson: 1 # by verified address, with aliases folded (see "Quotas and aliases")
  pendingTtlDays: 14 # a sign-up waiting for approval expires after this many days (1 to 365)
  quotaNormalisation: # how addresses are made alike before the per-person quota counts them
    plusAddressing: true # ada+one@x and ada@x are one person
    ignoreDotsAt: [gmail.com, googlemail.com] # dots mean nothing at these domains only; [] turns it off
  allowedEmailDomains: [example.com] # optional: only these domains may sign up
  inviteCodesEnv: SIGNUP_INVITES # NAME of a variable of codes (commas or spaces); needed with mode invite
  inviteSingleUse: false # true: each code works once
  trustedProxyHops: 0 # proxies you run in front; 0 never reads X-Forwarded-For
  redirectUri: https://join.rf.example/auth/callback # with an OIDC platform sign-in; this is the default
  template: # the starting config of a new tenant; default: no tracker, every module off
    modules: {}
```

**Who can sign up.** Anyone the platform's own sign-in (`platform.identity`) lets in, with an email address the provider says is verified. Rangefinder sends no email. The person who signs up is the new tenant's first admin (its `admins`, which stays in the tenant's config, tier 1).

**The three modes.**

| Mode       | What happens                                                                                                                                                                                                                                                                                                                                                                                                |
| :--------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open`     | The tenant is made at once and is active.                                                                                                                                                                                                                                                                                                                                                                   |
| `approval` | The tenant is made and **waits**: it answers "waiting for approval" to everyone (`503 {"error":"tenant_pending"}`, a plain page for a browser). A platform admin approves or rejects it, from the Platform page (a Waiting section with Approve and Reject) or with `rangefinder tenants approve <id>` / `reject <id>`. Approving makes it active. Rejecting removes it, and its address can be used again. |
| `invite`   | The person must give a valid invitation code. Codes are in the variable named by `inviteCodesEnv`, never in the file. They are compared in constant time. With `inviteSingleUse: true` a code works once (a code is spent only when its tenant is made).                                                                                                                                                    |

**How the tenant's people sign in.** A tenant made by sign-up has `identity: { kind: platform }`: its people sign in through the platform's sign-in, by way of the sign-up host. The identity provider is only ever visited on the sign-up host, so you register one callback with it (`https://<signup host>/auth/callback`, for OIDC) and not one per tenant. A tenant's `/auth/login` sends the person to the sign-up host, which (after the platform sign-in) hands back a short-lived (60 seconds) token bound to that tenant and that sign-in attempt, signed with `signup.secretEnv`. The tenant checks it, and sets its own session cookie. A person is let in when they are one of the tenant's `admins`, or on the tenant's **member list**: the tier 2 settings `members.emails` and `members.domains`, which a tenant admin edits on the Settings page ([settings.md](settings.md)). The list is read on every request, so removing someone ends their session at once. A tenant admin does not need the list, and an address must be verified. Whichever host is given to the tenant, the hand-off goes to its first host name, which is `<address>.<baseDomain>` for a tenant made by sign-up.

**What stops abuse.**

- Every sign-up route needs a signed-in person. The address check (`GET /signup-api/slug`) answers only "available or not": it does not say whether an address is taken, reserved or waiting.
- The form is protected against forged requests: the page's token (from `GET /signup-api/me`, signed with the secret, good for two hours, tied to the person) must come back in `x-csrf-token`, the request must be JSON, and one from another site is refused.
- Limits per minute (a token bucket, per process): address checks 60 per client address (burst 20) and 30 per person (burst 15); sign-ups 6 per client address (burst 3), 3 per person (burst 3) and 60 in all (burst 20); sign-in 30 per client address (burst 15). A refusal is `429 {"error":"rate_limited"}`. The client address is the connection's, unless `trustedProxyHops` is set.
- **Behind a proxy, set `trustedProxyHops`.** With the default 0 the server never reads `X-Forwarded-For`, so behind a reverse proxy every visitor has the proxy's address and shares one set of sign-up buckets: one visitor can use them up for everyone. The server watches for this: when sign-up has seen many requests (10 or more) that carry `X-Forwarded-For` and all come from one connection address, with `trustedProxyHops` at 0, it writes one line to the log ("Sign-up sees every request from one address ... set signup.trustedProxyHops") and the Platform page shows the same words at the top of the Tenants page (it is also in `GET /platform-api/health` as `notes`) for as long as it holds. The line holds no address. Set `trustedProxyHops` to the number of proxies you run in front (1 for one), so that the client is the Nth address from the right of `X-Forwarded-For`; the proxy must add the header itself and overwrite what a visitor sent, or a visitor can pick their own bucket. The watch is a hint, not proof: a single real visitor behind a proxy looks the same, and it is silent once a second connection address is seen. Nothing was run behind a real proxy.
- An address is 3 to 40 characters: lower case letters, digits and hyphens, starting with a letter, ending with a letter or digit, no two hyphens in a row. Built-in reserved words (`www`, `admin`, `api`, `platform`, `signup`, `login`, `support` and others), your `reservedSlugs` and the platform's own host names under `baseDomain` are refused.
- Quotas: `maxTenants` in all and `maxTenantsPerPerson`. Checking the address, the quotas and making the tenant are one step, so two requests at once cannot both pass. A sign-up that has expired (see "Waiting sign-ups expire") counts toward neither.
- **Quotas and aliases.** A person could multiply the per-person quota by writing one mailbox several ways, so the quota counts addresses after they are made alike (`signup.quotaNormalisation`). The defaults: lower case; with `plusAddressing: true`, everything from the first `+` in the part before the `@` is dropped (`ada+two@example.com` is `ada@example.com`); and at the domains in `ignoreDotsAt`, which default to `gmail.com` and `googlemail.com` (one service, two names), dots in that part are dropped too (`a.d.a@gmail.com` is `ada@gmail.com`). Dots are folded only at the domains you list, because at most providers (and at a company on Google Workspace, whose own domain is not listed) `a.da@` and `ada@` are two mailboxes and two people. Plus-addressing is on by default because it is the usual way to make many addresses from one, and a provider that gives `+` another meaning is rare; set `plusAddressing: false` if yours does. Only the quota is affected: the tenant's first admin stays the address the person signed in with, exactly as given, and the audit tag below is still made from that address. It does not stop a person who owns several unrelated mailboxes; `allowedEmailDomains`, `invite` mode or approval do that. Other providers' rules (for example Yahoo's `-`) are not folded.
- A tenant made by sign-up gets the platform's default limits, and the same refusals as any tenant for what reaches the machine itself (`notForSharedHosting`). The `template` may not set `identity`, `admins`, `store` or `members`, and may not name `...Env` variables.
- **Waiting sign-ups expire.** In `approval` mode a sign-up waits at most `pendingTtlDays` (default 14). After that it stops counting toward `maxTenants` and the person's quota, its address can be asked for again, and it can no longer be approved (the platform admin is told it has expired). It is then removed, as a rejection removes it, by: the **Remove expired sign-ups** button on the Platform page (`POST /platform-api/signups/expire`), `rangefinder tenants expire`, the server's own look through the registry, about once an hour (the schedule that already runs for tenants; it starts at the first look after the server is up), and the next person who signs up. Each removal is one audit entry, `signup.expired`, with the tenant's id and the number of days and no person (the one a sign-up wrote earlier, `signup.requested`, carries only the hash tag). An active tenant never expires. If an entry cannot be written the sign-ups are still removed, and the platform admin is told (`audit_failed`).
- Audit: `signup.requested`, `signup.created`, `signup.approved`, `signup.rejected` and `signup.expired` in the platform audit log. A sign-up is recorded under the name "Sign-up" with a short tag made from a hash of the address, not the address. Approve and reject are recorded with the platform admin (or "Command line"). If the request cannot be written, nothing is made (`503 audit_failed`). The Platform page shows the address of whoever asked for a waiting tenant, which the platform admin may already see, and no more.

**The page.** The sign-up host serves the same web app with the sign-up page marked: sign in, name, address (checked as you type, after a short pause), an invitation code in invite mode, then the tenant's address or a "waiting for approval" note. A person sees their own tenants and where each stands. The sign-up host has no tenant API and no platform API: `/api`, `/platform-api` and unknown `/signup-api` routes answer `404`.

**What you must provide.** Wildcard DNS (`*.<baseDomain>` and the sign-up host pointing at the server), a certificate that covers them (a wildcard certificate, or one per tenant), and a proxy that sends every host to the server: see [operations-multi-tenant.md](operations-multi-tenant.md). Rangefinder does not make DNS records or certificates. Register the sign-up callback with an OIDC provider. Set `secretEnv` (and `inviteCodesEnv`) in the server's environment and keep them out of any tenant's `passEnv`: they are the platform's own variables and are refused for a tenant.

A tenant made by sign-up has no connections yet: its first admin gets the first-run checklist and connects Jira, GitHub or GitLab, and Confluence under Settings, Connections ([below](#a-tenants-own-settings)). Jira's status map is built there too.

## The platform store and the platform key

Tenants kept in the platform store (not listed in the file) are made with `rangefinder tenants import`. The store is one SQLite file, apart from every tenant's own store. It holds each tenant's id, name, status, host names and config, and **each tenant's data key, sealed**. It holds no tenant's work, settings values or secrets.

- Each tenant has its own settings store file and its own **data key**. The tenant's vault is opened with its data key only. The data key is sealed (AES-256-GCM) under the **platform key** and kept in the platform store: envelope encryption.
- The platform key is 32 bytes in base64, like a store key: `rangefinder store new-key` prints one. It is read from the variable named by `store.keyEnv` in the platform file. The key is **never written in a file, a log or an error**; only the variable's name is.
- Lose the platform key and every tenant's data key is lost with it: keep it somewhere safe, apart from the platform store.
- A tenant is given its own data key under the name its config uses for `store.keyEnv`, in its own environment. It is never given the platform key.
- Rotating the platform key is `rangefinder tenants rotate-key` (below). It seals the tenants' data keys again and touches no tenant data.
- Changing one tenant's own data key is a button on the tenant's page on the Platform page, `POST /platform-api/tenants/:id/rotate-key` and `rangefinder tenants rotate-data-key <id>`. It makes a new key, seals everything the tenant's store holds again under it in one transaction, and makes it current; the tenant answers `503 tenant_busy` for a moment. A crash at any point leaves a tenant that opens and an act that can be run again. See [operations-multi-tenant.md](operations-multi-tenant.md#changing-a-tenants-own-data-key).

## The `tenants` commands

All take `--platform <file>` (or `RANGEFINDER_PLATFORM`).

```bash
rangefinder tenants import <config-file> --id acme --host acme.rf.example [--host more.example] [--name Acme]
rangefinder tenants list
rangefinder tenants suspend acme
rangefinder tenants resume acme
rangefinder tenants approve <id> # a sign-up waiting for approval becomes active
rangefinder tenants reject <id> # a sign-up waiting for approval is removed, and its address is free again
rangefinder tenants expire # removes sign-ups that waited longer than signup.pendingTtlDays
rangefinder tenants rotate-key --new-key-env RANGEFINDER_PLATFORM_KEY_NEXT [--old-key-env NAME] [--dry-run]
rangefinder tenants rotate-data-key <id> [--dry-run] # one tenant's own data key; the tenant must be suspended or the server stopped
```

- **import** takes an existing config file in as a tenant. It needs the platform key. If the config has a `store` and the store file exists, set the old key's variable (the one `store.keyEnv` names) for this one command: it is read, **checked against the file**, and sealed under the platform key. The store file stays where it is. After this the variable is no longer needed for that tenant. If the store file does not exist yet, a new key is made and sealed. It refuses an id, host or store file another tenant has, and the same things the platform file refuses.
- The platform environment variables the config names (Jira token, sign-in secrets and so on) are recorded **by name** as the tenant's `passEnv`, and the command lists them, so that the tenant keeps working. Move them into its vault when it suits.
- **Which variables an import may pass.** An import never passes the platform's own variables (the platform key, the platform admin's sign-in and session secrets): it stops and names the variable. Where the platform file has a `platform` section, an import may also pass only what `platform.passableEnv` lists (see below), and otherwise it stops with an error that names the variable. A platform file with no `platform` section has no admin page or API and no list, so only the first rule applies and the person running the command is trusted with the rest.
- **list** prints each tenant: id, status, hosts, then in brackets its name (where it differs from the id), where it is kept (`config file` or `platform store`) and whether it has its own store (`own store` or `no store`). It reads only the tenant's record: no health, no config and no tenant data, and it needs no key.
- There is no command to change a tenant's host names from here. That change needs the same checks as the platform admin makes (host syntax, the admin host, clashes, an audit entry), so it is done on the Platform page or with `PATCH /platform-api/tenants/:id`, where it is recorded in the audit log.
- **rotate-key** seals every tenant's data key again under a new platform key, in one transaction, then opens each one again with the new key to prove it. `--new-key-env` names the variable holding the new key; `--old-key-env` names the one holding the current key (default: the platform file's `store.keyEnv`). `--dry-run` does and checks everything and then rolls it back. Only names of variables are ever printed. Stop the server first and restart it with the new key in `store.keyEnv` afterwards. The full, tested procedure, with backups and what to do if it fails, is in [operations-multi-tenant.md](operations-multi-tenant.md).
- **rotate-data-key** changes one tenant's own data key (the key that seals its settings store), in two phases that a crash cannot leave half done: a pending key is written to the platform store, the tenant's store is sealed again in one transaction, and the pending key is made current. It cannot stop a running server's requests, so it changes only a tenant that is not active (suspend it first, or stop the server). `--dry-run` counts what would be sealed and changes nothing. It writes `tenant.key-rotated` to the audit log. The Platform page does the same with the tenant held still for the length of the act. Details, the crash-safety table and what cannot be promised: [operations-multi-tenant.md](operations-multi-tenant.md#changing-a-tenants-own-data-key).
- **approve** and **reject** act on a tenant made by sign-up that is waiting (see "Self-service sign-up"). They need the platform key and write to the audit log as "Command line". A waiting tenant cannot be suspended or resumed; it is approved or rejected.
- **expire** removes the waiting sign-ups older than `signup.pendingTtlDays` and prints their ids. It needs the platform key and sign-up switched on, and writes one `signup.expired` entry each, as "Command line".
- **suspend** and **resume** need no key. A running server sees the change on the next request, with no restart. **A suspended tenant answers `503 {"error":"tenant_suspended"}` to everything but the health check**, and keeps all its data. Its held runtime is let go at once.

### One sign-in client per tenant

Two tenants with the same OpenID Connect `issuer` and `clientId` would let every person that provider signs in into both. So it is refused everywhere a tenant's sign-in can be set, with a message that names the two tenants (and not the issuer or client id): the platform file when it is read (the server will not start), `rangefinder tenants import`, a tenant made or edited on the Platform page or with the platform API (`409 conflict`), a tenant's own Settings, Sign-in save or revert (`409 identity_clash`; the check button reports it as a problem), and a start-up in which a stored tenant shares a client with one listed in the file. A tenant listed in the platform file wins: the one made or changed later is the one refused. Two sign-ins are the same when the issuers match after lower-casing, dropping a default port, a query and any trailing slashes, and the client ids match ignoring letter case. That is wider than most providers (they treat case as different), on purpose: a false refusal costs a different client id, a false allowance lets people into the wrong tenant. Email domains do not make two tenants one provider's apart, so the earlier exception for tenants limited to different domains is gone. Sign-up itself makes only `platform` sign-ins, which name no client, so it cannot collide; the check still runs on the same code path. Not checked: the platform admin's own sign-in is not compared with tenants'.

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
- **A new tenant's first admin is guided.** On first sign-in the first admin is offered the **first-run checklist** ([setup-walkthrough.md](setup-walkthrough.md)): connections, status map, admins, sign-in and the checks, each done or not done as read from the tenant's own settings, each linking to the Settings page on the tenant's host. It is put away per tenant, with a flag in the tenant's own settings store. For a tenant kept in the platform store, the steps that were the config file's (connections, admins, sign-in) are done in the app, under Settings, Connections ([below](#a-tenants-own-settings)); for a tenant listed in the platform file they still say to ask whoever runs the deployment.
- **Secrets are not typed here, and a tenant's own are never in a variable.** A setting names its secret, such as `tokenEnv: JIRA_TOKEN`. For a tenant on a shared server the secret is read from **the tenant's own vault first** (set by the tenant's admin under Secrets, write-only, sealed with the tenant's data key), and then, only if the platform lists the name in `platform.passableEnv`, from the platform's environment. A tenant is passed only the variables `platform.passableEnv` lists, and never one of the platform's own. So a platform admin has no need to put a tenant's secrets in the server's environment: list nothing in `passableEnv` and tenants use their vaults alone.
- **Changing** a tenant: its name, host names, sign-in and tenant admins. Leaving the sign-in or admins empty keeps what is set. The tenant is built again from what it is now on its next request.
- **Suspend and resume** act at once, as from the command line.
- **Delete is two steps.** The first (type the tenant's id to confirm) stops the tenant and marks it deleted, keeping everything (its record, host names, key and settings file). A deleted tenant can be **restored** (it comes back suspended). **Purge** (type the id again) then removes the record, the host names and the sealed key, so the settings file can never be opened again. The file itself is left on the server for an operator to remove: the platform admin does not delete files. A purged id can be used again only once that file is gone.
- Tenants listed in the platform file are shown, and are changed in the file, not here.
- A tenant's own admins change its connections, admins, sign-in and modules themselves ([above](#a-tenants-own-settings)); this page shows a count of its admins and the act in the audit log, never a setting or an address.

### A tenant's own settings

On a shared server a tenant's admins have no config file and no environment to set. For a tenant **kept in the platform store** (made on the platform page or imported), its admins change what the file would hold for their own tenant, in the app, under **Settings, Connections** (`/settings/connections`, reached from the user menu, the Settings page and the first-run checklist):

| Part              | What the admin sets                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| :---------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Jira              | The **backend** (Jira Cloud, or nothing yet), the site address, the project key, the names of the secrets that hold the Jira email and token, and the **status map** (each Jira status and its stage). "Read statuses from Jira" fills the map in from the project, using the secrets named above (set them first, nothing needs saving), through the tenant's guarded fetch and the per-person limit on checks. The suggestion places a status only where its name says a stage; the rest are left for the admin. Saving needs at least one status mapped. |
| Source control    | The **backend** (GitHub, GitLab, or nothing yet). For GitHub: the API address, the repositories, and the name of the secret that holds the token. For GitLab ([gitlab.md](gitlab.md)): the GitLab API address (`https://gitlab.com/api/v4`, or a self-managed one ending in `/api/v4`), the projects as `group/project` or `group/subgroup/project`, and the name of the secret that holds the token (read_api scope). The address goes through the platform's deny list like every other.                                                                  |
| Confluence        | The **backend** (Confluence Cloud, or nothing), the site address, the spaces pages may be read from, and the names of the secrets for the account.                                                                                                                                                                                                                                                                                                                                                                                                          |
| Chat posts        | The **backend** where the morning summary is posted (a webhook for Slack, Teams or plain JSON, or Microsoft Teams, or nothing yet), the name of the secret that holds the webhook address, and for a webhook the format.                                                                                                                                                                                                                                                                                                                                    |
| Admins            | Who may change these settings, by email. At least one.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Sign-in           | OpenID Connect: the issuer, client id, the names of the client and session secrets, callback, allowed email domains. A tenant on the platform's own sign-in can keep it (and choose it, where sign-up is on); any change of sign-in is checked before it can be saved.                                                                                                                                                                                                                                                                                      |
| Members           | For a tenant that signs in through the platform (from sign-up): the email addresses and email domains let in besides the admins.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Parts that are on | Plan, Review, Board summary, Release, Specify, Reporting, Operate, Roadmap.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Secrets           | The values the settings above name. Write-only: shown as a name and a date, replaced or deleted, never read back.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Earlier settings  | The last five replaced settings, each one click from being put back.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

**Choosing a backend.** Each of Jira, Source control, Confluence and Chat posts starts with a "Backend" choice. The kinds come from the backend registry (`compose/src/backends.ts`, "Adding a backend" in [architecture.md](architecture.md)), and the settings shown for the chosen kind are drawn from its description there. Only one real kind exists for the tracker (Jira Cloud). Source control has two: GitHub and GitLab (gitlab.com or self-managed, by token; its API shapes were written from memory and are not verified against a real GitLab, see [gitlab.md](gitlab.md)). **Bitbucket and Azure Repos (source control) and Azure Boards and Jira Server (trackers) are not built.** They are listed, disabled and marked "Not available yet", so that tenant admins can see what is coming, and the server refuses them in a check, a save and a revert even if a request names them (`400 invalid_settings`, "Bitbucket is not available yet, so it cannot be chosen or saved"). The panel is titled "Source control" now that it has two kinds. A kind the registry does not know is refused too. When one is built, it becomes choosable by every tenant admin with no change to this page. Changing the kind of a part replaces its settings: whatever the old kind had set is not carried over (a request that still sends it has it left out), the check says plainly what is dropped (by the name of each setting, never a value), and the secrets the old kind named stay in the vault until they are deleted.

What a tenant's admins cannot change from here, by any route: the tenant's id, name, host names, status, limits, store, key, `server`, `plan` (server-side drafting), agents and hand-off. Those stay the platform admin's (or the platform file's). The editable parts are exactly `modules`, `tracker`, `sourceControl`, `documents`, `notifier`, `admins` and `identity` (`EDITABLE_SECTIONS` in `compose/src/tenant-settings.ts`); any other key in a request is refused. A tenant listed in the platform file, and a deployment with no `platform` section (no platform admin to save through), have no such page: `/api/tenant-settings` answers 404 `not_available` and the page says the settings are kept in a file.

**Signed in, but not a member.** On a tenant that signs in through the platform, a person whom nobody let in signs in (the platform vouches for their address) and then sees "You are not a member of this organisation", with the address they signed in as and the words "ask an admin to add your email". The server answers `403 not_a_member` with that person's own address for every `/api` call; a person with no session at all still gets `401`. Nothing says who the members are. The session they hold opens nothing, and adding them to Members lets them in at once.

**How it is saved.** The tenant's admin never writes the platform store. The route (`server/src/tenant-settings.ts`) hands the change to `PlatformAdmin.settingsFor(tenantId)`, an editor bound to that one tenant, and the platform's one writer replaces only the editable sections of that tenant's stored config. The tenant is built again from the new record on its next request, through the registry's existing cache key (the record's `version`), with no restart.

**Secrets, in order.** A config names a secret; the value lives in the tenant's own vault (the existing Secrets section, now also on the Connections page). For a tenant other than the default, the adapters read each name from the vault first (only secrets saved with the purpose "Something else"), then from the variables the platform passed it (`passableEnv`), and never from anything else (the store key is never handed to a connection, and a connection may not name the tenant's store key or sign-in secrets). A name a tenant adds for the platform to pass must be passable and start with the tenant's own prefix (`ACME_` for `acme`), so a shared prefix cannot reach another tenant's variable. Giving a second tenant the same sign-in provider and client as another is refused unless their email domains are apart (tenants kept in the platform store). A single config file is unchanged. Consequences, on purpose:

- A change that names a secret that is not set yet is refused, saying which one: otherwise the tenant could not be built and nobody could open the page to fix it. Set the secret first, then name it. (A name the platform itself reads, such as the platform key, is refused always, even if the tenant has a vault secret of that name.)
- A secret that a saved setting names cannot be deleted (409 `secret_in_use`); it can be replaced.
- A secret's value is never returned, logged, audited or put in an error. The vault already limits the count and size of secrets (`MAX_SECRETS`, `MAX_SECRET_VALUE_BYTES`).

**Checked before it is kept.** `POST /api/tenant-settings/check` is a dry run of everything a save checks, and keeps nothing:

- the same config schema as a file, and the same rule for shared servers (`notForSharedHosting`: no local sign-in, no commands run on the server);
- at least one admin (a warning if you remove yourself);
- the variable rules above;
- every address in a changed part against the platform's deny list (private, link-local and internal names are refused);
- for sign-in: the provider is asked for its details (`<issuer>/.well-known/openid-configuration`, through the tenant's guarded fetch: https, public name, no redirect, 64 KB), the client and session secrets must already be set, and a callback address must be on one of the tenant's own host names. A sign-in change **cannot be saved until a check of exactly that sign-in has passed** (kept in memory for 15 minutes). Sign-in by a proxy or load balancer cannot be tried from here; the check says so.

**Taking a change back.** Every save keeps the settings it replaced (the last five). `POST /api/tenant-settings/revert` puts one back (the newest unless a `seq` is given); the settings it replaces are kept too, so a revert can itself be undone. A save over settings that changed after they were read is refused (409 `stale`). A tenant whose sign-in was broken in a way no check could see is recovered by the platform admin, who can still change a tenant's sign-in and admins from the platform page.

**Who did it.** The list of earlier settings (which only that tenant's admins read) names who replaced each, and which parts changed. The platform audit log records `tenant.settings-saved` or `tenant.settings-reverted` for the tenant with the parts changed, and, so that the platform admin learns no tenant person's address, names no person (`A tenant admin`, `tenant:<id>`). Neither holds a setting's value or a secret.

| Route (on the tenant's own host, admins only) | What it does                                                                                                                                                                                                                                                                             |
| :-------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/tenant-settings`                    | The editable parts, the tenant's host names, earlier versions, the secrets the settings name and where each is read from (never a value), the `backends` that can be chosen for each part (planned ones marked, with the settings each needs described), and the `version` to send back. |
| `POST /api/tenant-settings/check`             | `{ sections }`: a dry run. Returns `{ ok, problems, warnings, changed, secrets, signIn }`.                                                                                                                                                                                               |
| `PUT /api/tenant-settings`                    | `{ sections, version }`: save. A part sent as `null` is removed where it may be (`documents`).                                                                                                                                                                                           |
| `POST /api/tenant-settings/revert`            | `{ seq?, version }`: put an earlier version back.                                                                                                                                                                                                                                        |

The routes are in `route-authorization.test.ts` (admin-only, 401 when not signed in) and `tenant-settings.test.ts` (tenant A's admin is a stranger to tenant B on every route; nothing of a secret in any answer, log or audit entry).

### The API

All under `/platform-api`, on the admin host, as JSON. Writes must be sent as JSON, and a write from another site is refused.

| Route                                                         | What it does                                                                                                                                                                                                                      |
| :------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /platform-api/me`                                        | Who is signed in, and which variable names a tenant may name (`passableEnv`).                                                                                                                                                     |
| `GET /platform-api/tenants`, `.../tenants/:id`                | The tenants, as described above.                                                                                                                                                                                                  |
| `POST /platform-api/tenants`                                  | Make one: `{ id, name?, hosts, admins, identity, config? }`.                                                                                                                                                                      |
| `PATCH /platform-api/tenants/:id`                             | Change one: any of `{ name, hosts, identity, admins }`.                                                                                                                                                                           |
| `POST /platform-api/tenants/:id/suspend`, `resume`, `restore` | Suspend, resume, or undo a delete.                                                                                                                                                                                                |
| `DELETE /platform-api/tenants/:id`                            | The first delete: `{ confirm: "<id>" }`.                                                                                                                                                                                          |
| `POST /platform-api/tenants/:id/purge`                        | The permanent one, after a delete: `{ confirm: "<id>" }`.                                                                                                                                                                         |
| `POST /platform-api/tenants/:id/rotate-key`                   | Changes the tenant's own data key: `{ confirm: "<id>", dryRun?: true }`. The tenant answers 503 `tenant_busy` for the length of it. Limited to 6 a minute for each admin; one at a time for a tenant (409). The answer is counts. |
| `GET /platform-api/health`                                    | Per tenant: whether its runtime is held, its schedule running, the class and time of its last error, and the variables it is passed that are not set. No content.                                                                 |
| `GET /platform-api/audit?tenant=&action=&limit=`              | The platform audit log, newest first.                                                                                                                                                                                             |

A refusal is `{ error, reason, problems? }` with a fixed `error` code (`invalid`, `invalid_config`, `not_found`, `conflict`, `listed_in_file`, `deleted`, `not_deleted`, `confirm_mismatch`, `audit_failed`) and a `reason` in plain words that names no secret. The route list is recorded in `platform-route-authorization.test.ts`, which fails when a route is added without a decision.

### The audit log

Every act is written to the platform audit log, a file next to the platform store (`platform-audit.jsonl`, one JSON entry a line, appended): who (the platform admin's name and address), which act, which tenant, and a small detail of counts and short words (how many host names, which kind of sign-in). Never a setting value, an address of a tenant's admin, a secret or anything of a tenant's work. It is written after the act is done; if it cannot be written the answer is `500 audit_failed` and says the act was done, so look at the log file and then at the tenant. A platform admin's sign-in is recorded as `platform.signed-in` (no tenant): once at the start of a spell of use, which is the first request after an hour without one, not on every request. If that entry cannot be written the error is logged and the admin is not locked out (every write they make is audited on its own). A key rotation from the command line is recorded as `platform.key-rotated` when the log file already exists (see [operations-multi-tenant.md](operations-multi-tenant.md)).

### What was not checked

Self-service sign-up, like the rest, is checked against fakes: the end-to-end test is `packages/cli/src/platform-signup-e2e.test.ts` (a real listening server, a fake proxy as the platform sign-in, requests with the Host header chosen). No real identity provider (so the OIDC hand-off from the sign-up host was not run against one), no wildcard DNS or certificate, and no browser beyond the component tests.

Everything here is checked against fakes and stand-ins: no real identity provider, and no browser beyond the component tests. The OIDC sign-in of the platform admin is the same code as a tenant's (with its own cookie name and key), and was not run against a provider. Scheduled work for tenants served from a platform file was checked with fakes (a fake notifier and an injected timer), not by waiting for a real morning post. The choice of backend was checked the same way: a browser test against the fakes covers a planned kind shown disabled, a switch of kind, and a planned kind refused when the page is bypassed. GitLab was added as a second kind of source control and checked against a stand-in GitLab only (a browser test saves it on the Connections page and the Setup check then reads the stand-in with the token); its API shapes were written from memory and are unverified against a real GitLab, and the deny list on its address is covered by unit tests, not by the browser test (with the deny list on, the stack's sign-in keys cannot be fetched through the test's stand-ins). Tenant settings were checked with fakes too: the sign-in provider is a stand-in, no real Jira, GitHub or Confluence is asked, and the Connections page was run only by component tests, not in a browser. Whether a real provider's discovery document passes the check, and whether a saved Jira or GitHub connection works, is shown by the Setup check after saving, not by the check on the page.

## Known gaps

- **Two tenants may not share a sign-in, but the check looks only at what is configured.** Two tenants with the same OpenID Connect issuer and client id are refused (below). A deployment that already had two such tenants in the platform store is not stopped: the server logs the two ids once at start. Two tenants behind the same trusted proxy or load balancer are not compared, since they name no client of their own.
- **Waiting sign-ups are removed about hourly, and when someone signs up or a platform admin asks.** There is no email to the person whose sign-up expired.
- **Limits are one set for the platform.** They are on by default with `serve --platform` (`limits: off` applies none) but cannot be set per tenant, are kept in memory per process, and do not apply to a single-config deployment. See [operations-multi-tenant.md](operations-multi-tenant.md).
- **No usage view.** Neither a tenant nor the platform admin can see how much of a limit a tenant has used.
- **Untried against live systems.** See the next section.

## What was not checked

Everything here is checked against fakes and stand-ins. Nothing was run against a live Jira, GitHub, Confluence or identity provider, and no multi-host deployment (a wildcard certificate, a proxy sending many hosts) has been tried: that is phase 9 of the design. What has been run: the built command line serving two tenants and the platform admin on `*.localhost` names with a stand-in sign-in ([multi-tenant-quickstart.md](multi-tenant-quickstart.md)), and the end-to-end test above. The image itself in platform mode is run only by the CI job "image" (the place this was written had no Docker).
