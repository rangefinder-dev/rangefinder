# Configuration

One file, named by `--config` or the `RANGEFINDER_CONFIG` environment variable. It is YAML (`.yaml` or `.yml`), which allows comments, or JSON (`.json`); the extension decides. It lives outside this repository, with your other settings.

Four rules hold everywhere:

- **Unknown settings are refused.** A typo never becomes a silent default. Start-up fails and names the setting.
- **Secrets never go in the file.** Where a secret is needed, the file gives the **name** of an environment variable that holds it. A value that does not look like a variable name is refused without being echoed, so a secret pasted in by mistake is not printed.
- **The file is the guard.** A few settings can also be changed while Rangefinder runs, by admins, from its Settings page ([settings.md](settings.md)); the file still gives their defaults. Everything that decides who people are, what Rangefinder connects to or whether it may write can only be set here.
- **Nothing is guessed.** A tracker status with no mapping is hidden and reported, not put in a likely stage.

Examples: `config/demo.yaml` (sample data), `config/example.jira.yaml`, `config/example.plan-check.yaml`, `config/example.plan-draft.yaml` (drafting a plan on your own machine), `config/example.server-draft.yaml` (drafting a plan on a shared server), `config/demo.specify.yaml` (sample data with the Specify module on) `config/example.specify.yaml` (Specify on a shared server, with Confluence) `config/demo.reporting.yaml` (sample data with flow measures and the report on) `config/demo.gates.yaml` (sample data with moves and Specify on, a column at its limit and a slice that is not ready, to try the gates) and `config/demo.operate.yaml` (sample data with Operate, Specify and proof and release on).

The sample data (`tracker.kind: memory`) is dated from the moment Rangefinder starts: each sample slice was last updated as long before then as it was written to be. So the demo shows the same stale slices, and one released slice and one closed slice inside the default `board.releasedWithinDays` and one released slice outside it, whatever the real date is. Left running for days, it ages like any tracker nobody touches; start it again for the sample as written. The sample pull requests keep the dates they were written with.

## Top level

| Setting            | Required | Meaning                                                                                                                                                                                                            |
| :----------------- | :------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `server`           | no       | `host` (default `127.0.0.1`), `port` (default `4400`) and `publicUrl`: the https address people reach it at, used only for links in messages it posts.                                                             |
| `modules`          | yes      | `plan`, `review`, `boardSummary`: each `true` or `false`; and `release`, `specify`, `reporting`, `operate` and `roadmap`, which may be left out. See below.                                                        |
| `tracker`          | yes      | Where features, slices and tasks live.                                                                                                                                                                             |
| `identity`         | yes      | How people are signed in.                                                                                                                                                                                          |
| `defaultTeam`      | no       | The team shown until a person chooses another. Leave out, or `null`, for every team. See below.                                                                                                                    |
| `sourceControl`    | no       | Where code and pull requests live. Default: none.                                                                                                                                                                  |
| `agent`            | no       | What answers the model part of the checks: a harness run as a command, or a model API. See [agents.md](agents.md). Default: none, so rules only.                                                                   |
| `plan`             | no       | `draft`: where repos are checked out on this machine, so a plan can be drafted from a slice's page. See below. Default: off.                                                                                       |
| `board`            | no       | Limits, the stuck threshold, and how long released work is listed.                                                                                                                                                 |
| `audit`            | no       | When `rangefinder audit` points a ticket out. See below.                                                                                                                                                           |
| `schedule`         | no       | What the server does on its own at set times. Default: nothing.                                                                                                                                                    |
| `notifier`         | no       | Where the morning summary is posted. Default: none.                                                                                                                                                                |
| `email`            | no       | Email for the product's own system messages (Resend; [email.md](email.md)). Default: none. On a shared server a tenant may not set it: the platform has `platform.email`.                                          |
| `telemetry`        | no       | Send Rangefinder's own metrics, traces and logs to an OpenTelemetry collector ([telemetry.md](telemetry.md)). Default: off. On a shared server a tenant may not set it: the platform file has its own `telemetry`. |
| `demo`             | no       | Sample-data mode. Refused with a real tracker. Never set it for real use.                                                                                                                                          |
| `admins`           | no       | Who may change settings and secrets from the app, by email address. Default: nobody. See below.                                                                                                                    |
| `store`            | no       | Where what is changed from the app is kept: `path` and `keyEnv`. Default: no store, and nothing can be changed from the app. See below.                                                                            |
| `diagnostics`      | no       | `retentionDays`: how long the diagnostics download keeps the last errors of each backend (with a `store`). Default 14. See below.                                                                                  |
| `release`          | no       | Proof and release: the flag level, the environments, the dark label and the release owners. Only read with `modules.release` on. See below.                                                                        |
| `reporting`        | no       | Flow measures and the report: how many weeks of history are read. Only read with `modules.reporting` on. See below.                                                                                                |
| `review`           | no       | The review's second check of each finding: on or off, and how many findings it checks. See below.                                                                                                                  |
| `systems`          | no       | Systems you do not control: `environmentMap`, the team's environment map. Only in the file, shown read-only. See below and [systems.md](systems.md).                                                               |
| `documents`        | no       | Where pages may be read from by link, for the Specify module: a Confluence site and the spaces allowed. Default: none, and no link is read. See below.                                                             |
| `specify`          | no       | The Specify module's daily limits on gathering from sources. See below.                                                                                                                                            |
| `handoff`          | no       | Hand to agent, on your own machine, and (`handoff.cloud`) to cloud-agents, with spaces. Both off by default. See below and [handoff.md](handoff.md).                                                               |
| `agentJobs`        | no       | Runs of a model or an agent started from a page, left and collected later: limits, retention, pause. Defaults apply. See below.                                                                                    |
| `prActions`        | no       | Merging a pull request as the signed-in person, and the review's optional commit status. GitHub only, both off by default. See below and [pr-actions.md](pr-actions.md).                                           |
| `observability`    | no       | Where alerts and measures are read from (Prometheus, Grafana), read-only. Default: none. See below and [observability.md](observability.md).                                                                       |
| `flagService`      | no       | Where flags are read from beside the record (LaunchDarkly), read-only. Default: none. See below and [launchdarkly.md](launchdarkly.md).                                                                            |
| `deployments`      | no       | Where deployments are read from (GitHub, GitLab), read-only. Default: none. See the `sourceControl` section and [deployments.md](deployments.md).                                                                  |
| `api`              | no       | Access tokens and the read API: `tokens` (off by default), the longest expiry, the default rate, how many tokens may be active, and proxy hops. See below and [api.md](api.md).                                    |
| `scim`             | no       | SCIM provisioning from an identity provider: `enabled` (off by default), the most active people and the groups that give a role. See below and [scim.md](scim.md).                                                 |
| `auditLog`         | no       | How long the audit log is kept and where it is sent on to. Both are tier 2 settings. See below and [audit-log.md](audit-log.md).                                                                                   |
| `operate`          | no       | The "What changed" tab. See below and [operate.md](operate.md).                                                                                                                                                    |
| `onboarding`       | no       | `dismissed`: whether the first-run checklist has been put away. See below.                                                                                                                                         |
| `members`, `roles` | no       | Who may sign in to a tenant made by sign-up ([multi-tenancy.md](multi-tenancy.md)), and who holds which role ([roles.md](roles.md)).                                                                               |

## `modules`

| Module         | What it switches                                                                                                                                                                                                                                                                                                   |
| :------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `boardSummary` | The Walk the board page and `/api/board`.                                                                                                                                                                                                                                                                          |
| `plan`         | The plan on a slice's page and `/api/slices/:key/plan`. The `context` and `plan` commands work regardless.                                                                                                                                                                                                         |
| `review`       | The review screen in the web app and `/api/reviews`. Needs `sourceControl`. The `review` command works regardless.                                                                                                                                                                                                 |
| `release`      | Proof and release ([release.md](release.md)): the Proof section on a slice, a page for each release, and the `evidence` and `release` commands. Optional: left out, it is off.                                                                                                                                     |
| `specify`      | The Specification section on a slice's page and `/api/slices/:key/specify`; and, with it on, a slice is read with the examples of its specification where it has one. May be left out, which is off. The `specify` commands work regardless. See [specify.md](specify.md).                                         |
| `reporting`    | The Reporting tab, `/api/reporting/...` and the `report` and `flow` commands: flow measures and the five-part report. May be left out, which is off, and nothing of it is then there. See [reporting.md](reporting.md).                                                                                            |
| `operate`      | The "What changed" tab, `/changes` and `/api/changes`: what changed recently, from the tracker and source control. May be left out, which is off, and nothing of it is then there. See [operate.md](operate.md).                                                                                                   |
| `roadmap`      | The Roadmap tab, `/api/roadmap`, `/api/roadmap.md` and the `roadmap` command: the ordered list in three bands, for people who do not read boards. Left out, it is on exactly when `boardSummary` is; set it to `false` to switch it off, or to `true` to have it without the boards. See [roadmap.md](roadmap.md). |

## `tracker`

- `{ "kind": "none" }`: no tracker. For a team using only the review: every list of slices is empty, nothing can be written, and `defaultTeam` must be left out.
- `{ "kind": "memory" }`: the sample data.
- `{ "kind": "jira", ... }`: a Jira Cloud project. Every setting is in [jira.md](jira.md).
- Where Jira's issue types lie: `tracker.mapping` is `slice-epic` (the book's: Initiative, Epic, Task) or `feature-epic` (Epic, Story, Sub-task; what a config that says nothing reads as) or `feature-link` (Epic, Story, Task, the task tied to its slice by an issue link named by `tracker.taskLink`, default "Relates"), with `tracker.issueTypes` to name them. Tier 1. See [jira-setup.md](jira-setup.md).
- `{ "kind": "jira-server", ... }`: a Jira Server or Data Center project, by personal access token: `baseUrl` (with its context path if it has one), `projectKey`, `tokenEnv`, `statusMap` (Jira status to stage; Jira's own statuses when left out), `issueTypes`, `epicLinkField`, `owningTeamField`, `rankField`, `blocksLinkType`, `repoLabelPrefix`, `writes.enabled`, `noteSigning`. Moves and authoring are Jira Cloud only. See [jira-server.md](jira-server.md). Its API shapes were written from memory and are not verified against a real Jira Server.
- `{ "kind": "azure-boards", ... }`: an Azure Boards project, by personal access token: `baseUrl` (the organisation), `project`, `tokenEnv`, `apiVersion` (default `7.1`), `keyPrefix` (default `AB`), `statusMap` (Azure Boards state to stage; the Agile, Scrum and Basic states when left out), `types`, `areaPath`, `iterationPath`, `writes.enabled`, `noteSigning`. Moves and authoring are Jira only. See [azure-boards.md](azure-boards.md). Its API shapes were written from memory and are not verified against a real Azure DevOps.

**Signed notes** (Jira, Jira Server and Azure Boards): `tracker.noteSigning` names where the signing keys are, as `keyEnv` (the NAME of the secret that holds the key, at least 32 characters), `keyId` (default `k1`), `previous` (a list of `{ id, keyEnv }` for keys that still check but no longer sign) and `enabled` (default `false`; an admin changes it under Settings). The file holds no key. See [signed-notes.md](signed-notes.md).

`tracker.platformStories` (several stories, one for each platform, shown as one slice) and `tracker.writes.enabled` may be on together. Everything Rangefinder keeps as a note then works for such a slice: each note records the slice's title key, and counts for the slice whose title key it records and for no other; the tasks of an approved plan are created under the story of the platform that has each task's repo (below). The rule, worked examples, what it costs, and what happens when a slice's stories or title change are in "Notes on a slice shown from several stories" in [jira.md](jira.md). With `tracker.kind: memory`, `groupedSlice: true` adds one sample slice shown from three stories; `groupedNotes: true` with it adds notes as they stand after its stories have changed (a story that left, two plans, and a plan made under another title), and `groupedNotes: retitled` adds them as they stand after the title was edited on every story, with the offer to take them up (as copies). `tracker.platformStories.reusedTitleDays` (60) is how much older than the slice's newest story a story's notes may be before the page says the title may have been used again; it is set in the file only. `rangefinder check` says what is and is not available.

**Tasks by repo.** `tracker.platformStories.platforms.<name>.repos` says which repos are a platform's, so that each task of an approved plan is created under the story of the platform that has its repo. It is set in the file only. With the sample insurer:

```yaml
tracker:
  platformStories:
    platforms:
      ios:
        prefixes: ["[iOS]"]
        repos: [insurer/ios-app]
      android:
        prefixes: ["[And]"]
        repos: [insurer/android-app]
      backend:
        prefixes: ["[BE]"]
        repos: ["insurer-services/*"]
```

| Setting                                          | Default | Meaning                                                                                                                                                                                                                                                             |
| :----------------------------------------------- | :------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tracker.platformStories.platforms.<name>.repos` | `[]`    | Up to 50 patterns: `owner/name`, or `owner/*` for every repo of one owner (the star is only a whole last part; letter case is ignored). The platform's `repo`, when set, counts as one of them. A task whose repo is one of these goes under this platform's story. |

A task whose repo leads to no story of the slice, or to more than one, is not created until the person approving picks a story for it, or it is left uncreated; approval is not blocked by it. `rangefinder check` warns of a platform with no repos, a repo two platforms claim (placed without asking only when the slice has a story for just one of the two), and a configured repo (`sourceControl.repos`, `plan.draft.checkouts`) that is no platform's. With `tracker.kind: memory` and `groupedSlice: true` the sample slice's platforms have one repo each (`insurer/ios-app`, `insurer/android-app`, `insurer/web-app`), it has tasks under its stories, and with `groupedNotes: true` its plan has a task in `insurer/claims-service`, which is no platform's, so the unplaced path can be seen. The whole of it is in "Tasks by repo" in [jira.md](jira.md).

### `tracker.workKinds`

Spikes and enabling work: work the boards recognise beside a slice ([shape.md](shape.md)). Jira only, and set in the file only. Each kind is recognised by an issue type, by a label on a story, or by either:

```yaml
tracker:
  workKinds:
    spike:
      issueType: Spike # an issue type that stands on its own, like a story
    enabling:
      label: enabling # a label on a story; letter case is ignored
```

| Setting                                   | Default | Meaning                                                                                                                                                                                                                                                                                                          |
| :---------------------------------------- | :------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tracker.workKinds.spike.issueType`       | none    | The name of the issue type that is a spike: one line of 1 to 100 characters. Issues of it are read with the stories, under the same scope. Not the slice, task, feature or defect type, and not the enabling type.                                                                                               |
| `tracker.workKinds.spike.label`           | none    | A label that makes a story a spike: 1 to 255 characters with no spaces.                                                                                                                                                                                                                                          |
| `tracker.workKinds.enabling.issueType`    | none    | As for a spike, for enabling work.                                                                                                                                                                                                                                                                               |
| `tracker.workKinds.enabling.label`        | none    | As for a spike, for enabling work. Not the spike's label.                                                                                                                                                                                                                                                        |
| `tracker.workKinds.improvement.issueType` | none    | As for a spike, for improvement work: a dependency upgrade, a tidy-up, paying down a risk. An improvement slice is a slice like any other (it is held to the ready conditions and counted against limits); it is only marked, so that the boards can say when it has waited near the top ([board.md](board.md)). |
| `tracker.workKinds.improvement.label`     | none    | As for a spike, for improvement work. Not the label of another kind.                                                                                                                                                                                                                                             |

A kind that is named needs an issue type or a label. Left out altogether, nothing is recognised, nothing more is asked of Jira and every search is exactly what it was. See [jira.md](jira.md), "Spikes and enabling work". The sample data (`kind: memory`) has one of each and needs no setting.

### `tracker.incidents` and `tracker.toil`

Production incidents and toil items ([operate.md](operate.md)): tracker items the boards and the Toil page recognise. Jira only, set in the file only, and each is recognised as a spike is: by an issue type, by a label, or by either.

```yaml
tracker:
  incidents:
    issueType: Incident # and, or instead: label: incident
  toil:
    label: toil
```

| Setting                       | Default | Meaning                                                                                                                                       |
| :---------------------------- | :------ | :-------------------------------------------------------------------------------------------------------------------------------------------- |
| `tracker.incidents.issueType` | none    | The issue type that is an incident: 1 to 100 characters. Not the slice, task, feature, defect, spike or enabling type, and not the toil type. |
| `tracker.incidents.label`     | none    | A label that makes any ticket an incident: 1 to 255 characters with no spaces; letter case is ignored. Not the toil label.                    |
| `tracker.toil.issueType`      | none    | As for an incident, for a toil item.                                                                                                          |
| `tracker.toil.label`          | none    | As for an incident, for a toil item.                                                                                                          |

One that is named needs an issue type or a label. They are read **in the configured scope**: the project, and `tracker.scope`'s label, features and clause. **Never its sprints**: an incident is in no sprint's plan, so where the scope is by sprints every incident and toil item in the project is read, and the reading says so on the page that lists them ("Incidents and toil items are not limited to the sprints of the scope").

**Incidents read are those open and those closed in the last 30 days**, searched apart so that neither crowds the other out: open ones are those Jira does not count as done (`statusCategory != Done`); closed ones are those it counts as done whose status came to be so in the last 30 days (`statusCategory = Done AND statusCategoryChangedDate >= "-30d"`, in the search itself, not filtered afterwards). When it closed is Jira's resolution date, or the day its status came to be done, or failing those its last change. A toil item is read while it is open. **The bound:** one search of each kind for each way of recognising (a type, a label), the most recently updated first; at most 200 open incidents, 200 closed lately and 200 toil items, each saying its own cut ("Only the 200 most recently updated open incidents were read ..."). A status this site maps to released or closed that Jira does not count as done is treated as closed too, and one closed more than 30 days ago that way is counted and not listed.

**An item is one kind of thing, decided in one place, in a fixed order: an incident, then a toil item, then a defect, a spike, enabling work, a slice.** What is recognised as an incident is an incident and nothing else; what is recognised as a toil item and not as an incident is a toil item and nothing else. Either is left out of the slices and the defects everywhere: the boards, the gates, the roadmap, and the history that throughput is counted from. So a story or a bug that carries the incident label is on no board as a slice or a defect, and a ticket with both labels is an incident. **By issue type no two kinds may overlap**: `incidents.issueType` or `toil.issueType` equal to the slice, task, feature, defect, spike or enabling type (or to each other) is refused when the file is loaded, saying which two. An overlap by label is allowed, and the order settles it. Where a label can recognise one, the labels are read with the stories and the defects (one more field of the same searches). Sub-tasks are not looked at for this.

They are not slices: no ready conditions and no slice gates apply. With `modules.operate` on, an incident has a page and a note of what it left behind, one gate of its own (`incident-leaves-something`, on its move to a done stage) and a part of the walk; a toil item has its occurrences and the Toil page ([operate.md](operate.md)). Neither needs a setting of its own; recording on either needs `tracker.writes.enabled`. Left out, nothing is recognised and nothing more is asked of Jira. The sample data (`kind: memory`) has three incidents and two toil items and needs no setting; there an item the seed names as an incident or a toil item is likewise nothing else.

### `tracker.moves`

Whether signed-in people may move work from the boards, each as themselves with their own Jira account. Only ever set in this file; left out, nothing can be moved and nothing changes. [moves.md](moves.md) has the whole of it.

```yaml
tracker:
  moves:
    enabled: true
```

| Setting                                | Default | Meaning                                                                                                                                                                                                                      |
| :------------------------------------- | :------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tracker.moves.enabled`                | `false` | `true` lets a signed-in person who has connected their own account move one issue at a time. Needs a `store`, unless `useConfiguredAccount` is on.                                                                           |
| `tracker.moves.allowOtherAccountEmail` | `false` | Let a person connect a Jira account whose email address is not the one they signed in with.                                                                                                                                  |
| `tracker.moves.useConfiguredAccount`   | `false` | With `identity.kind: local` only: the one local person moves with the account `tracker.auth` names. A config error with any other identity. Must be `true` with `kind: memory`.                                              |
| `tracker.groupedSlice`                 | absent  | With `kind: memory` only: `true` adds to the sample data one slice shown from three stories, one per platform, that move together, to try that on in a demo. See [moves.md](moves.md).                                       |
| `tracker.moves.perMinute`              | `60`    | The most moves and checks of a connection one person may make in a minute, 1 to 600. Priority lookups are counted apart, at five times this; requests to Jira made by moves are bounded at ten times this (never under 120). |

While `enabled` is true, `tracker.stageLabels` can only be set in this file: the Settings page shows it and cannot change it.

Rangefinder never moves anything by itself, whatever is set here: a move is made only inside a request a signed-in person makes for one named issue.

**Gates have no setting.** With moves on, a move of a slice that breaks a gate asks the person for a comment saying why, and with the comment it goes ahead ([moves.md](moves.md), "Gates"). Which gates there are follows from what is already set: `modules.specify` (on, there is a gate into Planning on the ready conditions; off, there is none) and `board.limits` (a column with a limit, set or suggested, has a gate on it; a column set to `null` has none). There is no key that switches a gate on or off by name, and none that makes a gate refuse a move: a config file that tries one (`gates: ...`, or a key under `tracker.moves`) is refused when it is loaded, as any unknown key is. **With no limits set, the book's suggested limits are the ones the gate uses** (Planning 2 and In testing 2; the Planning limit is `board.limits.ready`, the key it always had; a limit you set is honoured): a deployment that says nothing under `board.limits` has those three gates. Setting a column's limit to `null` removes the gate for that column. Neither the comment on the ticket nor the gate-log line needs `tracker.writes.enabled`: both are written as the person, with their own connection.

## `identity`

- `{ "kind": "local", "user": { "id", "name", "email" } }`: everyone is that one person. Only allowed when `server.host` is a loopback address (or in demo mode), and the server then answers only to loopback host names.
- `{ "kind": "trusted-proxy", ... }`: sign-in is done by an identity-aware proxy in front of Rangefinder, whose signed assertion is verified on every request. See [sign-in.md](sign-in.md).

With `kind: oidc` the session fields are `sessionHours` (the longest a session lasts, default 8, up to 720), `idleMinutes` (default 120, 0 for no limit), `requireMfa` (default false), `mfaAmrValues` (default `["mfa"]`) and `mfaAcrValues` (default none). See [sign-in.md](sign-in.md). The platform's own `identity` has `sessionHours` and `idleMinutes` too.

## `defaultTeam` and choosing a team

One deployment can serve many teams. A team is a way of looking at the work, not a limit on it: anyone signed in can switch to another team, or to all teams, and any slice can be opened by its key.

- In the web app, the **Team** menu in the header. The choice is remembered in that browser.
- On the command line, `--team <name>`, or `--team "*"` for every team.
- `defaultTeam` is what is shown before anyone chooses, and what the scheduled summary is for.

The menu lists the teams that own a slice in flight. With Jira, teams come from `tracker.owningTeamField`; without that setting there are no teams and no menu.

## `plan`

Settings of the plan module beyond its switch in `modules`. There are two, for the two ways a plan is drafted, and a config may set one of them and not both. `draft` is for a person's own machine only: `rangefinder serve` refuses to start with it unless `identity.kind` is `local`, `server.host` is a loopback address and `demo` is `false`.

```yaml
plan:
  draft:
    checkouts:
      your-org/claims-service: /path/to/claims-service
      your-org/ios-app: /path/to/ios-app
    timeoutSeconds: 300
```

| Setting                | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| :--------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `draft`                | Left out, plans are not drafted here and nothing else changes.                                                                                                                                                                                                                                                                                                                                                                                   |
| `draft.checkouts`      | Required with `draft`. The repo's name, exactly as tasks name it, to the absolute path of its checked-out copy on this machine. One to 20. These are the directories an agent is given to read; whether it reads only these is not proven ([plan-check.md](plan-check.md)). A path that resolves to the filesystem root or your home directory is refused when used. The absolute paths are part of the prompt, so the model provider sees them. |
| `draft.timeoutSeconds` | How long one draft may take, 30 to 1800. Default 300. From the slice's page a browser may drop a response held longer than about five minutes, and the agent is then stopped; above 300, draft long ones with `rangefinder plan draft`.                                                                                                                                                                                                          |

Unknown settings are refused. When the config is loaded only the shape is checked: a path that is not there is found when a draft is asked for, and by `rangefinder check`. Drafting also needs an `agent` that can read repos: the `claude-code` preset, or a command with an `exploreCommand`. [plan-check.md](plan-check.md) describes drafting and [agents.md](agents.md) the capability.

### `plan.serverDraft`

Drafting on a shared server: the server keeps its own clones of the repos and asks a model over its API, with three read-only tools of Rangefinder's own. It needs a `store`. Unlike `draft` it is allowed behind a sign-in and on a network address. [plan-check.md](plan-check.md), "Drafting a plan on a shared server", has the whole of it.

```yaml
plan:
  serverDraft:
    dir: /clones
    allowedModelHosts: [api.anthropic.com]
    allowedGitHosts: [github.com]
    allowedRepos: ["your-org/*"]
```

| Setting                         | Meaning                                                                                                                                                                                                                                                                                                               |
| :------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `serverDraft.dir`               | Required. An absolute path where clones live. Not the filesystem root, not the home directory, and neither inside nor around the store's directory.                                                                                                                                                                   |
| `serverDraft.allowedModelHosts` | Required, at least one. Exact host names in lower case (no scheme, port or path; not a number address). A model's address must be https at one of these.                                                                                                                                                              |
| `serverDraft.allowedGitHosts`   | Required. Exact host names repos may be cloned from, over https.                                                                                                                                                                                                                                                      |
| `serverDraft.allowedRepos`      | Patterns: `owner/repo` or `owner/*`, optionally `host/` in front (required when there is more than one git host). The `*` is only a whole last part. Left out or empty, nothing can be cloned. `owner/*` lets any signed-in person have any repo of that owner cloned that the token can read.                        |
| `serverDraft.maxRepos`          | The most clones kept on disk, 1 to 50. Default 10. When full, the least recently used that no draft is reading is removed. A repo at two refs is two clones.                                                                                                                                                          |
| `serverDraft.maxRepoBytes`      | About the most one clone may take on disk, in bytes, one megabyte to 20 gigabytes. Default 500,000,000. A larger repo is removed and not read; a fast fetch can pass it briefly before it is stopped.                                                                                                                 |
| `serverDraft.timeoutSeconds`    | How long one draft may take, clones included, 30 to 900. Default 300; a browser may drop a response held longer than about five minutes.                                                                                                                                                                              |
| `serverDraft.limits`            | `perPersonPerDay` (1 to 1000, default 20) and `perDay` (1 to 10,000, default 100): how many plans may be drafted in a UTC day, by one person and by everyone. Counted in the store; a refusal says the count starts again at 00:00 UTC.                                                                               |
| `serverDraft.model`             | The file's default for the setting of the same name, which an admin can change in the app: `provider` (`anthropic` or `openai-compatible`), `baseUrl`, `model`, and `keySecret`, the **name** of the vault secret holding the key, which must be one saved as a model's key. Its host must be in `allowedModelHosts`. |
| `serverDraft.repos`             | The file's default for repos listed by hand: a map from a repo's name, as tasks name it, to `url` (`https://<host>/<owner>/<repo>`, nothing more) and optionally `ref`. Each must match `allowedRepos`. For a task repo name that is not `owner/repo`, or a branch other than the default. At most 50.                |
| `serverDraft.gitSecret`         | The file's default for the **name** of the vault secret holding the token for cloning, which must be one saved as a token for cloning repos. Left out, no token is sent.                                                                                                                                              |

Hosts in the two allow-lists are trusted as written: the model's key and the git token are sent to them, whatever the names resolve to from where Rangefinder runs. `rangefinder check` warns about names that look internal (a single label, `.internal`, `.local` and the like) so that such a name is there on purpose.

The first eight can only be set in this file. The last three are settings an admin can change from the Settings page ([settings.md](settings.md)), always within what the first eight allow. It is a config error to set `serverDraft` without a `store`, or together with `draft`. `rangefinder check` reports it under "settings".

## `agentJobs`

Runs of a model or an agent that go on in the server: the plan check's model pass and a draft from a slice's page, and the scheduled document check. Needs `store`. The design, and what each limit does, is in [agent-jobs.md](design/agent-jobs.md).

| Key                                     | Meaning                                                                                                                         |
| :-------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------ |
| `agentJobs.maxConcurrent`               | Jobs that run at once, 1 to 4. Default 2. Tier 2.                                                                               |
| `agentJobs.maxActive`                   | Jobs waiting or running together, 1 to 100. Default 10. One asked for past it is refused.                                       |
| `agentJobs.retentionDays`               | Days a finished job and its result are kept, 1 to 90. Default 14. Tier 2.                                                       |
| `agentJobs.timeoutSeconds`              | How long one job may run, 30 to 3600. Default 1800.                                                                             |
| `agentJobs.paused`                      | True refuses every new job, the schedule's included. Default false. Tier 2.                                                     |
| `agentJobs.limits.perPersonPerDay`      | Jobs one person may start in a UTC day. Default 20. Scheduled jobs count against `perDay` only.                                 |
| `agentJobs.limits.perDay`               | Jobs everyone together may start in a UTC day. Default 100.                                                                     |
| `agentJobs.documentCheck.documents`     | 1 to 10 of `name`, `link` (read through `documents`), `repos` (1 to 5 names from `plan.draft.checkouts`) and optional `ticket`. |
| `agentJobs.documentCheck.postProposals` | True lets the scheduled check leave its proposal as a note on the document's `ticket`. Default false. Tier 2.                   |
| `schedule.documentCheck`                | `at`, `days` and `timeZone`, as for `schedule.boardSummary`. Needs `agentJobs.documentCheck`.                                   |

`agentJobs.documentCheck` needs `documents`, a `store`, and `plan.draft.checkouts` naming every repo a document lists. A job calls the model through the same budget as everything else, so a hosted organisation's model-call budget applies to it.

## `sourceControl`

- `{ "kind": "none" }`: the default. Pull request sections are hidden and `review` is unavailable.
- `{ "kind": "memory" }`: sample pull requests, to go with the sample tracker.
- `{ "kind": "github", ... }`: see [github.md](github.md).
- `{ "kind": "bitbucket", ... }`: Bitbucket Cloud, by access token (or app password with `usernameEnv`): `baseUrl` (default `https://api.bitbucket.org/2.0`), `tokenEnv`, `usernameEnv`, `login`, `repos` (as `workspace/repository`). See [bitbucket.md](bitbucket.md). Its API shapes were written from memory and are not verified against a real Bitbucket.
- `deployments` (optional, its own section): where deployments to production are read from, read-only: `{ "kind": "github", ... }` (`apiUrl`, `tokenEnv`, `repos`, `productionEnvironments`, `maxPerRepo`) or `{ "kind": "gitlab", ... }` (`baseUrl`, ...). See [deployments.md](deployments.md). Its API shapes were written from memory and are not verified against a real GitHub or GitLab.
- `{ "kind": "azure-repos", ... }`: Azure Repos, by personal access token: `baseUrl` (the organisation, such as `https://dev.azure.com/your-organisation`, or a Server collection), `tokenEnv`, `apiVersion` (default `7.1`), `login`, `repos` (as `project/repository`). See [azure-repos.md](azure-repos.md). Its API shapes were written from memory and are not verified against a real Azure DevOps.
- `{ "kind": "gitlab", ... }`: GitLab (gitlab.com or self-managed), by token: `baseUrl`, `tokenEnv`, `repos` (as `group/project` or `group/subgroup/project`). See [gitlab.md](gitlab.md). Its API shapes were written from memory and are not verified against a real GitLab.

### `api`

Off unless `api.tokens: true`. Then an admin can make access tokens that read `/api/v1/`. Keys: `tokens` (default false), `tokenMaxDays` (1 to 365, default 365; also a setting), `defaultRatePerMinute` (1 to 6000, default 60; also a setting), `maxActiveTokens` (1 to 500, default 50) and `trustedProxyHops` (0 to 5, default 0; how many proxies you run in front, used to find the caller's address for a token's source ranges). On a shared server the platform admin switches this on for each tenant instead. See [api.md](api.md).

### `scim`

Off unless `scim.enabled: true`. Then an identity provider can add, change and deactivate people and groups over SCIM at `/scim/v2`, with a SCIM token an admin makes. Keys: `enabled` (default false), `maxPeople` (1 to 100000; 5000 where nothing says; also a setting), `memberGroups` and `viewerGroups` (SCIM group names that give member or viewer; also settings). There is no list for admin: SCIM never makes an admin. On a shared server the platform admin switches it on for each tenant instead, and this section's `enabled` is not read. See [scim.md](scim.md).

### `prActions`

Merging as a person and the review's commit status, GitHub only: see [pr-actions.md](pr-actions.md). Left out, both are off.

| Setting                 | Meaning                                                                                                                                                                                                             |
| :---------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `prActions.merges`      | `true` lets a signed-in person who connected their own GitHub account merge a pull request from its review page, as themselves. Default `false`. Tier 2: an admin may change it on the Settings page.               |
| `prActions.statusCheck` | `true` leaves the review's result on the pull request head as a commit status, `rangefinder/review`, with the deployment's own credential. A team may require it in its branch protection. Default `false`. Tier 2. |
| `prActions.mergeMethod` | `merge`, `squash` or `rebase`: how a merge is made. Default `merge`. The file's alone.                                                                                                                              |

## `observability`

Optional, and read only. Left out, nothing is read from a metrics or alerting service. Needs `modules.operate` to be seen, in a first diagnosis ([diagnosis.md](diagnosis.md)). [observability.md](observability.md) has the detail and a complete example is [config/example.observability.yaml](../config/example.observability.yaml). Its API shapes were written from memory and are not verified against a real service.

- `{ "kind": "prometheus", ... }`: `baseUrl` (https, no credentials), `tokenEnv` (the name of a variable holding a bearer token; optional), `queries` (at most 12, each `name`, `label`, `query` of at most 500 characters, `unit`, `mode` of `range` or `instant`), `timeoutMs` (default 8000, at most 30000), `maxSeries`, `maxPoints`, `maxAlerts`, `windowMinutes`.
- `{ "kind": "grafana", ... }`: `baseUrl`, `tokenEnv` (a service account token, required), `timeoutMs`, `maxAlerts`, `maxDashboards`, `dashboardTag`.

`observability.queries` is also a setting of the Settings page ([settings.md](settings.md)).

## `agent`

One of three kinds. [agents.md](agents.md) has the detail, what each needs and what has been tried.

```yaml
agent:
  kind: none # the default: rules only
```

```yaml
agent:
  kind: command
  preset: claude-code # or: antigravity. Exactly one of preset or command
  model: some-model-name # optional, with a preset that has a model flag
  timeoutMs: 180000
  env:
    - NAME_OF_A_VARIABLE_THE_AGENT_NEEDS
  maxOutputBytes: 1000000
```

| Setting          | Meaning                                                                                                                                                                                                                                                                                                                                              |
| :--------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `preset`         | A known harness: `claude-code` or `antigravity`. Stands for a command kept in the code.                                                                                                                                                                                                                                                              |
| `command`        | In place of `preset`, for any other harness: the program and its arguments, as a list (no shell is involved). `{prompt}` is replaced by the prompt, `{promptFile}` by the path of a file holding it, `{workDir}` by an empty temporary directory. With none, the prompt goes on standard input.                                                      |
| `exploreCommand` | With `command` only, and optional: how to run the harness to read checked-out repos, for drafting a plan. Each entry holding `{dirs}` is repeated once per directory; the prompt arrives on standard input; it is run in a private, empty directory, never in a checkout. Writing it is you vouching that it only reads. See [agents.md](agents.md). |
| `readOnly`       | With `command` only, optional: `true` is your promise that the written-out command can do nothing but answer (no tools, no edits). Without it the command is not asked for a first diagnosis ([diagnosis.md](diagnosis.md)); the prompt is shown to paste. A preset says for itself, and this is not read with one. Rangefinder cannot check it.     |
| `model`          | With `preset` only: the model's name, passed with the preset's model flag.                                                                                                                                                                                                                                                                           |
| `timeoutMs`      | The agent and everything it started are stopped after this long. Default 180,000.                                                                                                                                                                                                                                                                    |
| `env`            | The **names** of the environment variables passed through to the agent. Beyond `PATH`, `HOME`, `TMPDIR` and the locale it gets no others, so behind a company proxy name `HTTPS_PROXY`, `NO_PROXY` and `NODE_EXTRA_CA_CERTS` here.                                                                                                                   |
| `maxOutputBytes` | Output beyond this is refused. At most 2,000,000.                                                                                                                                                                                                                                                                                                    |

```yaml
agent:
  kind: api
  provider: anthropic # or: openai-compatible
  model: your-model-id
  apiKeyEnv: RANGEFINDER_MODEL_KEY
  baseUrl: https://api.anthropic.com
  maxOutputTokens: 4000
  timeoutMs: 120000
  tokenLimitField: max_tokens # openai-compatible only
```

| Setting           | Meaning                                                                                                                                                                                                                          |
| :---------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider`        | The shape of the API: `anthropic`, or `openai-compatible` for OpenAI, gateways and local model servers.                                                                                                                          |
| `model`           | The model's id. Required; no default is guessed.                                                                                                                                                                                 |
| `apiKeyEnv`       | The **name** of the environment variable holding the key.                                                                                                                                                                        |
| `baseUrl`         | Where the API is, https only (http for `localhost`, `127.0.0.1` and `[::1]`), without the request's own path. Optional for `anthropic`; required for `openai-compatible`, with its prefix, such as `https://gateway.example/v1`. |
| `maxOutputTokens` | The most the model may write, 256 to 32,000. Default 4000. A cut-off answer is refused.                                                                                                                                          |
| `timeoutMs`       | How long one answer may take, retry included. Default 120,000.                                                                                                                                                                   |
| `tokenLimitField` | `openai-compatible` only: `max_tokens` (the default) or `max_completion_tokens`, the name the limit goes under in the request.                                                                                                   |

Run a harness read-only and sandboxed; the presets do. A model API whose key is not set stops nothing but the model half of the checks, and `rangefinder check` says so. `rangefinder check --agent` sends one small prompt to see whether the agent answers. `config/example.agents.yaml` shows every shape.

## `board`, `notifier` and `schedule`

See [board.md](board.md). Among the `board` settings:

| Setting                     | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| :-------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `board.claimedLimit`        | The book's slice limit for each team: a map from a team's name to 1 or 2, as in `claimedLimit: { claims: 2, sales: 1 }`. It is the limit of that team's own board; the Upstream board shows each team's count and counts nothing against it, since a finished slice waits in Claimed until it is deployed. Set in the file only. See [board.md](board.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `board.selectedLimit`       | The most features that may be in Selected at once (the book says one or two). A whole number from 1 to 1000. `null`, the default, means the book's suggestion of 2 is in use and the board says so; `rangefinder check` points it out. Over it the board says slicing runs ahead of delivery. It advises and is no gate.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `board.upstreamLimit`       | What the limit on Claimed was before it was set for each team: one limit for the whole board. Still read, so a file that sets it loads: a whole number from 1 to 1000, or `null` (the default). Nothing on the Upstream board counts it; `rangefinder check` says so when it is set.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `board.reviewLimit`         | The most changes (tasks In review) one team may have waiting for a review at once: the book's review limit, three or four, three unless set. More is said on the Team board and in `check`, counted by change and never by person. It advises and refuses nothing. `null` for no advice. Also a setting the app can change.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `board.shapedLimit`         | The most slices one team may have in Shaping and Specifying together before it is pointed out on the Upstream board and in Walk the board: the book's shaping limit. A whole number from 1 to 1000; the default is 1, the book's number (raise it to 2 only if the build often waits for a ready slice); `null` turns the advice off. It advises and is no gate. See [shape.md](shape.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `board.improvementTopN`     | How many places from the top of Committed count as "near the top" for improvement work: 1 to 1000, default 3. Used only with `board.improvementAgeWeeks`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `board.improvementAgeWeeks` | The weeks an improvement slice may wait near the top of Committed before the Upstream board and the walk say so and say that the rule agreed puts it at the top: 1 to 520, or `null`, the default, for no advice (and no history is read for it). Never a gate, and nothing is moved. See [board.md](board.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `board.sliceLimit`          | The most slices one team may have from Planning to In testing at once, the slices being built: the book's "a team has one or two active slices". The slices a team is preparing in Shaping and Specifying are held by `board.shapedLimit` instead. A whole number from 1 to 1000, or a map from team to number; left out it is 2, called a suggestion; `null` turns both the advice and the gate `two-active-slices` off. `board.activeSlicesLimit` is retired and still read, and `board.claimedLimit` is read as a team's own number. More is pointed out on the Team board and in Walk the board, and a claim that would make one more asks for a comment. It never prevents. Set in the file only. See [slicing.md](slicing.md).                                                                                                                                                                                                                                                                                                                                                                                           |
| `board.askRightSize`        | Right-sizing at the pull: `true` (the default) asks one question when a person claims a slice (moves it from Committed to Specifying) or moves it into In build through Rangefinder, "Can this get from planning to proved in a week or two?", with yes, no and not sure. No number is recorded and nothing is estimated; "no" or "not sure" asks for a comment as the `too-big` gate does and never prevents. `false` switches it off. It only ever matters where moves are on. Set in the file only. See [moves.md](moves.md), "Right-sizing at the pull".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `board.sliceNameForm`       | The form a slice's name is held to, as a template of at most 200 characters: literal text and the placeholders `{feature}` and `{outcome}` (any text that is not empty) and `{n}` (digits). Each placeholder may be used once, there is at least one, and two never stand side by side. Letter case is ignored. The default is `{outcome}`: a slice is named for what the user can do, and one **named by number** ("Claims, slice 3") is pointed out, as the book says not to name slices by number. A team that set `{feature}, slice {n}: {outcome}` keeps it and is held to it. `null` turns the advice off. It is never read as a pattern, and a title is matched in time that grows only with its length. A platform prefix on a title is taken off first. Slices that are named by number (or, with a template of your own, do not follow it) are counted on the Upstream board and in Walk the board. Set in the file only. **`board.sliceNamePattern`, which held a regular expression, is no longer a setting: a config that sets it is refused at start-up, saying to use this one.** See [slicing.md](slicing.md). |
| `board.releasedWithinDays`  | How long a released or closed slice stays on the Upstream and Release boards: 1 to 90 days, default 14.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `board.limits`              | The Team board's work-in-progress limits, by column. A column left out takes the book's suggested limit (Planning 2 and In testing 2; In build is covered by the slice limit, Shaping and Specifying by the shaping limit, and none has a limit of its own; the Planning limit is `board.limits.ready`, the key it always had), and the board says it is a suggestion; In review and Handover have none until one is set; Specifying has no limit key yet. See [board.md](board.md), "Settings".                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

```yaml
board:
  claimedLimit: { claims: 2, sales: 1 }
  selectedLimit: 2 # null: the book's suggestion of 2
  shapedLimit: 2 # the default; null for no advice
  reviewLimit: 3 # the default; null for no advice
  improvementTopN: 3 # the default; near the top of Committed, for improvement work
  improvementAgeWeeks: null # the default; a number of weeks turns the advice on
  sliceLimit: 2 # the default, called a suggestion; null for no advice and no gate (activeSlicesLimit is retired but still read)
  sliceNameForm: "{outcome}" # the default: named for what the user can do; null for no advice
```

The four settings in that table, with `tracker.defects.urgentPriorities`, `tracker.stageLabels` and `tracker.statusMap` ([jira.md](jira.md)) and the three of `plan.serverDraft` named above, are the ones an admin can also change from the Settings page when a `store` is configured. The file's value is then the default, and "Return to the config file's value" on the page goes back to it. `rangefinder settings export` prints the values in use, as YAML under these same keys.

## `admins` and `store`

Both can only be set in this file: the app cannot add to its own admins or move its own store. [settings.md](settings.md) has the whole of it; in short:

```yaml
admins:
  - ada@your-domain.example
store:
  path: /data/rangefinder-store.db
  keyEnv: RANGEFINDER_STORE_KEY
```

| Setting                            | Meaning                                                                                                                                                                                                                                                                          |
| :--------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `admins`                           | Up to 200 email addresses. A signed-in person whose address is listed (letter case ignored, otherwise exact) may change settings and secrets from the app. Empty or left out, nobody may. With `identity.kind: local` the one local person always may.                           |
| `identity.adminsNeedVerifiedEmail` | With `identity.kind: trusted-proxy` only. `true` (the default): a listed person is an admin only when the proxy's assertion says `email_verified: true`. Set `false`, deliberately, for an identity provider that does not send that claim. It does not affect who is signed in. |
| `store`                            | Left out, there is no store and Rangefinder behaves as it does without one. Cannot be set with `demo: true`.                                                                                                                                                                     |
| `store.path`                       | An absolute path to the store's file, a small SQLite database. Made on first start, for its owner alone; its directory must already exist.                                                                                                                                       |
| `store.keyEnv`                     | The **name** of the environment variable holding the master key: 32 bytes in base64, as `rangefinder store new-key` prints. With `store` set, the server refuses to start when the key is missing, the wrong length, or not the store's own; it never echoes it.                 |

## `release`

Proof and release: see [release.md](release.md). Only read when `modules.release` is `true`. Every setting is the file's alone: none can be changed from the app.

| Setting             | Default                              | Meaning                                                                                                                                                                                                                                                                                             |
| :------------------ | :----------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `flagLevel`         | `all-or-nothing`                     | The kind of flag slices are released behind: `all-or-nothing`, `targeted` (on for testers first), `gradual` (testers, then a group or percentage) or `none` (no flag at all: no ladder, and a run reported with `--flag n/a` proves). It decides the rungs of the ladder.                           |
| `environments`      | `[test, pre-production, production]` | Where evidence is recorded, in the order shown. One to ten names: lower case letters, digits and hyphens.                                                                                                                                                                                           |
| `proveIn`           | by `flagLevel`                       | The environment a slice must be proved in. Left out: `pre-production` for an all-or-nothing flag (when that is one of the environments), otherwise the last environment listed.                                                                                                                     |
| `darkLabel`         | `dark`                               | The label on a ticket that says "merged, and inactive". Rangefinder reads it and never adds or removes it.                                                                                                                                                                                          |
| `owners`            | `[]`                                 | Who may record the decision to release, by the address they sign in with. Letter case is ignored. Empty, nobody can; with local identity the one local person always can. At most 50.                                                                                                               |
| `deploymentMeaning` | `deployment`                         | What a fix version stands for. `deployment`: a fix version is a bundle of code in production, and a release is an issue of its own (`tracker.releases`) behind one release flag. `release`: the earlier reading, with the decision, documents and flag on the fix version and the slice, unchanged. |
| `deploymentMarker`  | the dark label                       | The word the deployment board puts on a task that is merged and not proved.                                                                                                                                                                                                                         |
| `flags`             | `{ kind: recorded }`                 | Where the state of a flag comes from. `recorded` is the only kind: a person records each step on the slice. A flag service is not another kind of this: it is read beside the record and never replaces it, and is set as `flagService` ([below](#flagservice)).                                    |

**Learn has no setting of its own.** The expectation, the Learn decision, the two gates that go with them, the count of what is released and not decided, the diary and the flag-removal prompt ([learn.md](learn.md)) are all there when `modules.release` is `true` and not there when it is not. Who may record a Learn decision is any signed-in person, not `owners`: see "The decision" in learn.md for why, and that it is an open decision. Keeping either note needs `tracker.writes.enabled`; the gate on the move to Released and the one on the move to Closed need `tracker.moves`; whether a card can be shown as closed needs a status mapped to `closed` in `tracker.statusMap`, or a `closed` label in `tracker.stageLabels`.

An address in `owners` counts only when the identity provider says it is verified, as for `admins` (and `identity.adminsNeedVerifiedEmail: false` relaxes both alike). With `tracker.writes.enabled` off, everything can be read and nothing can be recorded. With `tracker.platformStories`, a release lists a slice shown from several stories once, with its stories. `rangefinder check` says all of this under "Proof and release".

## `flagService`

Where flags are switched, read beside what people record on a slice ([launchdarkly.md](launchdarkly.md)). Left out, nothing is read and everything is as it was. It is read only: nothing is ever switched, and it never replaces a record. It can be set in this file or, on a shared server, by a tenant's admins under Settings, Connections, **Flag service**.

```yaml
flagService:
  kind: launchdarkly
  tokenEnv: RANGEFINDER_LAUNCHDARKLY_TOKEN # the NAME of the variable that holds a reader's access token
  projectKey: your-project
  # environment: production # the one the ladder is held against
  # baseUrl: https://app.launchdarkly.com # only for another region or instance
```

Its API shapes were written from memory and are not verified against a real LaunchDarkly.

## `documents` and `specify`

Both belong to the Specify module, and both can only be set in this file. [specify.md](specify.md) has the whole of it.

```yaml
documents:
  kind: confluence
  baseUrl: https://your-site.atlassian.net
  emailEnv: RANGEFINDER_CONFLUENCE_EMAIL
  tokenEnv: RANGEFINDER_CONFLUENCE_TOKEN
  allowedSpaces:
    - CLAIMS
specify:
  limits:
    perPersonPerDay: 20
    perDay: 100
```

| Setting                          | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| :------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `documents.kind`                 | `confluence`: Confluence Cloud, read-only. There is no other kind yet.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `documents.baseUrl`              | The site address only, https, with no path (not even `/wiki`). A link is read only when its host is exactly this one.                                                                                                                                                                                                                                                                                                                                                                              |
| `documents.emailEnv`, `tokenEnv` | The **names** of the environment variables holding the account's email address and API token. With `documents` set, the server refuses to start when either is not set.                                                                                                                                                                                                                                                                                                                            |
| `documents.allowedSpaces`        | 1 to 50 space keys, exactly as they stand in a page's address. No wildcard. **The one account is used for whoever asks**, so anyone who can use Specify can have text pulled from these spaces: list only spaces every user may read.                                                                                                                                                                                                                                                              |
| `documents.timeoutSeconds`       | How long one request to Confluence may take: 1 to 60, default 15.                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `specify.limits.perPersonPerDay` | How many times one person may gather from sources in a UTC day: 1 to 1000, default 30.                                                                                                                                                                                                                                                                                                                                                                                                             |
| `specify.limits.perDay`          | The same for everyone together: 1 to 10,000, default 200. Both are counted in the `store`; with no store nothing is counted, and `rangefinder check` says so.                                                                                                                                                                                                                                                                                                                                      |
| `specify.linksCheckedWithinDays` | How many days a linked document (a design, a solution design, a journey, a decision record) may go since a person last recorded it as checked against the code or the system before Walk the board lists it: 1 to 3650, default 90. `null` turns the advice off, and nothing is then read for it. See [documentation.md](documentation.md).                                                                                                                                                        |
| `specify.linkReading`            | Off unless `hosts` lists host names. Then Walk the board calls the links it lists, on those hosts only, and says which moved, are gone, refuse access or cannot be reached: `hosts` (exact names), `timeoutSeconds` (1 to 30, default 5), `maxBytes` (1024 to 262144, default 65536), `maxLinks` (1 to 50, default 20) and `cacheMinutes` (1 to 1440, default 60). Needs `linksCheckedWithinDays` to be a number. See [documentation.md](documentation.md#noticing-a-link-that-no-longer-answers). |
| `specify.questionWaitDays`       | How many days an open question may wait before the slice's Specify page points it out (the walk does not show it): 1 to 3650, or `null`, the default, for no advice. The age of every open question is shown whatever this says. Advice only: a question left open stops nothing beyond the ready condition it already has.                                                                                                                                                                        |
| `specify.authorityAtCommitment`  | `true` for advice that a slice from Committed to Proved has no record of who may decide what, and how far, while the team works on it (the authority at commitment; [specify.md](specify.md)). `false`, the default: no advice, and the card is shown where one was recorded.                                                                                                                                                                                                                      |
| `specify.terms`                  | The program's business terms, each `{ term, meaning, notThese: [] }` (up to 100; one line each). The check of a slice's words reads them, by rule and with no model ([specify.md](specify.md)). Empty, the default: no list, nothing checked. File only.                                                                                                                                                                                                                                           |
| `specify.termsModelPass`         | `true` lets the check of a slice's words also ask the configured agent, once, on a person's request, under `specify.limits`. `false`, the default. File only.                                                                                                                                                                                                                                                                                                                                      |

## `systems`

The environment map: which of the team's environments talks to a stand-in for another team's system and which to the real one. Only in this file: it is config with a named owner, and the app shows it and never writes it. [systems.md](systems.md) has the whole of it.

```yaml
systems:
  environmentMap:
    owner: The technical lead
    lastChanged: 2026-11-20
    environments:
      - name: test
        talksTo: stand-in
        dataIdentifier: Prefix every reference with RF-TEST-
        checkedAgainstRealOn: 2026-11-02
      - name: pre-production
        talksTo: real
        slotOwner: The billing team
        alwaysAvailable: false
```

| Setting                                  | Meaning                                                                                       |
| :--------------------------------------- | :-------------------------------------------------------------------------------------------- |
| `systems.environmentMap.owner`           | Who keeps the map true: a role or a name. Required where there is a map.                      |
| `systems.environmentMap.lastChanged`     | The day the map was last changed, as whoever changed the file wrote it. Optional.             |
| `systems.environmentMap.environments`    | 1 to 20 environments, each named once.                                                        |
| `...environments[].name`                 | One of `release.environments`: the name evidence is reported against.                         |
| `...environments[].talksTo`              | `stand-in` or `real`.                                                                         |
| `...environments[].system`               | What it talks to, in words. Optional.                                                         |
| `...environments[].dataIdentifier`       | How this environment's test data is told from others'. Optional. Carried in the context pack. |
| `...environments[].slotOwner`            | Who owns the slot or booking. Optional.                                                       |
| `...environments[].alwaysAvailable`      | `true` or `false`. Left out: not said.                                                        |
| `...environments[].checkedAgainstRealOn` | A stand-in only: the day it was last checked against the real system. Optional.               |

## `reporting`

Flow measures and the five-part report: see [reporting.md](reporting.md). Only read when `modules.reporting` is `true`, and only set in this file: how much history is read is what the module costs the tracker.

| Setting                 | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| :---------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `reporting.weeks`       | How many whole weeks of history the measures rest on: 6 to 26, default 12. Weeks are Monday to Sunday in UTC; there is no setting for another zone. More weeks means more of the tracker is read.                                                                                                                                                                                                                                                       |
| `reporting.historyFrom` | A day, `YYYY-MM-DD`, before which nothing is measured: the day a team changed how it works, so that the old way is not mixed into the new. Optional, one day for every team. The weeks begin on the first Monday on or after it, never earlier than `reporting.weeks` allows, and anything that began before the day is left out and counted. It is said on the page, in the report and in `rangefinder flow`. A day that is not a real day is refused. |

## `operate`

What changed recently: see [operate.md](operate.md). Only read when `modules.operate` is `true`, and only set in this file.

| Setting            | Meaning                                                                                                                                                               |
| :----------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `operate.mainLine` | The branches that are the main line: a merge into one of these is listed under "what changed recently". One to ten names, compared exactly. Default `[main, master]`. |

## `diagnostics`

The error journal behind the diagnostics download ([first-contact.md](first-contact.md)). Only set in this file. With a `store`, the last errors of each backend are kept there and survive a restart; this says for how long.

| Setting                     | Meaning                                                                                                                                    |
| :-------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------- |
| `diagnostics.retentionDays` | Errors older than this many days are left out of the download and dropped as new ones are kept. A whole number from 1 to 90. Default `14`. |

## `onboarding`

The first-run checklist: see [setup-walkthrough.md](setup-walkthrough.md). Left out, it has not been put away.

| Setting                | Meaning                                                                                                                                                                                             |
| :--------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onboarding.dismissed` | `true` once the checklist has been put away: the menu and the home page then stop offering it. Default `false`. An admin sets it from the checklist page, and the file's value is only the default. |

## `handoff`

Hand to agent: see [handoff.md](handoff.md). Only in the file, off unless `enabled` is true, and refused unless identity is `local`, `server.host` is a loopback address and demo is off. Needs `tracker.writes.enabled` and `plan.draft.checkouts`.

| Setting               | Meaning                                                                               |
| :-------------------- | :------------------------------------------------------------------------------------ |
| `handoff.enabled`     | Default `false`.                                                                      |
| `handoff.mode`        | `paste` (default) or `run`.                                                           |
| `handoff.repos`       | Up to 20 repo names, each a key of `plan.draft.checkouts`. Default none.              |
| `handoff.timeoutMs`   | 10,000 to 1,800,000. Default 600,000.                                                 |
| `handoff.worktreeDir` | An absolute directory outside every checkout. Default `~/.cache/rangefinder/handoff`. |

`config/example.handoff.yaml` shows a whole file. `handoff.cloud` (hand-off to cloud-agents, with its own token variable and its own serve rule) is in [handoff.md](handoff.md#in-the-cloud); `config/example.cloud-handoff.yaml` shows it. A first diagnosis ([diagnosis.md](diagnosis.md)) needs no setting of its own: it is part of `modules.operate`, and asks a model only if `agent` is configured.

## `review`

The review's own settings: see [review.md](review.md). Only the model part has any. Only set in this file.

| Setting                         | Meaning                                                                                                                                                                                                                                                                                |
| :------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `review.disprove.enabled`       | The second check: one more model call for each finding, asked to prove it wrong. Default `true`. It runs only where an `agent` is configured. `false` gives the review as it was before that check.                                                                                    |
| `review.disprove.cap`           | The most findings checked in one review, one call each: 0 to 50, default 10. Findings beyond it are kept and marked "not checked".                                                                                                                                                     |
| `review.blockingChecks`         | Names of checks on the pull request (up to 50) that the "merge conditions" panel looks for and reports as passed, failed, pending or missing. Default none: the panel then says no checks are named. It only reports; nothing is blocked. Needs a source control that can list checks. |
| `review.disprove.highTierAgent` | An `agent` block (`command` or `api`, as in [agents.md](agents.md)) used for the second check of a high-risk task's findings, so that a different model checks them. Default none: the usual agent is used. Only set in this file.                                                     |

## `audit`

The thresholds [`rangefinder audit`](audit.md) uses. Every setting is optional, a whole number of days from 1 to 3650, and any other setting is refused.

| Setting             | Default | Meaning                                                                                                                              |
| :------------------ | :------ | :----------------------------------------------------------------------------------------------------------------------------------- |
| `mergedButOpenDays` | 14      | `merged_but_open`: every pull request found for the ticket has been merged for at least this long, and the ticket is still open.     |
| `noActivityDays`    | 90      | `no_activity` and `feature_all_idle`: the slice has not been updated for at least this long.                                         |
| `startedNoCodeDays` | 30      | `started_no_code`: the slice is in build or in review, has not been updated for at least this long, and no pull request mentions it. |

```yaml
audit:
  noActivityDays: 180
```

## `api`, `scim` and `auditLog`

Access tokens, SCIM and the audit log. Each is documented on its own page; the settings are:

| Setting                                  | Default | Meaning                                                                                                                                                             |
| :--------------------------------------- | :------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `api.tokens`                             | `false` | Whether access tokens for the read API may be made and used. Tier 1 (on a shared server the platform admin decides).                                                |
| `api.tokenMaxDays`                       | 365     | The longest a token may live, 1 to 365. Tier 2: an admin may lower it.                                                                                              |
| `api.defaultRatePerMinute`               | 60      | The rate a new token gets, 1 to 6000 requests a minute. Tier 2.                                                                                                     |
| `api.maxActiveTokens`                    | 50      | The most tokens active at once, 1 to 500. Tier 1.                                                                                                                   |
| `api.trustedProxyHops`                   | 0       | How many proxies you run in front add to `X-Forwarded-For`, 0 to 5, for the source ranges a token may carry ([api.md](api.md)). Tier 1.                             |
| `scim.enabled`                           | `false` | Whether an identity provider may provision people and groups over SCIM ([scim.md](scim.md)). Tier 1.                                                                |
| `scim.maxPeople`                         | 5000    | The most people active at once, up to 100000. Tier 2, and on a shared server only ever lowered.                                                                     |
| `scim.memberGroups`, `scim.viewerGroups` | `[]`    | SCIM group names, exactly as the provider spells them, that give member or viewer. Tier 2. Nothing gives admin.                                                     |
| `auditLog.retentionDays`                 | 365     | Days the audit log keeps rows, 7 to 3650. Tier 2. On a shared server the platform's `limits` bound it ([audit-log.md](audit-log.md)).                               |
| `auditLog.stream`                        | none    | `{ enabled, kind: "webhook", url }`: send new rows to a signed https webhook. Tier 2; the signing key is the vault secret `AUDIT_STREAM_SECRET`, never in the file. |

## Environment variables

| Variable                   | Meaning                                                                                                                                                                                   |
| :------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RANGEFINDER_CONFIG`       | Path of the config file.                                                                                                                                                                  |
| `RANGEFINDER_CONFIG_YAML`  | The config itself, as YAML text, in place of a file. Wins over `RANGEFINDER_CONFIG`; `--config` wins over both.                                                                           |
| `RANGEFINDER_LOG_FORMAT`   | `plain` (the default: lines as they are), `text` (the time and level first) or `json` (one object a line, for a log collector). Every request answered with a 5xx is a line in all three. |
| `RANGEFINDER_STATIC_DIR`   | Where the built web app is. Set in the image.                                                                                                                                             |
| `RANGEFINDER_VERSION`      | Set at build time. Shown by `/healthz` and `--version`.                                                                                                                                   |
| whatever your config names | The secrets: tracker credentials, source control token, webhook address, anything the agent needs, the Confluence account (`documents`), and the store's key (`store.keyEnv`).            |

A person's own Jira token, where moves are on, is never an environment variable and never in this file: each person pastes their own on the Settings page, and it is kept sealed in the store ([moves.md](moves.md)).

## A whole file

```yaml
server:
  host: 0.0.0.0
  port: 4400
modules:
  plan: true
  review: true
  boardSummary: true
tracker:
  kind: jira
  baseUrl: https://your-site.atlassian.net
  projectKey: CLAIM
  auth:
    emailEnv: RANGEFINDER_JIRA_EMAIL
    tokenEnv: RANGEFINDER_JIRA_TOKEN
  statusMap:
    To Do: planning
    In Dev: in-build
    Code Review: in-review
    In QA: in-testing
    Ready for Release: proved
    Done: released
  owningTeamField: customfield_10001
identity:
  kind: trusted-proxy
  header: x-your-proxy-jwt
  jwksUrl: https://your-proxy.example/keys
  issuer: https://your-proxy.example
  audience: rangefinder
sourceControl:
  kind: github
  tokenEnv: RANGEFINDER_GITHUB_TOKEN
  repos:
    - your-org/claims-service
notifier:
  kind: webhook
  urlEnv: RANGEFINDER_CHAT_WEBHOOK
  format: slack
board:
  staleAfterDays: 3
defaultTeam: Claims
```
