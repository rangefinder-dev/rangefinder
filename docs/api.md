# The public read API and access tokens

Rangefinder has a read API for scripts and dashboards: features, slices, tasks and their status, the board snapshot, the flow measures and the report, the release view, and the history of settings. It is a lens over Jira, GitHub and Confluence, and so is this API: it reads what the app reads, and it **cannot write**. There is no route that moves a ticket, approves a pull request, merges or records a decision, and no scope that would allow one. [design/api-and-scim.md](design/api-and-scim.md) says why.

The API is under `/api/v1/`. Its description is an OpenAPI 3.1 document: `docs/api/openapi.json` in the repository, and `GET /api/openapi.json` on a running server (for a signed-in admin). It is made from the same table the routes are registered from, and a test fails if the committed copy, the routes or the answers drift from each other.

Not verified: the description was written from the code and checked against the routes by a test. No client library, API gateway or code generator was run against it.

## Switching it on

Access tokens are **off** until you switch them on.

- One server, one config file: `api: { tokens: true }`. It needs a `store` (tokens are kept there).
- A shared server (many organisations): the platform admin gives each tenant a number, "Access tokens: the most active at once", on the tenant's page (`PUT /platform-api/tenants/<id>/limits` with `apiTokens`). A tenant with no number has no tokens. The Usage page shows the switch and the cap for each tenant. With `limits: off` in the platform file there is nowhere to keep the number, so tokens stay off.

```yaml
api:
  tokens: true # off unless set
  tokenMaxDays: 365 # the longest a token may live (365 at most); a setting an admin may lower in the app
  defaultRatePerMinute: 60 # for a token made with no rate of its own; a setting too
  maxActiveTokens: 50 # at once; revoked and expired ones do not count
  trustedProxyHops: 0 # proxies you run that add to X-Forwarded-For; see "Source ranges"
```

## Making a token

An admin makes one on the **Access tokens** page, or with the command line:

```bash
rangefinder tokens create --label "weekly dashboard" --scope read:slices --scope read:board --days 90 \
  --rate 120 --cidr 203.0.113.0/24
rangefinder tokens list
rangefinder tokens revoke <id>
```

- **Shown once.** The token (`rft_<id>_<secret>`) is in the answer to the request that made it and nowhere else. Rangefinder keeps only its SHA-256, so it cannot show it again: lose it and revoke it. It is never in a log, an error, the history or an export. The first part, the id, is public: it is what the list and the history show.
- **Label.** What it is for, so one can be told from another.
- **Scopes**, a fixed small set, all reads: `read:slices` (features, slices, tasks), `read:board`, `read:reports`, `read:releases` and `read:audit`. A token with no scope for a route is refused.
- **Expiry is required**, in days, at most 365 and at most `tokenMaxDays`. There is no token that does not expire.
- **A rate** for the token, in requests a minute (default from the setting, at most 6000).
- **Source ranges** (optional): addresses or CIDR ranges the token may be used from, IPv4 or IPv6.
- **Last used** is kept, and written at most once a minute.
- **Revoke** stops it at once. The record stays, so the history stays whole.

Only a signed-in admin can make, list or revoke a token. A token cannot: every `/api/tokens` route refuses one with `route_not_allowed`.

### The history

The history of settings (the Settings page, `GET /api/v1/audit`) gets a line when a token is **made**, **used for the first time** and **revoked**, with its id and label and never its secret. Later uses are not written there (that would fill it); the token's last use is on its row.

### Source ranges

A token with source ranges is refused (`source_not_allowed`) from any other address. The address is the connection's. Behind proxies you run, set `api.trustedProxyHops` to how many of them add to `X-Forwarded-For`: the address is then the Nth from the right, which a client cannot choose by writing a header further left. Left at 0 behind a proxy, every request seems to come from the proxy's address.

## Using a token

```bash
curl -H "Authorization: Bearer $RANGEFINDER_TOKEN" "https://rangefinder.example/api/v1/slices?limit=50"
```

A token is a **service principal**. It can read the routes of `/api/v1/` its scopes allow, and nothing else: not another `/api/` route, not a write, whatever its scopes. It has no ticket-writing rights, no personal credential and no admin rights, and no setting can give it any.

| Route                          | Scope           | What                                                                         |
| :----------------------------- | :-------------- | :--------------------------------------------------------------------------- |
| `GET /api/v1/me`               | any token       | Who is calling: the token's label, scopes and expiry                         |
| `GET /api/v1/features/{key}`   | `read:slices`   | One feature                                                                  |
| `GET /api/v1/slices`           | `read:slices`   | The slices (`team`, `feature`, paged)                                        |
| `GET /api/v1/slices/{key}`     | `read:slices`   | One slice, its feature and its tasks                                         |
| `GET /api/v1/slices/{key}/tasks` | `read:slices` | The tasks of a slice, each with its status (its `stage`), paged              |
| `GET /api/v1/board`            | `read:board`    | The board snapshot (`team`)                                                  |
| `GET /api/v1/reports/flow`     | `read:reports`  | The flow measures (`team`); needs the reporting module                       |
| `GET /api/v1/reports/report`   | `read:reports`  | The five-part report (`team`, `since`)                                       |
| `GET /api/v1/release`          | `read:releases` | The release view (`team`)                                                    |
| `GET /api/v1/releases`         | `read:releases` | The releases (versions) the tracker knows, paged                             |
| `GET /api/v1/audit`            | `read:audit`    | The history of settings, secrets (never their values) and tokens, paged      |

A module that is switched off is not there: its routes answer 404 `not_found`. A signed-in person (a browser session) may call the same routes, held to their role; `audit` needs an admin.

## Answers

A single answer is `{ "data": ... }`. A list is `{ "data": [...], "page": { "limit": 50, "next": "<cursor>" | null }, "problems": [...] }`. `problems` is what could not be read, as the app says it.

**Pagination.** `?limit=` (1 to 200, default 50) and `?cursor=` (the `page.next` of the last page; opaque, do not build one). The list is read whole and cut, so a cursor is stable only while the data is: a slice that changes between two pages may be seen twice or not at all.

**Errors** are `{ "error": { "code": "scope_missing", "message": "...", "required_scope": "read:board" } }`. The `code` is a fixed word to act on; the `message` is a sentence for a person and may change.

| Status | Code                                                                               | Meaning                                                  |
| :----- | :--------------------------------------------------------------------------------- | :------------------------------------------------------- |
| 400    | `bad_limit`, `bad_cursor`, `not_paged`                                             | The query could not be read                              |
| 401    | `invalid_token`, `token_expired`, `token_revoked`                                  | No valid token (`WWW-Authenticate: Bearer`)              |
| 403    | `scope_missing` (with `required_scope`)                                            | The token does not have the scope the route needs        |
| 403    | `route_not_allowed`                                                                | A token may use only the `GET` routes under `/api/v1/`   |
| 403    | `source_not_allowed`                                                               | Not from one of the token's source ranges                |
| 403    | `tokens_disabled`                                                                  | Tokens are off here                                      |
| 403    | `token_kind_mismatch`                                                              | A SCIM token on the API, or the other way round          |
| 403    | `admin_required`                                                                   | A person who is not an admin asked for the history       |
| 404    | `not_found`, `slice_not_found`, `feature_not_found`                                | Nothing there                                            |
| 429    | `rate_limited`                                                                     | Over the token's rate, or too many unknown tokens sent   |
| 502    | `tracker_unavailable`, `source_control_unavailable`, ...                           | A system Rangefinder reads did not answer                |

**Rate limits.** Every answer to a token carries `RateLimit-Limit` (requests a minute), `RateLimit-Remaining` and `RateLimit-Reset` (seconds until the one-minute window ends); a `429` also has `Retry-After`. The count is kept in memory by the running server: a restart gives everyone a fresh minute, and two servers each count their own. An address that sends many tokens that do not exist is slowed (`429`) before the store is asked.

## Stability

This is version 1. Within it:

- Fields are **only added**, never removed, renamed or given another meaning. A client must ignore fields it does not know.
- Error `code`s and scope names do not change. A new scope or route may be added.
- Where a payload is the app's own (the board, the reports, the release view), the OpenAPI document spells out the fields that are promised and says the rest is open: it may gain fields, and the fields not spelled out are not promised.
- A breaking change is a new version, `/api/v2/`. `/api/v1/` keeps answering for at least twelve months after v2 is announced in the [changelog](changelog.md).
- The routes outside `/api/v1/` are the web app's own and may change at any time. A token cannot reach them.

## Changing the committed description

`docs/api/openapi.json` is made, not written: change the table in `packages/server/src/api-v1.ts` (and its schemas), then run `UPDATE_OPENAPI=1 npx vitest run packages/server/src/openapi.test.ts` and commit the result. Without that, the test says the copy is out of date.
