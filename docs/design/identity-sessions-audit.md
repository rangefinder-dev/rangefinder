# Identity, sessions and audit

This design covers sessions, deactivation and second-factor claims (built), and records what is left for audit. It follows the enterprise gaps review. The rules do not change: Rangefinder never moves a ticket, approves or merges by itself; it writes only as a signed-in person with their own credential.

## Sessions

- **A record per session in the tenant's store** (table `sessions`, schema version 7 in both the SQLite and the Postgres stores). The cookie carries a random `sid`; the store keeps a hash of it, and the public id shown to people is a different hash of it, so a listing cannot be used to forge a cookie. The person's address is kept as written and as a hash.
- **Checks on every request**: unknown, revoked, past the absolute end, or idle past `idleMinutes`. Anything unclear (store error) refuses the session. The last-seen time is written at most every 30 seconds.
- **Ending**: one session, all of one person's, all but the caller's, or all of a tenant's. Reasons are kept (`signed-out`, `revoked`, `deactivated`, and so on). Ended records are kept for 30 days and then removed.
- **Deactivation** is a second table (`deactivated`), checked at sign-in and on each request. It ends the person's sessions in the same transaction. An admin cannot deactivate themselves. For proxy kinds the check runs in the `/api/*` middleware and lets the request through if the store cannot be read (documented; the proxy remains the control there).
- **Tier 2 for tenants within platform maximums.** The tier 2 registry deliberately holds no `identity*` key (a test asserts it), so the length and idle time sit in the tenant's own sign-in section, which a tenant admin edits, and the platform's `limits.maxSessionHours` and `limits.maxSessionIdleMinutes` bound them when saved and when used. Owner to decide whether a true tier 2 key is wanted instead.
- **Upgrade**: a cookie without a `sid` is refused where a store exists, so everyone signs in once more.

## Not covered

- **The platform admin console** sign-in is stateless (the platform store was not changed). It cannot be ended early. A follow-up would add the same table to the platform store.
- **Proxy and load balancer kinds** keep no session.

## Second factor

`identity.requireMfa` checks the ID token's `amr` against `mfaAmrValues` (default `mfa`) and `acr` against `mfaAcrValues`; either is enough. Failure is a plain sentence that says what the provider did not assert, and never repeats the provider's values. It relies on the provider and has not been tried against a real one.

## Maximum authentication age (follow-up, not built)

`auth_time` is kept on each session. Design: sensitive actions (a settings or secret change, a deactivation, a merge) would call `requireRecentAuth(maxAgeSeconds)`; if the session's `auth_time` is older, the API answers `401 reauthenticate`, and the web app sends the person to `/auth/login?max_age=0`, whose callback must check the new `auth_time` and refresh the session's. It touches every sensitive route and the callback, so it was left for its own change with an owner decision on which actions count.

## SAML

SAML without a new dependency means writing XML signature validation (canonicalisation, reference checks, wrapping attacks). That is not recommended. The supported route is an identity bridge: an OIDC front for the SAML provider, which Rangefinder then uses as any OIDC provider. No new runtime dependency is proposed, and SCIM and API tokens are not built.

## Audit (next change)

The event catalog, hash chain with `rangefinder audit-log verify`, retention in days, export, and an optional signed webhook to a SIEM are the second part of this work, and are built: see [audit-log.md](audit-log.md) for the design and [../audit-log.md](../audit-log.md) for what a person can do. `docs/audit.md` and `rangefinder audit` already mean the ticket audit, so the new pages use other names.
