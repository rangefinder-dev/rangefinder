---

title: The security model
summary: Who can write, where secrets live, what the walls are, and what is not yet proved.
---

## The central rule

{{name}} holds no ticket, document or code data of its own. It reads your tracker, your document store and your source control. It writes only as a signed-in person, with that person's own credential, after an explicit act. It never approves a pull request, and never merges one or moves a ticket by itself (a signed-in person can move their own work where the config allows it, Jira Cloud only, and merge a pull request as themselves where an admin allows it, GitHub only).

## Identity

Three ways to know who is using it: `local` (one person on their own machine), `oidc` (it signs people in itself, with any OpenID Connect provider), or a proxy (an identity-aware proxy or an AWS load balancer signs people in and passes a signed assertion that {{name}} verifies). A shared server with `local` identity is refused where it would be unsafe. Roles are admin, member and viewer, and admins stay in the config file on purpose.

## Secrets

- A setting names its secret, for example by an environment variable name. The value is never in the config file.
- The optional vault seals each secret with AES-256-GCM under a master key, with a fresh nonce each time, and the secret's name is bound into the sealing so a copied row does not open under another name.
- A secret's value is never returned by any route, logged, audited or put in an error. A secret can be set, replaced and deleted, and never read back.

## Admin routes

Suggestion and check routes are admin only and read only. Every setting change is recorded with who and when.

## Many tenants

- A tenant's admin is a stranger to every other tenant on every route.
- Each tenant has its own data key, sealed under the platform key (envelope encryption).
- Cookies are host-only with the `__Host-` prefix where the address is https.
- Every write needs JSON, refuses `Sec-Fetch-Site: cross-site` and a foreign or null `Origin`.
- Outbound requests go through a deny list of internal addresses, and the connection is pinned to the address that was checked. A tenant's on-premises Jira needs an exact-name allowance from the operator.
- Per-tenant rate limits and outbound budgets.
- The platform audit log is append-only.

## Sessions, tokens, SCIM and the audit log

- **Sessions** are kept in the tenant's store as a hash of the cookie's id, can be ended by the person, by an admin or by deactivating the person, and end after a lifetime or an idle time. A sign-in can require a second factor from the provider.
- **Access tokens** (`rft_...`) are read-only, shown once, kept as a SHA-256, expire, and work only on `GET` routes of `/api/v1/`. **SCIM tokens** (`rfs_...`) work only on `/scim/v2`. Neither works where the other does, and SCIM can never make an admin. Both are off unless switched on.
- **The audit log** is hash-chained and checkable, never holds a setting's value, a secret or ticket text, and can be sent on to a signed webhook.
- **The build** makes SBOMs, scans the image, and on a version tag signs it and attests where it came from ([supply chain](doc:supply-chain)).

## Hand to agent

Refused on a shared server. Loopback only, local identity only, and the request's Host header must name a loopback address. It never pushes.

## What is not proved

All of this was tested against stand-ins and not against live systems, not under a real certificate authority or DNS, and has had no outside review. Notes kept on tickets can be edited by anyone who can edit comments there. Rate limits are per process. See [status and limits](/status/).

## Report a problem

Use GitHub's private vulnerability reporting on the repository. Do not open a public issue. Never put real tokens, hostnames or project keys in an issue, a pull request or a test.

Read more in [settings and the vault](doc:settings), [sign-in](doc:sign-in), [the audit log](doc:audit-log), [SCIM](doc:scim), [access tokens and the read API](doc:api) and [serving several organisations](doc:multi-tenancy).
