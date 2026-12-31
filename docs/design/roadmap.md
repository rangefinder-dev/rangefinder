# Rangefinder: roadmap for the first release

Companion to [design.md](design.md).

## Amendment to the design

**Per-user sign-in is the preferred way to write back** to the tracker and source control, so approvals and reviews are made by the person's own account. It is not required for the first release, which uses a service account. The write path sits behind the ports so that per-user credentials are a later adapter and not a rewrite: every port method that writes takes the signed-in person as `actor`.

## Sequence, and where each plan stands

| #   | Plan                                    | Status                                                                                                                                                                                                                                                                                                                                                            |
| :-- | :-------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Walking skeleton**                    | Done.                                                                                                                                                                                                                                                                                                                                                             |
| 2   | **Tracker and source control adapters** | Jira and GitHub adapters built and passing the contracts. Neither has been run against the real system yet.                                                                                                                                                                                                                                                       |
| 3   | **Plan gate**                           | Context pack, plan format, plan check, recording the check on the slice, and creating tasks from the plan with the approval recorded by the plan's hash: built, from the command line and on the slice's page in the app (submit, read, approve). The model pass and a draft can also be run from the page as background jobs ([agent-jobs.md](agent-jobs.md)).   |
| 4   | **Review lens**                         | Engine ported; `rangefinder review` reads a pull request and can publish; example workflow for a team's repo. No real agent run yet.                                                                                                                                                                                                                              |
| 5   | **Slice roll-up and review screen**     | The slice page lists its pull requests across repos. The review screen shows a pull request's findings by risk and records a decision on each (must fix, comment, dismiss with a reason), kept on the pull request. The slice page says where each pull request's review stands and adds the slice up (reviewed, out of date, must fix, high findings undecided). |
| 6   | **Walk the board**                      | Summary (limits, nearly done, stuck, blocked and why, status that disagrees with merged pull requests), page, Teams card and chat webhook, command, and a built-in schedule. Three read-only views beside it: a column board, the upstream board (a row per feature) and a release view.                                                                          |
| 7   | **Identity and deployment**             | Trusted-proxy identity, fail-closed start-up checks, deployment notes, pulse survey template. Not proved against a real proxy.                                                                                                                                                                                                                                    |

After the first release: per-user sign-in, then the later modules in design section 9.

## Where the build differs from the design

- The GitHub adapter moved from plan 2 to the review work, where it was first needed.
- The model platform adapter is a generic "run this command" adapter, so no agent harness is named in the code.
- The gate log is one running note on the slice's ticket, shown on the slice's page: plans submitted and approved, reviews left and decisions on their findings. It is best effort and anyone who may edit the note can change it, so it is a record of convenience, not an audit trail. What each gate flagged is not in it, only the counts. See [gate-log.md](../gate-log.md).
- **Agent dispatch is built, narrowly.** "Hand to agent" exists for your own machine only: a git worktree of your checkout, your own agent started there (or the pack written for you to paste), and never a push, a pull request, a ticket move or a merge. See [handoff.md](../handoff.md). The first diagnosis of an incident is built with no model and asks one only on a press ([diagnosis.md](../diagnosis.md)). **Agent jobs** are built too: a run of a model or an agent started from the page, a timer or an admin, left, and collected later, cancellable, with budgets ([agent-jobs.md](agent-jobs.md)). Real agent presets remain untried.
- **Signed notes are built, as advice.** Each note Rangefinder writes can carry an HMAC signature over its ticket, its kind and its words, and the slice's page says whether it is still as written. Off by default, and it never hides or blocks a note. See [signed-notes.md](signed-notes.md).

## Decisions made while planning

- Package scope `@rangefinder-dev/*`; pnpm workspaces; strict TypeScript with project references; vitest; zod; Biome.
- Server: Hono on Node. Web: React with Vite.
- Sample data is the book's insurer example, so demos carry nothing from any real team.
- Ports are added by the plan that first needs them.
