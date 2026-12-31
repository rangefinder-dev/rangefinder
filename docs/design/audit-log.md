# The audit log: design

This is the second half of [identity-sessions-audit.md](identity-sessions-audit.md). The first half (sessions, deactivation, the second-factor rule) is built. This half is built too, with the gaps named at the end. What it does for a user is in [../audit-log.md](../audit-log.md). The rules do not change: Rangefinder never moves a ticket, approves or merges by itself, and the log only records.

## Names

The ticket audit keeps `docs/audit.md`, the Audit page and `rangefinder audit`. The new work uses `docs/audit-log.md`, the Audit log page (`/audit-log`), `/api/audit-log` and `rangefinder audit-log`. The settings history (`/api/audit`) is a third thing and is unchanged.

## One writer

There was already a writer: the tenant store's `audit` table, written by the store in the same transaction as a setting, a secret or a connection, with triggers that refuse an update. It is the one writer. It grew columns (`event`, `detail`, `prev_hash`, `hash`) and a small `audit_meta` table, in store schema version 8, on both SQLite and Postgres. `appendAudit` in `packages/store/src/audit-log.ts` is the only function that inserts a row, and `store.audit.record(event)` is the small API for anything else that needs a row.

**Adding an action** (for API tokens and SCIM, or anything later) takes two steps: add an entry to `AUDIT_CATALOG` in `packages/store/src/audit-log.ts` (name, group, summary, who, what it is about, the facts it may carry), and call `store.audit.record({action, by, target, detail})` where the act happens, in the same transaction where the store does it itself, or after it where the act is made elsewhere. A fact not named by the entry, or text that is long or has control characters, throws `AuditEventError`: so a value cannot get in by accident. A test checks that every catalog action is in `docs/audit-log.md`.

The old rows (settings, secrets, connections) are given the action names the catalog uses (`setting.set`, `secret.replaced`...). The settings history list filters to those kinds, so session rows do not appear in it.

## Tenants and the platform

The store is one per tenant, so a chain is per tenant. The platform has its own audit log (a file, `platform.auditRetentionDays`), which holds the platform admins' acts on tenants and the telemetry exporter acts. Those stay there. They are in the unified catalog (`auditCatalog()` in compose) with scope `platform`, so a reader can see every action there is and where it is kept. Moving them into each tenant's log was rejected: a platform admin acts on tenants that are suspended or deleted, and a tenant's admin should not be able to read or prune the platform's acts.

## The chain

The hash of a row is SHA-256 of a JSON array of the previous hash (empty at the start), the time, the person's name and address, the kind, the target, the action, the old and new values (stored for the settings history, never exposed by the log's API), the event name and the facts. The id is not in it, so that it does not matter whether ids are dense. Rows written before the migration have no hash and are "unchained": they are counted and not checked. The first new row chains from nothing.

`verify` walks the rows in id order and reports the first of: a hash that is not the one the content gives (`content-changed`), a row whose previous hash is not the one before it (`link-broken`: a row was taken from the middle), a hash that was removed (`hash-missing`), a first row that does not start from the anchor (`start-mismatch`).

**Pruning keeps it checkable.** Before a prune deletes rows, the store records the hash of the last row to go as `anchor_hash` (and its id as `anchor_id`), and the first kept row must chain from it. The delete trigger lets a delete through only for ids up to `prune_through`, which a prune sets inside its own transaction and clears. A delete from outside a prune is refused by the trigger, on both backends.

**What a hash chain does not give.** It does not detect the removal of the newest rows, and it does not stop someone who can write the store file and recompute every hash. We say so in the user doc, expose `headHash` so it can be compared with a copy kept elsewhere, and do not claim more. A stronger form would sign the head with a key held outside the store, or publish it to a log nobody here can edit. Neither is built.

## Retention

By age only. The 5000 row cap is removed (version 2's historic migration keeps its own constant, so that an old store still migrates). The setting `auditLog.retentionDays` is tier 2, 7 to 3650, and a shared server's platform file bounds it (`limits.maxAuditRetentionDays`), both when it is saved (`putSetting` refuses it with the limit named) and when used (the lower wins, and the page says the platform's number is in force). A prune runs when a tenant's runtime starts and then each hour, from a timer that does not keep the process alive and from the tenant's requests, and writes `audit-log.pruned`.

## The stream

A signed webhook only. Design points, each on purpose:

- **The log is the queue.** A cursor, `stream_through`, in `audit_meta` says the last row delivered. Nothing is held in memory that could be lost on a restart, and the queue is bounded by the retention. Switching it on starts at the newest row. Switching it off clears the cursor.
- **Bounded:** 100 rows a body, at most 20 bodies a pass, a ten second timeout.
- **One retry** after a second, then a back off (60 seconds, doubling to 15 minutes) without moving the cursor.
- **Redirects are refused** (`redirect: 'error'`), the response body is never read, and the address is checked as the other tenant outbound addresses are: https, a host name, no login, query or fragment, and the platform's allowed hosts. The call goes through the tenant's guarded, pinned fetch when there is one.
- **Signed:** HMAC-SHA256 under the vault secret, over the timestamp, a full stop and the body. The key has a fixed name and purpose (`AUDIT_STREAM_SECRET`, purpose `audit-stream`), and a setting that enables the stream cannot be saved until it is in the vault.
- **What it says of itself** is fixed words: sending, off, not allowed, host not allowed, no key, failing. Never the address, the key or what the destination said.

**Why not the OpenTelemetry logs signal.** It was asked for "if it fits without a new dependency". It does not fit. The exporters' log records carry only the attributes `rangefinder.code` and `error.type`, a body of at most 500 characters, and a redactor that replaces addresses and URLs with a placeholder, all on purpose, so that telemetry holds no personal data. An audit row without who did it is not an audit row. Changing the allow-list for one signal would break the promise that telemetry carries no names, and each tenant exporter inherits it. So `AuditStreamSchema.kind` is `webhook` alone, and the schema refuses anything else. A SIEM can take a webhook; a collector that wants OTLP can be fed by a small receiver of the owner's.

## Where events are written

- **In the store, in the same transaction as the act:** sign-in (a session started), sign-out, sessions revoked (one, all of a person's, all, deactivation), deactivate, reactivate, setting set and removed, secret set, replaced and removed, connection set, replaced and removed.
- **In the server, after the act, best effort:** `move.made` (after the tracker accepted the move, including the partly done case), `tenant-settings.saved` and `reverted` with `role.changed` when the admins part was in it, `audit-log.exported`. If the write fails the act stands and the error is logged: the act was made at the tracker or at the platform store, and cannot be undone by a failure to note it.

## Web

An **Audit log** page for admins (`/audit-log`): the rows with filters and "Show older", the two download buttons (using the filters), the chain status with "Check now", the retention, and the destination with its state. Its two settings are not in the general list on the Settings page.

## Left for the owner

1. **A signed head.** To catch removal of the newest rows by someone with store access, the head hash has to be kept outside the store: signed with a key from outside, or sent where the tenant cannot edit it. The webhook is a way to do the second.
2. **OpenTelemetry for audit rows**, if wanted, needs a decision to carry names through a path built to remove them, probably as a separate pipeline with its own allow-list rather than a change to the telemetry one.
3. **Platform acts in a tenant's log.** Whether a tenant should see the platform admin acts that concern it (suspend, key rotation, limits), as read-only rows, is a policy question.
4. **API token and SCIM actions** are added by that work, to the catalog, as above. Its store migration must be renumbered after version 8 if it merges second.
5. **Rank and priority changes** are not written.
6. **Whether to keep the tenant's retention minimum at 7 days.**
