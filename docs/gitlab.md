# Connecting GitLab

Rangefinder can read merge requests and files from the GitLab projects you list (gitlab.com or a self-managed GitLab), as an alternative to [GitHub](github.md). It reads, and where it writes it only ever leaves comments. There is no code in it that approves, merges, closes, reopens or pushes.

Merging a pull request as yourself and the review's commit status ([pr-actions.md](pr-actions.md)) are **refused, in words, for GitLab**: they work only with GitHub, and there is no per-person sign-in for GitLab to merge with. This adapter has no code that merges.

> **Not proved against a real GitLab.** Every GitLab API address and answer shape in this adapter was written from memory of GitLab's REST API (v4). It was tested only against a stand-in written by the same hand, so the two can agree with each other and both be wrong. Run `rangefinder check` against your own GitLab first ([Setup check](#the-setup-check)), and expect to find a shape that differs. See [What is not verified](#what-is-not-verified).

## What you need

1. **A token** that can read the projects. A personal access token, a project access token or a group access token all work: Rangefinder sends whichever you give it as the `PRIVATE-TOKEN` header, to the address in `baseUrl` and nowhere else.
   - Scope **`read_api`**: enough to read merge requests, files, commits, pipelines and discussions.
   - Add **`api`** only where Rangefinder is to leave comments (a summary comment, a review): GitLab has no narrower scope for writing a note. Without it every read works and a write is refused with `403`.
   - The token's role on each project must be able to read its merge requests and repository: Reporter or above.
   - A dedicated account, or a project or group access token, is best: comments are written as that account and say on whose behalf.
2. **The projects**, as `group/project` or `group/subgroup/project` (the path in the project's web address, without the host).
3. **The address of GitLab's API**, only for a self-managed GitLab: the default is `https://gitlab.com/api/v4`.

Put the token in an environment variable of your own choosing, and give its **name** in the config. The token itself never goes in a config file, and the name is all the Settings page asks for.

## Config

```yaml
sourceControl:
  kind: gitlab
  baseUrl: https://gitlab.example.com/api/v4 # left out: https://gitlab.com/api/v4
  tokenEnv: RANGEFINDER_GITLAB_TOKEN
  repos:
    - your-group/claims-service
    - your-group/mobile/ios-app
```

A complete file, with Jira, is [config/example.gitlab.yaml](../config/example.gitlab.yaml).

| Setting                  | Meaning                                                                                                                                                                                            |
| :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tokenEnv`               | The **name** of the environment variable holding the token. A token pasted here is refused.                                                                                                        |
| `repos`                  | The only projects Rangefinder may look at. Any other is treated as not found and is never requested. At least one; at most 500; names ignore letter case.                                          |
| `baseUrl`                | GitLab's API address: `https`, no credentials, no query, and ending in `/api/v4`. A self-managed GitLab may have a path of its own before that (`https://host/gitlab/api/v4`). Default gitlab.com. |
| `login`                  | The username comments are written as. Leave it out and GitLab is asked once (`GET /user`).                                                                                                         |
| `maxDiffBytes`           | A larger diff is cut and marked as cut. Default 400,000.                                                                                                                                           |
| `maxFileBytes`           | A longer file is cut and marked as cut. Default 256,000.                                                                                                                                           |
| `maxChangedFiles`        | How many files of a merge request are listed. Default 1,000.                                                                                                                                       |
| `maxPullRequestsScanned` | How many of a project's most recently updated merge requests are searched for a slice's keys. Default 300.                                                                                         |
| `timeoutMs`              | How long one request may take. Default 15,000.                                                                                                                                                     |

Unlike GitHub there is no App mode: one token is the one credential. A person's own token can be used for their own comments where the person connects it, as with GitHub.

## Choosing GitLab on the Settings page (several organisations on one server)

In a deployment that serves many organisations ([multi-tenancy.md](multi-tenancy.md)), a tenant's admin chooses GitLab under Settings, Connections, **Source control**, "Backend". The page asks for the same three things: the GitLab API address, the name of the secret that holds the token (set under Secrets first), and the projects, one on each line. The address goes through the platform's deny list like every address a tenant types: a name that is not public, or that points inside a network, is refused before it is saved, and the tenant's requests to it go through the tenant's guarded `fetch`. Switching from GitHub to GitLab replaces the settings: nothing of GitHub is carried over, the check says which of its settings are dropped (by name, never a value), and the secret GitHub named stays in the vault until it is deleted.

## How a merge request is read

Rangefinder's port speaks of pull requests. A GitLab merge request is a pull request.

| In the port                         | In GitLab                                                                                                                                     |
| :---------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------- |
| a pull request, by number           | a merge request, by its project-wide number (`iid`)                                                                                           |
| `open`, `closed`, `merged`          | `opened` (and `locked`, a merge under way), `closed`, `merged`                                                                                |
| draft                               | `draft` (or the older `work_in_progress`)                                                                                                     |
| base and head branch, head commit   | target and source branch; `sha`                                                                                                               |
| merge commit                        | `merge_commit_sha`, or `squash_commit_sha` where there is no merge commit; only for a merge request that was merged                           |
| the diff                            | put together from each file's hunks (`GET .../merge_requests/:iid/diffs`) under a `diff --git` header, as GitLab has no one diff to ask for   |
| changed files                       | the same list; added, removed and renamed from GitLab's flags, anything else is modified                                                      |
| lines added and removed             | counted from the hunks: GitLab's listing gives no counts                                                                                      |
| the conversation                    | discussion notes that are not on a line, leaving out GitLab's own system notes ("added 2 commits", "merged")                                  |
| comments on lines of the diff       | notes of a discussion that began on a line, replies included                                                                                  |
| a review                            | one discussion on each line (GitLab has no review sent as one thing); the id of the first is given as the review's                            |
| reviewers                           | those asked to review the merge request, then those who approved it                                                                           |
| checks of a commit                  | the jobs of that commit's newest pipeline, by name                                                                                            |
| the build of the main line          | the newest pipeline (for that branch) of each of the branch's newest commits: `success` is green, `failed` is red, anything else is not known |
| compare two refs, the common commit | `GET .../repository/compare` and `.../repository/merge_base`                                                                                  |
| who changed a path lately           | `GET .../repository/commits?path=`                                                                                                            |
| default branch                      | `default_branch` of the project                                                                                                               |
| a file, a directory                 | `.../repository/files/:path/raw` and `.../repository/tree`                                                                                    |

A project path is sent as one URL-encoded segment (`group%2Fsubgroup%2Fproject`), and a file path the same, so a hostile name cannot add a segment, climb out of one or smuggle in a query.

### Where GitLab has no equivalent, and what is shown instead

Nothing is made up. Where GitLab does not say, the answer says it does not know.

- **Commit authors have no account.** GitLab's commits name their author, not their username, so "who changed this lately" gives names only and no login. An author whose name ends in `_bot` or `[bot]` is left out. The reviewer page can then only show both names, since a bare name cannot be matched to an account.
- **A link is read as the text it holds.** GitLab's raw-file address does not say what kind of entry a path is, so a symbolic link in a file path is returned as the short text it contains (it is never followed). In a directory listing a link is shown as a link.
- **A file GitLab will not show a diff of** (too large, or collapsed) is listed with no hunks, so its line counts are zero, and both the changed-file list and the diff are marked as cut.
- **Reviewers who only commented are not listed.** "Reviewed" means approved, as GitLab shows approvals only. A token or plan that cannot read approvals adds nobody.
- **A merge request with no commits** has no head commit to name, so it is not found and is left out of searches.
- **Checks come from the newest pipeline of the commit.** A commit with no pipeline has no checks (an empty list); a commit that does not exist is not found. A job that failed but is allowed to fail is shown as passed. A status set from outside GitLab CI is not listed.
- **A comparison** has no total beside its commits, so the count is what GitLab listed, and it is marked as cut only where GitLab says it gave up part way.
- **The Settings page's help works for GitLab** (see [settings.md](settings.md)): **Suggest from GitLab** for the projects and the main line, who could be an admin, and the check against GitLab. Read the notes there for what each reads. Two things differ from GitHub: GitLab shows no email address for a group's owners and maintainers, so they are listed by username and name and the page says an email is not available; and a project that was renamed or moved is found only where GitLab answers with a redirect (never followed) or with another path, and GitLab says "not found" alike of a deleted project and one the token cannot see.
- **The review page and a project in a subgroup** work: the page's address is `/reviews/<project path>/<number>`, with the number last, so `/reviews/group/sub/project/42` opens that merge request. GitHub's `/reviews/owner/name/42` is the same shape and is unchanged. Each part of the path is encoded.
- **Commit authors have no account**, so wherever people are shown from commits (who to suggest as a reviewer, the commits between two releases) they are shown by name, plainly: a bracket or an "@" in a name is not read as an account, and nobody is shown as an empty name.
- **Not built:** nothing is planned. Bitbucket Cloud is in [bitbucket.md](bitbucket.md), and Azure Repos in [azure-repos.md](azure-repos.md).

## The Setup check

`rangefinder check` (and Settings, Setup check, "Source control") names GitLab and its address, says which variable holds the token, asks GitLab who the token acts as, and reads each listed project's open merge requests. It only reads. It explains, in words, a refused token (`401`), a missing scope or role (`403`), a rate limit (`429`), a timeout, an address that cannot be reached, a redirect (never followed: it usually means the project was renamed or moved), and a project that is not found (GitLab says the same for a project that does not exist and one the token cannot see).

## What is not verified

All of it was written from memory and tested against a stand-in: nothing here has been run against a real GitLab. In particular these are the likeliest to differ, and the first run of `rangefinder check` and a look at a real merge request are the way to find out:

- The `/diffs` listing of a merge request and its fields (`too_large`, `collapsed`), and that the hunks come without file headers.
- The order of a comparison's commits (the adapter sorts them oldest first by date, whichever order GitLab uses).
- That a discussion with a `position` is posted with the fields `position_type`, `base_sha`, `start_sha`, `head_sha`, `old_path`, `new_path`, `new_line` in a JSON body, and that a position GitLab cannot place is a `400`.
- The pipelines and jobs endpoints for a commit, and the statuses a job or pipeline can have.
- The Settings page's reads: `GET /groups/:id/projects` (with `include_subgroups` and `archived=false`) and `GET /users/:id/projects`, `GET /groups/:id/members` (`access_level` 40 and 50, `state`), and on `GET /projects/:id` the fields `archived` and `path_with_namespace`, and whether a renamed or moved project answers with a redirect or with its new path.
- The `x-next-page` header as the only sign of another page (a `Link` header with `rel="next"` is also taken as one).
- That the `approvals` endpoint answers as described, and what it says to a token on a plan without approvals.
- That `GET /user` answers for project and group access tokens (their user is a bot) as it does for a personal token.
- Self-managed versions older than the one these shapes were remembered from.

Until one of these has been seen to work, treat the corresponding feature as unproved.
