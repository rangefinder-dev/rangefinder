# Reading deployments from GitHub or GitLab

Rangefinder can read the deployments your pipelines report to **GitHub** (its Deployments API) or **GitLab** (its deployments API), for the repositories you list. It reads only. It creates no deployment and no status, deploys nothing, approves nothing and moves no ticket: a deployment is something that happened, and this is a lens on it.

> **Not proved against a real GitHub or GitLab.** Every address and answer shape in this adapter was written from memory of the two REST APIs. It was tested only against stand-ins written by the same hand, so the two can agree with each other and both be wrong. Run the Setup check against your own service first ([The Setup check](#the-setup-check)), and expect to find a shape that differs. See [What is not verified](#what-is-not-verified).

## Why

A deployment is a technical event; a release is a business decision ([release.md](release.md)). Until now Rangefinder was told of a deployment only by a person's record: a fix version marked released in the tracker (where `release.deploymentMeaning` is `deployment`), or a flag step someone recorded. This adapter fills the `Deployments` port with what your pipeline says happened.

## What it feeds, and how each says where it came from

| Where                                            | What it shows                                                                                                                                                                                                                                                                                                                                                                                                       |
| :----------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **What changed** ([operate.md](operate.md))      | A "Deployment" line for each deployment to a production environment in the window: when it finished, the environment, whether it succeeded, failed or is still running, the repository, the ref and the short commit, a link to the run where the service gives one. Each line says "read from GitHub deployments". No person is named.                                                                             |
| **Deployment board** ([release.md](release.md))  | Beside the board, the deployments whose ref names the fix version being viewed ("read from GitHub deployments"). The cards and columns stay the tracker's; where the two differ (a deployment succeeded and no card is at Deployed, or every card is at Deployed and no success was read) the page says so and leaves it to a person.                                                                               |
| **DORA measures** ([reporting.md](reporting.md)) | The source of deployments, in place of released fix versions. Deployment frequency and change failure rate have inputs; recovery time, rework rate and lead time stay n/a, because neither service says when service was restored, whether a deployment was rework, or when work on its changes began. The report says which source it used and that fix versions are not counted as deployments while this is set. |
| **Setup check**                                  | A "Deployments" section: whether the token can read each repository's deployments, which environments exist, and whether the names you counted as production are among them.                                                                                                                                                                                                                                        |

### Never over what a person recorded, without saying so

- A release a person marked in the tracker is still its own line in "What changed". A deployment line beside it does not replace it; a note says the two may be the same event.
- The deployment board's columns are the tracker's stages. They are never moved or recoloured from a reading.
- For the DORA measures this adapter is used **instead of** fix versions where it is set, and the report's notes say so, with the source named. To go back, leave `deployments` out.

## What you need

1. **A token that can read deployments.** Give the **name** of the environment variable that holds it in `tokenEnv`. It is sent to the configured address and nowhere else.
   - GitHub: a fine-grained token with "Deployments: read" and "Metadata: read" on the repositories, or a classic token with `repo` (`public_repo` for public ones). Listing a repository's environments may need more than listing its deployments; if it is refused, the Setup check says so and nothing else is affected.
   - GitLab: a personal, project or group access token with the `read_api` scope, of an account that can read the project's environments (Reporter or above).
2. **The repositories** (GitHub: `owner/name`) or **projects** (GitLab: `group/project`, with subgroups as `group/subgroup/project`).
3. **Which environments are production**, by the name the service gives them. Default: `production`. Names ignore letter case.

## Config

```yaml
deployments:
  kind: github
  apiUrl: https://api.github.com # for GitHub Enterprise, its API address (an origin, no path)
  tokenEnv: RANGEFINDER_DEPLOYMENTS_TOKEN
  repos:
    - your-org/claims-service
    - your-org/web-app
  productionEnvironments: [production]
```

or

```yaml
deployments:
  kind: gitlab
  baseUrl: https://gitlab.com/api/v4 # a self-managed GitLab's own address ending in /api/v4
  tokenEnv: RANGEFINDER_DEPLOYMENTS_TOKEN
  repos:
    - your-group/platform/claims-service
  productionEnvironments: [production, live]
```

A complete file is [config/example.deployments.yaml](../config/example.deployments.yaml). The section is optional and is **its own connection**: it does not reuse `sourceControl`, so it can use a token that can read only deployments.

| Setting                  | Meaning                                                                                                                                                                         |
| :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `kind`                   | `github` or `gitlab`.                                                                                                                                                           |
| `apiUrl` / `baseUrl`     | GitHub: the API address, an origin only (default `https://api.github.com`). GitLab: ends in `/api/v4` (default `https://gitlab.com/api/v4`). `https`, no credentials, no query. |
| `tokenEnv`               | The **name** of the environment variable holding the token. A secret pasted here is refused.                                                                                    |
| `repos`                  | The only repositories (projects) asked about. At least one; at most 100; names ignore letter case. Any other is never requested.                                                |
| `productionEnvironments` | Environments counted as production. Default `[production]`. Others are read but are not in the DORA measures or in "What changed".                                              |
| `maxPerRepo`             | The most deployments read from one repository in one reading (default 100, at most 300). More are left out, and a note says so.                                                 |
| `apiVersion`             | GitHub only: the `X-GitHub-Api-Version` date (default `2022-11-28`).                                                                                                            |
| `timeoutMs`              | How long one request may take. Default 15,000.                                                                                                                                  |

## Choosing it on the Settings page (several organisations on one server)

In a deployment that serves many organisations ([multi-tenancy.md](multi-tenancy.md)), a tenant's admin chooses it under Settings, Connections, **Deployments**, "Backend" (**GitHub deployments** or **GitLab deployments**). The page asks for the API address, the name of the secret that holds the token, the repositories one on each line, and (optionally) the production environments. The address goes through the platform's deny list like every address a tenant types, and the tenant's requests go through the tenant's guarded `fetch`. "Nothing yet" leaves the section out. Switching from one to the other replaces the settings; the check says which are dropped (by name, never a value).

## How a deployment is read

| In Rangefinder           | GitHub                                                                                                                        | GitLab                                                                        |
| :----------------------- | :---------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------- |
| a deployment             | `GET /repos/{owner}/{repo}/deployments` (newest first, paged by 100), then its statuses                                       | `GET /projects/{path}/deployments` (newest first, `updated_after` the window) |
| its state                | the newest status: `success`, `failure` or `error` (failed), `in_progress`, `queued` or `pending`, `inactive` (superseded)    | `status`: `success`, `failed`, `running`, `created` or `blocked`, `canceled`  |
| when it happened         | the time of its `success` status (so a deployment later superseded still has its time), else its newest status, else creation | `finished_at` for a success, else `updated_at`                                |
| environment              | `environment`                                                                                                                 | `environment.name`                                                            |
| ref and commit           | `ref`, and the first seven characters of `sha`                                                                                | `ref`, and the first seven characters of `sha`                                |
| a link out               | the newest status's `target_url` or `log_url`                                                                                 | the deployment's pipeline or job address                                      |
| which environments exist | `GET /repos/{owner}/{repo}/environments`                                                                                      | `GET /projects/{path}/environments`                                           |

- **Only `https` links** are kept: any other address a service reports is dropped, and a link is never followed.
- **No people.** Who created a deployment or a status is not read into anything Rangefinder keeps or shows.
- **Bounded.** At most three pages and `maxPerRepo` deployments per repository per reading; for GitHub one more request for each deployment's statuses, four at a time. A repository with more deployments in the window than the bound is read newest first and a note says how many older ones are not here.
- **Cost.** The readings are not held between requests: opening "What changed" or the deployment board reads again. Keep `repos` to the repositories that deploy to production.

### What the DORA measures get, and what they do not

A deployment counts for the DORA measures when it is to a production environment and finished: **succeeded** (including one later superseded) or **failed**. One still running or queued, one cancelled and one whose state is not understood are left out and counted in a note. Deployment frequency and change failure rate then have inputs. These stay n/a, and the report says why:

- **Failed deployment recovery time**: neither service says when service was restored.
- **Deployment rework rate**: neither says that a deployment was made to put right an earlier one.
- **Lead time for changes**: neither says when work on the changes began.

A failed _deployment_ here is a deployment the service reports as failed. A deployment that succeeded and then caused an incident is not one.

## The Setup check

`rangefinder check` (and Settings, Setup check, "Deployments") says which service and which repositories are read and with which variable, then for each repository whether the token can list its deployments, and which environments it has. It says when no listed repository has an environment named in `productionEnvironments` (a spelling to correct). It explains, as the other checks do, a refused token, a repository not found (the services say the same for one that does not exist and one the token cannot see), a rate limit with its time, a redirect (never followed), a web page in place of data, and a timeout. It only reads: it creates no deployment and no status.

## What is not verified

All of it was written from memory and tested against stand-ins. In particular these are the likeliest to differ:

- **GitHub:** that `GET /repos/{owner}/{repo}/deployments` lists newest first with `per_page` and `page`; that a deployment's `environment`, `ref`, `sha` and `created_at` are where they are said to be; that its statuses are newest first and `state` has the values above; that `target_url` and `log_url` hold what they are taken to; that listing environments (`GET /repos/{owner}/{repo}/environments`) answers for the token (it may need admin rights on some repositories, which the check reports and tolerates); that a `403` carrying `x-ratelimit-remaining: 0` is the rate limit.
- **GitLab:** that `GET /projects/{path}/deployments` accepts `order_by=created_at`, `sort=desc` and `updated_after`; that a deployment carries `status`, `environment.name`, `finished_at` and `deployable.pipeline.web_url`; the values of `status`; that listing environments answers for the token.
- **Both:** the page sizes and the paging, what each service does when a repository was renamed (a redirect is refused, never followed), and how a deployment made by a tool that does not report to the service looks (it is not here).
- **Time:** that the time of a success is what people mean by "when it went out". For a pipeline that reports success before the traffic has moved, it is earlier.

Until one of these has been seen to work against a real service, treat the corresponding line as unproved.

## Not built

- Nothing is written: no deployment, no status, no environment, no approval of a deployment waiting on one.
- Other sources (a change system, a platform such as Kubernetes or a cloud service, a pipeline's own API) are not read.
- A deployment is not matched to the tickets it carried: the deployment board matches a deployment to a fix version by the ref being the version's name (with or without a leading "v"), and nothing else.
- Recovery time, rework and lead time stay n/a ([above](#what-the-dora-measures-get-and-what-they-do-not)).
