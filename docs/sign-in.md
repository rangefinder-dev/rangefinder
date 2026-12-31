# Sign-in for a shared deployment

There are three ways to know who is using Rangefinder, and the config file picks one with `identity.kind`:

| Kind                       | Use it when                                                                                                                                          |
| :------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------- |
| `local`                    | One person, on their own machine. Everyone who can reach it is that person.                                                                          |
| `oidc`                     | No proxy in front. Rangefinder signs people in itself with any OpenID Connect provider: [Sign in with OpenID Connect](#sign-in-with-openid-connect). |
| `trusted-proxy`, `aws-alb` | An identity-aware proxy (or an AWS load balancer) in front signs people in and tells Rangefinder who they are.                                       |

The rest of this page, up to the OpenID Connect section, is about the proxy kinds. For a team, an identity-aware proxy (the kind that makes people sign in with the company's identity provider before a request gets through). The proxy adds a signed assertion to each request; Rangefinder verifies the signature and reads who the person is from it.

## What the proxy must do

- Pass a standard JWT in a request header, as the bare token.
- Publish its public keys as a JWKS at an https address.

Proxies that work this way include Cloudflare Access, Google's Identity-Aware Proxy, Pomerium and oauth2-proxy (with a signing key configured). No proxy is named in the code; everything is configuration.

The AWS Application Load Balancer's own OIDC sign-in does not fit this (it publishes one key per address instead of a key set, and pads its tokens in a non-standard way), so it has a kind of its own: [AWS Application Load Balancer](#aws-application-load-balancer) below.

## Config

```yaml
server:
  host: 0.0.0.0
  port: 4400
identity:
  kind: trusted-proxy
  header: cf-access-jwt-assertion
  jwksUrl: https://your-team.example/cdn-cgi/access/certs
  issuer: https://your-team.example
  audience: your-application-audience
  allowedEmailDomains:
    - example.com
```

Take the header name, key address, issuer and audience from your proxy's documentation. One more setting, `adminsNeedVerifiedEmail` (default `true`), does not affect who is signed in: it says that changing settings from the app needs an assertion with `email_verified: true`. If your identity provider does not send that claim, nobody is an admin until you set it to `false`, which is a decision to make deliberately ([settings.md](settings.md), "admins"). The remaining settings (`algorithms`, `claims`, `clockToleranceSeconds`, `jwksCacheSeconds`, `timeoutMs`) and exactly what is checked are described in [the adapter's README](../packages/adapter-identity-proxy/README.md).

## AWS Application Load Balancer

Put an HTTPS listener rule in front of Rangefinder with the action "Authenticate" (OIDC, or Cognito), then "Forward" to the target group. After a person signs in, the load balancer adds a signed header, `x-amzn-oidc-data`, to each request.

```yaml
identity:
  kind: aws-alb
  loadBalancerArn: arn:aws:elasticloadbalancing:ap-southeast-2:123456789012:loadbalancer/app/my-alb/50dc6c495c0c9188
  issuer: https://your-identity-provider.example # the provider's issuer, as its tokens say it
  allowedEmailDomains:
    - example.com
```

What Rangefinder checks, in this order, before anyone is signed in:

1. The header holds three parts. The load balancer pads them with `=`, which a standard JWT does not; that is accepted, and nothing else about the shape is.
2. The algorithm is ES256, and the header's `signer` is exactly `loadBalancerArn`. A token from any other load balancer, in this account or another, is refused before any key is asked for. This is the check that matters most: without it, anyone with their own load balancer could make a token that verifies.
3. The signature is checked against the public key AWS publishes for the token's key id, at `https://public-keys.auth.elb.<region>.amazonaws.com/<key id>`. The region comes from the ARN. The key must be a P-256 public key. Keys are kept for a day (`keyCacheSeconds`), and AWS is asked about a new key id no more than once every five seconds, so forged key ids cannot turn into a flood of calls.
4. The token's `iss` is `issuer` and it has not expired.

Then the person is read from `sub`, `email` and `name` (change them under `claims`). The load balancer passes on what the provider's user-info endpoint says, and some providers send every claim as text, so `email_verified: "true"` counts as verified here. `allowedEmailDomains` and `adminsNeedVerifiedEmail` work as for a proxy. `clientId` is optional: set it and the token must also name that client of the provider.

There is no audience to set: the load balancer does not put one in. It is your load balancer's ARN that says the token is for you.

The next section applies in full: the container must accept traffic only from the load balancer (a security group that allows only the load balancer's group). Reasons for a refusal are in the log as short phrases, such as "aws-alb identity: signer mismatch".

Not yet run against a real load balancer: it is tested with keys made for the test, in the shape AWS documents.

## Sign in with OpenID Connect

With `identity.kind: oidc`, Rangefinder is its own sign-in. A person who is not signed in is sent to the provider (Okta, Entra ID, Google, Keycloak, Auth0, Cognito, anything that speaks OpenID Connect), comes back, and is then known by a signed cookie. It uses the authorization code flow with PKCE, a `state` and a `nonce`.

### Register Rangefinder with the provider

1. Make an application of the "web" kind (a confidential client, with a client secret).
2. Its **redirect (callback) address** is `<where people reach Rangefinder>/auth/callback`. One only, exactly. For one person on their own machine, `http://localhost:4400/auth/callback` (most providers allow plain http for localhost).
3. Give it the scopes `openid`, `email` and `profile`.
4. Take the **client id** and the **client secret**. Make a long random string for the session secret (`openssl rand -base64 48`). Both secrets go in environment variables of the server, and nowhere else.

### Config

```yaml
server:
  host: 0.0.0.0
  port: 4400
  publicUrl: https://rangefinder.example # the callback is this plus /auth/callback
identity:
  kind: oidc
  issuer: https://login.example/your-tenant # exactly as the provider writes it
  clientId: rangefinder
  clientSecretEnv: RANGEFINDER_OIDC_CLIENT_SECRET # the NAME of a variable
  sessionSecretEnv: RANGEFINDER_SESSION_SECRET # the NAME of a variable: 32 characters or more
  allowedEmailDomains:
    - example.com
```

| Setting                                                    | Meaning                                                                                                                                                                                  |
| :--------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `issuer`                                                   | The provider's issuer. Its other addresses are read from `<issuer>/.well-known/openid-configuration`, and used only if that document names this same issuer and its addresses are https. |
| `redirectUri`                                              | Left out, it is `server.publicUrl` plus `/auth/callback`. One of the two is needed.                                                                                                      |
| `scopes`                                                   | Default `openid email profile`.                                                                                                                                                          |
| `idleMinutes`                                              | Sign a person out after this many minutes without a request: 120 by default, 0 for no idle limit. A platform can set a lower maximum (`limits.maxSessionIdleMinutes`).                   |
| `requireMfa`                                               | Refuse a sign-in unless the provider says a second factor was used (see "Requiring a second factor"). Off by default.                                                                    |
| `mfaAmrValues`                                             | The `amr` values that count as a second factor. Default `[mfa]`.                                                                                                                         |
| `mfaAcrValues`                                             | The `acr` values that count. Default none. Either list matching is enough.                                                                                                               |
| `sessionHours`                                             | The longest a person stays signed in, however busy they are: 8 by default, up to 720. A platform can set a lower maximum (`limits.maxSessionHours`).                                     |
| `claims`, `allowedEmailDomains`, `adminsNeedVerifiedEmail` | As for a proxy (`claims.groups` names the claim listing a person's groups, for [roles](roles.md)). The person is read from the ID token, so the provider must put `email` in it.         |
| `clockToleranceSeconds`, `timeoutMs`                       | Defaults 30 and 5000.                                                                                                                                                                    |

### What it does, and what it does not

- **The server keeps a record of each session.** The sign-in under way lives in a short-lived cookie (ten minutes) and the session in another, each signed with the session secret. Alongside, the tenant's store keeps one record for each session: a hash of the cookie's random id (never the id itself), a hash of the person's address, the address and name, when it began and was last used, when it ends, the browser's name, and what the provider said about a second factor. Restarting Rangefinder signs nobody out; changing the session secret signs everybody out. Where there is no store (a proxy or load balancer, or a deployment with no store), no records are kept and the old rules apply.
- **The cookies** are `HttpOnly` and `SameSite=Lax`. Behind https they are also `Secure` and named with the `__Host-` prefix, which makes a browser refuse them from any other host or path. A callback of plain `http://localhost` gets neither of those two, and that is for your own machine only.
- **A session can be ended early.** Signing out (the menu under their name) ends the record as well as clearing the cookie; it does not sign them out at the provider. **My sessions** (`/sessions`) lists a person's own open sessions and ends any of them, or all but this one. An admin sees every open session on **Sessions and access** (`/admin/sessions`), ends one, ends all but their own, and **deactivates** a person by address, which ends their sessions at once and refuses their sign-in until an admin reactivates them. Narrowing `allowedEmailDomains` also takes effect at once. An ended session is refused on the next request, and the person is asked to sign in again.
- **Two limits.** `sessionHours` is the absolute lifetime. `idleMinutes` (default 120, 0 for none) ends a session that has not been used for that long. Both are set in the file, or by a tenant admin in the sign-in section of the tenant's own settings, and both are held to the platform's `limits.maxSessionHours` and `limits.maxSessionIdleMinutes` where those are set. A change applies to sessions already begun.
- **At upgrade everyone signs in once more.** A cookie made before sessions were kept has no session id, so it is no longer accepted where a store exists.
- **Failing closed.** If the store cannot be read, the session is refused, and so is a sign-in that cannot be recorded.
- **Where sessions are not kept.** The platform's own admin console sign-in is still the signed cookie alone and cannot be ended early. Sign-in through a proxy or load balancer keeps no session here (the proxy's own session is the one that matters); a deactivated person is still refused on each request, but if the store cannot be read at that moment the request is let through.
- **Writes from another site are refused.** With a cookie for a session, a browser sends it on its own, so every change made through the API (a request that is not a read) is refused when the browser says it came from another site.
- **The ID token is checked** for its issuer, audience (and `azp` where it has several), expiry, nonce and signature, against the keys the provider publishes. The access token and the userinfo address are never used.
- **If signing in does not stay in effect** (a browser that refuses the cookie, say) the page stops after one try and says so, instead of sending the browser round and round.
- Reasons for a refusal show on the page as fixed words, and in the server's log as short phrases such as "oidc sign-in: provider unreachable". Tokens, codes and secrets are never logged.

Not yet run against a real provider: it is tested against a stand-in that behaves as the specification says.

### Requiring a second factor

With `requireMfa: true`, Rangefinder reads the `amr` (methods used) and `acr` (strength reached) claims of the ID token and lets the person in only if one of them is in the accepted lists. When it refuses, the person sees one of two plain sentences: the provider did not say a second factor was used, or what it said is not one that is accepted. The provider's own words are never shown or stored; the session keeps only whether a second factor was asserted.

**This relies on the provider and is unverified.** Rangefinder trusts what the provider puts in a token it signed. Providers differ in whether they send `amr` at all and in which values they use, so check what yours sends and set `mfaAmrValues` or `mfaAcrValues` to match. It has been tried only against a stand-in provider written for the tests, never a real one. The platform's own sign-in (for tenants that sign in through it) carries no `amr`, so `requireMfa` does not apply there. The time of the person's last authentication (`auth_time`) is kept on the session. Asking for a fresh sign-in before sensitive actions is not built; see [design/identity-sessions-audit.md](design/identity-sessions-audit.md).

## Access tokens are not a sign-in

A request with `Authorization: Bearer rft_...` is an access token ([api.md](api.md)), not a person. It is checked before any sign-in is looked for, never passed to the proxy or the provider, and it can read only `/api/v1/`. A bearer value that is not shaped like one of ours is left alone for the sign-in, so a proxy that uses the `Authorization` header is not affected. Tokens are off unless the config file (or, on a shared server, the platform admin) switches them on.

## SCIM is not a sign-in either

Provisioning people from your identity provider is separate from signing them in: [scim.md](scim.md). A SCIM request carries a SCIM token (`rfs_...`) and reaches only `/scim/v2`; the person's sign-in is whatever you set up above. A person deactivated over SCIM has their sessions ended at once and is refused here like one an admin deactivated.

## The one thing Rangefinder cannot check for you

**The container must accept traffic only from the proxy.** Bind it to a private network, or restrict the firewall or security group to the proxy's addresses. A signature cannot be forged, so someone reaching the container directly cannot invent an identity; but the proxy is where sign-in policy, session length and revocation live, and a token lifted from elsewhere can be replayed until it expires.

Also:

- Give Rangefinder its own audience. If the proxy hands the same audience to several applications, a token for one is valid here.
- Keep the proxy's token lifetime short. Rangefinder cannot sign someone out before their token expires.

## When something is wrong

Any doubt means nobody is signed in and the API answers 401. The reason is in the server's log as a short fixed phrase, such as "trusted-proxy identity: token expired". Tokens and their contents are never logged.

## What writes are made as

Today, anything Rangefinder writes (a review comment, a note on a slice, a task) is written by its own service account and says on whose behalf. Acting as each person's own account in the tracker and source control is preferred and planned; the write interfaces already take the signed-in person, so it is a new adapter and not a rewrite.

Sign-ins, sign-outs, ended sessions, deactivations and reactivations are rows in the audit log, with who did it and when and never a token: see [audit-log.md](audit-log.md).
