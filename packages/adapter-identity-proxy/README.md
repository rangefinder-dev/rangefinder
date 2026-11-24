# @rangefinder-dev/adapter-identity-proxy

Signs people in from the signed assertion that an identity-aware proxy adds to each request. The
proxy does the signing in; this adapter checks the proxy's signature and turns the assertion into a
user. It works with any proxy that passes a standard JWT in a request header and publishes its
public keys as a JWKS over https. No proxy is named in the code: everything is configuration.

## Configuration

```yaml
identity:
  kind: trusted-proxy
  header: cf-access-jwt-assertion # lower-case; the header carrying the JWT
  jwksUrl: https://your-team.example/cdn-cgi/access/certs
  issuer: https://your-team.example
  audience: your-application-audience # a string or a list
  # Everything below is optional; the defaults are shown.
  algorithms: [ES256, RS256]
  claims: { id: sub, email: email, name: name }
  allowedEmailDomains: [example.com] # no default: unset means any email the proxy signs
  adminsNeedVerifiedEmail: true # the default: changing settings from the app needs email_verified: true
  clockToleranceSeconds: 30 # at most 300
  jwksCacheSeconds: 600
  timeoutMs: 5000
```

Take the header name, key address, issuer and audience from your proxy's own documentation. Unknown
settings are refused. `none` and the HS* algorithms can never be allowed.
`describeProxyRequirements(config)` gives the same facts as a few sentences for a start-up log.

## What it checks

Every request must carry exactly one assertion that is: a compact JWT of at most 16 KB; signed with
an allowed algorithm by a key in the proxy's key set; from the configured issuer; for the configured
audience; unexpired (an expiry is required); not dated in the future; and carrying a usable id and
email. If the assertion says `email_verified: false`, or the email is outside `allowedEmailDomains`,
the person is not signed in. Domains match exactly: `example.com` does not admit `sub.example.com`.

Any doubt means nobody is signed in and the API answers 401. Unsigned headers such as
`x-forwarded-email` are never read. The reason goes to the logger as a short fixed phrase
("trusted-proxy identity: token expired"); tokens and claims are never logged.

## Keys

The key set is fetched once and cached for `jwksCacheSeconds`. The key server is asked at most once
every 10 seconds whatever arrives, so forged tokens cannot make Rangefinder hammer it. Two things
follow:

- After a key rotation, a token signed with a key newer than the cache may be refused for up to 10
  seconds. Proxies publish a new key before signing with it, so this is rare.
- If the key server is down, cached keys go on being used for up to an hour past their cache time.
  With no keys at all, nobody is signed in until the key server answers.

## What it cannot protect against

A signature cannot be forged, so reaching the container directly, round the proxy, does not let
anyone invent an identity. But the proxy is also where sign-in policy, session length, device
checks and revocation live, and a token lifted from one place can be replayed until it expires.
**The deployment must accept traffic only from the proxy**: bind to a private network, or restrict
the firewall or security group to the proxy's addresses. Rangefinder cannot check this for you.

Also outside its reach:

- A proxy that hands the same audience to several applications: a token for one is then valid here.
  Give Rangefinder its own audience.
- Sign-out and revocation before the token expires. Keep the proxy's token lifetime short.
- Proxies that do not use a JWKS or standard JWTs. The header must hold the bare token, with no
  `Bearer ` prefix.
