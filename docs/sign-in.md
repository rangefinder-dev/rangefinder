# Sign-in for a shared deployment

Rangefinder has no sign-in page of its own. For a team, put it behind an identity-aware proxy (the kind that makes people sign in with the company's identity provider before a request gets through). The proxy adds a signed assertion to each request; Rangefinder verifies the signature and reads who the person is from it.

## What the proxy must do

- Pass a standard JWT in a request header, as the bare token.
- Publish its public keys as a JWKS at an https address.

Proxies that work this way include Cloudflare Access, Google's Identity-Aware Proxy, Pomerium and oauth2-proxy (with a signing key configured). No proxy is named in the code; everything is configuration.

**Not supported yet:** the AWS Application Load Balancer's own OIDC sign-in. It publishes one key per address instead of a key set, and pads its tokens in a non-standard way.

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

## The one thing Rangefinder cannot check for you

**The container must accept traffic only from the proxy.** Bind it to a private network, or restrict the firewall or security group to the proxy's addresses. A signature cannot be forged, so someone reaching the container directly cannot invent an identity; but the proxy is where sign-in policy, session length and revocation live, and a token lifted from elsewhere can be replayed until it expires.

Also:

- Give Rangefinder its own audience. If the proxy hands the same audience to several applications, a token for one is valid here.
- Keep the proxy's token lifetime short. Rangefinder cannot sign someone out before their token expires.

## When something is wrong

Any doubt means nobody is signed in and the API answers 401. The reason is in the server's log as a short fixed phrase, such as "trusted-proxy identity: token expired". Tokens and their contents are never logged.

## What writes are made as

Today, anything Rangefinder writes (a review comment, a note on a slice, a task) is written by its own service account and says on whose behalf. Acting as each person's own account in the tracker and source control is preferred and planned; the write interfaces already take the signed-in person, so it is a new adapter and not a rewrite.
