# Design: more than one process (clustering)

Status: **in progress, in two pull requests.** The first (this one) is the foundation: the seam under the stores, the Postgres store for a single-tenant server, the Postgres platform store, and leases. It changes nothing for a server that does not set `store.kind: postgres`. The second wires the platform server and its tenants to it, which is what makes more than one process safe. **Until the second lands, nothing here lets you run two processes, and the docs still say "one process" and "turn rolling updates off".** What each pull request holds is at the end.

## Where it stands today

One process holds everything. These are the facts the rest of this page changes:

- **Stores are SQLite files.** One platform store (tenant records, each tenant's sealed data key, budget counters) and one file per tenant (settings, vault, people, history, error journal, daily counts). A file has one machine and one disk.
- **A lock file** (`<platform store>.lock`) makes a second server on the same machine refuse to start. It cannot see another machine, and in containers a replacement container has its own machine name, so an overlap is not seen: rolling updates must be off.
- **Rate limits, caches and tenant runtimes are in the process.** Each process would count its own, and each would run every tenant's scheduled post.
- **Budgets are in memory** and saved to the platform store every 30 seconds (and on exit). Two processes would save over each other.
- **The platform audit log is a file** (`platform-audit.jsonl`) beside the platform store.
- **The stores are synchronous.** `Store` and `PlatformStore` are ports of plain calls: dozens of callers read a setting or reveal a secret in the middle of a request, and the stores' rules ("checked and counted in one step") are straight-line code.

## Decisions

### 1. Postgres next to SQLite, chosen by `store.kind`

`store.kind` is `sqlite` (the default, and what every existing config means) or `postgres`. A deployment that has one process keeps its file and loses nothing: the SQLite code is the same code it was, behind the same port. Postgres is for a deployment that wants more than one process. The owner chose this over keeping SQLite on shared storage (file locking over a network disk is the wrong foundation) and over a document store (nothing else here needs one).

### 2. One schema per tenant, not one database and not row-level walls

Three shapes were weighed.

| Shape                                        | For                                                                                                                                                                              | Against                                                                                                                                                                                                 |
| :------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| One database each                            | Strongest wall; a tenant's backup is one database.                                                                                                                               | A connection pool per database; creating one needs a privilege most managed services keep back; hundreds of tenants means hundreds of pools.                                                            |
| **One schema each, in one database**         | Same tables and same SQL as the file store, so one body of code and one test suite. A tenant's statements can reach only its schema (see below). A tenant is `pg_dump --schema`. | Thousands of schemas make the catalogue large (the practical limit is in the thousands, and was not measured here). One pool serves all of them, so isolation is by construction and not by the server. |
| One set of tables, a `tenant_id` on each row | Fewest objects.                                                                                                                                                                  | Every statement of the stores gains a condition that a mistake can leave out, and a missed one reads another tenant's sealed secret. The wall becomes a convention.                                     |

**Chosen: a schema each.** The wall is the connection's `search_path`, which is set to that schema alone (never `public`) before any statement runs. The stores' SQL names no schema, so a statement cannot name another tenant's table by accident, and the same SQL runs on SQLite unchanged. The schema name is lower case letters, digits and underscores, checked before it is ever put in a statement, and quoted. Names: `rf_platform` for the platform store, `rf_store` for a single-tenant server, `rf_t_<id>` for a tenant (second pull request).

Two walls stay on top of the schema:

- **The data key still seals every tenant's secrets**, under a key the platform store holds sealed under the platform key. A statement that did reach another schema would read ciphertext it cannot open. Nothing about the sealing changed.
- **Per-tenant database roles** (a role that may use only its schema) are the next step and are **not built**. Today one role, the one in the connection string, can use every schema, so the wall is the code's, tested, but not the server's. Stated plainly so that nobody reads "schema per tenant" as "the database enforces the wall".

### 3. The seam: one small interface, and the stores written once

`packages/store/src/db.ts` holds `Db`: `exec(sql)`, `prepare(sql)` giving `get`, `all` and `run`, and `close()`. That is the shape of SQLite's `DatabaseSync`, so the SQLite stores pass it straight through. `PgDb` gives the same shape over Postgres. The two stores' code (`SqliteStore`, `SqlitePlatformStore`: the names are from where they began) runs over `Db` and does not know which it has.

Three things are turned into their Postgres form in `PgDb`, and nothing else:

1. `?` marks a parameter; Postgres numbers them (`$1`). Done outside quotes only, and tested.
2. `BEGIN IMMEDIATE` (SQLite: take the write lock before reading) becomes `BEGIN` and an advisory lock on the schema, so of two writers the second waits and then sees what the first left. This is what keeps "each change records the value it really replaced" true. A writer that waits more than five seconds gets `busy`, as a locked file does.
3. `PRAGMA ...` does nothing.

What differs in the tables is written by hand in `pg-store.ts` (`BYTEA` for `BLOB`, an identity column for `AUTOINCREMENT`, the history's two triggers as functions) and **a test compares the two, table by table and column by column**, so a column added to one and forgotten in the other fails the build. Versions need not match number for number: what must match is the resulting tables. Only Postgres has the `leases` table, because a lease means something only where more than one process shares the store; the SQLite platform store keeps leases in memory and its file does not change, so nobody who stays on SQLite has a migration to undo.

The tenant store's needs, and where each is in Postgres:

| Need                 | In the file store                     | In Postgres                                                                                                                                                       |
| :------------------- | :------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Transactions         | `BEGIN IMMEDIATE` ... `COMMIT`        | `BEGIN`, the schema's advisory lock, `COMMIT`; one connection is held for the transaction                                                                         |
| Migrations           | `migrations` table, run when opened   | The same table, run when opened **under the advisory lock**, so of several processes starting at once the first migrates and the rest find nothing to do (tested) |
| Sealed-key rows      | `BLOB` columns, sealed in code        | `BYTEA`; sealing is in code and unchanged. `pg-store.ts` seals only the key checks, and a test counts every place that seals                                      |
| Error journal        | `error_journal`, pruned by the writer | Same table, same pruning                                                                                                                                          |
| Budget counters      | `budget_counters` (platform store)    | Same table, `BIGINT` for times in milliseconds                                                                                                                    |
| Audit (settings)     | `audit`, append-only by trigger       | Same table, append-only by trigger functions; `UPDATE`, `DELETE` of the newest rows and `TRUNCATE` are refused by the database (tested)                           |
| Marker of what it is | `PRAGMA application_id`               | A `meta` row (`RFND` for a tenant store, `RFPL` for the platform store): a platform schema is refused as a tenant store and the other way (tested)                |

### 4. How Postgres stays synchronous, and what it costs

Postgres's client is asynchronous; the ports are not. Making the ports asynchronous touches every caller (dozens, and every test that reads a setting) and is the right end, but it is not a change to hide inside a storage change. So the Postgres side blocks:

- One worker thread per process owns the connection pool and talks to Postgres.
- The calling thread posts a request and **sleeps on an atomic** until the worker answers (`Atomics.wait`).
- One worker serves every store in the process that uses the same server, so the platform schema and each tenant's share one pool (`store.poolMax`, default 10).

**The cost is that the event loop stops for the round trip of each store call.** Measured on one machine, on loopback, against a local Postgres 16: about 0.4 ms for a read (`vault.reveal`), 0.6 ms for `settings.all`, 4.8 ms for a write (`settings.set`; SQLite's file is 3.5 ms), against 0.04 ms for a read from the file. **Over a real network each call adds that network's round trip while nothing else in the process runs.** At the call rates here (a person pressing Save, one `reveal` per outbound call) that is acceptable, but it was **not measured under load, across a network, or with many tenants**. It is the reason the second pull request keeps the vault reads off the hottest paths with a short cache, and the reason the end state is an asynchronous port. Nothing about the bridge is visible to a caller except latency.

What crosses the thread boundary is statement text, parameters and result rows. The connection string goes to the worker once and is never sent back. A failure comes back as a class (`unreachable`, `auth`, `busy`, `denied`, `refused`, `other`) and a five-character SQLSTATE, and **nothing the server said**: its words can name hosts and users, so no error in Rangefinder repeats them. `StoreError` for Postgres says "could not be reached" or "refused the sign-in" and names the setting, never the address, user, password or schema contents (tested with a marker password).

### 5. Settings

```yaml
store:
  kind: postgres
  urlEnv: RF_DATABASE_URL # the NAME of the variable holding the connection string
  keyEnv: RF_STORE_KEY # as for a file store
  schema: rf_store # default; lower case letters, digits, underscores
  poolMax: 10 # default; connections this process holds open
```

- The **connection string is read from the variable named in `urlEnv`** and is never in the config file, a log or an error. It holds a password. TLS and the rest are the string's own (`sslmode=require`); that they work through the `pg` package was **not verified here** against a TLS server.
- A config that sets `path` with `kind: postgres`, or a connection string in place of a variable name, is refused, and the refusal does not repeat what was pasted.
- `kind` left out is `sqlite`, and a config written before this reads exactly as it did.
- The platform file's own `store` is **a file for now** (`kind: postgres` is refused there, in words). A tenant's config may not set `kind: postgres` on a shared server either: its store is a file the platform makes. Both change in the second pull request.

The Postgres user needs `CREATE` on the database to make its schema (or the schema made for it, with `create: false`, which is how `rangefinder check` and the readers open it) and the usual table rights in it. Nothing else.

### 6. Migrations, backup and restore

- **Migrations** run when a store is opened, under the schema's advisory lock, exactly as the file's do. A schema from a newer Rangefinder is refused (`newer`), a missing table is `damaged`, a schema that is not Rangefinder's is `not-a-store`; each leaves it untouched. A reader never migrates.
- **Rolling forward across a deploy** (second pull request): a release whose migration is not backward compatible says so in its notes and needs a stop-then-start deploy. Until a release says otherwise, a migration only adds. A process that opens a schema newer than it knows refuses it; one that already has it open is not disturbed.
- **Backup** is the database's own: `pg_dump --schema=rf_store` (or `rf_platform`, `rf_t_<id>`). The data in them is sealed exactly as in a file; **a dump holds no secret in the clear**, and it is useless without the keys, which are not in the database. Keep the keys apart, as for a file.
- **Restore** is `pg_restore` into an empty schema, then start. The `migrations` table says what version it is; the key check says whether the key is the right one. A restored store from an older release is migrated on open.
- Not built: restoring one tenant over a running server (stop the tenant first; second pull request adds the hold), and key rotation for a store in Postgres. **`tenants rotate-key`, `rotate-data-key` and the like do not touch Postgres stores**, and the test that counts every place that seals a value now counts `pg-store.ts` too, so that building rotation cannot forget its key check.

### 7. Tests, and what runs only where

- **The same suite on both.** `store-backends.test.ts` and `platform-store-backends.test.ts` run one body of tests twice, on a SQLite file and on a Postgres schema. A difference between the two is a failing test, not a surprise in production. `lease.test.ts` does the same for leases (memory and Postgres), and `pg-store.test.ts` compares the tables and exercises what only Postgres has (the wall between schemas, the refusals, two writers taking turns, many processes opening one new schema at once).
- **Where the Postgres half runs.** It needs a server, named by `RANGEFINDER_TEST_POSTGRES_URL`. The `check` job in CI has a `postgres:16` service container and sets it. **Where the variable is not set, those tests are skipped and show as skipped**, so a developer without a server sees green for the part that ran, and CI is where the whole of it runs.
- **In the sandbox this was written in** there is no Docker, but the operating system's Postgres 16 server was available and was started by hand on a loopback port, so the Postgres half **was run locally as well**, and again in CI. Nothing in the repository starts a server.
- **Not tested, and not claimed:** behaviour at scale (many tenants, many schemas, large histories); latency across a network; failover, restarts of the server mid-transaction beyond a rolled-back one; a connection pooler (PgBouncer in transaction mode would break the advisory lock and the `SET search_path`; use session pooling or none); TLS; the database role's rights; and two **processes** (as against two connections in one process) on one store, which the lease and the writer-turn tests simulate with two connections.

## What the second pull request holds

Designed here, not built:

### Shared limits and budgets

Per-process state that must become shared is the **budgets** (outbound calls an hour, model calls a day, the person's daily draft count): they are money and quota, and `n` processes would each give the whole allowance.

- **Counters live in the store** (`budget_counters`, and `usage`, which already is). A process counts locally and **adds its unsaved difference every second or so**: `used = used + delta` in one statement, which returns the new total, so each process learns what the others spent. A call is admitted against the last total seen plus what this process has spent since. The overshoot is bounded: at most (processes x calls a second x the flush interval) over the limit, and it is stated, not hidden.
- **Request-rate limits stay per process** (see below), because a round trip per request would cost more than the limit protects. Their allowance is divided by the number of live processes, which each process learns from the member leases below.
- **On a store outage** the budgets do not fail open to the whole allowance in every process. Each process keeps admitting against the last total it saw, but only its **share** of what was left (remaining divided by the live processes it last counted), and says so in its log once. When the store returns, the unsaved differences are added. If a deployment would rather refuse model calls while the store is down, that is a setting (`limits.onStoreOutage: refuse`), and the default is the share, because a down store should not also stop the board.

### Leader-free scheduling

A scheduled post (`schedule.boardSummary`) runs in each process that holds the tenant. With `Leases.claim`, each run names its slot (`board-summary:<tenant>@<date-and-time>`), the first process to claim it runs it, and the others skip it. There is no leader: any process can run any slot, and a lease that nobody renews just runs out.

- **At most once per slot, not at least once.** If the claimant dies after claiming, that slot is skipped, and the next one runs. A summary posted twice annoys a team; a summary missed once is seen in the next, and each skip is in the audit. Where that is wrong for a job, the job says so.
- **The lease's time is the database's clock**, so machines whose clocks differ still agree on who has what. Leases that ran out more than a day ago are forgotten as new ones are taken.
- Built in this pull request: `Leases` (`acquire` renews, `claim` takes once, `release`, `holder`), kept in memory for the file store and in a table for Postgres, with one test suite. Not yet connected to the scheduler.

### Members, and the lock file

`serve --platform` writes a lock file today. With the platform store in Postgres the lock file is not written. Each process instead holds a **member lease** (`member:<machine>-<random>`, renewed every 10 seconds, 30 second life). It does three jobs the lock did not: it says how many processes are live (the divisor above), it makes an overlap in containers visible (the lock saw a new container's machine name and gave up), and it is how a process learns another is gone. The lock file stays for a file store.

### The platform audit log

The jsonl file beside the platform store cannot be shared by processes on two machines. With Postgres the entries go to a table in the platform schema (append-only by the same trigger idea, pruned to `platform.auditRetentionDays`), and `rangefinder` can still print them as the same lines. Writes from two processes interleave, and each entry carries its own time and process, so the order is by time.

### Rolling updates

Removed from the requirements **only when this is true**: the platform store is in Postgres, tenants' stores are in Postgres, budgets are shared, schedules are claimed, and the lock file is not used. Then an old and a new process serve together during a deploy. Two things were found that the second pull request must handle, because they are per-process today:

- A tenant's **held runtime** is rebuilt when its record's `version` changes. Another process's change must be seen: each process checks the version on use, with a short cache (a couple of seconds), and a change made through one process is therefore seen by the others within that time.
- **The hold for a data key change** (`tenant_busy`) is in the process that answers. It becomes a lease (`hold:<tenant>`) that every process checks before it serves the tenant.

### What stays per process, and why

- **Request-rate limits and the unknown-host limit.** A per-process bucket costs nothing; a shared one costs a round trip per request. The allowance is divided by the live processes.
- **Held tenant runtimes** (the least-recently-used cache of built tenants, `maxHeld`). They are caches of what is in the store; each process builds its own.
- **Caches of what Jira and the code host said**, signing keys fetched for sign-in, and the writer queue that orders a tenant's writes to Jira inside a process. Two processes can write to the same ticket at once; Jira's own concurrency (a changed ticket refuses a stale edit) is what protects it, as it already must for two people.
- **The cookie that a sign-in sets** is signed and checked, not stored, by what was read so far. That a session needs nothing shared was **not yet checked end to end** and is a thing to confirm before more than one process serves.

## What each pull request holds

**This one (foundation).** This page. The `Db` seam and the changes to the two stores to run on it. The Postgres tenant store and platform store, with migrations, markers, and the same suite run on both. The bridge. `Leases`. `store.kind: postgres` for a single-tenant server (`serve`, `check`), with `rangefinder check` describing it. A refusal everywhere else, in words. Tests as above; CI has a Postgres service. Docs.

**The next.** The platform store and tenants' stores in Postgres in `serve --platform` (the platform file's `store.kind`, a tenant's schema `rf_t_<id>` made by the platform, provisioning, import and the key commands made to understand them); member leases in place of the lock file; shared budgets; claimed schedules; the platform audit log in a table; the hold in a lease; the per-request version check; per-tenant database roles; key rotation for Postgres stores; removing "one process" and "turn rolling updates off" from the deploy docs in the same change that makes them true; and the asynchronous port, if the measurements under load say it cannot wait.

## Unverified

Written from knowledge of Postgres and the `pg` package, and run here against one local server only. Not verified: the advisory-lock and `search_path` behaviour behind a connection pooler; TLS and managed services' restrictions (some forbid creating schemas); how many schemas a catalogue holds before it slows; behaviour when the server restarts mid-transaction; and the real size of the latency cost under load.
