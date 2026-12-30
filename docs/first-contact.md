# First contact with real services

Everything in Rangefinder was built and tested against stand-ins for Jira (Cloud, and Server or Data Center), GitHub, GitLab, Bitbucket, Azure DevOps, the GitHub and GitLab deployments APIs, Confluence, Prometheus, Grafana, LaunchDarkly and an OpenID Connect provider, written by the same hand as the code. Real services differ from stand-ins in ways nobody can predict from here: a field is named differently, an answer is a sign-in page, a token can read but not comment. This page is the order to try each one in, what to expect, and what to send back when it does not match.

> **Nothing here has been tried against a real service, or from the container image.** The words below about what each service answers are written from memory and are unverified. The first run of each step is the proof. Where a step says "expect", it means "what the stand-ins do"; a difference is what to send back.

Every step only reads. Nothing in this walk writes to Jira, GitHub, GitLab, Bitbucket, Azure DevOps or Confluence, switches no flag in LaunchDarkly, comments anywhere, or moves a ticket. The one thing that is only found out by doing it, whether a token may comment on a pull request, is said as "not known" until the first review is published, and that is a person's own act.

## Before you start

1. A config file with the connection you are about to try and nothing else. Secrets are named by environment variable and set in the shell you run from, never written in the file. Use the `docs/` page for each service for the keys.
2. Run each step from a terminal first (`rangefinder check`), then again from the app's **Setup check** page (an admin sees it in the menu). They run the same code, so a difference between them is itself worth sending back.
3. Try one service at a time, in the order below. A problem in an earlier one often explains a later one.

If you run it from the container image, the same commands are `docker compose exec rangefinder node /app/packages/cli/dist/bin.js check` and so on ([deploy.md](deploy.md)). Running the image against real services has not been done by the author.

## Step 1. The config alone

```bash
rangefinder check --config rangefinder.yaml
```

Expect the "Config" section to say which modules are on and every other section either "not configured" or a problem naming a variable that is not set. A config that will not load says which setting and why.

## Step 2. Jira

Set the two variables your config names (`tracker.auth.emailEnv` and `tracker.auth.tokenEnv`), then:

```bash
rangefinder check --config rangefinder.yaml
```

Expect in the "Tracker" section:

- "Read N slices in flight", and a line for the released ones.
- "The account can read comments".
- A **Permissions** line for each of: read issues, comment on issues, edit issues, move issues, create issues. Only reading, and commenting where `tracker.writes.enabled` is on, are used with this account (moves and authoring use each person's own sign-in). A permission that is missing but not used is told, not made a problem.
- Probably a problem about statuses with no stage: that is expected on a first run. Paste the lines it gives into `tracker.statusMap`, or use the Settings page's "Suggest from Jira".

If it fails, the problem says which setting to look at:

| What the check says                                         | What it usually is                                                                           | Setting                                       |
| :---------------------------------------------------------- | :------------------------------------------------------------------------------------------- | :-------------------------------------------- |
| The tracker refused the credentials (401)                   | Wrong email, or a token that is expired, revoked or for another account                      | `tracker.auth.emailEnv`, `tokenEnv`           |
| Jira answered with a web page, not data                     | A single sign-on page or a proxy is in front of the site, or the address is a portal address | `tracker.baseUrl`                             |
| Jira wants a CAPTCHA solved                                 | Several wrong sign-ins in a row: sign in once in a browser as that account                   | the credential                                |
| Rate limited, with a time                                   | Wait; nothing is wrong                                                                       | none                                          |
| Jira had a fault of its own (5xx)                           | Try later; check Jira's status page                                                          | none                                          |
| The address answered with a redirect                        | A renamed site or an `http` address: open it in a browser and use where it ends up           | `tracker.baseUrl`                             |
| A field was not as expected, so this feature is unavailable | A different Jira product or version from the one this was written against                    | send the diagnostics                          |
| The tracker rejected the query (400)                        | Your own clause, or a status name the site does not have                                     | `tracker.scope.jql`, `tracker.ignoreStatuses` |

Jira Data Center and Server are not what this was written for: they have a different address scheme and API versions. If you try one, expect the web-page and shape rows above.

## Step 3. A source host: GitHub, GitLab, Bitbucket or Azure Repos

Use the one you have ([github.md](github.md), [gitlab.md](gitlab.md), [bitbucket.md](bitbucket.md), [azure-repos.md](azure-repos.md)). Set the token variable, list one repository in `sourceControl.repos`, and run the check. Expect in "Source control":

- Which account the credential acts as.
- For the repository: "readable, N open pull requests" (or merge requests).
- **Permissions**: "Read" allowed, and "Comment" allowed, denied or not known:
  - **GitHub** reads the scopes a classic token reports. A fine-grained token or an app does not report what it may write, so "Comment on pull requests" says **not known** with what to grant if publishing fails ("Pull requests" read and write). That is normal, not a failure.
  - **GitLab** reads the token's own scopes. `read_api` reads but cannot comment: the check says so and names `api`.
  - **Bitbucket** reads the scopes it lists with an answer. If it lists none, "not known".
  - **Azure Repos** does not show a personal access token's scopes, so "Comment" says **not known** until the first review is published. That is normal, not a failure.

| What the check says                                  | What it usually is                                                                                                 | Setting                                      |
| :--------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------- | :------------------------------------------- |
| The host refused the token (401)                     | Mistyped, expired or revoked. For GitHub, an app's client secret is not a token                                    | `sourceControl.tokenEnv`                     |
| The organisation requires single sign-on             | A GitHub token that has not been authorised for the organisation: use "Configure SSO" on the token                 | the token                                    |
| The token needs: `pull_requests=write` (and similar) | The host named the permission a refused request needed                                                             | the token's permissions                      |
| Not found                                            | Misspelt repository, or the token cannot see it (the host says the same for both)                                  | `sourceControl.repos`                        |
| Pointed somewhere else (redirect)                    | A repository that was renamed or moved: use its new name. A self-managed address that redirects: use the final one | `sourceControl.repos`, `apiUrl` or `baseUrl` |
| A web page, not data                                 | A sign-in page or proxy is in front of a self-managed host                                                         | `sourceControl.apiUrl` or `baseUrl`          |
| Rate limited, with a time                            | Wait. For GitHub the time comes from the rate limit headers                                                        | none                                         |

## Step 3b. Deployments (only if `deployments` is set)

With `deployments` set to GitHub or GitLab ([deployments.md](deployments.md)), a "Deployments" section appears. Use a token that can read deployments and nothing more. It only reads. Expect, for each repository you listed: "the token can read its deployments", and the environments that repository has. If none of the listed repositories has an environment named in `productionEnvironments`, it says so: that is usually a spelling ("prod" for "production"), and until it is corrected nothing counts as production.

| What the check says                               | What it usually is                                                                                                 | Setting                                    |
| :------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------- | :----------------------------------------- |
| The token may not read its deployments            | A fine-grained GitHub token without "Deployments: read" on the repository, or a GitLab token without `read_api`    | `deployments.tokenEnv`                     |
| No such repository (or project) for this token    | Misspelt, or the token cannot see it (the services say the same for both)                                          | `deployments.repos`                        |
| Its environments could not be listed              | Listing environments may need more of the token than listing deployments does. Reading deployments is not affected | the token                                  |
| No listed repository has an environment named ... | The environment is called something else here                                                                      | `deployments.productionEnvironments`       |
| Pointed somewhere else (redirect), or a web page  | A repository that was renamed or moved, or a sign-in page or proxy in front of a self-managed service              | `deployments.repos`, `apiUrl` or `baseUrl` |

Then open "What changed" for 7 days and look for lines that say "read from GitHub deployments" (or GitLab). A shape that differs (a state it does not know, a time that looks wrong, a link that is not the run) is the likeliest thing to find: send back the state words and the line, not the token.

## Step 4. Confluence (only if you use Specify)

With `documents` set, a "Documents (Confluence)" section appears. It asks the site which of `documents.allowedSpaces` the account can see, and reads no page. Expect "all N spaces are visible". A space that is not visible is named, with the setting. A web page where data should be, or a 404 with a web page, means `documents.baseUrl` is wrong (it is the site address only, with no `/wiki`) or a sign-in page is in front.

## Step 4b. Prometheus or Grafana (only if you use Operate and set `observability`)

With `observability` set, an "Alerts and measures" section appears. Set the token variable you named (`observability.tokenEnv`; Prometheus may need none) and run the check. It only reads, with `GET`. Expect:

- **Prometheus:** "Alerts: read. N alerts firing or pending", and a line "Measure NAME: read, N series" for each query you wrote (`observability.queries`, over the last half hour). A query the service refuses is one problem naming the measure, and the others are still read.
- **Grafana:** "Alerts: read. N alerts firing or pending, of M alert rules", and "Dashboards: N links would be offered". Grafana gives no measures here.

Then open an incident's page and press **Show the first ten minutes**: the firing alerts and each measure are listed beside what changed, each with "source: ... read ..." and its time. Nothing is asked of a model.

| What the check says                              | What it usually is                                          | Setting                  |
| :----------------------------------------------- | :---------------------------------------------------------- | :----------------------- |
| The service refused the credentials (401 or 403) | A wrong, expired or under-privileged token                  | `observability.tokenEnv` |
| Nothing at that address (404)                    | A missing path prefix, or an address with `/api` on the end | `observability.baseUrl`  |
| A web page, not data                             | A sign-in page or proxy in front of the service             | `observability.baseUrl`  |
| A measure was refused                            | A query the service rejects, or one too heavy               | `observability.queries`  |
| Answered in a shape this adapter does not know   | A different product or version from the one written against | send the diagnostics     |

See [observability.md](observability.md).

## Step 5. A flag service: LaunchDarkly (only if you set `flagService`)

With `flagService` set, a "Flag service" section appears ([launchdarkly.md](launchdarkly.md)). It asks LaunchDarkly three read-only questions: can the token read the project, is `flagService.environment` one of its environments, and can the token read the audit log. It reads no flag and switches nothing. Expect "the token can read project ...", "environment ... is in the project" and "the token can read the audit log".

| What the check says                                | What it usually is                                                                                          | Setting                                   |
| :------------------------------------------------- | :---------------------------------------------------------------------------------------------------------- | :---------------------------------------- |
| LaunchDarkly did not accept the token (401, 403)   | A mistyped, expired or revoked token, or one made for another account. A reader role is enough              | the variable `flagService.tokenEnv` names |
| No project by this key, or the token cannot see it | The project key is not the one LaunchDarkly shows, or the token's role does not include the project         | `flagService.projectKey`                  |
| The project has no environment ...                 | The environment key is not one the project has                                                              | `flagService.environment`                 |
| The token cannot read the audit log                | A role without the audit log. Flags still show; "what changed" and "when was it removed" are then not known | the token's role                          |
| A web page, not data; a redirect                   | A sign-in page or a proxy in front, or an address for another region                                        | `flagService.baseUrl`                     |
| Rate limited, with a time                          | Wait                                                                                                        | none                                      |

Then open one slice that has a flag name ([release.md](release.md)), and look at its Proof section. Expect the person's record first, then "Read from LaunchDarkly: ..." under it. A flag that is not found says "there is no flag by this name": check the name against the key in LaunchDarkly. How the targeting is read as a rung is a heuristic that has not been seen against a real account: send back a flag whose rung looks wrong.

## Step 6. The OpenID Connect provider (only if `identity.kind` is `oidc`)

The "Identity" section reads the provider's discovery document (`<issuer>/.well-known/openid-configuration`) and its key list, with no secret and no sign-in. Expect "the provider's discovery document and keys were read and the issuer matches".

It cannot say whether the client id, client secret and redirect address are right: that is only found out by signing in once, in a browser, at `/auth/login`. If the provider refuses, the page shows a fixed phrase and the server's log has a short reason ([sign-in.md](sign-in.md)).

| What the check says                             | What it usually is                                                                                                      | Setting           |
| :---------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------- | :---------------- |
| The discovery address answered 404              | The issuer is not the provider's issuer address                                                                         | `identity.issuer` |
| A trailing slash differs, or a different issuer | The issuer must match what the provider itself writes, character for character (Entra ID, Auth0 and others differ here) | `identity.issuer` |
| An endpoint is not https                        | Rangefinder refuses it                                                                                                  | the provider      |
| No S256 among the code challenge methods        | PKCE is required                                                                                                        | the provider      |

## Step 6b. Email: Resend (only if you set `email`, or `platform.email` on a shared server)

The "Email" section (a single-tenant check; on a shared server read the platform health panel instead) checks only that the key's variable is set and looks like a key, and that the sender address is set. It sends nothing and asks Resend nothing, so **whether Resend accepts the key and the sender is "not known"**. Find out by sending one message, by hand:

```bash
rangefinder email test --to you@example.com            # with --config, or the config in RANGEFINDER_CONFIG
rangefinder email test --platform platform.yaml --to you@example.com
```

Expect: "The test message was accepted by the email provider", then a short message in your inbox. If it says the provider did not accept the key, check the key's variable and that it is a key allowed to send; if it says the provider refused the message, check that the sender's domain is verified with Resend ([email.md](email.md)). The command prints neither the key nor your address, and nothing quotes what Resend said. Nothing else runs it: it is only ever a person at a terminal.

## Step 6c. Telemetry (only if you set `telemetry`, or `platform.telemetry`)

The "Telemetry" section checks the endpoint and that the headers variable is set. It cannot know whether your collector accepts the data, so it says "not known". Find out by sending one metric:

```bash
rangefinder telemetry test --config rangefinder.yaml     # or --platform platform.yaml
```

Expect `ok`. Anything else is a fixed word (`refused`, `unreachable`, `timeout`, `rejected`, `server-error`, `partial`); check the address, the header variable and your collector's receiver ([telemetry.md](telemetry.md)). The OTLP request was never run against a real collector, so send back the word if it is `rejected` or `partial`.

Where tenants may send their own (`tenantExportersAllowed`), a tenant admin sets a collector on the Settings page, and you can try it from the platform side with `rangefinder telemetry test --platform platform.yaml --tenant ID`: it uses that tenant's setting and its `TELEMETRY_HEADERS` secret, through the guarded connection, so a private address is refused (`refused`) as it would be when serving.

## Step 7. Sign in and look at a board

Sign in as an admin, open the Team board, and open one slice. Expect the same slices the check counted. If a page says "The tracker could not be reached" (or "Source control could not be reached"), it also says where to look: an admin opens **Setup check** in the menu to read which part failed and what to fix, and anyone else is told to ask one. The page that says "Rangefinder could not be reached" means the server itself did not answer, so there is no Setup check to open: check it is running.

## Checking one tenant of a shared server

On a server that serves several organisations ([multi-tenancy.md](multi-tenancy.md)), a tenant's own admin has the Setup check page. You, running the platform, can run the same check for a named tenant from the command line:

```bash
rangefinder check --platform platform.yaml --tenant acme
```

(`RANGEFINDER_PLATFORM` may name the platform file instead of `--platform`.) It reads the tenant's config as the server serves it, with what its admins changed in the app, and the secrets its connections name from the tenant's own vault first and then from the variables the platform passes it. It only reads: the tenant's store is opened for reading (nothing is made or changed), the agent is never sent a prompt (`--agent` and `--symptoms` are refused with `--tenant`), and every call goes through the tenant's own guarded fetch, so an address that points inside a network is refused here as it is on the page and the tenant's outbound budget is used. The platform key must be set in its environment variable, as for `tenants list`. A tenant that is suspended or waiting for approval is checked all the same, with a line saying so. `--json` prints the report as the page's API does. It does not take `--config`. Unverified against a real shared deployment: it was run against stand-ins only.

## When it does not match

Send the diagnostics, and one or two lines about what you did:

```bash
rangefinder diagnostics --config rangefinder.yaml > diagnostics.json
```

or, in the app, **Setup check, Download diagnostics** (admin only). Both hold the last ten errors for each backend (Jira, source control, documents, alerts and measures). Where the config has a `store`, the server keeps them there, so they survive a restart, and the command line reads them from the same file (it only reads it; it needs no key). Without a store they are kept in memory, and are gone after a restart, and the command line has none to show. Errors older than `diagnostics.retentionDays` (14 days unless the config says otherwise, 1 to 90) are left out and dropped ([configuration.md](configuration.md#diagnostics)).

The bundle holds:

- Versions: Rangefinder, Node and the platform.
- The shape of the config: which settings are present, flags and numbers as they are, environment variable **names**, and fixed words such as `kind`. Any other text is `<text>` and any address is `<address>`.
- What the Setup check said, section by section, with secrets removed and each address replaced by the setting that holds it (`<tracker.baseUrl>`).
- The last errors for each backend, in the adapters' own short words, with the same removals. They are cleaned before they are written to the store, as well as when the bundle is made, so the store never holds a secret or an address from them (it holds the backend's name, the time to the second, and the cause).

It does not hold a secret, an address, an email address, or anything a service said (the adapters never quote an answer). It can still name a **project key, a repository, a space key or a status name**, because the check does and they are often what is wrong. Read it before you send it.

Also say in words, because the bundle cannot:

- Which step you were on, and whether the terminal and the Setup check page agreed.
- What you see in a browser at the address in question, for a "web page" or "redirect" row: where it ends up, and whether it asks you to sign in. Leave the address itself out if it is private; "a company sign-in page" is enough.
- The kind of service: Cloud or self-managed, and its version if you know it.

## What is not verified

These probes and wordings are from memory of each service and have only been run against stand-ins:

- Jira: `GET /rest/api/3/mypermissions` and its answer shape; the CAPTCHA header (`X-Authentication-Denied-Reason`).
- GitHub: the `X-OAuth-Scopes`, `X-GitHub-SSO` and `X-Accepted-GitHub-Permissions` headers, and the `permissions` object on a repository.
- GitLab: `GET /personal_access_tokens/self` and its `scopes`.
- Bitbucket: the `X-OAuth-Scopes` header.
- Confluence: `GET /wiki/api/v2/spaces?keys=...` and its `results`.
- Prometheus: `GET /api/v1/alerts`, `/api/v1/query` and `/api/v1/query_range`, and their `data.alerts` and `data.result`. Grafana: `GET /api/prometheus/grafana/api/v1/rules` (and the state words of its alert instances) and `/api/search?type=dash-db`.
- LaunchDarkly: the flag and audit log shapes, the `Authorization` header without a scheme, and `GET /api/v2/projects/{key}?expand=environments`. How a flag's targeting becomes a rung is a heuristic of this adapter's, not an answer LaunchDarkly gives.
- Resend: `POST https://api.resend.com/emails` with a bearer key and a JSON body of `from`, `to` (a list), `subject`, `text`, `html` and `reply_to`, and the meaning given to the answer's status number (401 and 403 the key, 429 slow down, 5xx unavailable). Nothing in Resend's answer is read.
- OpenID Connect: the discovery fields, which are those of the OpenID Connect Discovery standard.

Where one is wrong, the check says "not known" or "not checked" and reading carries on. It never fails a setup that otherwise works. That difference is what to send back.
