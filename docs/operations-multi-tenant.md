# Running many tenants: operations

Notes for whoever runs a deployment that serves several organisations ("tenants"). The design is in [design/multi-tenancy.md](design/multi-tenancy.md). Nothing here was checked against a live proxy, certificate authority or site: the commands and settings named are the usual ones, and each deployment should confirm them on its own platform. Use your own host names where this page says `example`.

## Status of what this page describes

- Built: request limits, outbound and model budgets, the deny list for private addresses, the limiter on unknown hosts, and the load check of the runtime cap (all below).
- Not built yet: the platform store and the platform key (phase 3 of the design). The key rotation runbook is written for how the design says it will work, and says where it cannot be followed yet.

## Host names, a wildcard certificate and the proxy

Each tenant is found by its host name (`HostTenantResolver`): a tenant "acme" might be `acme.rangefinder.example`. A wildcard name (`*.rangefinder.example`) means a new tenant needs no new certificate.

- **Certificate.** One wildcard certificate for `*.<your domain>`. A wildcard needs a DNS challenge where a public authority such as Let's Encrypt issues it, so the certificate tool needs a DNS credential for the zone. Keep that credential narrow (the one zone) and out of Rangefinder's environment: only the proxy or certificate tool holds it. A wildcard covers one label: `acme.rangefinder.example` yes, `a.b.rangefinder.example` no. It does not cover the bare domain.
- **One address, many names.** A wildcard DNS record points every tenant host at the proxy. A name that is no tenant's reaches Rangefinder all the same and is answered 404 `unknown_tenant`, so the proxy's own default page is not the thing visitors see. Keep the platform host (for platform admins, a later phase) as an exact name, not under the wildcard's reach for tenants.
- **Pass the Host header through unchanged.** Rangefinder reads the `Host` header and nothing else to choose a tenant. A proxy that rewrites `Host` to its upstream name makes every request the same tenant or none. If a proxy sets `X-Forwarded-Host` instead and keeps its own `Host`, Rangefinder will not see the tenant: configure the proxy to preserve the original `Host`.
- **Sign-in in front.** Each tenant brings its own identity setting (see [sign-in.md](sign-in.md)). With an identity-aware proxy, the proxy must send the same assertion header each tenant's config names, and the network must let only the proxy reach the container. A policy per tenant host at the proxy is the usual shape.
- **Headers and size.** Forward `Host`, `X-Forwarded-For` and `X-Forwarded-Proto`. Keep a request-size limit and a read timeout at the proxy: they are the first defence, before any limit in Rangefinder.
- **One process.** Tenants are held in one process. If you run more than one, the proxy must send a host to the same process every time (the writer queue is per process).
- **Test it.** `curl -H "Host: acme.rangefinder.example" http://<container>:<port>/healthz` answers without a tenant; any other path with an unknown host answers 404 `unknown_tenant`; a known tenant that is suspended answers 403.

## Limits at the request edge

`PlatformLimits` (in `@rangefinder-dev/compose`) is given to `createTenantHost({ limits })` and to `buildTenantRuntime(tenant, options, log, limits)`. It is in memory and per process. Nothing is applied for a limit that is not set, and the default tenant is never limited unless `includeDefaultTenant` is set, so a deployment with one config file behaves exactly as before. `startServer` passes no limits.

| Limit              | What it does                                                                                                                      | Default of `PlatformLimits.withDefaults()` |
| :----------------- | :-------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------- |
| `tenantRequests`   | A token bucket per tenant. Over it: 429 `rate_limited` with `Retry-After`, before the tenant's runtime is built or touched.       | 1200 a minute, burst 200                   |
| `platformRequests` | One bucket for every tenant together (the default tenant too, where set).                                                         | 12000 a minute, burst 2000                 |
| `unknownHosts`     | Requests on a host that is no tenant's: one bucket for all of them and one per host name (at most 2000 names remembered).         | 120 a minute in all, 30 a minute a name    |
| `tenantOutbound`   | Outbound HTTP requests from one tenant's notifier and model adapter, per window.                                                  | 20000 an hour                              |
| `tenantModelCalls` | Model calls (`run`, `explore`, `edit`) from one tenant, per window. Over it: the call fails with the agent failure code `limits`. | 2000 a day                                 |
| `denyPrivate`      | The deny list below.                                                                                                              | on, with no allowed hosts                  |

The defaults are far above what one team does. They are meant to stop a runaway client, not to meter use (billing is out of scope). Measure real traffic before tightening them. Counts reset when the process restarts, and a second process has its own counts.

Limits of this design, stated plainly:

- The limit on unknown hosts is applied after the resolver has said "no tenant", so a flood of unknown hosts still costs one registry lookup each (cheap with the in-memory registry; a stored registry should cache a miss). The proxy should drop traffic for names that are not under the wildcard.
- The key of the unknown-host limiter is the `Host` header, which the sender chooses. The one bucket for all unknown hosts is what bounds a sender who varies it.
- Requests are counted per tenant, not per person or per address. Per-address limiting belongs at the proxy, which sees the real client address.

## Network controls: the deny list

A tenant supplies addresses the server will call: the webhook address of its notifier, the base address of its model API, its Jira, GitHub and Confluence addresses and its sign-in keys address. For a tenant other than the default, `PlatformLimits.outboundFor` hands the composition a `fetch` that refuses a host that is, or resolves to, a loopback, private, link-local, unspecified, unique-local, documentation, multicast, shared or benchmarking address. It reuses `isInternalAddress` from `adapter-identity-proxy` (the same ranges, and the same handling of IPv6 forms that carry an IPv4 address) and the same rule as the sign-in discovery lookup. Refusals say which host and never print a secret.

Where it is applied today: the notifier (webhook and Teams) and the model adapter (API kind), by passing the guarded `fetch` through `compose`. Where it is not yet: the tracker, source control and documents adapters build their own connections inside `compose`, and the sign-in key fetches use the adapter's own. They take a `fetch` option, so wrapping them is the same change at each place; until then a tenant's Jira, GitHub or Confluence address is checked only by whatever the proxy or network allows. Run the container where the cloud metadata address and the internal network are not routable from it. Do not treat this list as the only wall.

**DNS rebinding.** `assertPublicHost` resolves the name, checks every answer, then lets the call go ahead, and the call resolves the name again. A name that answers with a public address to the check and a private one to the connection (rebinding) is not stopped by this check alone: that window is small but real. `denyingLookup` closes it where the caller can supply a `lookup` function to the connection: it resolves once, checks the answer, and hands that same answer to the connection (Node's `https.Agent({ lookup })`, or undici's `connect: { lookup }`). The global `fetch` cannot take one without the `undici` package, which is not a dependency, so the guarded `fetch` has the window. Treat the egress firewall as the real control and this list as a second, clearer failure.

**On-premises trackers.** A tenant whose Jira really is on a private address is refused by the list. The operator can allow a host name by `allowHosts`, which is an exact-name allowance for the whole deployment, so use it only for names you have verified belong to that tenant.

## Load check of the runtime cap

At most `maxHeld` (default 50) tenant runtimes are held; the one idle longest is let go when a new tenant needs room, and a runtime with a request in flight is never let go (every one busy: 503 `busy`).

`packages/server/src/tenant-load.test.ts` is the check. With fake runtimes it sends 600 requests across 200 tenants through a cap of 8, in several orders, and checks that the number held never passes the cap, every runtime let go is closed, and with every held runtime busy a ninth tenant is told 503 `busy` while the busy ones stay. It proves the bookkeeping. It says nothing about memory or speed: a real runtime holds a SQLite file and its adapters' caches (a few MB estimated, not measured). Before raising `maxHeld`:

1. Start a real deployment with several tenants and note the process's resident memory with one tenant held and again with ten, to get memory per tenant.
2. Set `maxHeld` so that (memory per tenant x `maxHeld`) fits well inside the container's limit, and check the process's open file count against the system limit (one store file per held tenant).
3. Watch for 503 `busy` and for build churn (a tenant built again and again means the cap is below the number of active tenants).

## Rotating the platform key

Status: the platform key and the platform store are phase 3 and are not built. This runbook follows the design (each tenant has its own data key; the platform key seals the data keys; rotating re-seals the data keys and touches no tenant data). Until phase 3 exists, a single-tenant store has one key, `store.keyEnv`, and there is no rotation command for it: to change that key today, see "Losing or changing the key" in [settings.md](settings.md).

When it exists, the procedure is:

1. **Plan for a short pause, not downtime.** Rotation is done with the server stopped or with the platform admin command, never by editing files by hand.
2. **Back up first.** Copy the platform store file and every tenant store file together, and keep the current platform key. A backup of a file without its key is worthless, and so is the reverse.
3. **Make the new key** at the command line on a machine you control (`rangefinder store new-key` makes one today; the platform command will say its own). Put it in a second environment variable, for example `RANGEFINDER_PLATFORM_KEY_NEXT`, beside the current one. Never paste a key into a chat, a ticket or a command line that is logged.
4. **Re-seal.** Run the rotate command with both keys present. It opens each tenant's sealed data key with the old key, seals it again with the new one, and writes all of them in one transaction in the platform store: all rotate or none. No tenant store file is read or changed, so tenant secrets are not decrypted.
5. **Switch.** Change the variable that holds the current key to the new value, remove the "next" variable, and restart. Check `/healthz`, then sign in as an admin on one tenant and confirm a secret still opens (a read that needs the vault).
6. **Keep the old key** (offline, in the password manager) for as long as a backup made before the rotation exists. Then destroy it with those backups.
7. **If it fails half way.** Nothing is lost while the old key and the pre-rotation backup exist: restore the platform store from the backup, set the old key, start, and find the cause before trying again.
8. **If the key is lost, or may have leaked.** A lost key loses every tenant's secrets (each tenant must save its secrets again). A leaked key is rotated at once as above, and the secrets sealed under the leaked data keys should be treated as exposed to whoever also holds the store files: rotating the platform key does not change the tenants' data keys, so also rotate each tenant's secrets at their source (the tracker tokens and the rest).

Record each rotation (date, who, which key id) in the platform audit log once phase 4 gives it one. Do not write the key, or any part of it, anywhere.
