# Sign-in for a shared deployment

Rangefinder has no sign-in page of its own. For a team, put it behind an identity-aware proxy (the kind that makes people sign in with the company's identity provider before a request gets through). The proxy adds a signed assertion to each request; Rangefinder verifies the signature and reads who the person is from it.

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

## The one thing Rangefinder cannot check for you

**The container must accept traffic only from the proxy.** Bind it to a private network, or restrict the firewall or security group to the proxy's addresses. A signature cannot be forged, so someone reaching the container directly cannot invent an identity; but the proxy is where sign-in policy, session length and revocation live, and a token lifted from elsewhere can be replayed until it expires.

Also:

- Give Rangefinder its own audience. If the proxy hands the same audience to several applications, a token for one is valid here.
- Keep the proxy's token lifetime short. Rangefinder cannot sign someone out before their token expires.

## When something is wrong

Any doubt means nobody is signed in and the API answers 401. The reason is in the server's log as a short fixed phrase, such as "trusted-proxy identity: token expired". Tokens and their contents are never logged.

## What writes are made as

Today, anything Rangefinder writes (a review comment, a note on a slice, a task) is written by its own service account and says on whose behalf. Acting as each person's own account in the tracker and source control is preferred and planned; the write interfaces already take the signed-in person, so it is a new adapter and not a rewrite.
