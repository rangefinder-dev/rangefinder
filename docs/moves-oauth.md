# Design note: connecting with Atlassian sign-in (OAuth 3LO)

**Built (RAN-26), not yet tried against a real Atlassian site.** How to set it up is in [oauth.md](oauth.md). This is the design it was built from. Atlassian's side was checked against its documentation in December 2026; nothing has run against the real service, so the first real sign-in is the test.

What changed from this note when it was built: the Atlassian app is optional per deployment (`tracker.moves.oauth`); extra scopes are a config list, because Jira Software's rank route takes granular scopes and a classic-scope grant does not cover it; `redirectUri` can be set apart from `server.publicUrl` so that one person's own machine can use `http://localhost`; PKCE is not used, as Atlassian's documentation does not offer it for 3LO (the secret and a one-use `state` bound to the person guard the flow).

## Why it would be worth doing

A pasted API token can do everything its account can, for as long as it exists, and the person has to make it and paste it. An OAuth grant is narrower (it carries scopes, for one site), is given by pressing a button, and can be withdrawn from the person's Atlassian account without touching a token.

## What does not change

The moves are written against one interface, in `packages/ports/src/tracker-moves.ts`:

```ts
interface PersonCredential {
  /** The value of the Authorization header for one request. Asked afresh for every request. */
  authorization(): Promise<string>;
}
```

`JiraMoves` asks it before each request and puts the answer in the header. An API token answers `Basic ...`; an OAuth grant would answer `Bearer <access token>`, refreshing the access token inside `authorization()` when it has run out. `JiraMoves` already takes either scheme and nothing in the three moves, the routes, the rate bound, the fixed phrases or the pages would change.

Two things outside the credential do change, both where the adapter is built (`packages/compose`), not in the moves:

- **The address.** Requests with a 3LO token do not go to the site's own address. They go to `https://api.atlassian.com/ex/jira/<cloudId>/...`. `JiraMoves` would be given that as its base in place of `tracker.baseUrl` when the deployment uses OAuth. It stays a fixed origin from the config file, never something a credential or a response supplies, so the rule that a person's credential goes to one configured place still holds.
- **Who a credential is.** `/rest/api/3/myself` still answers through that address, so the email check is the same.

## What must be registered with Atlassian

One OAuth 2.0 (3LO) app, made in Atlassian's developer console by whoever runs the deployment:

- **Callback URL:** `<server.publicUrl>/api/connection/oauth/callback`. Exactly one, https, the deployment's own. `server.publicUrl` is already in the config for links in messages.
- **Permissions:** the Jira API, with the scopes below.
- It gives a **client id** and a **client secret**.

In the config file (tier 1, never from the app):

```yaml
tracker:
  moves:
    enabled: true
    oauth:
      clientId: "..." # not a secret
      clientSecretEnv: RANGEFINDER_ATLASSIAN_CLIENT_SECRET # the NAME of a variable
      cloudId: "..." # optional; left out, read from the site tracker.baseUrl names
```

The site is the operator's choice and is checked, never discovered from a grant: `cloudId` is the file's, or, left out, what the site `tracker.baseUrl` names says its own id is (its public `/_edge/tenant_info`, asked with no credential). It is never taken from Atlassian's answer at connect time.

## Scopes

As few as the three moves need. To be confirmed against Atlassian's scope reference before building:

| For                                                      | Scope (classic)   |
| :------------------------------------------------------- | :---------------- |
| Reading the issue, its transitions and its edit metadata | `read:jira-work`  |
| Making a transition, editing labels and priority         | `write:jira-work` |
| `/myself`, for the display name and the email check      | `read:jira-user`  |
| A refresh token, so the person is not asked again hourly | `offline_access`  |

Reordering uses Jira Software's agile API. Whether the classic scopes above cover `PUT /rest/agile/1.0/issue/rank`, or a Jira Software scope of its own is needed, is not known and is the first thing to find out. If rank needs a scope the others do not, ask for it only where rank is in use.

## The flow

1. **Start.** `POST /api/connection/oauth/start` (JSON, as every write). The server makes a random `state` and a PKCE verifier if Atlassian supports it for 3LO, keeps them for a few minutes bound to the signed-in person's identity id, and answers with the address to send the browser to: Atlassian's authorise address with `audience=api.atlassian.com`, the client id, the scopes, the callback URL, `state`, `response_type=code` and `prompt=consent`.
2. **Callback.** `GET /api/connection/oauth/callback?code=...&state=...`. This is the one new route reached by a navigation and not by the page's own request, so it is the one place the cross-site rule ("JSON sent as JSON") cannot apply: `state` is what stands in for it. The server requires that the person is signed in, that `state` is one it issued to that same person and has not used, and that it has not run out. Anything else is refused and nothing is kept.
3. **Exchange.** The server posts the code, the client id and secret and the callback URL to Atlassian's token address and gets an access token (short-lived, about an hour) and a refresh token.
4. **Which site.** The server asks Atlassian which sites the grant covers and requires `tracker.moves.oauth.cloudId` to be among them. A grant for some other site is thrown away.
5. **Who.** `/myself` through the API address, and the same email rule as for a pasted token (`allowOtherAccountEmail`).
6. **Keep.** Sealed in the person's own row, exactly where the API token is kept today.
7. The browser is sent back to `/connections#connection`.

Disconnecting deletes the row. Whether Atlassian offers a way to revoke the grant from the server's side is to be checked; if not, the section tells the person where to remove it in their Atlassian account.

## Refreshing

`authorization()` returns the kept access token while it has more than a minute left, and otherwise refreshes first. Points that need care:

- **Refresh tokens rotate**, as far as is known: each refresh gives a new refresh token and the old one stops working. So a refresh is a write to the person's row, and two requests that refresh at once would each invalidate the other's. One refresh at a time for one person: a promise kept per identity id in the process, and the row written before the new access token is used. A deployment with more than one server process would need the store to arbitrate; there is one process today.
- **A refresh that Atlassian refuses** (the grant was withdrawn, or went unused for too long) is the same as a token Jira refuses today: `reconnect_needed`, the row marked, the fixed phrase.
- **A refresh that fails for another reason** (Atlassian is down) is `jira_unavailable`: the row is not marked and nothing is thrown away.
- Nothing refreshes in the background. A token is refreshed only inside a person's own request, like everything else about a move.

## Where tokens would live

Where the pasted token lives now: `store.people`, purpose `person-tracker`, one sealed row per person, found by a hash of the identity id, with the id and purpose bound into the sealing. The sealed value is JSON with a version; a second version would hold `{ kind: "oauth", accessToken, accessTokenExpiresAt, refreshToken, accountId, displayName }`. Nothing about who can read the row changes: only the person's own request, never an admin route, never a setting.

The client secret is the deployment's, not a person's: an environment variable named in the config, as the tracker's own token is. The `state` and verifier of a flow in progress are held in memory for a few minutes and are never stored.

## What to test when it is built

Everything the token connection is tested for today, and:

- a callback with a `state` issued to another person, used twice, or older than its few minutes, keeps nothing;
- a grant for a site other than `cloudId` keeps nothing;
- two requests by one person that both need a refresh make one refresh;
- a rotated refresh token is written before the access token it came with is used;
- no access token, refresh token, code or client secret appears in a response, a log line or the history;
- the callback route cannot be used to connect an account to anyone but the signed-in person who started the flow.
