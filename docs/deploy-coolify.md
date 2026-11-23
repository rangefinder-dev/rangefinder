# Deploying to Coolify, behind Cloudflare Access

For a shared deployment that reads a real tracker. For the general rules see [deploy.md](deploy.md) and [sign-in.md](sign-in.md).

## What you are deploying

`compose.coolify.yaml` has two services:

| Service       | What it is                                                                                                                         |
| :------------ | :--------------------------------------------------------------------------------------------------------------------------------- |
| `rangefinder` | The whole app. The web pages, the API and the command line are one image, so there is no separate front end. It publishes no port. |
| `cloudflared` | A Cloudflare Tunnel: the only way in. People reach the app through Cloudflare, which makes them sign in first.                     |

Rangefinder has no sign-in page of its own. Cloudflare Access signs each request once a person is signed in; Rangefinder checks that signature and refuses anything without it. A request that reaches the container some other way gets a 401.

## Before you start

- A domain on Cloudflare, and Cloudflare Zero Trust (the free plan covers a small team).
- Your Rangefinder config file, working on your own machine first (`rangefinder check`).
- The secrets that config names: the tracker's account and token, and any others.

## 1. Cloudflare: the tunnel and the sign-in

1. **Zero Trust > Networks > Tunnels: create a tunnel** (type Cloudflared). Copy its token.
2. Give the tunnel a **public hostname**, such as `rangefinder.your-domain.example`, with the service `http://rangefinder:4400`.
3. **Zero Trust > Access > Applications: add a self-hosted application** for that hostname. Add a policy that allows only the people who should see the tracker (for example, emails ending in your domain). Keep the session short: Rangefinder cannot sign someone out before Cloudflare's token expires.
4. From the application, note its **Application Audience (AUD) tag**. From Zero Trust settings, note your **team domain**, `https://<your-team>.cloudflareaccess.com`.

Do this before the first deploy. A hostname with no Access application in front of it is open to anyone.

## 2. The config

Add this to your config (the rest stays as it is on your machine):

```yaml
server:
  host: 0.0.0.0
  port: 4400
identity:
  kind: trusted-proxy
  header: cf-access-jwt-assertion
  jwksUrl: https://<your-team>.cloudflareaccess.com/cdn-cgi/access/certs
  issuer: https://<your-team>.cloudflareaccess.com
  audience: <the application's AUD tag>
  allowedEmailDomains:
    - your-domain.example
```

`demo` must be absent or `false`. With `identity.kind: local` the server refuses to start on anything but a loopback address, so a deployment without this section does not come up.

## 3. Coolify

1. **New resource > from your Git repository**, build pack **Docker Compose**, compose location `/compose.coolify.yaml`. The repo is private, so use Coolify's GitHub app or a deploy key.
2. **Environment variables.** Coolify lists the ones the compose file names:

   | Variable                                           | Value                                                                                                                                                                                                 |
   | :------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
   | `RANGEFINDER_CONFIG_YAML`                          | The whole config file, pasted in. Mark it multiline. It holds no secrets: it names the variables below.                                                                                               |
   | `CLOUDFLARE_TUNNEL_TOKEN`                          | The tunnel's token.                                                                                                                                                                                   |
   | `RANGEFINDER_JIRA_EMAIL`, `RANGEFINDER_JIRA_TOKEN` | The tracker account, if your config names these.                                                                                                                                                      |
   | others                                             | Whatever else your config names (`RANGEFINDER_GITHUB_TOKEN`, `RANGEFINDER_MODEL_KEY`, ...). A name that is not in the compose file must be added to the `rangefinder` service's `environment:` there. |

3. **Do not give either service a domain in Coolify, and do not publish a port.** The tunnel is the way in.
4. Deploy. `rangefinder` is healthy when `/healthz` answers inside the container; `cloudflared` starts after it.

## 4. Check it

- Open the hostname: Cloudflare asks you to sign in, then the app shows your name at the top right.
- In a private window, a person outside the policy is stopped at Cloudflare.
- The container's log says, in a short fixed phrase, why a request was refused (for example "trusted-proxy identity: token expired"). Tokens are never logged.
- Run the setup check inside the container from Coolify's terminal: `node /app/packages/cli/dist/bin.js check`.

## What to know

- **Everyone reads Jira as one account.** The tracker credentials are the deployment's, so use a dedicated read-only account. What each person may see is decided at Cloudflare, not in Jira.
- **The config is in an environment variable** because Coolify sets variables more easily than it mounts files. `RANGEFINDER_CONFIG_YAML` wins over `RANGEFINDER_CONFIG`; `--config` wins over both.
- **The model.** The image contains no agent command line. For the plan check and the review to use a model on a server, use the API kind of agent ([agents.md](agents.md)) and pass its key as a variable.
- **Drafting a plan is not available here yet.** It starts an agent on the machine Rangefinder runs on, as the user it runs as, reading repos checked out there ([plan-check.md](plan-check.md)). A container has no checkouts and no harness, and one agent run as the deployment on behalf of everyone is not something this has been designed for. The server refuses to start with `plan.draft` set behind a sign-in or on a network address. Leave `plan.draft` out: the slice's page then offers the context pack to copy, for each person's own agent. Drafting works today on a person's own machine.
- **One instance.** If `schedule.boardSummary` is set, run one container, or the summary is posted more than once.
- **Without a tunnel.** You can instead give `rangefinder` a domain in Coolify and put Cloudflare's proxy and Access in front of that. Remove the `cloudflared` service. The container is then reachable at the server's own address too; Rangefinder still refuses requests without Cloudflare's signature, but the tunnel is the tighter arrangement.

## Not yet proved

This file has not been deployed to a real Coolify or run behind a real Cloudflare Access. The Cloudflare header, key address and issuer above are Cloudflare's documented ones; Coolify's handling of a multiline variable passed through a compose file is from its documentation, not from a run. If the config does not arrive whole, mount it as a file instead and set `RANGEFINDER_CONFIG` ([deploy.md](deploy.md)).
