# Rangefinder: design

Draft 2, 22 Nov 2026. Approved with one amendment, recorded in [roadmap.md](roadmap.md). This is the design as approved; where the build has since differed, [roadmap.md](roadmap.md) says so.

Rangefinder is the working system for the delivery model in _More Waste, Less Speed_. A camera rangefinder focuses by bringing two images into alignment. Here the two images are intent (what the slice asked for) and proof (what was built and shown to work).

Lines marked **(call)** are decisions made while designing that were not individually confirmed.

---

## 1. Intent and why

Build a worked example of the book's model that can be trialled with a team and later become a product. The book is in first draft; this runs in parallel.

It is a **lens over the systems a team already has**. Tickets stay in the tracker, documents and designs in the document store, code and pull requests in source control. Those remain the source of truth and, wherever possible, the data layer. Rangefinder adds the views and the steps those systems lack.

What success looks like in a trial is mostly perception, not metrics:

- the team's rituals feel more useful and focused;
- work is broken down;
- there is less cognitive load and less switching;
- there is a feeling of progress.

## 2. Goals, non-goals, anti-goals

**Goals**

- Modular: a team can adopt one part without the rest.
- Adapters by role, so Jira, Confluence and GitHub can later be swapped for Trello, SharePoint, GitLab and so on.
- Gates and reviews that are AI-driven but show people what matters, not every line of a diff.
- Follows the book's model: feature, slice, task; people own intent and proof; whoever submits work is accountable for it.
- TypeScript throughout.
- A working app that can be deployed as a Docker container.

**Non-goals for the first release**

- The three boards as full views, reporting, the specify workspace, release evidence. Each is a later module.
- Dispatching agents from the tool. The engineer runs their own agent session. (Later built, for one person's own machine only: [handoff.md](../handoff.md).)
- A database. The app is stateless **(call)**.
- A browser extension.
- Adapters beyond one tracker, one source control host, one agent harness and one chat destination.

**Anti-goals (a failure even if it works)**

- Reviewers approve because the tool said so. The gates must make challenge easier, not replace it.
- It adds a step people resent: more statuses, more fields, more to read than the diff it replaced.
- The tool moves tickets, approves or merges on its own.
- Anything belonging to a trial team (hosts, project keys, repo names, certificates, data snapshots) ends up in the codebase.
- It becomes a framework adopted as a target.

## 3. Constraints

- Clean codebase. Ideas, rules and prompt designs are carried over from two earlier codebases; the review engine is a port of the public code-review-lens.
- The repo is private during the trial.
- A trial team's settings live in a config file outside this repo.
- Pull request content, ticket text and documents are untrusted input to any model: content fenced as data with a nonce, model output validated against a schema, read-only headless runs, markers trusted only from named authors.
- Terminology matches the book: **feature** (the family), **slice** (committed, built and proved by one team, then switched on in a release), **task** (a technical piece of a slice that can be reviewed and deployed by itself).
- Tracker mapping: **a setting, `tracker.mapping`** ([jira-mapping.md](jira-mapping.md)). The book's (`slice-epic`: a level above epic is a feature, epic is a slice, task is a task) is the default for a new setup; a config that names nothing reads as the first one built, **epic is a feature, story is a slice, sub-task is a task** (`feature-epic`), until the owner flips it.

## 4. Approaches considered

**A. Hosted service first.** One typed monorepo with a service and web UI composing the enabled modules. Joins the systems naturally, so boards and slice-level views are easy. But a trial needs a deployed service, login and store approved before the first gate shows value.

**B. No service at all.** Everything runs in the team's existing systems: checks and comments from CI, state in ticket fields and PR comments. Truest to "lens" and easiest to approve. But nothing joins across systems, so boards, reporting and a slice spread over several repos become awkward.

**C. Core and gates first, service when a module needs it. (Chosen.)** The typed core, ports and adapters of A, with the gates delivered the way B is: they run in CI and from a command line, and results are written back to the PR and the ticket. Nothing is rewritten when more is added, because rules and adapters are already shared packages.

C was chosen because a team can adopt only the gates, and it follows the book's own advice of one useful slice, proved, then expanded. A working, deployable Docker app was then added to the first release. This stays within C: the app is one more module over the same core and adapters, it holds no data of its own, and the gates still work from CI and the command line without it.

Also considered and dropped: refactoring an earlier codebase in place, and a workflow system of record that syncs out to the tracker.

## 5. What the earlier code taught us

Keep (as ideas, re-implemented):

- Tracker as system of record with a thin overlay.
- Gate rules as pure functions with no I/O, callable from anywhere.
- Evidence keyed by a hash of the acceptance text, so it is invalidated when the criteria change.
- "n/a with a reason" in place of invented numbers.
- From code-review-lens: the four human-leverage layers (intent and architecture; risk findings; contracts and flows; behavioural test matrix), the lens set, deterministic pre-scan before any model call, and findings stored as native PR comments with a machine-readable marker.
- Verified identity from a trusted proxy, fail closed, loopback-only local mode.

Change:

- Unit of work. Rangefinder treats the story as the slice and creates its tasks from the approved plan.
- No single flat core. Each concern sits behind a port.
- One review engine.
- Review at slice level, so a slice spread over backend, iOS and Android does not look partly uncovered in each.
- A plan check.

## 6. The first release

Four parts: the two gates (plan check, review lens), the walk-the-board summary, and the app that shows them.

### 6.1 Flow for one slice

```
Slice (a story: specified, examples agreed)
   |  driver gets the context pack (app or CLI)
   v
Driver's own agent session produces a PLAN
   |  driver submits the plan (app or CLI)
   v
PLAN CHECK  -> result written to the slice ticket
   |  driver challenges, then approves
   v
Tasks (sub-tasks) created in the tracker from the approved plan
   v
Agent builds; one PR per task, merged dark
   v
REVIEW LENS on each PR (CI) -> check + comments on the PR
SLICE ROLL-UP -> updated on the slice ticket
   v
Named reviewers look at the risky parts, in the app
```

### 6.2 Context pack

Assembled for the driver to give their agent: the slice's intent and acceptance examples from the tracker; the standing guidance files from each repo the slice touches; the plan format the agent must return; linked documents, read-only, if a documents adapter is configured **(call: optional)**. Ticket and document text is fenced as data.

### 6.3 The plan

A structured document the agent returns and the driver submits **(call)**: the approach in a few sentences; tasks (for each, the repo, what changes, which acceptance examples it serves, and whether it can merge dark on its own); interfaces agreed first; what it will reuse and anything new it introduces; the flag name and how the slice stays dark; open questions for the product owner.

### 6.4 Plan check

Runs deterministic rules first, then one model pass, and writes a result to the slice ticket. It answers:

1. Does every acceptance example map to at least one task, and every task to at least one example?
2. Does the plan introduce anything the slice did not ask for?
3. Does it reuse what the repo already has, or write its own?
4. Is it the simplest approach that satisfies the examples?
5. Which tasks are risky, and so who must review them?

**Review route (call, revised for the 25/26 Nov draft of Build and Verify).** Each task carries a risk tier, low, medium or high, set when the plan is made, with its reason. Low is checked by the automated review with a person sampling; medium has a person read the important information; high has a named person who knows that code, decided at approval, before the work starts. The first version had two levels worked out from what a task touches (low: the driver; high: a second reviewer by role); a plan from then is read by that rule and shown as read ([plan-check.md](../plan-check.md)).

The plan check advises and records. The driver approves, in their own name, and the approval is recorded with the plan's hash. If the plan changes after approval, the approval is void **(call)**. On approval, tasks are created in the tracker as sub-tasks of the slice.

### 6.5 Review lens

Runs in CI on each pull request. Ported from code-review-lens: a deterministic pre-scan (classify the diff into the four layers, build the behavioural test matrix, detect hollow or mock-only tests); a model review using only the lenses the diff triggers; findings ranked by risk and posted as one summary comment and inline review comments, with machine-readable markers. Reviews are posted as comments, never as approvals.

New in Rangefinder: review **against the plan** (built but not planned, planned but missing) **(call)**; **against the examples** (tests linked to examples by a tag in the test name); and a **slice roll-up** recomputed from all pull requests linked to the slice's tasks, computed on demand with nothing stored **(call)**.

### 6.6 Walk-the-board summary

A scheduled job reads the tracker and posts a short message to the team's chat. The same content is shown in the app: what has not moved in three days; what is blocked and why; which columns are at or over their limit; tickets whose status disagrees with their evidence (merged and still "in build"). It points things out. It never moves a ticket.

### 6.7 What the trial records

- A plain log, per slice, of what each gate flagged and what people did about it. Kept as text on the ticket. These are stories for the retrospective, not charts.
- A short before-and-after pulse survey with the team on focus, switching and whether rituals produce decisions. Run by a person; Rangefinder supplies only the question set **(call)**.

### 6.8 The app

One Docker image containing a small server and a web UI. It is a view and a place to act; it holds no data of its own.

Screens **(call)**:

1. **Slices.** The team's slices in flight, each showing where it is in the flow and what it is waiting for.
2. **Slice.** Intent and examples; the plan and its check side by side; approve or send back; the roll-up across all its pull requests; the gate log.
3. **Review.** The four-layer workbench for one pull request. Block, comment or dismiss each finding with a note, then publish as one review. No "approve all".
4. **Walk the board.** The summary from 6.6, read from the right-hand column leftwards.

Behaviour:

- **Stateless (call).** Everything is read through the adapters. Restarting or replacing the container loses nothing.
- **Identity (call).** A verified token from a trusted identity proxy in front of the container, failing closed; and a loopback-only local mode for one person. No sign-in flow of Rangefinder's own.
- **Writing back (call).** Through a service account, with every write naming the person who acted. Markers are trusted only from that account.
- **Configuration** by environment variables and a mounted config file. Secrets never in the image.
- The same image runs the scheduled summary and the command line, so there is one thing to deploy.
- A `docker compose` file runs it locally against sample data.

## 7. Where things live

| Thing                                                      | Home                                                          |
| :--------------------------------------------------------- | :------------------------------------------------------------ |
| Feature                                                    | Tracker (epic)                                                |
| Slice intent, examples, status                             | Tracker (story)                                               |
| Plan, plan check result, approval, slice roll-up, gate log | Tracker: comments on the story, each with a marker **(call)** |
| Tasks, their risk and review route                         | Tracker (sub-tasks, labels) **(call)**                        |
| Review findings                                            | Source control (summary comment, inline comments)             |
| Standing guidance                                          | Files in each repo, under `.rangefinder/` **(call)**          |
| Team and system settings                                   | A config file outside the Rangefinder repo                    |
| Rangefinder's own state                                    | None                                                          |

## 8. Architecture

A pnpm monorepo, strict TypeScript, the latest Node release line, vitest, zod for every schema that crosses a boundary. The layout and rules as built are in [../architecture.md](../architecture.md).

## 9. Later modules (outline only)

1. **Board lens.** The upstream, team and release boards as full views; limits; routing; hygiene.
2. **Slice and specify.** Gathers context from documents, designs and meeting notes; drafts examples; records the three-perspectives session and its decisions.
3. **Agent dispatch.** "Hand to agent" from the slice, as a second AgentRuntime adapter.
4. **Proof and release.** Evidence from CI keyed to examples, the flag ladder, the release decision and its generated evidence pack.
5. **Reporting.** Flow measures including the DORA measures, and the five-part upward report.
