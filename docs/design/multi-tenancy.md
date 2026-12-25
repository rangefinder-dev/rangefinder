# Multi-tenancy

One deployment serving many organisations ("tenants"), each with its own Jira, GitHub and Confluence connections, settings, secrets, admins and sign-in, and strict walls between them.

The direction: tenants are created and managed in the app, in a store. The config file stays as the single-tenant mode, and a deployment that uses only a config file behaves exactly as it did.

Rangefinder stays a lens. Multi-tenancy changes who is served, not what is kept: work state is still in each tenant's own tracker, and the tool still writes only as a signed-in person with their own credential. The platform holds tenant records, settings, secrets (sealed) and an audit log, and nothing of any tenant's work.

Status: phases 1, 2, 3, 4, 5, 6, 7 and 9 are built (see "Phases"; how to use the registry is in [../multi-tenancy.md](../multi-tenancy.md)). The rest is the plan.

## What was found: state that would leak across tenants

Read from `packages/compose`, `server`, `store`, `adapter-identity-proxy` and `web` before the design. "Fixed" means phase 1 deals with it.

| State                                                                                                                                                                                       | Where                                                                                                            | Leaks because                                                                                | Handling                                                                                                                                                                      |
| :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One `Live`, one store, one `createApp` closure that captures `identity` and `config` once                                                                                                   | `server/start.ts`, `app.ts`                                                                                      | Everything a request does is answered from one composition                                   | Fixed: one app and one `Live` per tenant, chosen per request (`server/tenants.ts`)                                                                                            |
| Per-app limiters and caches: board-send pause, second-opinion daily limit, Specify daily counts, move and connection rates, reporting cache, build-state holds, draft gates                 | Constructed inside `createApp`                                                                                   | Not a leak while there is one app per tenant; a leak if an app were ever shared              | Fixed by construction: these are per tenant app. Test proves a limit used up in one tenant is free in another                                                                 |
| `oneAtATime` writer queue, a module-level `Map` keyed by slice key alone                                                                                                                    | `ports/structured-note.ts`                                                                                       | Two tenants' `CLAIM-1` would queue behind each other: contention and a timing signal         | Fixed: the name is prefixed with the tenant of the running request (`ports/tenant-scope.ts`, an `AsyncLocalStorage`). The default tenant's names are unchanged                |
| Caches in `WeakMap`s keyed by an adapter object: release packs, release list, plan reviewer suggestions, gate-log turns, check's slice read, memory tracker's store                         | `server/release-pack.ts`, `release-records.ts`, `plan-reviewers.ts`, `gate-log.ts`, `check.ts`, `adapter-memory` | Safe only while no two tenants hold the same adapter object                                  | Rule: adapters are built per tenant and never shared. The tenant host builds each runtime from its own tenant, and the isolation tests use the same ticket key in two tenants |
| The Jira adapter's own holds (story scan 10 s, history 5 min)                                                                                                                               | `adapter-jira`                                                                                                   | Per instance                                                                                 | Safe under the same rule                                                                                                                                                      |
| Sign-in cookies: fixed names `__Host-rangefinder_session` and `_login`; the key is derived from the session secret alone                                                                    | `adapter-identity-proxy/oidc-sign-in.ts`                                                                         | Two tenants sharing a session secret (a platform one) would accept each other's sessions     | Fixed: tenant is in the cookie name and in the key derivation. The default tenant's name and key are unchanged                                                                |
| Secrets named by environment variable, with the vault falling back to `process.env`                                                                                                         | `compose/live.ts` `secretResolver`                                                                               | A tenant could name a platform variable and read it                                          | Fixed: a tenant carries its own `env`; only the default tenant is given `process.env`                                                                                         |
| One store file and one key (`store.keyEnv`)                                                                                                                                                 | `compose/live.ts`                                                                                                | Two tenants given one file would share settings and vault                                    | Fixed in part: the registry refuses two tenants with one store path. Per-tenant keys are phase 3                                                                              |
| Scheduled work (`startSchedule`) started once with the default deps                                                                                                                         | `server/start.ts`                                                                                                | Posts would go to one tenant's notifier, or none                                             | Phase 4. Until then a tenant's schedule is not started, and the registry's rule is that scheduled tenants are pinned                                                          |
| Config that reaches the machine: `plan.draft`, `plan.serverDraft`, `handoff`, `handoff.cloud`, a `command` agent (`agent`, `review.disprove.highTierAgent`), `demo`, `identity.kind: local` | config                                                                                                           | The disk, processes and loopback have no walls between tenants                               | Fixed: the registry refuses these for any tenant but the default (`notForSharedHosting`)                                                                                      |
| Web app caches (`web/cache.ts`, `slice-shown.ts`, `local-moves.ts`), keyed by path                                                                                                          | browser                                                                                                          | Per origin, so per host: separate for a host per tenant. Shared if tenants shared one origin | The reason to choose host over path prefix                                                                                                                                    |
| Logging with `console` and no tenant                                                                                                                                                        | everywhere                                                                                                       | Log lines cannot be told apart                                                               | Phase 4: the tenant id is added to every log line and audit entry                                                                                                             |

Not shared by design: tier 1 `admins` and every setting in the registry of tier 2 settings are read from the tenant's own `Live`.

## Decisions

### How a request finds its tenant: the host name

Each tenant has one or more host names (`acme.rf.example`, or its own domain). A `TenantResolver` turns a request into a tenant or into "none", and a request with none is refused (404 `unknown_tenant`); there is no fallback tenant. It is a two-line interface, so a path prefix or a gateway header can replace it.

Why the host, and not a path prefix or the sign-in email domain:

- Cookies, `__Host-` prefixes, the browser's same-origin rules and the web app's in-memory cache are all per host. The walls between tenants in the browser come for free; with a path prefix they would all have to be rebuilt.
- The OIDC redirect address and the cross-site check (`fromAnotherSite`) already work from the host.
- The web app is served from the root and needs no change.
- The email domain is known only after sign-in, which is after the settings that say how to sign in. It also does not identify a tenant: people use shared domains, and one person may work for two tenants.

Tenant resolution happens first, before sign-in. The default tenant (a config file) has no host names and answers every request.

### The registry and where it lives

`TenantRegistry` is an interface (`get`, `byHost`, `list`). Phase 1 has the in-memory one, holding the default tenant built from the config file; phases 2 and 3 add tenants listed in a platform file and the persistent one. The persistent one keeps tenant records in a platform store: a SQLite file separate from any tenant's store, holding id, name, status, host names, and the tenant's config as data. A tenant's config is the same schema as the config file, so everything that works from a file works from a record. The tenant-management API writes it; nothing a tenant admin can do reaches it.

Tenant ids are lower case letters, digits and hyphens, at most 40, starting with a letter: safe in a cookie name, a file name and a log line.

### Secrets and keys: envelope encryption

Each tenant has its own settings store file and its own data key. The data key is sealed under a platform key (from an environment variable, as `store.keyEnv` is today) and kept in the platform store. A tenant's vault is opened with its data key only. A tenant's secrets named by environment variable are not honoured for any tenant but the default: they are vault secrets. Rotating the platform key re-seals the data keys and touches no tenant data. Deleting a tenant deletes its file and its data key, which makes any copy of the file unreadable.

### Per-tenant composition: a cache with a cap

`createTenantHost` holds a `TenantRuntime` (its `Live` and its app) per tenant, made on first use. At most `maxHeld` (default 50) are held; past that the one idle longest is let go and its store closed, and a runtime with requests in flight is never let go (when every one is busy the answer is 503 `busy`). A tenant whose record has changed (a different object from the registry) is built again on the next request, and a suspended tenant's runtime is dropped at once. A build that fails is not kept, answers 503 `tenant_unavailable` with no detail, and is retried on the next request.

### Identity per tenant

Each tenant brings its own identity configuration, which is today's `identity` (OIDC, trusted proxy, ALB). A platform identity provider that all tenants share is allowed as an option, and is then the reason tenant is in the cookie key: the same provider and secret serve many tenants, and a session for one is not one for another. Sign-in `redirectUri` is the tenant's host. `admins` stays tier 1 for the tenant: set when the tenant is created, by the platform admin, and not editable by a tenant admin from the app (the same rule as today).

Tenant admins are the people in the tenant's `admins`, with the same powers over that tenant's tier 2 settings and vault as an admin has today, and none outside it. Checked by test: an admin of one tenant is a stranger to another.

### Platform admin

A separate role with its own sign-in (its own host and its own identity), a list of platform admins in the platform's config file, and its own small API: create, rename, suspend, resume and delete tenants; set a tenant's host names, identity and first admins; see which tenants are held and whether each is healthy. It can read no tenant data: no slices, no settings values, no secrets. It sees tenant ids, status, counts and error codes. Creating a tenant is the one place the platform admin supplies a tenant's secrets, and they are written to the tenant's vault write-only.

### Rate limits, outbound budgets and SSRF

- Per tenant: today's limiters already live in the tenant's app, so each tenant has its own. Built (phase 7): an overall budget per tenant (requests a minute, outbound calls an hour, model calls a day), with a platform-wide ceiling above it, so one tenant cannot use the deployment up. The numbers are one set for the whole platform, from the platform file's optional `limits` section; a deployment started with `serve --platform` has them on with the defaults when the section is left out, and `limits: off` applies none. A platform admin cannot yet set them for one tenant (see Known gaps).
- Outbound: every tenant's calls go only to hosts its own config names (its Jira site, GitHub API, Confluence site, model hosts, notifier). The tier 1 allow-lists (`allowedModelHosts`, `allowedGitHosts`, documents) stay per tenant. The sign-in discovery lookup keeps its existing rules (https, no IP or internal name, no redirect, 64 KB). Built (phase 7): a platform-wide deny list (private and link-local ranges, resolved once and connected to at that address) that applies to every tenant, since a tenant admin may type an address.
- Unknown hosts are refused before any work is done. Phase 5 adds a cheap limiter on them so that guessing host names costs nothing.

### Background work

Built in phase 4. Scheduled posts (the morning board summary) are per tenant.

- **Started from the tenant's own runtime.** `createTenantHost` takes a `background` (`scheduleBackground` in `server/tenant-background.ts`) and a `registry`. `start()` builds every active tenant whose config has a schedule, before any request, and starts its schedule from that tenant's own `Live`: its notifier, and the settings in use when the summary is due. A tenant built by a request starts its work the same way.
- **Pinned.** A tenant whose work is running is not evictable: making room never lets it go. When every held runtime is busy or pinned, a request for a tenant that is not held is answered 503 `busy`, so `maxHeld` must be above the number of scheduled tenants. `startServer` checks this for the tenants it can see at start and refuses to start with a plain message; a scheduled tenant added later that finds no room is logged ("No room to start background work.") and tried again at the next look. A tenant with no schedule is let go as before.
- **Stopped.** The work stops, and then the store closes, when the tenant is suspended, removed from the registry, edited (it is built again, and starts afresh), released or when the host closes. `sync()` looks through the registry once; after `start()` it also runs every `syncEveryMs` (default 60 seconds), so these changes take effect without a request.
- **One tenant's trouble is its own.** Each tenant has its own timer. A failed post is caught and logged under that tenant, and the next day still runs. A tenant whose work cannot start is logged, still answers requests, and is not pinned. The timer's wake-up runs inside the tenant's scope (`runInTenant`), so everything it does has the tenant in `currentTenantId()`.
- **Wired in `startServer`.** Both paths (one config file, and a registry) pass the registry and the background to `createTenantHost` and call `start()` once listening. A registry that cannot be read at start is logged and tried again every minute.
- **A single config file** is the same path with one tenant: its schedule is started by `start()` once the server is listening.

Each instance with a schedule posts its own copy, as before: run scheduled tenants in one process.

### Log lines

Every line the server or a composition writes by itself carries the tenant: `[tenant acme] Scheduled board summary sent.` The default tenant's lines are exactly as they were. The prefix is added by `tenantLine` and `tenantLogger` (one tenant's lines) and `tenantConsole` (the default when no logger is given; it reads the running tenant). A log line never holds a secret, an address or a tenant's work, as before.

### Audit log

Each tenant's store already records who changed a setting or secret and when (the history). That stays in the tenant's store and is shown only to that tenant's admins. The platform keeps a second, separate log of platform acts (a tenant created, suspended, host changed, who did it), with no tenant data in it. Every log line carries the tenant id, and so does every entry a tenant's admin reads (`GET /api/audit` adds `tenant` to each entry; for the default tenant the field is left out, so a single-config deployment reads as before).

The platform log is the `PlatformAuditLog` interface in `compose/platform-audit.ts`, with an in-memory and a file implementation (one JSON entry a line, appended). An entry is the platform admin who did it, one of a fixed list of actions (`tenant.created`, `tenant.suspended`, `tenant.hosts-changed` and so on), the tenant id or none, and a small `detail` of short words, numbers and flags: anything else is refused, text is cut to 200 characters and kept to one line, and a failure to write says nothing of the path. The platform admin API (phase 5) calls it for each act and for each admin sign-in, and lists it for the platform admin only; `rangefinder tenants rotate-key` appends `platform.key-rotated` when the file exists.

### Isolation tests

The suite that ships with phase 1 (`server/src/tenants.test.ts`) is the pattern to keep extending: two tenants whose Jira and GitHub are different fakes, with the same ticket key in both, and a check that:

- each sees only its own slices and the other's key is not found;
- each outside call goes to its own site with its own credential;
- settings, secrets and the audit history of one are not visible in the other, and an admin of one cannot change the other;
- a tenant's sign-in cookie is not accepted by another, even with a shared session secret;
- a limit used up in one is free in the other;
- the writer queue of one does not wait for the other;
- a tenant never reads a platform environment variable;
- the number of runtimes held is capped, and a busy one is not let go;
- (phase 4) each tenant's schedule posts to its own notifier with its own id in scope, one tenant's failing job does not touch another's, work stops when a tenant is suspended, removed, edited or released, a tenant with running work is never let go, and every audit entry and log line carries its tenant (`tenant-background.test.ts`, and the audit case in `tenants.test.ts`).

Every later phase adds its own case here; a phase is not done until it does.

### Migration from one config file

Nothing to migrate. The config file is read as the tenant `default`: no host names, answering every request, its secrets from `process.env`, its cookie names, key and queue names exactly as before. `startServer` already serves through the tenant host with that one tenant. A deployment that wants tenants later turns on the platform store, and may move its existing config in as one tenant (`rangefinder tenants import <file>`, phase 3, built) keeping its store file; the old cookie name is kept for that tenant for one session length so nobody is signed out.

### Operational limits

- At most 50 tenant runtimes held (`maxHeld`); each holds one SQLite file open and its adapters' small caches.
- Start-up of a tenant is lazy, so a restart is cheap whatever the number of tenants; scheduled tenants are built at start.
- Memory per held tenant is a few MB for the app and its caches; with the default cap that is bounded. Measure before raising the cap.
- One process. Tenants are not spread over several; scaling out means more processes behind a router that sends a host to the same process each time (the writer queue is per process, as before), until a shared lock exists.

### Out of scope

- Billing, plans, quotas in money, usage reports for invoices.
- A tenant bringing its own code, adapters or hooks.
- Moving a tenant's data between deployments, other than exporting its settings (`settings export` already exists).
- Different databases or regions per tenant; a tenant on its own process is a deployment of its own.
- Letting a tenant change tier 1 settings from the app. The tier rules apply per tenant exactly as they do now.
- Cross-tenant views or reports of any kind.
- Self-service sign-up. Tenants are made by the platform admin.
- Features that need the server's disk or processes (plan drafting in checkouts, handing work to a local agent): refused for every tenant but the default.

## Findings of the isolation review

The review of the multi-tenancy build (merged as the isolation review change) left these open. Status here, so that none is lost:

| Finding                                                                                                                                                                                                                                                                 | Severity | Status                                                                                                                                                                                                                                                                                                                                                                                                                       |
| :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A platform admin making or editing a tenant could pass any platform variable to it through its `...Env` names; only the platform key was refused. A token variable could name the platform admin's own session or client secret and be sent to a tenant-chosen address. | Medium   | **Fixed.** `platform.passableEnv` (names or `PREFIX_`; default empty means none through the page or API). The platform's own variables (the platform key, and every `...Env` name of `server`, `store` and `platform`) are refused always, by `PlatformAdmin` on make and change, by `tenants import`, and at build time for any stored tenant. The create form shows the list. See [multi-tenancy.md](../multi-tenancy.md). |
| The platform admin host had no request limit of its own.                                                                                                                                                                                                                | Low      | **Fixed.** `platformAdminRequests` in `PlatformLimits`, one bucket, checked before the admin app.                                                                                                                                                                                                                                                                                                                            |
| The unknown-host limiter ran after the registry lookup, so a flood of unknown hosts cost a registry read each.                                                                                                                                                          | Low      | **Fixed.** A host that has not recently answered as a tenant's is checked against the buckets first, without spending, and refused with no read once they are used up. A tenant host not yet met is slowed for the same time (see [operations-multi-tenant.md](../operations-multi-tenant.md)).                                                                                                                              |
| `startServer` serves with no limits at all.                                                                                                                                                                                                                             | Done     | `startServer` takes `limits` (a `TenantServing` field) and `serve --platform` sets them from the platform file's optional `limits` section: on with the generous defaults when the section is left out, `limits: off` to apply none. Single-config serving is unchanged.                                                                                                                                                     |
| A prefix in `platform.passableEnv` lets one tenant name another tenant's variable under the same prefix.                                                                                                                                                                | Noted    | Documented: give each tenant its own prefix, or list names.                                                                                                                                                                                                                                                                                                                                                                  |

## Known gaps

What is not built, stated so that none is lost:

- **Tier 1 settings from the app.** A tenant admin cannot change a tenant's tier 1 settings (its connections, identity, admins) from the app; only the platform admin sets them. In progress.
- **Self-service sign-up.** Tenants are made only by a platform admin. In progress.
- **Limits per tenant.** The request, outbound and model budgets are one set for the whole platform; none can be set for one tenant. Limits are on by default for `serve --platform`, are in memory and per process (a restart or a second process starts its own count), and are not applied to a single-config deployment.
- **Nothing was run against a live Jira, GitHub, Confluence, identity provider, proxy or wildcard certificate.**
- **One process.** Tenants are not spread over several processes.
- Pinned connections do not use an outbound proxy, and the egress firewall stays the real control: [operations-multi-tenant.md](../operations-multi-tenant.md).

## Phases

1. **Done in this change.** `TenantResolver`, `TenantRegistry` (in memory), the `default` tenant built from the config, request-scoped tenant host with a capped cache, per-tenant secrets source, tenant in the sign-in cookie, tenant in the writer queue, the isolation tests, and the refusal of server-local features for non-default tenants.
2. **Done.** **Tenant-aware start-up from a list.** A `tenants` section in a platform config file (ids, hosts, the path of each tenant's config file) so a multi-tenant deployment can be run with no tenant API yet; `startServer` takes the registry; one session.
3. **Done.** **Persistent registry and per-tenant keys.** The platform store, envelope encryption, `rangefinder tenants import|list|suspend|resume`, the cookie-name carry-over for an imported tenant. As built: the platform store is `packages/store/src/platform-store.ts` (its own file, application id apart from a tenant store's); `PlatformTenantRegistry` (`compose/src/tenant-registry.ts`) serves tenants listed in the platform file together with those in the store, reads the store on every request so a suspend is seen at once, and hands back the same `Tenant` object until its record's version changes. A stored tenant's environment is its own data key under the name its config gives `store.keyEnv`, plus the platform variables named in its `passEnv` (recorded at import, by name). A suspended tenant answers a plain 503 `tenant_suspended`. The carry-over is `carryOverUntil` on the tenant: the sign-in also accepts the old cookie name under the old key until then, for that tenant only. Rotation of the platform key was added after: `rangefinder tenants rotate-key` (`PlatformStore.rotateKey`), one transaction, verified by opening each sealed key, with a dry run. Not done here: the platform admin API and UI, deleting a tenant, editing a tenant's hosts or config after import.
4. **Done.** **Background work and logs.** Per-tenant schedules, pinned runtimes, tenant id in every log line and audit entry, the platform audit log.
5. **Done.** **Platform admin API.** Sign-in for platform admins, create, edit, suspend, resume, delete a tenant, health view; no tenant data readable. As built: `platform` in the platform file (`adminHost`, its own `identity`, `admins`); `PlatformAdmin` (`compose/src/platform-admin.ts`) is the only writer, through the platform store and registry, and records each act in a `FilePlatformAuditLog` beside the store; the app is `server/src/platform-app.ts`, answered by the tenant host on the admin host before any tenant is looked for, and `/platform-api` is a 404 on every other host. Delete is soft first (suspended and marked, everything kept, restorable) and purge removes the record, hosts and sealed key but leaves the settings file for an operator. The platform's cookies are named for the tenant id `platform`, which no tenant may have. Admin sign-ins are recorded as `platform.signed-in`, once per spell of use. Not built: writing a tenant's vault secrets at creation (secrets are named by environment variable) and per-tenant budgets set from the API.
6. **Done.** **Platform admin UI.** The Platform page in `packages/web`: tenants with health, a tenant's page (change, suspend, resume, delete by typing the id, restore, purge) and the audit log. The server marks the page it serves on the admin host with a `rangefinder-surface` meta tag, and the web app draws only the Platform page when it sees it.
7. **Budgets and network controls.** Per-tenant and platform request, outbound and model budgets; deny list for private ranges at connect time; limiter on unknown hosts. Built: `compose/src/limits.ts`, wired in `createTenantHost({ limits })` and `buildTenantRuntime`; applied to every outbound connection of a tenant: the notifier, the model adapter, the tracker (reads, releases, writer, moves, authoring, the Atlassian grant), source control, documents, the sign-in key fetches and identity discovery. The guarded `fetch` resolves a name once, checks every answer and connects to the address it checked (`pinnedFetch`, node:http and node:https, no new dependency), which closes DNS rebinding except where a deployment must use an outbound proxy; what remains is in [operations-multi-tenant.md](../operations-multi-tenant.md).
8. **Done.** **Tenant onboarding.** A guided first-run for a new tenant's admin (connections, status map suggestions, repos), using the existing Settings page and suggestions on the tenant's host. As built: `GET /api/onboarding` (admin-only, read-only; `server/src/onboarding.ts`) works the steps out from the settings in use, and the web app's First-run checklist page links each to the existing Settings section or the Setup check. The one thing kept is the tier 2 flag `onboarding.dismissed`, in the tenant's own store, saved through the ordinary settings route. A tenant made with an empty config gets `tracker: none` and every module off, so it starts and shows the checklist. Not built: writing a tenant's connections from the app (they stay in the tenant's config, which the platform admin sets and a tenant admin cannot change).
9. **Operations.** Deployment notes for many hosts (wildcard certificate, proxy), a load check of the runtime cap, a runbook for rotating the platform key: [operations-multi-tenant.md](../operations-multi-tenant.md). The rotation runbook is the tested procedure for `rangefinder tenants rotate-key`.

Every API shape and Jira, GitHub and Confluence behaviour above is the same as the existing adapters assume; nothing here was checked against a live site.
