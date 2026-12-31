# The public API, access tokens and (next) SCIM: design

Status: tokens and the read API are built. SCIM is designed here and built in the next change. Nothing here was run against a real client, gateway or identity provider.

## Why

An enterprise buyer asks three things before it lets a tool near its people: can a script read it, can it be given a credential that is not a person, and can the identity system add and remove people without a human clicking. This change answers the first two. A review of what an enterprise product is expected to have found all three missing: no documented public API, no API tokens, no SCIM.

## The rule the rest bends to

Rangefinder is a lens: it never moves a ticket, approves or merges by itself, and writes only as a signed-in person's explicit act with their own credential. A token is not a person. So **a token has no write scope, and none can be added by a setting**: the scopes are a fixed list in code (`API_SCOPES` in `packages/server/src/api-tokens.ts`), all reads, and a token may reach only the `GET` routes of `/api/v1/`. Anything else, including every route that writes, answers `route_not_allowed` before the route runs. A later write scope (a note on a slice, say) is a design decision with the owner, not a setting.

## Tokens

- **Form.** `rft_<id>_<secret>`: a 12-character public id, then 32 random bytes as base64url. The prefix is there for secret scanners. Only the SHA-256 of the whole token is kept (`api_tokens`, store schema 7, SQLite and Postgres). A fast hash is right here: the secret has 256 bits, so there is nothing to stretch, and a lookup by hash needs no per-row comparison. The secret is returned once and is in no log, error, history line or export; a test searches every answer, the history and the log for it.
- **Who makes one.** A signed-in admin, on the page or with the command line (which works on the store the config names, so it needs the store key like the server does). A token cannot make, list or revoke tokens.
- **Limits.** A label; a fixed set of read scopes; an expiry that is required, at most 365 days, and at most the tier 2 setting `api.tokenMaxDays`; a rate a minute; optional source ranges; at most `api.maxActiveTokens` active at once. Last use is written at most once a minute.
- **Source ranges.** Matched against the connection's address, or, behind `api.trustedProxyHops` proxies you run, the Nth from the right of `X-Forwarded-For`. A client cannot choose that address by writing the header further left. Left at 0 behind a proxy, every request seems to come from the proxy: the page and the docs say so.
- **Rate.** A fixed one-minute window per token, kept in memory by the running server. Honest limits: a restart resets it, and two servers count apart. It is a guard against a runaway script, not a meter. An address that keeps sending unknown tokens is answered 429 before the store is asked.
- **History.** The audit log ([audit-log.md](../audit-log.md)) gets `token.created`, `token.first-used` and `token.revoked`, never the secret, in its hash chain. Later uses are not written (that would fill the history); `last used` is on the row. This reuses the existing history (the same append-only table, the same cap); the only change is two new `kind`/`action` words.
- **Service principal.** A request with a token runs as `token:<id>`, a user with no admin right and an address that cannot sign in. It never reaches `roleOf`: the path allowed is read-only by construction.

### Where the switch is

Off unless allowed. One server: the file's `api.tokens`. A shared server: the platform admin gives each tenant a number, the most active tokens at once, kept with the tenant's other limits. No number means off, including for a tenant that would otherwise be allowed by its own file. A tenant's admin cannot raise it. The limit is numbers only and lives where the platform's other per-tenant limits live, so it needed no new table.

Platform-level tokens (a token that is the platform's own, for the platform admin API) are **not built**: the platform admin API is a separate app with its own sign-in, and no read route there needs one yet. Decision for the owner if it is wanted.

## The read API

`/api/v1/`, `GET` only: me, feature, slices, one slice, tasks, board, flow report, report, release view, releases, history. Each wraps what the web app already reads. The table in `packages/server/src/api-v1.ts` is the one description: the routes are registered from it, token scopes are checked from it, and the OpenAPI 3.1 document is made from it (`packages/server/src/openapi.ts`, zod's own `toJSONSchema`, so **no new dependency**). Three tests hold it together: the committed `docs/api/openapi.json` equals what the code makes; the routes the app registers equal the paths in the document; and what each route really answers parses with the schema the document gives it.

How a route is answered: for what the app already reads, the handler asks the app's own router (a request the app makes to itself, marked in the server's environment, which a client cannot set) as the person or token, so every rule, module switch and cache of the existing route applies once, and v1 does not copy any of it. Features and the history are read directly.

**What v1 promises.** Fields are only added, never removed, renamed or given another meaning; error codes and scope names do not change; a payload that is the app's own (board, reports, release view) has its promised top-level fields spelled out and the rest open. A breaking change is `/api/v2/`, and v1 keeps answering for twelve months. The OpenAPI document says so in its description, and so does [api.md](../api.md).

Pagination is an opaque offset cursor over a list read whole, with `limit` up to 200. It is simple and honest about its limit (a list that changes between pages may repeat or skip); a keyset cursor needs the tracker to give a stable order, which not every adapter does.

## SCIM (the next change)

SCIM 2.0 (RFC 7643 and 7644) so an identity provider can add and remove people and groups. Designed as: a SCIM bearer token (kind `scim`, its own scope, per tenant, made on the same page, off by default per tenant with its own number); `/scim/v2/` for ServiceProviderConfig, ResourceTypes, Schemas, Users and Groups; users and groups kept in the store as the identity provider sends them, never deleted in a way that loses history or notes; a SCIM group mapped to a role through the same `roles.*Groups` setting that the sign-in's group claim uses; deactivation ends a person's access.

## Not in this change

- SCIM.
- Platform-level tokens.
- A write scope of any kind.
- Per-token audit of every use (only the first is written).
- Webhooks, and an API for the settings.
