# Running many tenants: operations

Notes for whoever runs a deployment that serves several organisations ("tenants"). The design is in [design/multi-tenancy.md](design/multi-tenancy.md). Nothing here was checked against a live proxy, certificate authority or site: the commands and settings named are the usual ones, and each deployment should confirm them on its own platform. Use your own host names where this page says `example`.

## Status of what this page describes

- Built: request limits, outbound and model budgets, the deny list for private addresses (on every outbound connection of a tenant, with the connection pinned to the address that was checked), the limiter on unknown hosts, the load check of the runtime cap, platform key rotation (`rangefinder tenants rotate-key`, tested against fakes), changing one tenant's own data key (the Platform page, the API and `rangefinder tenants rotate-data-key`, tested against fakes and with a process killed in the middle), scheduled work for every tenant served from a platform file, and `/readyz`. All below.
- Built: waiting sign-ups expire (`signup.pendingTtlDays`) and are removed hourly by the server's look through the registry, by `rangefinder tenants expire` and by the Platform page.
- Built: tenant settings, so that a tenant's own admins change its connections, admins, sign-in and modules from the app (below, and [multi-tenancy.md](multi-tenancy.md#a-tenants-own-settings)).
- Not checked: any of it against a live proxy, certificate authority or site.

## Known gaps

- **Per-tenant limits.** The limits below are one set for the platform file. They cannot be set for one tenant, and a tenant cannot see or change them. They are on by default for `serve --platform` (`limits: off` applies none). The outbound and model counts are saved to the platform store and survive a restart (see "Budgets across a restart" below); a second process behind a router is not supported and the server refuses to start one on the same store.
- **Sign-up behind a proxy.** Set `signup.trustedProxyHops` to the number of proxies you run in front. At the default 0 every visitor behind the proxy shares one sign-up rate-limit bucket. The server logs one line and the Platform page shows a note when it sees that pattern (requests all from one connection address, with `X-Forwarded-For`): see [multi-tenancy.md](multi-tenancy.md#self-service-sign-up). Not checked behind a real proxy.
- **Usage is not reported.** There is no view of how much of a limit a tenant has used.
- **Outbound proxies and unusual address forms** are not handled by the pinned connection: see "What remains" under the deny list.
- **Nothing here was checked against a live proxy, certificate authority or site.**

## Health, readiness and scheduled work

- **`GET /healthz`** answers 200 `{"status":"ok","version":...}` as soon as the process listens, on any host, with no tenant looked for. It says the process is up, nothing more. Use it for "restart if this fails".
- **`GET /readyz`** answers 503 `{"status":"starting"}` until the registry has been read and every active tenant that has a schedule has been built and tried, then 200 `{"status":"ready","version":...}`. After the server begins closing it answers 503 `{"status":"closing"}`. Use it for "send traffic here". It names no tenant and says nothing of any tenant's work. A deployment with no scheduled tenant is ready as soon as the registry has been read once.
- **A tenant that cannot be built does not hold the server back.** It is logged under its own id and shown in the platform health view (`lastError`, `scheduleRunning: false`), and the next look through the registry (every minute) tries it again. So `/readyz` says the process is ready to take traffic, not that every tenant is well. Watch the platform health view for that.
- **A registry that cannot be read at start** is logged ("Background work could not start (...)"); the server keeps listening, answers `/readyz` 503, and tries again every minute until a look succeeds.
- **Scheduled work.** Each tenant whose config has `schedule.boardSummary` posts from its own notifier, started once the server listens, and is pinned in memory while it runs. **`maxHeld` must be above the number of active tenants with a schedule**, or no other tenant could be built: the server refuses to start with "Cannot start: N tenants have scheduled work ... but maxHeld is M" (the default is 50; `maxHeld` in the platform file). A tenant that gets a schedule later, by an edit in the store, while every place is pinned is logged ("No room to start background work.") and its schedule does not run until there is room: raise `maxHeld` and restart. Run scheduled tenants in one process: each instance posts its own copy.
- The container's own health check (`Dockerfile`) still calls `/healthz`, on purpose: it means "restart if the process is gone", and a tenant that cannot be built must not make an orchestrator restart everyone. A proxy or orchestrator that routes by readiness should call `/readyz`. Not checked against a real orchestrator. The volume layout and variables for the container are in [deploy-multi-tenant.md](deploy-multi-tenant.md).

## Host names, a wildcard certificate and the proxy

Each tenant is found by its host name (`HostTenantResolver`): a tenant "acme" might be `acme.rangefinder.example`. A wildcard name (`*.rangefinder.example`) means a new tenant needs no new certificate.

- **Certificate.** One wildcard certificate for `*.<your domain>`. A wildcard needs a DNS challenge where a public authority such as Let's Encrypt issues it, so the certificate tool needs a DNS credential for the zone. Keep that credential narrow (the one zone) and out of Rangefinder's environment: only the proxy or certificate tool holds it. A wildcard covers one label: `acme.rangefinder.example` yes, `a.b.rangefinder.example` no. It does not cover the bare domain.
- **One address, many names.** A wildcard DNS record points every tenant host at the proxy. A name that is no tenant's reaches Rangefinder all the same and is answered 404 `unknown_tenant`, so the proxy's own default page is not the thing visitors see. Keep the platform host (for platform admins, a later phase) as an exact name, not under the wildcard's reach for tenants.
- **Pass the Host header through unchanged.** Rangefinder reads the `Host` header and nothing else to choose a tenant. A proxy that rewrites `Host` to its upstream name makes every request the same tenant or none. If a proxy sets `X-Forwarded-Host` instead and keeps its own `Host`, Rangefinder will not see the tenant: configure the proxy to preserve the original `Host`.
- **Sign-in in front.** Each tenant brings its own identity setting (see [sign-in.md](sign-in.md)). With an identity-aware proxy, the proxy must send the same assertion header each tenant's config names, and the network must let only the proxy reach the container. A policy per tenant host at the proxy is the usual shape.
- **Headers and size.** Forward `Host`, `X-Forwarded-For` and `X-Forwarded-Proto`. Keep a request-size limit and a read timeout at the proxy: they are the first defence, before any limit in Rangefinder.
- **One process.** Tenants are held in one process, and two processes on one platform store are not supported: each would count its own budgets and each would run every tenant's scheduled work. `serve --platform` writes a lock file beside the platform store (`<store path>.lock`, naming the process and machine) and refuses to start when another live process on the same machine holds it, with a message that says so. The lock is taken over when its process is gone, when it names this very process number (a restart in the same container) or when it names another machine (a replaced container). If you are sure nothing is running, remove the file. The lock cannot see a second server on another machine that shares the disk: do not share the store between machines. For a deploy that must not overlap, stop the old process before starting the new one (the lock refuses an overlap on one machine). **In containers an overlap is not seen:** a replacement container has its own machine name, so the lock treats the old one as gone. Under Coolify turn rolling updates off for this application (or use a stop-then-start deploy), so that the old container has stopped before the new one starts; the lock does not protect you there. A lock file that is not a plain file (a link), or that names no real process number, is taken over, and is never written through.
- **Test it.** `curl -H "Host: acme.rangefinder.example" http://<container>:<port>/healthz` answers without a tenant; any other path with an unknown host answers 404 `unknown_tenant`; a known tenant that is suspended answers 403.

## Limits at the request edge

`PlatformLimits` (in `@rangefinder-dev/compose`) is given to `createTenantHost({ limits })` and to `buildTenantRuntime(tenant, options, log, limits)`. It is in memory and per process. The default tenant is never limited unless `includeDefaultTenant` is set, so a deployment with one config file (`serve --config`) behaves exactly as before: `startServer` given one config applies no limits.

**A platform deployment (`serve --platform`) has limits on by default.** The platform file's `limits` section is optional:

- Left out: every limit below is on with the `withDefaults()` values.
- `limits: off`: no request limit and no budget is applied (say this only where a proxy or something else in front does the work). **The deny list stays on**: an address a tenant admin controls (the Jira, code host and Confluence addresses, the sign-in provider, everything the Setup check and the suggestion buttons reach) is still refused if it is, or resolves to, a private, loopback or link-local address, and connections are still pinned to the address judged. A tenant admin is not trusted with your network because you turned the limits off. To allow a few internal hosts, use a `limits` section with `allowHosts` instead of `off`. To lift the deny list for every tenant (all tenants are the operator's own and the tracker is on a private network), set `unsafeAllowPrivateTenantUrls: true` at the top of the platform file; the name is a warning, not a tuning knob.
- A section: the fields you set replace their defaults and the rest keep theirs. The deny list stays on. Every field is optional:

| Field in `limits`            | Unit                  | Sets                                                                                                                             |
| :--------------------------- | :-------------------- | :------------------------------------------------------------------------------------------------------------------------------- |
| `perTenantRequestsPerMinute` | requests a minute     | `tenantRequests`                                                                                                                 |
| `platformRequestsPerMinute`  | requests a minute     | `platformRequests`                                                                                                               |
| `adminRequestsPerMinute`     | requests a minute     | `platformAdminRequests`                                                                                                          |
| `unknownHostPerMinute`       | requests a minute     | `unknownHosts`: this many in all, and a quarter of it (at least 1) for any one name                                              |
| `outboundPerHour`            | requests an hour      | `tenantOutbound`                                                                                                                 |
| `modelCallsPerDay`           | calls a day           | `tenantModelCalls`                                                                                                               |
| `pinConnections`             | true or false         | `pinConnections` (below)                                                                                                         |
| `allowHosts`                 | lower case host names | the deny list's allowed hosts: names a tenant may reach although they resolve inside a network (for example an on-premises Jira) |

A rate you set gets the bucket's own burst (the rate for ten seconds, at least 5), not the larger burst of the default. Because the deny list is on, a platform whose tenants reach a Jira, a sign-in provider or a model on a private address must list those names in `allowHosts`, or those calls are refused ("points inside a network"). Check with a tenant's `rangefinder check` before the first deploy. Apart from these, each person of a tenant may use the Setup check, the checks of a tenant's settings and the suggestions (the routes that make the server connect to an address someone typed) 12 times a minute, with a burst of 6; more is answered `429` with `Retry-After`. This limit is fixed. `rangefinder serve --platform` reads this section once at start: a change needs a restart.

| Limit                   | What it does                                                                                                                                         | Default of `PlatformLimits.withDefaults()` |
| :---------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------- |
| `tenantRequests`        | A token bucket per tenant. Over it: 429 `rate_limited` with `Retry-After`, before the tenant's runtime is built or touched.                          | 1200 a minute, burst 200                   |
| `platformRequests`      | One bucket for every tenant together (the default tenant too, where set).                                                                            | 12000 a minute, burst 2000                 |
| `platformAdminRequests` | Requests on the platform admin host: one bucket for the host. Over it: 429 `rate_limited` with `Retry-After`, before the admin app sees the request. | 600 a minute, burst 60                     |
| `unknownHosts`          | Requests on a host that is no tenant's: one bucket for all of them and one per host name (at most 2000 names remembered).                            | 120 a minute in all, 30 a minute a name    |
| `tenantOutbound`        | Outbound HTTP requests from one tenant's notifier and model adapter, per window.                                                                     | 20000 an hour                              |
| `tenantModelCalls`      | Model calls (`run`, `explore`, `edit`) from one tenant, per window. Over it: the call fails with the agent failure code `limits`.                    | 2000 a day                                 |
| `denyPrivate`           | The deny list below.                                                                                                                                 | on, with no allowed hosts                  |

The defaults are far above what one team does. They are meant to stop a runaway client, not to meter use (billing is out of scope). Measure real traffic before tightening them.

### Budgets across a restart

The outbound (an hour) and model (a day) budgets of each tenant are saved to the platform store, table `budget_counters` (schema version 6, added by a migration when the server first opens the store; counts and times only, never a tenant's work). A window is saved when something was spent in it, at most once every 30 seconds (one small transaction, nothing when nothing changed), and once more when the server is closed or the process is stopped by a signal. At start the saved windows still open are read back, so a tenant that spent 1,900 of its 2,000 model calls and was restarted has 100 left. A window that ended while the server was down is not carried over; a saved row that makes no sense (a negative count, a start in the future) is ignored. Purging a tenant removes its saved counts. The request limiters (a minute) are not saved: they refill before it matters. Limits of this: a crash or a kill that gives no signal loses up to 30 seconds of spending, so a tenant can spend a little more than its budget after a crash; and two processes would each save over the other's counts, which is one more reason they are refused. A save that fails is reported on the server's error output ("The budget counts could not be saved or read. They are tried again.") and does not stop any request.

Limits of this design, stated plainly:

- **The unknown-host limit is looked at before the registry is read.** A name that has not recently answered as a tenant's (the server remembers up to 2000 host names for 60 seconds after a request found them, and learns every listed tenant's host names each time it looks through the registry) is checked against the two buckets first, without spending anything. If either is already used up the answer is 429 at once and the registry (a database read for a stored one) is not touched. Until then each unknown name still costs one lookup, and is counted when the lookup says "no tenant". So a flood costs at most as many reads as the buckets allow, and none after. The proxy should still drop traffic for names that are not under the wildcard.
- **The price of that:** while the all-hosts bucket is used up, a tenant host the server has not met yet (not seen in the last 60 seconds, and not yet found in a look through the registry) is also answered 429 with `Retry-After` until the bucket refills. A tenant that was just added is therefore slow to appear during a flood, never wrong.
- The key of the unknown-host limiter is the `Host` header, which the sender chooses. The one bucket for all unknown hosts is what bounds a sender who varies it.
- **The platform admin host is limited on its own** (`platformAdminRequests`), one bucket for the whole host and not per person: the sender's address is not known here. The default is far above what a few platform admins do. It is checked before the admin app reads anything, so a flood on that host cannot reach the sign-in or the store.
- Requests are counted per tenant, not per person or per address. Per-address limiting belongs at the proxy, which sees the real client address.

## Network controls: the deny list

A tenant supplies addresses the server will call: the webhook address of its notifier, the base address of its model API, its Jira, GitHub and Confluence addresses and its sign-in keys address. For a tenant other than the default, `PlatformLimits.outboundFor` hands the composition a `fetch` that refuses a host that is, or resolves to, a loopback, private, link-local, unspecified, unique-local, documentation, multicast, shared or benchmarking address. It reuses `isInternalAddress` from `adapter-identity-proxy` (the same ranges, and the same handling of IPv6 forms that carry an IPv4 address) and the same rule as the sign-in discovery lookup. Refusals say which host and never print a secret.

Where it is applied: every outbound connection a tenant's composition makes, through the one guarded `fetch` that `PlatformLimits.outboundFor` hands it. That is the notifier (webhook and Teams), the model adapter (API kind), the tracker (reads, releases, release records, the writer, moves, authoring and the Atlassian grant), source control (GitHub, including the App token request and the GitHub sign-in grant), documents (Confluence), the sign-in key fetches (a trusted proxy's key set, the AWS load balancer's public keys, an OpenID provider's description, keys and token calls) and identity discovery for the Settings page. Each is the same small change at the place that builds the adapter: pass `outbound.fetch`. The tracker and source control are also rebuilt with it when an admin changes their settings in the app. The default tenant has none of this unless `includeDefaultTenant` is set, so a single-config deployment builds every adapter exactly as before.

Not covered: the model adapter of kind `command` and a handoff to a local agent or cloud agents (both are refused for every tenant but the default, see the design), and anything a tenant could make the server do through a program on the machine. Run the container where the cloud metadata address and the internal network are not routable from it. Do not treat this list as the only wall.

**DNS rebinding.** A check that resolves a name, looks at the answers and then lets a connection resolve the name again has a window: a name that answers with a public address to the check and a private one to the connection gets through. `assertPublicHost` alone has that window. The guarded `fetch` closes it where it can, with no new dependency (`pinnedFetch` in `packages/compose/src/limits.ts`):

1. It resolves the name **once** with `node:dns` and has the deny list judge **every** answer (an answer list with any internal address is refused whole).
2. It makes the request with `node:http` or `node:https`, giving the connection a `lookup` that can only answer with the address that was judged. The URL's name stays the `Host` header and the TLS server name, so a certificate is still checked against the name, not the address.
3. Every redirect is followed by hand and goes through steps 1 and 2 again, so a redirect to an internal name is refused. `Authorization` and cookies are dropped when a redirect leaves the origin, and a 303 (or a 301 or 302 after a POST) becomes a GET.
4. Each connection counts against the tenant's outbound budget, so a redirect counts as another request. A refused host costs nothing.

It is on by default for any tenant that has the deny list. `pinConnections: false` in the limits turns it off (then the guarded `fetch` is check, then connect with the global `fetch`, as before).

What remains, plainly:

- **Pinned fetch does not use `HTTP_PROXY` or `HTTPS_PROXY`.** Node's `http` and `https` do not read them. A deployment whose tenants' sites are reachable only through an outbound proxy must either set `pinConnections: false` and rely on the proxy and the firewall, or pass its own transport. In that case the window above is back.
- It speaks HTTP/1.1 only, keeps no connection alive between requests (each request does its own TLS handshake), and holds a request body in memory. That is fine for the small JSON calls the adapters make. Nothing here streams an upload.
- **Libraries that fetch by themselves.** The sign-in code that verifies an OpenID token uses a library that fetches keys; it is handed the same guarded `fetch`, so it is pinned too, but this was checked only with fakes.
- **A name that is allowed (`allowHosts`) is resolved once and pinned, but not judged.** If the operator allows a name that later rebinds to an internal address, the request goes there. Allow only names that belong to the tenant.
- **IPv6 and unusual address forms** are judged by `isInternalAddress` (the same ranges as the sign-in discovery lookup). A range it does not know is not refused.
- The egress firewall is still the real control. Treat the deny list and the pinning as a second, clearer failure, and as the thing that stops a tenant admin typing an address.

**On-premises trackers.** A tenant whose Jira really is on a private address is refused by the list. The operator can allow a host name by `allowHosts`, which is an exact-name allowance for the whole deployment, so use it only for names you have verified belong to that tenant.

## Load check of the runtime cap

At most `maxHeld` (default 50) tenant runtimes are held; the one idle longest is let go when a new tenant needs room, and a runtime with a request in flight is never let go (every one busy: 503 `busy`).

`packages/server/src/tenant-load.test.ts` is the check. With fake runtimes it sends 600 requests across 200 tenants through a cap of 8, in several orders, and checks that the number held never passes the cap, every runtime let go is closed, and with every held runtime busy a ninth tenant is told 503 `busy` while the busy ones stay. It proves the bookkeeping. It says nothing about memory or speed: a real runtime holds a SQLite file and its adapters' caches (a few MB estimated, not measured). Before raising `maxHeld`:

1. Start a real deployment with several tenants and note the process's resident memory with one tenant held and again with ten, to get memory per tenant.
2. Set `maxHeld` so that (memory per tenant x `maxHeld`) fits well inside the container's limit, and check the process's open file count against the system limit (one store file per held tenant).
3. Watch for 503 `busy` and for build churn (a tenant built again and again means the cap is below the number of active tenants).

## Tenants configuring themselves

- **You no longer have to set a tenant's secrets in the server's environment.** A tenant's admin sets its Jira token, GitHub token, sign-in secrets and the rest under Secrets, in the app; they are sealed in the tenant's own settings file with the tenant's data key. Back up the platform store and the `tenants/` directory together, as before: a tenant's secrets are in its file, and its key is in the platform store. `platform.passableEnv` may now stay empty. List names only for a variable you want to hand to tenants on purpose (a shared bot token, say).
- **A tenant admin's save is a platform write.** It changes the tenant's record in the platform store (one transaction, one version), so it needs the platform key only in the sense that the platform store is open already. The record's version is the cache key: the tenant is built again on its next request, and its scheduled work is stopped and started again by the next look through the registry (at most `syncEveryMs`, 60 seconds by default).
- **Addresses a tenant admin types go through the deny list at save time**, as at connect time: a private or internal name is refused with a plain sentence, and the connection is pinned as for any tenant. With `limits: off` the deny list still applies; only `unsafeAllowPrivateTenantUrls: true` lifts it.
- **Sign-in checks make outbound requests** (the provider's `.well-known` address) through the tenant's own guarded fetch, so they count against its outbound budget (`outboundPerHour`). An admin pressing "Check these settings" over and over uses that budget; nothing else.
- **What to do for a tenant locked out** by a sign-in that passed the check and still does not work (a wrong client id, say): change the sign-in or the admins from the platform page (`PATCH /platform-api/tenants/:id`). A tenant admin who can still sign in can use "Go back one change".
- **The platform audit log** is kept to `platform.auditRetentionDays` (default 365) and read a page at a time: see [The platform audit log](#the-platform-audit-log). It gains `tenant.settings-saved` and `tenant.settings-reverted`, with the parts changed and no person's address.

## The platform audit log

The log is the file `platform-audit.jsonl` beside the platform store (one JSON entry a line). It holds who did what to which tenant, and counts and short words; nothing of a tenant's work. To keep it from growing for ever:

- **Retention.** `platform.auditRetentionDays` in the platform file (default 365; 0 keeps every entry). Entries older than that are removed when the server starts and by a write, at most once an hour. The shortened file is built beside the log as `platform-audit.jsonl.pruning`, synced, and moved into place, so an interrupted prune leaves the old file whole; the next prune does it again and overwrites a half-built leftover. A line that is not JSON, or is longer than 64 KB, is dropped by a prune (a hand edit or a torn write cannot make the file unreadable). Entry numbers never repeat. Take a copy first (the export below, or the file) if you need entries for longer than the retention: removed entries are not kept anywhere.
- **Paged reads.** The Platform page's Audit log shows 50 entries at a time, newest first, with "Show older entries"; the API's `GET /platform-api/audit?tenant=&action=&cursor=&limit=` returns at most 200 and a `nextCursor`. Choosing a tenant and a kind of act narrows it. Reading is by chunks, so the server's memory does not grow with the file.
- **Export.** "CSV file" and "JSON file" on the page (or `GET /platform-api/audit/export?format=csv|json&tenant=&action=`) download everything that matches the filter, oldest first, as the server reads it. A name or address that a spreadsheet would run as a formula (it begins with `=`, `+`, `-`, `@`, a tab or a return) is written with a leading apostrophe.
- **Health.** The Health line on the Tenants page and `GET /platform-api/health` give the number of entries, the file size, the oldest entry and the retention, so a log that is growing faster than expected is seen before the disk is full.

No database migration was needed for this. It was tried with a populated log of 6,000 entries in tests (pages, export, prune and the numbers that follow). Not tried: a log of millions of entries, or one on a network disk.

## Rotating the platform key

**Upgrading.** The platform store moves to schema version 5 (a column for a tenant's pending data key) on the first start after upgrading, and a tenant's own store is not changed by that. An older Rangefinder refuses a platform store at version 5: back up the platform store first, as for any upgrade.

The platform key seals every tenant's data key in the platform store (envelope encryption, see [multi-tenancy.md](multi-tenancy.md)). Rotation seals each data key again under a new platform key. It changes only the platform store: **no tenant's own store file is read or written, no tenant secret is decrypted, and no tenant's data key changes**. The command is `rangefinder tenants rotate-key`. It is not a button on the Platform page, on purpose: the new key has to reach the server from outside it and the server must be restarted with it. The tenant page (Platform, Tenants, a tenant) has a **Keys** panel that says this and shows when the platform key was last rotated, read from the audit log. A tenant's own data key is not changed by this rotation: that is its own act, described under "Changing a tenant's own data key" below.

```bash
rangefinder tenants rotate-key --platform platform.yaml --new-key-env RANGEFINDER_PLATFORM_KEY_NEXT [--old-key-env NAME] [--dry-run]
```

- The current key is read from the variable named by `--old-key-env`, which defaults to the platform file's `store.keyEnv`. The new key is read from `--new-key-env`. Both are **names of variables**: a key is never given on the command line, and never printed, logged or put in an error.
- It refuses a new key that is not a key, is missing, is the same key as the current one, or is named by the same variable. It refuses a current key that is not the store's (the store holds a check value sealed under its key), and refuses when any tenant's data key does not open with the current key. In every refusal nothing was changed.
- All the data keys and the store's check value are rewritten in **one transaction**: all rotate or none. Before that transaction may commit, each re-sealed key is read back from the file, opened with the new key, and compared with the key it was before. If any differ, the transaction rolls back.
- After the commit the command opens the store again with the new key, opens every tenant's data key once more, and checks that the old key no longer opens the store. It exits non-zero, with the words "restore the platform store from the backup", if any of that fails.
- `--dry-run` does all of it except the commit: the keys are re-sealed and checked inside the transaction, which is then rolled back. Use it first. It needs the same two variables, so it also shows a mistyped new key.
- A tenant with no data key (a tenant that has no store of its own) is named and left alone.

### Procedure

1. **Pick a quiet time and plan a short pause.** The server holds the current key in memory, so it needs a restart with the new key afterwards. Tenants that are already built keep working until then, but a tenant built after the rotation cannot open its data key under the old key and answers 503 `tenant_unavailable`. So stop the server before rotating, or restart it straight after.
2. **Back up first.** With the server stopped, copy the platform store file, and every tenant store file with it. Keep the current key. A backup of a file without its key is worthless, and so is the reverse.
3. **Make the new key** on a machine you control: `rangefinder store new-key`. Put it in a second environment variable, for example `RANGEFINDER_PLATFORM_KEY_NEXT`, beside the current one, in the shell that will run the command only. Do not paste a key into a chat, a ticket or a command line that is logged.
4. **Dry run.** `rangefinder tenants rotate-key --platform platform.yaml --new-key-env RANGEFINDER_PLATFORM_KEY_NEXT --dry-run`. Expect "Every one did, and nothing was changed". Fix anything it says before going on.
5. **Rotate.** The same command without `--dry-run`. Expect "Sealed N tenant data keys again ... and opened each of them again with it".
6. **Switch.** Put the new key in the variable the platform file names (`store.keyEnv`), remove the "next" variable, and start the server. Check `/healthz`, then sign in as an admin on one tenant and confirm a secret still opens (a read that needs the vault). `rangefinder tenants list` with the new key set is another quick check.
7. **Keep the old key** (offline, in the password manager) for as long as a backup made before the rotation exists. Then destroy it with those backups.
8. **If the command reports a failure.** If it says "Nothing was changed", nothing was: fix what it names and run it again. If it says the checks after the commit failed, restore the platform store from the backup of step 2, set the old key, start, and find the cause before trying again. Nothing is lost while the old key and that backup exist.
9. **If the key is lost.** Every tenant's data key is lost with it, and each tenant must save its secrets again. There is no recovery from the platform store alone.
10. **If the key may have leaked.** Rotate at once as above. This protects the platform store from now on, but a copy of the platform store taken before the rotation can still be opened by whoever has the leaked key, and it yields the tenants' data keys, which this rotation does not change. Treat the secrets sealed under those data keys as exposed to anyone who also holds those tenant store files, and replace them at their source (the tracker tokens and the rest). Then change each tenant's own data key (next section): that seals what is stored under a key the leaked copy does not hold. It does not make the old secrets safe: they were readable with the old copy, so replace them at their source too.

What was tested: the command and the store method against fakes and real temporary files: a dry run that changes nothing, a rotation that moves every data key and keeps each tenant's own store openable with its data key, a rotation that stops whole on a damaged row, the same key, a wrong current key and a missing one, and that no output holds a key. What was not: a rotation of a store of real size, a server running during one (the stop in step 1 is advice, not enforced: the transaction takes the store's write lock, so a second writer waits, but a running server is not told), and a power cut in the middle (SQLite's own journal is what protects that).

A real rotation (not a dry run) is also recorded in the platform audit log as `platform.key-rotated`, with the number of data keys moved and the name of the operating-system user who ran it (from `USER` or `USERNAME`), **but only when `platform-audit.jsonl` already exists beside the platform store** (that is, the platform admin is in use). No log file is made by the command. If the entry cannot be written, the command still exits 0 (the rotation is done and is not undone) and prints a line to say so: then note the rotation in your own change record. A dry run is never recorded. Write the date and why in your own change record as well. Do not write the key, or any part of it, anywhere.

## Changing a tenant's own data key

A tenant's data key seals everything its own settings store holds: the vault's secrets, each person's own tokens and the check value that says a key is the store's. The key itself is kept in the platform store, sealed under the platform key. Changing it makes a new key and seals all of that again under it. Reasons: a copy of the platform store and a tenant's file may have leaked together; a person who could read keys has left; or a routine change of keys.

It is three things that do the same act: the **Rotate this tenant's data key** button on the tenant's page (Platform, Tenants, a tenant, Keys), `POST /platform-api/tenants/:id/rotate-key` (for the page), and `rangefinder tenants rotate-data-key <id> [--dry-run]`.

### What it does, and why a crash anywhere is safe

1. **Holds the tenant still.** From the start to the end the tenant answers `503 {"error":"tenant_busy"}` with `Retry-After: 5`, its scheduled work is stopped, the requests it was answering are waited for (30 seconds at most: past that the whole act is refused, "still answering requests", and nothing was changed), and its runtime is let go. The tenant's status is never changed: a suspended tenant stays suspended and a tenant waiting for approval stays waiting. The hold ends in every case, failure included. Other tenants are not touched. The change runs on the server's one thread: for the largest vault the code allows (200 secrets of 8 KB each, and 300 people's tokens) the tests do it in well under a second, but it was not measured on a real server.
2. **Phase one: the new key is written down first.** A new random key is sealed under the platform key and kept in the platform store as the tenant's **pending key**, beside the current key, in one transaction. Nothing else has changed.
3. **The tenant's store is sealed again in one SQLite transaction.** Every secret, every person's token and the key check are opened with the current key, sealed with the pending key, read back from the file, opened again and compared with what they were. A mismatch, an error or a crash rolls the whole transaction back: SQLite's own journal makes it all or nothing. A value that does not open with the current key stops the act before anything is written.
4. **Phase two: the pending key becomes current.** In one transaction the sealed pending key is sealed as the current key, the pending column is cleared and the tenant's record version goes up, so that the next request builds the tenant again from the new key.
5. **The file is rewritten** (`VACUUM`) so that free pages no longer hold the old ciphertext, and the key is checked against the file once more.
6. The act is recorded in the platform audit log as `tenant.key-rotated` (who, the tenant, how many secrets and tokens, whether it finished an earlier attempt). Never a key, never a value.

If anything stops at any point, one of three states is left, and every one opens and can be finished by doing the same thing again:

| Where it stopped                                                    | What is on disk                                                           | What opens the tenant                                                                                                       | What a re-run does                                                                      |
| :------------------------------------------------------------------ | :------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------- |
| Before phase one, or before the transaction commits                 | The old key; the store as it was (a pending key may be there)             | The current key                                                                                                             | Goes on with the same pending key, seals the store, makes the key current               |
| After the store was sealed, before the pending key was made current | The store sealed under the pending key; the current key still the old one | The server finds that the store's key check does not open with the current key and does with the pending key, and uses that | Sees the store is already sealed ("already sealed"), only makes the pending key current |
| After phase two                                                     | The new key current, nothing pending                                      | The current key                                                                                                             | Nothing was pending: it makes a new key and does it all again                           |

The choice of key (try the current key; use the pending key only when the store's own key check says it was already sealed under it) is `chooseOpeningKey` in `compose/src/tenant-key-rotation.ts`. The platform key rotation moves a pending key with the other keys, so rotating the platform key between the two phases loses nothing.

The tests stop the act at every step boundary (before phase one, after it, inside the store's transaction before the commit, just after the commit, after the file was rewritten, after phase two) and check that the tenant opens and reads every secret, that a fresh platform store object over the same file agrees (a restart), and that a re-run completes. Two tests kill a child process with SIGKILL, with no handler, inside the transaction and just after it, and read the file afterwards.

### The button and the API

On the tenant's page, **Keys**, press **Rotate this tenant's data key**. The page explains the brief stop, the all-or-nothing change and what happens to personal tokens, and asks again before it does anything. The answer says how many secrets and tokens were sealed again, and in plain words why it was refused if it was. Each press is one try; pressing again after a failure finishes it.

`POST /platform-api/tenants/:id/rotate-key` takes `{"confirm": "<the tenant's id>"}` (typed, not the host name) and optionally `"dryRun": true`. It is for platform admins only (a tenant's own admin is refused 403, and the route does not exist on a tenant's host), a write from another site is refused 403, the body is JSON of at most 64 KB, and it is limited to 6 a minute (burst 3) for each platform admin, on top of the platform host's own limit. A second request for a tenant that is already being changed is refused `409`. A refusal names its reason in words; nothing in an answer is a key or a secret. The answer is counts: `secrets`, `people`, `peopleDropped`, `resumed`, `alreadySealed`, `noStoreFile`, `vacuumed`.

### The command line

```bash
rangefinder tenants rotate-data-key <id> --platform platform.yaml --dry-run
rangefinder tenants rotate-data-key <id> --platform platform.yaml
```

The command needs the platform key in the platform file's `store.keyEnv` (it opens the platform store) and a platform file with a `platform` section (it writes the audit entry as "command line (<user>)"). **It cannot stop a running server's requests**, so it changes only a tenant that is not active: suspend it first (`rangefinder tenants suspend <id>`), give a running server a minute to let go of it (its look through the registry runs every minute; the next request also lets go of a suspended tenant), run it, then resume. Or stop the server. A tenant that is active is refused with that advice. The tenant's status is not changed by the command.

`--dry-run` opens the tenant's store for reading only, opens every sealed value with the current key, seals and opens a test key to prove sealing works, and prints counts. It writes nothing in either store and writes no audit entry. A dry run does not need the tenant to be suspended.

### What it does not do, and what cannot be promised

- **Old ciphertext on disk.** The file is rewritten with `VACUUM` after the commit, and `secure_delete` is on, so free pages do not keep the old values. A rollback journal file that SQLite deleted, a filesystem snapshot, a backup made before, or a copy of the volume can still hold the old ciphertext, and with the old key (which was in the platform store before) it opens. A key change protects what is written after it; secrets that leaked before must be replaced at their source. The act says in its result when the rewrite could not be done.
- **Keys in memory.** The key buffers the code owns are overwritten with zeros after use. JavaScript strings cannot be: the key is held as text in the tenant's runtime environment while it is built, and decrypted values are strings, until the process lets them go. A process whose memory can be read (a core dump) can still show them.
- **Personal tokens saved in the first way.** A person's own token used to be sealed under the person's id, of which the file keeps only a hash, so it could not be sealed again. New tokens are sealed under the hash. An old one is sealed the new way the first time it is read. Any not yet read when the key is changed are **removed** and counted (`peopleDropped`), and those people connect again. The dry run says how many.
- **Secrets that do not open.** A secret that was changed by hand and does not open with the current key stops the whole act, names the secret (never its value) and changes nothing: delete it or set it again, then try again.
- **Two server processes.** The hold works in the process that answers the request. A second server process over the same files is not held still: it may write a secret under the old key while the change runs, and that secret would then not open. Run one process, as for the rest of this page.
- **Scheduled work already running.** A board summary being posted at the moment of the change is not waited for, as when a tenant is edited; it fails and is tried at the next time it is due.
- **Not checked** against a live server under load, a very large file, or a power cut (SQLite's own journal is what protects that; the process-kill tests are the nearest).

### Adding a sealed column later

Anything new in a tenant's store that is sealed under its key must be sealed again by `rotateStoreKey` (in `packages/store/src/sqlite-store.ts`) and listed in `SEALED_COLUMNS` there. A test fails when the schema gets a binary column that is in neither `SEALED_COLUMNS` nor `UNSEALED_COLUMNS`, when a call to the seal function appears in the store package that is not counted, and when a rotation leaves any registered cell that opens with the old key.
