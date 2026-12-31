# The audit log

The audit log is the record of who did what in your Rangefinder: who signed in, who was deactivated, which settings and secrets an admin changed, and which tickets a person moved. It is for the people who have to answer "who did this, and when" to an auditor, a security team or themselves.

It is not the ticket audit. [audit.md](audit.md) (`rangefinder audit`, the Audit page) points out tickets that may not need to be open. This page is about `rangefinder audit-log`, the Audit log page and `/api/audit-log`.

**It records and shows. It changes nothing.** It never moves a ticket, approves anything or undoes an act. A row is written in the same step as the act it describes (for the acts that Rangefinder itself keeps: sessions, people, settings, secrets, connections). A move in the tracker is written after it is made.

## What is in a row

Each row has an action name from the catalog below, who did it (name and address), what it was about (a key, a setting name, an address), a few facts, the time (UTC) and the tenant. **Never in a row:** a setting's value, a secret, a token, a ticket's title, text or comment. A setting's old and new values are in the settings history on the Settings page, which only admins can read, and nowhere else.

The facts allowed for each action are fixed in the catalog. A fact that is not listed there is refused when the row is written, and so is any text that is long or holds control characters.

## The catalog

| Action                     | Who    | About                              | Facts                                  | What it means                                                                                   |
| :------------------------- | :----- | :--------------------------------- | :------------------------------------- | :---------------------------------------------------------------------------------------------- |
| `session.signed-in`        | person |                                    | `mfa`                                  | A person signed in and a session began. `mfa` is what the provider said, not a proof            |
| `session.signed-out`       | person |                                    |                                        | A person signed out and their session ended                                                     |
| `session.revoked`          | admin  | the person, where it is one person | `reason`, `count`                      | One or more sessions were ended early, by the person or by an admin                             |
| `person.deactivated`       | admin  | the person                         | `sessionsEnded`                        | An admin refused a person from now on and ended their sessions                                  |
| `person.reactivated`       | admin  | the person                         |                                        | An admin let a deactivated person sign in again                                                 |
| `role.changed`             | admin  |                                    | `admins` (how many after)              | A tenant admin saved a change to who the admins are (a shared server)                           |
| `setting.set`              | admin  | the setting's key                  |                                        | An admin saved a setting                                                                        |
| `setting.removed`          | admin  | the setting's key                  |                                        | An admin put a setting back to the config file value                                            |
| `tenant-settings.saved`    | admin  |                                    | `parts`                                | A tenant admin saved connections, sign-in, admins or modules (a shared server)                  |
| `tenant-settings.reverted` | admin  |                                    | `parts`                                | A tenant admin went back to an earlier saved version                                            |
| `secret.set`               | admin  | the secret's name                  | `purpose`                              | A secret was added to the vault                                                                 |
| `secret.replaced`          | admin  | the secret's name                  | `purpose`                              | A secret was replaced                                                                           |
| `secret.removed`           | admin  | the secret's name                  |                                        | A secret was deleted                                                                            |
| `connection.set`           | person | what the connection is for         |                                        | A person connected an account of their own                                                      |
| `connection.replaced`      | person | what the connection is for         |                                        | A person replaced it                                                                            |
| `connection.removed`       | person | what the connection is for         |                                        | A person disconnected it                                                                        |
| `token.created`            | admin  | the token's public id              | `label`, `kind`, `scopes`, `expiresAt` | An admin made an access token (never its secret; [api.md](api.md))                              |
| `token.first-used`         | system | the token's public id              | `label`, `kind`                        | An access token or a SCIM token was used for the first time                                     |
| `token.revoked`            | admin  | the token's public id              | `label`, `kind`                        | An admin revoked an access token                                                                |
| `scim.token-created`       | admin  | the token's public id              | `label`, `kind`, `scopes`, `expiresAt` | An admin made a SCIM token for an identity provider (never its secret; [scim.md](scim.md))      |
| `scim.token-revoked`       | admin  | the token's public id              | `label`, `kind`                        | An admin revoked a SCIM token                                                                   |
| `scim.user-provisioned`    | system | the person's address               | `token`, `active`                      | An identity provider added a person over SCIM. The person has no password                       |
| `scim.user-deactivated`    | system | the person's address               | `token`, `sessionsEnded`               | An identity provider deactivated a person over SCIM; sessions ended (with `person.deactivated`) |
| `scim.user-reactivated`    | system | the person's address               | `token`                                | An identity provider let a person back in over SCIM (with `person.reactivated`)                 |
| `scim.group-mapped`        | system | the group's name                   | `token`, `role`, `members`             | An identity provider added, changed or removed a group; `role` is what the name maps to now     |
| `move.made`                | person | the ticket's key                   | `to` (the stage)                       | A signed-in person moved a ticket with their own account. Only the key and the stage            |
| `audit-log.exported`       | admin  |                                    | `format`                               | An admin downloaded the audit log                                                               |
| `audit-log.pruned`         | system |                                    | `removed`, `days`                      | Rows older than the retention were removed                                                      |

### Acts of the platform, on a shared server

These are the platform admins' acts on a tenant: creating, renaming, suspending, deleting, restoring and purging a tenant, changing its hosts, config, admins, limits or data key, sign-up requests and answers, a tenant admin's save of its settings, and a tenant's own telemetry destination being set, changed, removed, stopped or resumed. They are kept in the **platform** audit log (the platform admin console, `/platform-api/audit` and its export), with the tenant's id, because a platform admin does them to a tenant that may be suspended or gone, and a tenant's own admins should not be able to read or remove them. The platform log has its own retention, `platform.auditRetentionDays`. The list is in [operations-multi-tenant.md](operations-multi-tenant.md).

### What is not covered yet

- **SCIM** writes `scim.*` rows for provisioning and for its tokens (see [scim.md](scim.md)). A change of a person's name or other details over SCIM is not written; the SCIM page shows when the provider last changed anything.
- **Ranks and priorities.** Reordering the roadmap is not written. It is a ticket-ordering act in the tracker and the tracker's own history has it.
- **Moves are written after they are made**, by the server, and only when it has a store. If the log cannot be written to at that moment the move stands and the server's error log says so. The rows that Rangefinder keeps itself (sessions, people, settings, secrets) cannot be written without the log: they are one step.
- **Reading the log is not logged**, except downloading it.

## Reading it

Admins only (those in the config file's `admins`). **Audit log** in the menu, or `GET /api/audit-log`:

```
GET /api/audit-log?action=move.made&person=ada@example.com&from=2026-12-01&to=2026-12-31&limit=50&cursor=123
```

Newest first, a page at a time (`limit` up to 200, default 50). The answer is `{kept, tenant, entries, nextCursor}`; ask again with `cursor=<nextCursor>` for the next page. `person` matches the person who did it and the person it was about. `to` as a day alone includes that day. A filter that is not valid is refused with `400 bad_filter`: it is never left out, which would show more than you asked for.

`GET /api/audit-log/status` says how many rows are kept, the retention, the destination and the actions. `GET /api/audit-log/verify` checks the chain (below).

## Downloading it

`GET /api/audit-log/export?format=csv` (or `json`), with the same filters, oldest first, written as it is read. The Audit log page has both buttons. A download is itself a row (`audit-log.exported`, with the format and nothing else).

CSV columns: `id,at,action,by_name,by_email,target,detail,hash,prev_hash,tenant`. `detail` is JSON in one cell. A cell that a spreadsheet would run as a formula (it starts with `=`, `+`, `-` or `@`) starts with an apostrophe.

From the command line, with the config file and no key:

```
rangefinder audit-log export [--format csv|json] [--config F]
rangefinder audit-log verify [--json] [--config F]
```

Both only read. `verify` exits 0 when the chain holds, and 6 when it does not, naming the first broken row by its id.

## The chain: how to tell a row was changed

Each row stores a SHA-256 hash of its content and of the hash of the row before it, for this tenant. `rangefinder audit-log verify` (or **Check now** on the page) walks the log from the start and recomputes each one. It reports the first row where the content changed, a row is missing from the middle, or a hash was taken off, by the row's id, and counts the rows that come from before the chain began (they have no hash, and no check covers them).

**What it does not catch:** removing the newest rows. A chain has no later row to disagree with. To close that, write down or send on the newest row's hash (shown on the page, and in `verify --json` as `headHash`) and compare it with what you hold. A person who can change the store file and recompute every hash can also rewrite the whole log: the chain shows tampering by someone who does not do that, and a copy kept elsewhere (below) is what shows it against someone who does.

The store also refuses, with database triggers, any change to a row and any delete other than the pruning below.

## How long rows are kept

By age and nothing else. There is no cap on the number of rows (the old cap of 5000 settings rows is gone). **Setting:** `auditLog.retentionDays`, tier 2, on the Audit log page: at least 7, at most 3650. Left empty, the platform's default applies (365 days where there is no platform file).

A shared server's platform file bounds it, in `limits`:

| Field                      | What it does                                                                                                                |
| :------------------------- | :-------------------------------------------------------------------------------------------------------------------------- |
| `auditRetentionDays`       | the days a tenant keeps when it sets none (default 365)                                                                     |
| `maxAuditRetentionDays`    | the most days any tenant may set (default 3650). A setting over it is refused, and one that was saved earlier is held to it |
| `tenantAuditStreamAllowed` | whether a tenant's admins may send their log on (default false)                                                             |
| `tenantAuditStreamHosts`   | lower case host names a tenant's webhook may be at. Empty: any public host                                                  |

Pruning runs at start and then once an hour, when the server is running. It removes the rows older than the retention and keeps the hash of the last row it removed as the anchor, so the chain still checks from what is left. The anchor is shown as "older rows were removed by retention". It writes `audit-log.pruned`.

## Sending the log on: a signed webhook

A tenant admin (or the operator of a single config file) may send new rows to a webhook, for a SIEM or a log store. Set it on the Audit log page: `auditLog.stream` is `{enabled, kind: "webhook", url}`.

- **Address:** https, at a host name (not an IP address, not localhost), no login, query or fragment in it. On a shared server the platform must allow it (`tenantAuditStreamAllowed`), and may allow only some hosts. The call goes through the same guarded connection as other outbound calls, with the tenant's own outbound budget, and a redirect is refused.
- **Key:** the vault secret `AUDIT_STREAM_SECRET`, set under Secrets for "The key that signs what the audit log sends", before the setting can be saved. It is never shown again, and never in a log, an error or the status.
- **What is sent:** `POST` with `content-type: application/json` and a body `{"tenant", "sentAt", "rows": [{"id","at","action","by":{"name","email"},"target","detail","hash","prevHash"}]}`, at most 100 rows. Two headers: `X-Rangefinder-Timestamp` (seconds) and `X-Rangefinder-Signature: v1=<hex>`, where `<hex>` is the HMAC-SHA256, under the key, of the timestamp, a full stop and the exact body text. Check the signature, and refuse a timestamp that is not recent.
- **Where it starts:** from the moment it is switched on. Rows from before are not sent; download them.
- **If the destination is down:** the log is the queue. A failed send is tried once more after a second, then Rangefinder waits (a minute, doubling to a quarter of an hour) and tries again from the same row. Nothing is dropped while the retention has not removed it. The status says "failing", never why in more than fixed words, and never the address or the answer. The page says how many rows wait.
- **Response:** any 2xx is a success. The answer's body is never read.

States, as the page words them: sending, off, not allowed by the platform, host not allowed, no signing key in the vault, failing.

**Not built: the OpenTelemetry logs signal.** The telemetry exporters remove names and addresses on purpose (a fixed list of attributes, and a redaction of addresses in text). Pushing the audit log through them would drop who did it, which is the point of the log. See [design/audit-log.md](design/audit-log.md).

## Not verified

Everything here was tested against stand-ins written for the tests, and nothing against a real SIEM, log store or webhook receiver. The signature scheme was designed here, not checked against any product's expectation: a receiver has to be written to it. The Postgres migration and the triggers were run for real against a Postgres 16 started for the purpose, not against a managed service.
