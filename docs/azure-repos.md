# Connecting Azure Repos

Rangefinder can read pull requests and files from the Azure Repos repositories you list, as an alternative to [GitHub](github.md), [GitLab](gitlab.md) or [Bitbucket](bitbucket.md). It reads, and where it writes it only ever leaves comments. There is no code in it that votes, approves, completes, abandons or pushes.

Merging a pull request as yourself and the review's commit status ([pr-actions.md](pr-actions.md)) are **refused, in words, for Azure Repos**: they work only with GitHub, and there is no per-person sign-in for Azure Repos to merge with. This adapter has no code that merges.

> **Not proved against a real Azure DevOps.** Every Azure DevOps API address and answer shape in this adapter was written from memory of the Azure DevOps REST API (version 7.1). It was tested only against a stand-in written by the same hand, so the two can agree with each other and both be wrong. Run `rangefinder check` against your own Azure DevOps first ([Setup check](#the-setup-check)), and expect to find a shape that differs. See [What is not verified](#what-is-not-verified).

Azure DevOps Server (on premises) speaks the same API at older versions and is expected to work with `apiVersion` set to what your server supports, but it has not been tried. Only Azure Repos is covered: Azure Boards is a different product.

## What you need

1. **A personal access token** that can read the repositories. Give the **name** of the environment variable that holds it in `tokenEnv`. It is sent as HTTP basic authentication with an empty user name (`Authorization: Basic base64(":" + token)`), to the address in `baseUrl` and nowhere else.
   - Scope: "Code (Read)" is enough to read. Add "Code (Read & write)" only where Rangefinder is to leave comments (a summary comment, a review). Without it every read works and a write is refused with `403`.
   - A dedicated account is best: comments are written as that account and say on whose behalf.
2. **The repositories**, as `project/repository` (the two parts of the repository's web address, `https://dev.azure.com/<organisation>/<project>/_git/<repository>`). Exactly two parts. A project whose name has a space in it is not supported.
3. **The organisation's address**: `https://dev.azure.com/<organisation>`, or `https://<organisation>.visualstudio.com`, or for Azure DevOps Server its collection, such as `https://your-server/tfs/YourCollection`.

The secret itself never goes in a config file, and the Settings page asks only for the **name** of a secret.

## Config

```yaml
sourceControl:
  kind: azure-repos
  baseUrl: https://dev.azure.com/your-organisation
  tokenEnv: RANGEFINDER_AZURE_DEVOPS_TOKEN
  # apiVersion: '7.1' # an older Azure DevOps Server may need 7.0 or 6.0
  # login: Rangefinder Service # see "Who the credential writes as"
  repos:
    - your-project/claims-service
    - your-project/ios-app
```

A complete file, with Jira, is [config/example.azure-repos.yaml](../config/example.azure-repos.yaml).

| Setting                  | Meaning                                                                                                                                                                                     |
| :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `baseUrl`                | The organisation (or collection) address: `https`, no credentials, no query.                                                                                                                |
| `tokenEnv`               | The **name** of the environment variable holding the personal access token. A secret pasted here is refused. There is no user name setting: Azure DevOps wants none.                        |
| `repos`                  | The only repositories Rangefinder may look at. Any other is treated as not found and is never requested. At least one; at most 500; exactly `project/repository`; names ignore letter case. |
| `apiVersion`             | The REST API version asked for. Default `7.1`.                                                                                                                                              |
| `login`                  | The display name comments are written as. Leave it out and Azure DevOps is asked once. See below.                                                                                           |
| `maxDiffBytes`           | A larger diff is cut and marked as cut. Default 400,000.                                                                                                                                    |
| `maxFileBytes`           | A longer file is cut and marked as cut. Default 256,000.                                                                                                                                    |
| `maxChangedFiles`        | How many files of a pull request are listed. Default 1,000.                                                                                                                                 |
| `maxPullRequestsScanned` | How many of a repository's most recently updated pull requests are searched for a slice's keys. Default 300.                                                                                |
| `timeoutMs`              | How long one request may take. Default 15,000.                                                                                                                                              |

### Who the credential writes as

Rangefinder replaces only its **own** summary comment, never anyone else's, so it must know which account its comments are written as. It asks Azure DevOps (the connection data). A token is sometimes not allowed to answer that. Then the Setup check says so, and you set `login` to the display name those comments show. Until you do, reading works but leaving or replacing comments is refused.

## Choosing Azure Repos on the Settings page (several organisations on one server)

In a deployment that serves many organisations ([multi-tenancy.md](multi-tenancy.md)), a tenant's admin chooses Azure Repos under Settings, Connections, **Source control**, "Backend" (**Azure Repos**). The page asks for the organisation address, the name of the secret that holds the personal access token, and the repositories, one on each line. The address goes through the platform's deny list like every address a tenant types: a name that is not public, or that points inside a network, is refused before it is saved, and the tenant's requests to it go through the tenant's guarded `fetch`. Switching from another backend replaces the settings: nothing of the old one is carried over, the check says which of its settings are dropped (by name, never a value), and the secret it named stays in the vault until it is deleted.

## How a pull request is read

| In the port                         | In Azure Repos                                                                                         |
| :---------------------------------- | :----------------------------------------------------------------------------------------------------- |
| a pull request, by number           | a pull request, by its `pullRequestId` in the repository                                               |
| `open`, `closed`, `merged`          | `active`; `abandoned` (closed); `completed` (merged)                                                   |
| draft                               | `isDraft`                                                                                              |
| base and head branch, head commit   | `targetRefName` and `sourceRefName` (the `refs/heads/` prefix is cut); the last merge source commit    |
| the link to a pull request          | built from the configured address, never taken from the answer                                         |
| the diff                            | **computed here** (see below)                                                                          |
| changed files                       | the pull request's last iteration's changes, folders left out                                          |
| the conversation                    | comment threads with no file position, leaving out deleted and system comments                         |
| comments on lines of the diff       | comment threads with a file position, replies included                                                 |
| a review                            | one new thread on each line (Azure DevOps has no review sent as one thing)                             |
| reviewers                           | the people asked to review, then those who voted; groups are left out                                  |
| checks of a commit                  | the commit's statuses and the builds of it, by name                                                    |
| the build of the main line          | the newest builds of the branch: any failed is red, all succeeded is green, anything else is not known |
| compare two refs, the common commit | the repository's commit comparison and merge base                                                      |
| who changed a path lately           | the commits that touched the path                                                                      |
| default branch                      | `defaultBranch` of the repository                                                                      |
| a file, a directory                 | the repository's items, at a branch or a commit                                                        |

A repository and a project are sent as URL-encoded segments, and a file path as a query value, so a hostile name cannot add a segment, climb out of one or smuggle in a query. Lists are read with `$top` and `$skip`, advancing by the rows received and stopping on an empty page; every list has a page and a time cap.

### Where Azure Repos has no equivalent, and what is shown instead

Nothing is made up. Where Azure DevOps does not say, the answer says it does not know.

- **No unified diff.** Azure DevOps gives the changed files and each file's content, but no ready-made diff. Rangefinder reads the file as it was and as it is, and **computes** the diff line by line (3 lines of context, git's hunk format). Consequences: at most 100 files of a pull request are compared (the diff is then marked as cut), a file longer than `maxFileBytes` or not text is listed with no lines, and the added and removed counts are of the compared files only. A very long pair of files that would be too costly to compare is shown as wholly replaced.
- **Comment threads.** Azure DevOps comments live in threads. A first comment is known by its thread's number, a reply by `thread.comment`. A new thread is created with the status **closed**, so a "comments must be resolved" branch policy never blocks a pull request because of Rangefinder.
- **No org owners.** Who administers the organisation is on another host and another API, and is not read. The Settings page says so; the commit authors and reviewers are suggested instead.
- **Commit authors** are names only. Azure DevOps shows an email address for people; Rangefinder keeps the name only and **never the email address**.
- **A disabled repository** is shown as archived in the drift check. A repository that was renamed is found where Azure DevOps answers with its present name.
- **Reviewers who only commented are not listed.** "Reviewed" means voted.
- **The Settings page's help works for Azure Repos** (see [settings.md](settings.md)): **Suggest from Azure Repos** for the repositories and the main line, who could be an admin, and the drift check. The repositories suggested are those of the projects already named; another project is never added.
- **The review page** works for a repository: the page's address is `/reviews/<project>/<repository>/<number>`.
- **A sign-in page** answered with `203` (as Azure DevOps may give for a token it does not accept) is treated as a refused credential.

## The Setup check

`rangefinder check` (and Settings, Setup check, "Source control") names Azure Repos and its address, says which variable holds the token, asks Azure DevOps who the credential acts as, and reads each listed repository's open pull requests. It only reads. It explains, in words, a refused credential (`401`, or a sign-in page), a missing scope (`403`), a rate limit (`429`), a timeout, an address that cannot be reached, a redirect (never followed: it usually means the repository was renamed or moved), a credential that will not say who it is (set `login`), and a repository that is not found (Azure DevOps says the same for one that does not exist and one the credential cannot see).

## What is not verified

All of it was written from memory and tested against a stand-in: nothing here has been run against a real Azure DevOps. In particular these are the likeliest to differ, and the first run of `rangefinder check` and a look at a real pull request are the way to find out:

- That a personal access token as basic authentication with an empty user name is accepted, and that the header `X-TFS-FedAuthRedirect: Suppress` turns a sign-in redirect into a plain `401`.
- The `api-version` values, and that the connection data address (which uses a preview version) answers for a personal access token.
- The pull request fields (`pullRequestId`, `status`, `isDraft`, `sourceRefName`, `targetRefName`, `lastMergeSourceCommit`, `closedDate`) and the iterations and changes listing, including how a rename or a folder is shown.
- Reading a file's content at a commit, and that a file that is not text is recognised.
- That the diff computed here agrees with what git would give.
- Threads: that a comment's `parentCommentId` marks a reply, that a thread's `threadContext` carries the file and line, that status `closed` is accepted when a thread is created, and that deleted and system comments are marked as remembered.
- Statuses and builds: the builds listing's filters and results, and the commit statuses endpoint.
- Compare, merge base and commit history by path.
- The Settings page's reads: the project and repository listings (and which the credential can see), and `defaultBranch`, `isDisabled` and how a renamed repository answers.
- Paging with `$top` and `$skip`, and the page sizes.
- Whether `GET` on the connection data answers for a token with a narrow scope.
- Azure DevOps's limits and its answer to a request that is too frequent (only `Retry-After` is read).
- Azure DevOps Server, and every `apiVersion` other than 7.1.

Until one of these has been seen to work, treat the corresponding feature as unproved.
