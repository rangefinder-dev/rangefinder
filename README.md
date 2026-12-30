# Rangefinder

Rangefinder is a lens over the systems a delivery team already has. Tickets stay in the tracker, documents in the document store, code and pull requests in source control; Rangefinder adds the views and the gates those systems lack. It is the working system for the delivery model in _More Waste, Less Speed_.

A camera rangefinder focuses by bringing two images into alignment. Here the two images are **intent** (what a slice asked for) and **proof** (what was built and shown to work).

## Vocabulary

| Term        | Meaning                                                    | In Jira, by default |
| :---------- | :--------------------------------------------------------- | :------------------ |
| **Feature** | Something a user can do, as named on the roadmap           | Epic                |
| **Slice**   | One version of a feature that could be released on its own | Story               |
| **Task**    | A technical piece of a slice; the unit of deployment       | Sub-task            |

## What it does today

- **Slices:** a team's slices in flight from the tracker, each with its examples, tasks and the pull requests that mention it across repos.
- **Walk the board:** what is at a limit, what is nearly done and what has not moved, in the app and as a morning chat message.
- **Roadmap:** the same ordered list redrawn for people who do not read boards: now, next and later, with a forecast range and no single dates ([docs/roadmap.md](docs/roadmap.md)).
- **Reporting:** flow measures and a five-part report, read-only and never per person, in the team's own words and with "n/a" wherever something was not read. For the meetings: a fortnight view for the retrospective and demonstration (what was proved, the longest from planning to proved with the days in each stage, where work waited, what came back, and a button that adds a line to the report's decisions needed), the slices a team passed over to claim one ranked below, a six-week checkpoint beside the six weeks before (`rangefinder report --since DAY --checkpoint`), a forecast that says whose rate it rests on and when the sample is small, and `reporting.historyFrom` to start the history on the day a team changed. See [docs/reporting.md](docs/reporting.md).
- **Many organisations, one deployment (multi-tenant mode):** a platform config file (`rangefinder serve --platform`) serves each organisation ("tenant") its own app by host name, with its own config, store, sign-in, schedule and limits, and a platform admin page on its own host to add, change, suspend and delete tenants. Each tenant's work stays in its own Jira, GitHub and Confluence, and the platform holds no tenant's work. Single-config serving is unchanged. Checked against fakes only, not a live multi-host deployment. See [docs/multi-tenancy.md](docs/multi-tenancy.md) and [docs/operations-multi-tenant.md](docs/operations-multi-tenant.md).
- **Specify:** a slice's specification kept on its ticket (examples, out of scope, open questions, a decision log, three-perspectives sessions), eight ready conditions each answered with a reason, a why on any line, and offers a model gathers from sources you give it, which a person accepts one at a time. Off unless switched on.
- **Shape:** what is kept of a slice's shaping, on its ticket: a link to its design and one to its solution design, the designer and the technical lead by name, and on the feature its journey and decision records. Links are shown, never fetched. A team that has more than two slices shaped and not started is pointed out, and spikes and enabling work are shown on the boards as what they are ([docs/shape.md](docs/shape.md)). Part of Specify.
- **Slicing:** what is kept of slicing and funding, on the tickets: a slice's card (its tier and why, a needed-by point, its size, what was deferred), a rough count of slices and a fund note on the feature. The roadmap shows needed-by points and says where each slice stands against its forecast (late, at risk, past, or not to be compared), and a team's roadmap sizes a roughly sliced feature in weeks as a range from that team's own rate. A slice named by number is counted (the book names a slice for what the user can do), a team with more than two slices in build is pointed out, and two gates into In build (`two-active-slices`, `too-big`) ask for a comment and never prevent. A model can offer candidate slices, a one-page summary of a request and its overlap with what exists, as text to copy ([docs/slicing.md](docs/slicing.md)).
- **Plan check:** a context pack for your agent, checked before it is sent (clear, can act, true, lean, should have this), a check of the plan that comes back against the slice's examples, and a fresh second opinion on the plan from a model given only the plan and the standing guidance.
- **Review:** a pull request read for what matters, printed or left on the pull request as comments. The checker is not the builder: it starts fresh, takes what the author says as claims to test, and is asked to prove the work wrong. What it does:
  - by rule: contracts touched, removed guards, hollow tests, example coverage, tests changed to make the build pass (shown first), acceptance tests the builder changed, rules switched off, and a change that edits its own rules; above the findings, a panel of merge conditions that reports and never blocks; one named reviewer for a task, with a reason, and a second at high risk; a different model for the second check at the highest tier, with a person reviewing in any case;
  - from a model: ranked findings, each tested by a second, separate pass that tries to disprove it before a person sees it. What is disproved is listed apart with the reason, never silently dropped;
  - only what the change introduced is raised, judged by the rules as they stood before it; what was already there is listed apart and not counted;
  - the change is held against the slice's specification, what it says is out of scope included.
- **Proof:** evidence keyed to examples, and the tester's two questions (are the tests part of the automated build, is anything left to test by hand), answered by a person and shown beside the slice on a release's page.
- **Learn:** released is not done. Before a slice is switched on, what we expect to see and the day we will look, kept on its ticket; on that day, a decision to continue, change or stop, by a named person, never edited. On for users without an expectation, and Closed without a decision, each ask for a comment and never prevent. What is released and not yet decided is counted per team on the Upstream board, in the walk and in the report; what is due is listed, with the review dates as a calendar file; and once the decision is made the page prompts for the flag-removal task ([docs/learn.md](docs/learn.md)). Part of proof and release.

- **Operate:** a slice is not finished when it is released. Health signals on the specification say what healthy looks like and where to look; a release's page says which slices have them, and a gate asks for a comment (and never prevents) when a slice is released without. "What changed recently" lists merges to the main line, releases, flag steps and moves to Released for the last day, three days or week, with no people on it, and says what it cannot see. An incident has a page that says what it left behind (a test, an alert, a changed instruction, a toil item, a slice, or "nothing, because ..."), kept as a note on its own ticket; closing one with nothing recorded asks for a comment and never prevents, and the walk lists those closed lately with nothing recorded. The Toil tab counts how often each toil item happened in the last 30 and 90 days, from "happened again" recorded on its ticket, and the report gains toil occurrences per week. Rangefinder reads no logs, measures or alerts ([docs/operate.md](docs/operate.md)). An incident, or a red main-line build, has a **first diagnosis**: what changed just before, when it started, the errors someone pasted and what is linked, shown with no model; a model is asked only on its own button and its hypotheses are shown apart as advice ([docs/diagnosis.md](docs/diagnosis.md)).
- **Hand to agent**, on your own machine only: a slice, or a task of an approved plan, is handed to your own agent in a git worktree of your checkout on a branch of its own, or the pack is written for you to paste. It never pushes, opens a pull request, moves a ticket or merges ([docs/handoff.md](docs/handoff.md)). Optionally the same pack goes to cloud-agents, which runs it, pushes the branch and opens a draft pull request; the run's proof is shown as "captured by the runner" and counts for nothing in the ready conditions.

- **The Upstream board, as the book draws it:** Discovery (Proposed, Selected, Sliced, Committed) and Delivery (Claimed, Deployed, Released, Closed, a row for each team). A request or a feature is a dashed card in Proposed and Selected only; once a feature is sliced its card is gone and each slice has a solid card in Sliced, naming its feature. Committed is one numbered list in rank order. Two controls are said in words (one or two features in Selected; one in and one out on Committed through a gate that asks for a comment); limits on Claimed live on the team boards. The roadmap's bands follow it: Now is claimed or deployed and waiting to be switched on, Next is committed, Later is sliced slices and selected or proposed features, with no dates ([docs/board.md](docs/board.md), [docs/roadmap.md](docs/roadmap.md)).
- **Boards for the meetings that use them:** the Team board's top row shows the open production incidents and whether the main line's build is green, red (since when, and what was merged while red) or not known; the Release board has an "Open release defects" column and its four rows (deployed; proved; released, on for some; released, on for everyone), and a release's page points out open defects raised against it; a read-only replenishment view puts Committed in rank order beside the team's free slice slots; and a slice claimed or moved into In build is asked one question, "Can this get from planning to proved in a week or two?", with no number recorded; a person can claim a Committed slice for their team from the Team board, with their own Jira connection ([docs/board.md](docs/board.md), [docs/moves.md](docs/moves.md)).

- **Smaller things from the book, all advice:** an optional "Can a flag or the next slice undo this?" on a decision; accessibility examples offered for a slice with a design; how long each open question has waited; authority at commitment kept as a note of its own and shown on the slice card; improvement work (`tracker.workKinds.improvement`) pointed out when it has waited near the top of Committed past an agreed number of weeks; "Symptoms seen in your data" on the walk and in `rangefinder check --symptoms`; and an Adoption section in `rangefinder check`. Each is off or silent until its setting is given, and none gates anything ([docs/specify.md](docs/specify.md), [docs/board.md](docs/board.md), [docs/guide.md](docs/guide.md)).
- **Systems you do not control:** an environment map in the config file (which environment talks to a stand-in for another team's system and which to the real one, how each marks its test data, who owns the slot), shown read-only and by `rangefinder check`. Every piece of evidence then says stand-in or real, an example proved only against a stand-in is pointed out, and the context pack carries each environment's data identifier. Keeping a stand-in honest is the team's own scheduled job ([docs/systems.md](docs/systems.md)).
- **Documentation:** generated documents (the release documents, the report, the roadmap copy) say when they were drawn and what from. Documents kept elsewhere are never read: a person records when a linked design, solution design, journey or decision record was last checked against the code, and Walk the board lists links never checked or not checked lately. A decision record keeps its date and its decision in one line. Where the app has the step and calls no model for it, a page offers a prompt to copy into your own agent ([docs/documentation.md](docs/documentation.md)).
- **Deployment and release are two things:** a deployment is a fix version, a release is an issue of its own that holds slices behind one release flag, with the needed-by date, the decision, the documents and the flag removal task on it; `/deployment` is the board of one deployment, and `release.deploymentMeaning: release` keeps the earlier reading ([docs/release.md](docs/release.md)).
- **Flags:** a slice's flag has one name, from the approved plan or recorded by a person, shown wherever the flag is; and when the flag is recorded on for everyone the move to Released is offered, never made ([docs/release.md](docs/release.md)).

It points things out; people decide. It never approves a pull request, never merges or moves a ticket by itself, and its gates comment and never prevent. Where an admin allows it, a signed-in person can move their own work from the boards, as themselves, with their own Jira account ([docs/moves.md](docs/moves.md)), and merge a pull request from its review page, as themselves, with their own GitHub account ([docs/pr-actions.md](docs/pr-actions.md)). One opt-in exception is off by default: the review's result can be left as a commit status that a team may choose to require in its own branch protection (same page).

**Start with [the guide](docs/guide.md), or [getting started](docs/getting-started.md) to deploy.** Then: [setting up with the Settings page](docs/setup-walkthrough.md), [configuration](docs/configuration.md), [settings, admins and the vault](docs/settings.md), [Jira](docs/jira.md), [Jira Server or Data Center](docs/jira-server.md), [Azure Boards](docs/azure-boards.md), [preparing a Jira project, and using Rangefinder on itself](docs/jira-bootstrap.md), [GitHub](docs/github.md), [GitLab](docs/gitlab.md), [Bitbucket](docs/bitbucket.md), [Azure Repos](docs/azure-repos.md), [deployments](docs/deployments.md), [LaunchDarkly](docs/launchdarkly.md), [walk the board](docs/board.md), [the roadmap](docs/roadmap.md), [reporting](docs/reporting.md), [audit](docs/audit.md), [Microsoft Teams](docs/teams.md), [specify](docs/specify.md), [shape](docs/shape.md), [slicing](docs/slicing.md), [proof and release](docs/release.md), [learn](docs/learn.md), [operate](docs/operate.md), [first diagnosis](docs/diagnosis.md), [hand to agent](docs/handoff.md), [systems you do not control](docs/systems.md), [documentation](docs/documentation.md), [plan check](docs/plan-check.md), [review](docs/review.md), [agents and model APIs](docs/agents.md), [deploying](docs/deploy.md), [sign-in](docs/sign-in.md), [serving several organisations](docs/multi-tenancy.md), [roles](docs/roles.md), [how the code is laid out](docs/architecture.md), [design and roadmap](docs/design/).

**Status:** early. Not yet proved: the Jira, GitHub, Confluence, chat and identity-proxy adapters are tested against stand-ins and have not been run against the real systems, and no real agent has been run. Each guide says what to expect on first contact.

## See it

```bash
docker compose up --build
# open http://127.0.0.1:4400
```

## Develop

Needs Node 26 and pnpm 10.

```bash
pnpm install
pnpm test          # all packages
pnpm lint
pnpm build
node packages/cli/dist/bin.js slices
RANGEFINDER_CONFIG=config/demo.yaml RANGEFINDER_STATIC_DIR=packages/web/dist node packages/cli/dist/bin.js serve
scripts/smoke.sh http://127.0.0.1:4400
```

For web development with hot reload, run `serve` as above and, in another terminal, `pnpm --filter @rangefinder-dev/web dev`.

## Layout

Ports and adapters: `core` (the model and pure rules), `ports` (interfaces), modules (`plan`, `review`, `board-summary`, `release`, `reporting`), adapters (`adapter-*`), and `compose`, the one place that knows which adapters are in use. `server`, `cli` and `web` sit on top. See [docs/architecture.md](docs/architecture.md), including how to add an adapter for another system.

## Configuration

A YAML or JSON file, named by `--config` or `RANGEFINDER_CONFIG`. See [docs/configuration.md](docs/configuration.md) and `config/demo.yaml`. Unknown settings are rejected, and start-up fails with the name of any setting that is wrong. Client settings live outside this repository.

## Licence and contributing

MIT: see [LICENSE](LICENSE). Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). To report a vulnerability, see [SECURITY.md](SECURITY.md).
