# Connecting with Atlassian's own sign-in (OAuth)

A person can connect to Jira by pressing "Connect with Atlassian" instead of pasting an API token. Moves, claims and authoring are then made as them, with a grant that carries scopes for one site and that they can withdraw in their Atlassian account. The pasted token still works beside it.

It is off until the config file says otherwise. Nothing about it can be switched on from the app.

## Set up (once, by whoever runs the deployment)

1. At developer.atlassian.com, open the developer console and create an **OAuth 2.0 integration** (3LO).
2. Under Authorization, add the **callback URL**: `<where people reach Rangefinder>/api/connection/oauth/callback`. One only. For one person on their own machine, `http://localhost:4400/api/connection/oauth/callback` (check that Atlassian accepts it; if not, use a tunnel with an https address).
3. Under Permissions, add the **Jira API** with the classic scopes `read:jira-work`, `write:jira-work` and `read:jira-user`. Rangefinder also asks for `offline_access` (a refresh token, so people are not asked again each hour).
4. Under Settings, take the **client id** and the **secret**. The secret goes in an environment variable of the server and nowhere else. Never in the config file, a chat or a commit.
5. Find the site's **cloud id**: sign in to the site and open `https://<site>.atlassian.net/_edge/tenant_info` (from memory; or read it from Atlassian's accessible-resources answer).

## Config

```yaml
tracker:
  kind: jira
  # ...
  moves:
    enabled: true
    oauth:
      clientId: "..." # not a secret
      clientSecretEnv: RANGEFINDER_ATLASSIAN_CLIENT_SECRET # the NAME of a variable
      # cloudId: "..." # optional: the site's id. Left out, it is read from tracker.baseUrl
      redirectUri: https://rangefinder.example/api/connection/oauth/callback # or leave out and set server.publicUrl
      extraScopes: [] # see below
```

A store is needed (each person's grant is kept there, sealed, as a pasted token is). `redirectUri` must be exactly what the app was registered with: https, or `http://localhost` for one person's machine.

## What happens

- The person presses the button; Rangefinder makes a random one-use `state` tied to them and sends the browser to Atlassian.
- Atlassian sends the browser back with a code. Rangefinder requires that the same person is signed in, that the `state` is theirs, unused and under ten minutes old, then exchanges the code, checks that the grant covers the site `tracker.baseUrl` names (any other site's grant is thrown away), asks Jira who the account is, and applies the same email rule as for a pasted token (`allowOtherAccountEmail`).
- Requests made with a grant go to `https://api.atlassian.com/ex/jira/<cloudId>/...`, never to the site's own address.
- The access token lasts about an hour. Rangefinder refreshes it inside the person's own request. Refresh tokens rotate, so one refresh runs at a time for one person and the new refresh token is written before the new access token is used. A refresh Atlassian refuses (the grant was withdrawn, or unused for 90 days) marks the connection "reconnect needed". A refresh that fails because Atlassian is down changes nothing.
- Nothing refreshes in the background.

## When it ends, and connecting again (RAN-27)

Atlassian ends a refresh token that has gone 90 days unused. Rangefinder keeps when each grant was last given or renewed, and says on the connection page, and at the top of a board, when a sign-in ends within 14 days unless it is used. Moving work renews it. Nothing renews it in the background, and nothing is sent to anyone: the person finds out when they next look.

When a grant has been refused, the board and the page both offer "Connect with Atlassian again" as one click. A pasted token's end is not something Jira shows, so nothing is said about when one ends; a refused token is said as before. A GitHub sign-in says the same, in the same fields (docs/github.md).

## Disconnecting and withdrawing

Disconnect in Rangefinder forgets the grant. Atlassian offers no way for a server to revoke it, and a site admin cannot revoke a person's grant either: to withdraw it fully, the person removes the app in their Atlassian account. The page says so.

## Rank needs more scopes

Jira Software's rank route is not covered by the classic scopes: Atlassian gives Jira Software granular scopes only, and its community reports 401 "scope does not match" even for some granular grants. Until proven against a real site, ranking with an OAuth grant is unproven. To try it, add the granular scopes Atlassian lists for "rank and estimate issues" (such as `write:issue:jira-software`) to `extraScopes`, register them on the app, and have people connect again.

## What is not proven

Nothing here has run against real Atlassian. The first real sign-in is the test: check the consent screen, the cloud id check, a move, a refresh after an hour, and the withdrawal.

### The site's id

You do not need to look up `cloudId`. Left out, Rangefinder asks the configured site, `<tracker.baseUrl>/_edge/tenant_info`, which answers publicly with its id (no credential is sent, and a redirect is not followed), and keeps the answer for as long as it runs. If the site cannot be asked (a custom domain that does not answer), write `cloudId` in the config and it is used as it is.
