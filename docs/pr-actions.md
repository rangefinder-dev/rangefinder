# Merging as yourself, and the review's commit status

Two things Rangefinder can do to a pull request, both **off until an admin turns them on**, both with GitHub only. Everything else about pull requests is unchanged: the review leaves comments, nothing approves a pull request, and nothing merges one by itself.

| What                                                      | Setting                 | Who does it                                                                               | Off means                            |
| :-------------------------------------------------------- | :---------------------- | :---------------------------------------------------------------------------------------- | :----------------------------------- |
| [Merge a pull request](#merge-a-pull-request-as-yourself) | `prActions.merges`      | A signed-in person, once, with their own GitHub account                                   | No Merge control and no route; a 404 |
| [A commit status on the head](#the-reviews-commit-status) | `prActions.statusCheck` | Rangefinder, when a person runs or decides a review, with the deployment's own credential | No status is ever left               |

Both are tier 2 settings ([settings.md](settings.md)): the config file gives the default (off), an admin may change them on the Settings page, and removing the stored value returns to the file's. There is **no setting that approves a pull request**, none that merges without a person asking, and none that makes Rangefinder require anything.

> **The API shapes here are from memory of GitHub's REST API and have not been tried against a real GitHub.** Every test uses a stand-in that was written from the same memory, so it can only show that the code does what the stand-in says. Try both on a repository you can afford to be wrong about before relying on them.

## Merge a pull request, as yourself

Built exactly like a ticket move ([moves.md](moves.md)):

1. **Off by default**, behind `prActions.merges`. Off, the review page shows nothing about merging, `/api/pr-merge/...` answers 404, and nothing else changes.
2. **A signed-in person clicks once.** The Merge control is on the review page of a pull request, shown only where merging is on **and** the person has connected their own GitHub account on the Connections page ([github.md](github.md#letting-people-connect-their-own-github-account)). Without that, the page shows nothing.
3. **A confirmation shows what will merge**: the pull request, the branch it goes into, how the merge is made, the head commit, how the checks on that commit stand, and what the review's gates say (the five merge conditions, the review's findings and decisions). The gate lines are advice and do not stop a merge.
4. **It is done with that person's own credential**: their own GitHub sign-in, the one the Connections page keeps (sealed in the store, renewed by Rangefinder). The deployment's token or app is never used to merge, and there is no fallback: a person who has not connected, or whose sign-in has ended, is refused. Nothing in a request can name another person or a token.
5. **It is recorded.** A line goes in the gate log of the slice the review is tied to (who, the pull request, the branch, the commit, the method). A pull request tied to no slice has nowhere to keep that line, and the page says so; GitHub's own history still shows who merged it. The setting's change is recorded with the other settings' history.
6. **Never by anything else.** No schedule, model, agent or rule calls a merge. A test reads the source and fails if any file but the server's `pr-actions.ts` (and the adapter and the port that name it) mentions the merge call, and if anything but the routes uses that module.
7. **Refused in fixed words**, never in GitHub's, when the person's token lacks rights or the host says no. Nothing is repeated that GitHub sent.

### What is never done

- **No approval.** There is no way to approve a pull request or request changes in Rangefinder, in the port, the adapter or the page. A test reads every source file for it.
- **No bypass of branch protection.** Before it asks GitHub to merge, Rangefinder reads the pull request's own `mergeable_state`. Only `clean`, `has_hooks` and `unstable` (a check that GitHub does not require has failed) go ahead; `blocked`, `behind`, `dirty`, `draft` and `unknown` are refused here, in words, and GitHub is not asked. This matters because an administrator's token can sometimes merge past a rule through the API: that is not used. There is no force option and no "merge anyway".
- **Only the head that was confirmed.** The head commit shown is sent with the request (GitHub's `sha`), so a push since then is refused, and nothing is merged.
- **One at a time.** A second request for the same pull request while one is running is refused. One person may ask about twelve times a minute.
- **Only a pull request on a listed repository**, as the review itself.

### How it is made

`prActions.mergeMethod` is **in the config file only** (`merge`, `squash` or `rebase`; `merge` by default), because the host's own repository settings allow only some of them and the person confirming should not choose one the repository refuses. It is not a Settings page setting.

```yaml
prActions:
  merges: true # off by default; tier 2: an admin may change it on the Settings page
  statusCheck: false # off by default; tier 2
  mergeMethod: squash # file only
```

### The refusals

| The person sees                                                                                                                              | When                                                                          |
| :------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------- |
| Merging from here is not switched on.                                                                                                        | `prActions.merges` is off (404)                                               |
| Merging from here works only with GitHub. Merge it on the code host.                                                                         | The source control is GitLab, Bitbucket Cloud, Azure Repos or the sample data |
| Connect your own GitHub account on the Connections page first. Nothing was merged.                                                           | The person has not connected                                                  |
| Your GitHub sign-in has ended. Connect again on the Connections page. Nothing was posted.                                                    | Their sign-in lapsed                                                          |
| This pull request is not open. / is a draft.                                                                                                 | Closed, merged or a draft                                                     |
| The pull request changed after you looked at it. Look at it again and confirm again. Nothing was merged.                                     | A push since the confirmation                                                 |
| GitHub says your account may not merge this pull request. Nothing was merged.                                                                | The token lacks rights (401, 403 or 404 on the merge)                         |
| GitHub says this pull request cannot be merged yet (a required check or review, or a conflict). Nothing was merged, and no rule was skipped. | `mergeable_state` blocked, behind or dirty, or GitHub answers 405             |
| GitHub has not yet worked out whether this can be merged. Try again in a moment. Nothing was merged.                                         | `mergeable_state` unknown (GitHub computes it lazily)                         |
| GitHub refused the merge. Nothing was merged.                                                                                                | Any other refusal, such as a merge method the repository does not allow (422) |
| GitHub could not be reached. Nothing was merged.                                                                                             | An outage                                                                     |

### Other code hosts

**Refused, in words, for GitLab, Bitbucket Cloud and Azure Repos**, as moves are refused for Jira Server. The shared port has a `mergePullRequest` method, but only the GitHub adapter implements it, and there is no per-person sign-in for the other hosts: each person's own credential is a GitHub App user sign-in. The settings page says "Rangefinder can do this only on GitHub" and cannot switch it on. Those adapters still have no code that merges. Adding one needs a per-person connection for that host first.

## The review's commit status

**This changes an earlier decision.** Until this setting, the rule was that gates and the review only comment and never prevent anything ([moves.md](moves.md), "Gates"). The owner has now allowed one opt-in exception, and only this one:

- **Off by default.** With `prActions.statusCheck` off, nothing is written to a commit, as before.
- **When on**, after a person runs a review on a pull request, or decides on one of its findings, the review's result is left on the pull request's head commit as a GitHub **commit status** (not a check run), under the context `rangefinder/review`: `success` ("Rangefinder review: nothing left to settle.") or `failure` ("Rangefinder review: findings to settle (high risk, or marked must fix)."). It is **failure** while a high-risk finding has no decision, or any finding is marked must fix; deciding the findings turns it to success.
- **Rangefinder never requires it, and never blocks anything with it.** It only publishes the mark. A team **may** choose to make `rangefinder/review` a required status check in its own branch protection; only then does a failure stop a merge, and that is the team's rule, kept at GitHub, not Rangefinder's. **It never auto-blocks anything else.** Rangefinder's own Merge button does not look at it either (it goes by GitHub's `mergeable_state`, which is where a required status counts).
- **Written with the existing service credential only.** The status is left with the deployment's own token or app (never a person's), and only if that credential can write commit statuses: a fine-grained token or a GitHub App needs the **Commit statuses: Read and write** permission. Nothing else is asked of it. If that permission is not there, or GitHub refuses, the review stands and the page says "The review result could not be left as a commit status." A source control that cannot (every host but GitHub) says it was not left.
- **Only the latest commit.** A status is on one commit. A push makes a new head with no status until the review is run again; a team that requires the context will see it as "expected" until then. A review of an earlier commit is not left as the result of this one.
- **Turning it off removes the effect** from then on: no new status is left. Statuses already on commits stay where they are (GitHub keeps them), and a team that still requires `rangefinder/review` would then find new commits waiting for a status that never comes. **Take the context out of branch protection first, then turn the setting off.**

The status words are fixed in the code and never carry a finding's text, a model's words or a name.

## Where it is in the code

| What                                                 | Where                                                                                           |
| :--------------------------------------------------- | :---------------------------------------------------------------------------------------------- |
| The port's `mergePullRequest`, `publishCommitStatus` | `packages/ports/src/source-control.ts`                                                          |
| The GitHub adapter                                   | `packages/adapter-github/src/github-source-control.ts`; stand-in: `test-support/fake-github.ts` |
| The one caller of the merge                          | `packages/server/src/pr-actions.ts` (routes in `app.ts`: `GET` and `POST /api/pr-merge/...`)    |
| The status                                           | `packages/server/src/review-status.ts`, called from `reviews.ts` after a run and a decision     |
| The control                                          | `packages/web/src/MergeControl.tsx`, on the review page                                         |
| The tests                                            | `pr-actions.test.ts` in the server and the GitHub adapter, `MergeControl.test.tsx`              |

See [github.md](github.md), [review.md](review.md), [moves.md](moves.md) and [security-adapters.md](security-adapters.md).
