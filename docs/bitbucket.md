# Connecting Bitbucket Cloud

Rangefinder can read pull requests and files from the Bitbucket Cloud repositories you list, as an alternative to [GitHub](github.md) or [GitLab](gitlab.md). It reads, and where it writes it only ever leaves comments. There is no code in it that approves, declines, merges or pushes.

Merging a pull request as yourself and the review's commit status ([pr-actions.md](pr-actions.md)) are **refused, in words, for Bitbucket Cloud**: they work only with GitHub, and there is no per-person sign-in for Bitbucket Cloud to merge with. This adapter has no code that merges.

> **Not proved against a real Bitbucket.** Every Bitbucket API address and answer shape in this adapter was written from memory of Bitbucket Cloud's REST API 2.0. It was tested only against a stand-in written by the same hand, so the two can agree with each other and both be wrong. Run `rangefinder check` against your own Bitbucket first ([Setup check](#the-setup-check)), and expect to find a shape that differs. See [What is not verified](#what-is-not-verified).

Bitbucket Server and Data Center are a different product with a different API and are **not** covered. Only Bitbucket Cloud is.

## What you need

1. **A credential** that can read the repositories. Rangefinder takes either of these, from environment variables whose **names** you give in the config:
   - **An access token** (a repository, project or workspace access token). It is sent as `Authorization: Bearer <token>`, to the address in `baseUrl` and nowhere else. Give its variable in `tokenEnv`.
   - **An app password**, with the username of the account that made it. They are sent as HTTP basic authentication. Give the password's variable in `tokenEnv` and the username's variable in `usernameEnv`. (The username is the account's own, not its email address.)
   - Permissions: read access to repositories and to pull requests is enough to read. Add write access to pull requests only where Rangefinder is to leave comments (a summary comment, a review); without it every read works and a write is refused with `403`.
   - A dedicated account or an access token is best: comments are written as that account and say on whose behalf.
2. **The repositories**, as `workspace/repository` (the two parts of the repository's web address, `https://bitbucket.org/<workspace>/<repository>`). There are no nested groups in Bitbucket Cloud, so exactly two parts.
3. **The address of the API**, which is `https://api.bitbucket.org/2.0` and rarely needs saying.

The secret itself never goes in a config file, and the Settings page asks only for the **name** of a secret.

## Config

```yaml
sourceControl:
  kind: bitbucket
  baseUrl: https://api.bitbucket.org/2.0 # left out: this
  tokenEnv: RANGEFINDER_BITBUCKET_TOKEN
  # usernameEnv: RANGEFINDER_BITBUCKET_USERNAME # only for an app password
  # login: rangefinder-bot # see "Who the credential writes as"
  repos:
    - your-workspace/claims-service
    - your-workspace/ios-app
```

A complete file, with Jira, is [config/example.bitbucket.yaml](../config/example.bitbucket.yaml).

| Setting                  | Meaning                                                                                                                                                                                       |
| :----------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tokenEnv`               | The **name** of the environment variable holding the access token, or the app password. A secret pasted here is refused.                                                                      |
| `usernameEnv`            | The **name** of the variable holding the username, **only** when `tokenEnv` holds an app password. Left out, the secret is sent as a bearer token.                                            |
| `repos`                  | The only repositories Rangefinder may look at. Any other is treated as not found and is never requested. At least one; at most 500; exactly `workspace/repository`; names ignore letter case. |
| `baseUrl`                | Bitbucket Cloud's API address: `https`, no credentials, no query, and ending in `/2.0`. Default `https://api.bitbucket.org/2.0`.                                                              |
| `login`                  | The nickname comments are written as. Leave it out and Bitbucket is asked once (`GET /user`). See below.                                                                                      |
| `maxDiffBytes`           | A larger diff is cut and marked as cut. Default 400,000.                                                                                                                                      |
| `maxFileBytes`           | A longer file is cut and marked as cut. Default 256,000.                                                                                                                                      |
| `maxChangedFiles`        | How many files of a pull request are listed. Default 1,000.                                                                                                                                   |
| `maxPullRequestsScanned` | How many of a repository's most recently updated pull requests are searched for a slice's keys. Default 300.                                                                                  |
| `timeoutMs`              | How long one request may take. Default 15,000.                                                                                                                                                |

### Who the credential writes as

Rangefinder replaces only its **own** summary comment, never anyone else's, so it must know which account its comments are written as. It asks Bitbucket (`GET /user`). A repository, project or workspace access token is often **not allowed** to answer that. Then the Setup check says so, and you set `login` to the nickname those comments show. Until you do, reading works but leaving or replacing comments is refused.

## Choosing Bitbucket on the Settings page (several organisations on one server)

In a deployment that serves many organisations ([multi-tenancy.md](multi-tenancy.md)), a tenant's admin chooses Bitbucket under Settings, Connections, **Source control**, "Backend" (**Bitbucket Cloud**). The page asks for the API address, the name of the secret that holds the token or app password, optionally the name of the secret that holds the username, and the repositories, one on each line. The address goes through the platform's deny list like every address a tenant types: a name that is not public, or that points inside a network, is refused before it is saved, and the tenant's requests to it go through the tenant's guarded `fetch`. Switching from another backend replaces the settings: nothing of the old one is carried over, the check says which of its settings are dropped (by name, never a value), and the secret it named stays in the vault until it is deleted.

## How a pull request is read

| In the port                        | In Bitbucket Cloud                                                                                                                                                                   |
| :--------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a pull request, by number          | a pull request, by its `id` in the repository                                                                                                                                        |
| `open`, `closed`, `merged`         | `OPEN`; `DECLINED` and `SUPERSEDED` (both closed); `MERGED`                                                                                                                          |
| draft                              | `draft`                                                                                                                                                                              |
| base and head branch, head commit  | `destination` and `source` branch; the source commit                                                                                                                                 |
| commit ids                         | Bitbucket may show a pull request's commits by a **short hash**; the whole one is asked for (`GET .../commit/:hash`) and a pull request whose head cannot be made whole is not shown |
| merge commit, merge time           | `merge_commit` and `closed_on`, only for a pull request that was merged                                                                                                              |
| the diff                           | `GET .../diff/:source..:destination?topic=true`, as a unified diff (the pull request's own `/diff` answers with a redirect, which is never followed)                                 |
| changed files, lines added/removed | `GET .../pullrequests/:id/diffstat`                                                                                                                                                  |
| the conversation                   | comments with no `inline`, leaving out deleted ones                                                                                                                                  |
| comments on lines of the diff      | comments with an `inline` position (path and new line), replies included                                                                                                             |
| a review                           | one inline comment on each line (Bitbucket has no review sent as one thing); the id of the first is given as the review's                                                            |
| reviewers                          | those asked to review the pull request, then those who approved or asked for changes                                                                                                 |
| checks of a commit                 | `GET .../commit/:hash/statuses`, by name: `SUCCESSFUL` passed, `FAILED` and `STOPPED` failed, anything else pending                                                                  |
| the build of the main line         | the build statuses of the branch's newest commits: any failed is red, all successful is green, anything else is not known                                                            |
| compare two refs                   | `GET .../commits?include=head&exclude=base`                                                                                                                                          |
| the common commit                  | `GET .../merge-base/base..head`                                                                                                                                                      |
| who changed a path lately          | `GET .../commits?path=`                                                                                                                                                              |
| default branch                     | `mainbranch` of the repository                                                                                                                                                       |
| a file, a directory                | `GET .../src/:ref/:path` (a directory has a trailing slash)                                                                                                                          |

A repository is sent as two URL-encoded segments, and a file path part by part with its slashes kept, so a hostile name cannot add a segment, climb out of one or smuggle in a query. Lists are read page by page, following the `next` address Bitbucket gives **only** when it is on the configured API address (same host and path); a `next` pointing anywhere else is never requested, and every list has a page and a time cap.

### Where Bitbucket has no equivalent, and what is shown instead

Nothing is made up. Where Bitbucket does not say, the answer says it does not know.

- **Commit authors have no account here.** Bitbucket's commits give `Name <email>`; Rangefinder keeps the name only and **never the email address**. "Who changed this lately" gives names and no login, and an author whose name ends in `_bot` or `[bot]` is left out. The reviewer page can then only show names, since a bare name cannot be matched to an account.
- **No archived state.** Bitbucket Cloud repositories cannot be archived, so the drift check never reports "archived" for Bitbucket.
- **A link is read as the text it holds** (never followed); in a directory listing a link or a submodule is shown as one where Bitbucket marks it.
- **A comparison** has no total beside its commits, so the count is how many were read (at most 1,000), and it is marked as cut past 250 commits.
- **Reviewers who only commented are not listed.** "Reviewed" means approved or asked for changes.
- **The Settings page's help works for Bitbucket** (see [settings.md](settings.md)): **Suggest from Bitbucket** for the repositories and the main line, who could be an admin, and the drift check. Two things differ: the workspace's administrators are read from the workspace's permissions, which takes an administrator's credential (otherwise the list is empty and the page says so), and they are listed by nickname and name with no email address; and a repository that was renamed or moved is found only where Bitbucket answers with a redirect (never followed) or with another name, while Bitbucket says "not found" alike of a deleted repository and one the credential cannot see.
- **The review page** works for a repository: the page's address is `/reviews/<workspace>/<repository>/<number>`.
- **Not built:** Bitbucket Server and Data Center. Azure Repos is in [azure-repos.md](azure-repos.md).

## The Setup check

`rangefinder check` (and Settings, Setup check, "Source control") names Bitbucket Cloud and its address, says which variable holds the token (and the username, for an app password), asks Bitbucket who the credential acts as, and reads each listed repository's open pull requests. It only reads. It explains, in words, a refused credential (`401`), a missing permission (`403`), a rate limit (`429`), a timeout, an address that cannot be reached, a redirect (never followed: it usually means the repository was renamed or moved), a credential that will not say who it is (set `login`), and a repository that is not found (Bitbucket says the same for one that does not exist and one the credential cannot see).

## What is not verified

All of it was written from memory and tested against a stand-in: nothing here has been run against a real Bitbucket. In particular these are the likeliest to differ, and the first run of `rangefinder check` and a look at a real pull request are the way to find out:

- That a pull request's commit ids come short (twelve characters) and that `GET .../commit/:short` answers with the whole one.
- The diff: that `GET .../diff/:source..:destination` with `topic=true` gives the pull request's own changes in git's unified format (headers `diff --git` and `+++ b/path`), and which of the two orders of the two commits is right. If it is the wrong way round the diff would be reversed.
- That the pull request's own `/diff` redirects (it is not used for that reason), and that the `diffstat` listing and its fields (`status`, `lines_added`, `lines_removed`, `old`, `new`) are as remembered.
- That a comment is posted with `{ "content": { "raw": ... } }`, an inline one with `"inline": { "path", "to" }`, that a line Bitbucket cannot place is a `400`, and that `raw` keeps the hidden marker line a summary comment starts with.
- That a reply to an inline comment is marked by `parent` and carries or inherits the position.
- The commit statuses endpoint and its states (`SUCCESSFUL`, `FAILED`, `INPROGRESS`, `STOPPED`), and that pipelines publish theirs there.
- `GET .../merge-base/a..b`, `GET .../commits?include=&exclude=` and `GET .../commits?path=`.
- `GET .../src/:ref/:path`: that a directory answers with JSON (`application/json`) where a file answers with something else, that the entries' `attributes` (`link`, `subrepository`) are as remembered, and that a branch name with a slash in it works as `:ref`.
- The Settings page's reads: `GET /repositories/:workspace` (and which repositories it lists for the credential), `GET /workspaces/:workspace/permissions` with `q=permission="owner"`, and on a repository its `full_name` and `mainbranch`, and whether a renamed or moved repository answers with a redirect or with its new name.
- Paging: the `next` address as the only sign of another page, and the page sizes (50 asked for).
- That `GET /user` answers for an app password and not for a repository or workspace access token.
- Bitbucket's limits and its answer to a request that is too frequent (only `Retry-After` is read).

Until one of these has been seen to work, treat the corresponding feature as unproved.
