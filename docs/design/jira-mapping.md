# How features, slices and tasks lie on Jira's issue types

Status: the setting `tracker.mapping` is built (option c below, with the default for a new setup following the book). The release meaning is not changed: it is waiting for the owner.

## Needs the owner

**1. The book and the app say different things about what a Jira fix version is.**

- The book's glossary: "Release. To make something available to users. As a noun, one or more slices switched on for users together, by one business decision with one owner. Releases are independent of one another and named, not numbered. In Jira, a fix version."
- The book's appendix on the boards: "Jira's fix version is usually used for whatever went out in a deployment. Here it is the release, because that is what Jira means by it." The deployment "does not need a field anyone sets by hand": the pipeline records it on each task and defect as it assembles the deployment. "Do not use one field for both, deployments on tasks and releases on slices: each project has one list of versions, and "Backend 14" next to "Claims pilot" is one word with two meanings."
- The app today (the owner's earlier decision: "a Jira fix version is a deployment; no old release behaviour kept"): with `release.deploymentMeaning: deployment` (the default) a fix version is a deployment, and a release is a separate issue type (`tracker.releases`) with the slices linked to it. See [release.md](../release.md) and [jira-setup.md](../jira-setup.md), "Releases and deployments".

This is the same concept (what a fix version means), so it is a flat contradiction and **nothing was changed**. A site can already read it the book's way with `release.deploymentMeaning: release`, which the code keeps.

Proposal, for the owner to accept or refuse:

1. Make the book's reading the default for **new** setups, as with the mapping: a fix version is a release, set on the slice (and on a defect only where its fix belongs in release notes). A config that names `release.deploymentMeaning` keeps it; one that names nothing keeps `deployment` until the owner flips the default, exactly as `tracker.mapping` does.
2. Record a deployment on each task and defect as the book says, not in the fix version. The pieces exist: the read-only deployments source from GitHub or GitLab ([deployments.md](../deployments.md)) knows what went out and when, and `tracker.deployment` (a text field, or a label with a prefix) is where a ticket's deployment is named. What is missing is the app reading a ticket's deployment from that field to draw the Deployment board when the fix version is a release. Today the board matches a deployment to a fix version by the ref being the version's name.
3. Decide what happens to the release issue type (`tracker.releases`). The book has no such type: the release is the version, with a name, a date and a description. Keep it as an optional record (the flag, the decision and the documents live there), or fold those back onto the version and the slices, which is the older behaviour that `deploymentMeaning: release` still has.

Until then the app's documents say "a deployment is a fix version" and the book says the opposite. Nothing in the code or the other docs was changed for this.

**2. Whether to flip the default of `tracker.mapping` for configs that name nothing.** Today they read as `feature-epic` (Epic = feature, Story = slice, Sub-task = task) and the check says so on every run. Flipping it would change what every existing install reads on upgrade, so it is the owner's to do, in one line (`mapping`'s default in `packages/adapter-jira/src/config.ts`), after the installs have named theirs. Nothing here flips it.

**3. A feature held as a field on the epic.** The book's answer for a plan with no level above epic is a field on each epic. This is not built: `tracker.issueTypes.feature: null` says there is no feature type and no feature is read, so the upstream board shows slices only. Reading a field on the epic as the feature needs a field id setting and a place to show a feature that has no ticket of its own. Say if it is wanted.

## What the book says

From the appendix "Setting up the three boards" (the draft of 18 December 2026).

The ticket types, with Jira's name for each:

| Type    | What it is                                              | In Jira                                                                       |
| :------ | :------------------------------------------------------ | :---------------------------------------------------------------------------- |
| Feature | A family of slices, named on the roadmap                | A level above epic, where your plan allows one; otherwise a field on the epic |
| Slice   | A version that works end to end, the unit of commitment | Epic                                                                          |
| Task    | A technical piece that is deployed by itself            | Story or task: pick one and use it everywhere                                 |
| Defect  | Something that does not work as agreed                  | Bug                                                                           |

"Tasks belong to a slice, and slices to a feature. A defect is linked to what it affects."

Why the obvious mapping fails: "The obvious mapping is epic for the feature, story for the slice and task for the task. It does not work. In Jira, stories, tasks and bugs are on the same level, under an epic, so a task cannot belong to a story. The two ways round that both fail. Making tasks sub-tasks ties each one to its parent, when a task needs to be ranked, reviewed and put in a deployment of its own: a slice's backend and app tasks go out on different trains. Linking tasks to stories leaves Jira with no simple way to ask which slice a task belongs to, because a link is not a parent."

What it recommends: "Making the slice the epic avoids both. Each task has its slice as its parent, so a board can group by it, and the epic has a workflow of its own for the upstream board. The cost is the word. In most Jira teams, an epic is something large, and here it is a few weeks of work. Say so when you set it up, or people will treat slices as the big containers they are used to."

The hierarchy limit: "A level above epic is available only on some Jira plans. Where there is none, record the feature as a field on each epic, and use the roadmap to show the feature's progress."

Workflows: features and slices share one workflow; a feature uses the first three stages and then goes to Closed; the upstream board shows a feature only in Proposed and Selected.

Fields: the release is "Release (in Jira, fix version)" on the slice, set when the slice is committed; the deployment is a field on a task or a defect "set by the pipeline as it assembles each deployment, or taken from the deployment information it reports to the tool".

## What the app did

- Defaults: `tracker.issueTypes` was Epic = feature, Story = slice, Sub-task = task, written as a default of the setting (docs/jira-setup.md, docs/design/design.md "Default tracker mapping", docs/jira-bootstrap.md, `packages/adapter-jira/src/config.ts`).
- Every read and write went through those three names: the searches (`issuetype = ...`, `parent IN (...)`), the feature of a slice (its parent, when the parent is of the feature type), the tasks of a slice (the issues of the task type whose parent is the slice), the task made for an approved plan (the task type, with the slice as `parent`), the authoring of a feature and a slice, moves (the kind of each issue type), and the release page's kind of each ticket.
- Because it went through names, a site could already write `issueTypes: { feature: Initiative, slice: Epic, task: Task }` and get most of the way. What did not work: nothing told a person it was a different layout, a project with no level above epic had no way to say so, a scope by sprints silently found no slice (an epic is in no sprint), the check never looked at what the project's issue types allow, and the bootstrap only knew the classic names.

## The options

**a. Keep the classic mapping and document the difference.** No risk. But the book's own setup advice then does not work out of the box, the recommended layout is a hand-written list of three names, nothing checks that the project can do it, and the bootstrap keeps setting up the layout the book says fails.

**b. Make slice = epic the default for new setups and keep the old mapping selectable by config.** The right default for a new setup. If done as a changed default of `tracker.issueTypes`, it silently changes every existing config that names nothing, which breaks the rule that nothing changes for an existing install.

**c. Support both per project through a mapping setting, and make `check` report which one a project uses.** One setting, `tracker.mapping`, with two values, and a config that names it never changes meaning. Where it is absent the project reads as it always did.

**Recommended and built: c, with the default for a new setup following the book (b's default, reached through c).** The bootstrap and the example config name `slice-epic`; a config that names nothing reads as `feature-epic` and the check says so each time, with the words "A new setup follows the book". The owner can flip the unnamed default later in one line, once installs have named theirs.

## The setting

```yaml
tracker:
  mapping: slice-epic # or feature-epic; absent reads as feature-epic
  issueTypes: # optional: a name written here wins over the mapping's, one at a time
    feature: Initiative # null: the project has no level above epic, and no feature is read
    slice: Epic
    task: Task
```

| Mapping        | Feature    | Slice | Task     |
| :------------- | :--------- | :---- | :------- |
| `feature-epic` | Epic       | Story | Sub-task |
| `slice-epic`   | Initiative | Epic  | Task     |

It is a **tier 1 setting** (the file), like `tracker.issueTypes`, which it only chooses defaults for: the issue types decide what a move and a created task write to Jira, so an admin's session does not change them ([settings.md](../settings.md)). The tier 2 list and its count are unchanged.

Refused when the file is read: `slice-epic` with `tracker.scope.sprints` (an epic is in no sprint, so a scope by sprints would find no slice; use `scope.label`, `scope.features` or `scope.jql`); a slice type that is also the task type; and every existing rule that one issue type is one kind of thing, now checked against the names the mapping gives and not only the ones written.

## What each part does under each mapping

- **Board walk** (what the Upstream, Team and Release boards read). Slices are the issues of the slice type, tasks are the issues of the task type whose parent is a slice, a slice's feature is its parent when the parent is of the feature type. Under `slice-epic` the searches say `issuetype = "Epic"` for slices and `issuetype = "Task"` for tasks, and the same sample project gives the same slices, features, tasks and stages under both mappings (a test walks both). A slice and a task are the same kinds of card; only the Jira words differ. Defects are unchanged: a Bug is a defect, and one that is a standing issue (not a sub-task) under an epic is still a defect, not a task.
- **Plan task creation.** The task is created as the task type with `parent` set to the slice's key: `Sub-task` under a story today, `Task` under an epic under `slice-epic`. The request is the same six fields. Jira Cloud accepts a parent of an epic for a standard issue type and refuses an epic as the parent of a sub-task: the check says so before anyone tries (below). Written from memory of Jira Cloud's v3 API and not run against a real site.
- **Authoring** (a feature, then a slice under it). Unchanged in shape: the feature is the feature type, the slice is the slice type with the feature as `parent`. With `feature: null` no feature can be made and the call is refused as "not a feature".
- **JQL.** Everything is built from the three names, so the queries follow the mapping. The one hard case is sprints: with `slice-epic` the slices are epics and are in no sprint, so a scope by sprints is refused (above). A scope by `features` is `parent IN (...)` on the slice, which is an initiative under `slice-epic`, and still works. On Jira Cloud the `parent` field is used for both levels; the older Epic Link field is not.
- **Features.** The roadmap's list of features is a search for the feature type. With `feature: null` it is empty and no search is made.
- **The check and the Setup check** (the same report). They say which mapping the project reads by, and whether it is named or only the default: "Issue type mapping: slice-epic (tracker.mapping), ..." or "Issue type mapping: feature-epic, because tracker.mapping is not set ... A new setup follows the book (slice-epic): name tracker.mapping to say which this project uses." They then read the project's issue types (one read-only request: `GET /rest/api/3/project/{key}?expand=issueTypes`, shape from memory, with `hierarchyLevel` where Jira gives it) and report as a problem, naming the setting to change: a type the project does not have; a slice type that is a sub-task; under `slice-epic` a task type that is a sub-task (Jira does not let an epic be the parent of a sub-task) or a slice type that is not at the epic level; under `feature-epic` a task type that is not a sub-task under a story; and a feature type that is not above the slice type. Where Jira does not say a type's level, that part is skipped. A read that fails is a line, never a problem.
- **The bootstrap** (the `jira-bootstrap` package). `--mapping slice-epic` (the default for a new setup) or `feature-epic`. Step 2 looks for Initiative (optional, since a level above epic cannot be added by the API and is a plan matter: absent, it writes `feature: null` and says why), Epic, Task and Bug; step 8 makes sample issues in that shape (an initiative, two epics under it, a task under one epic, a bug); the config fragment always writes `mapping:` so a config says what it reads by. A missing Epic or Task is "add by hand", as a missing Story was.

## Jira Server and Data Center, Azure Boards

- **Jira Server** keeps its own config and is not changed. It links a story to its epic with the Epic Link field, not a parent, and reads tasks as sub-tasks by `parent`. The book's layout there would put the tasks under an epic by Epic Link, which that adapter does not read; so `mapping` is not a setting of `jira-server`, and the classic names stay. Naming `tracker.issueTypes` there can still point the three names elsewhere. If the owner wants the book's layout on Server, it is a separate piece of work (the task search by Epic Link).
- **Azure Boards** needs none of this: its work items nest by parent and child as Epic, Feature, User Story, Task, so a task belongs to a story natively. The adapter's defaults (`feature` = Feature, `slice` = User Story, `task` = Task) already are the book's layout in its own words. [azure-boards.md](../azure-boards.md).

## Existing installs

- A config that names `tracker.issueTypes` and no `mapping` reads exactly the names it wrote, for each of the three it wrote, and the others from `feature-epic`. Nothing changes. The check adds two lines saying so.
- A config that names nothing reads Epic, Story, Sub-task, as before.
- A config that already uses the book's layout by hand (`feature: Initiative`, `slice: Epic`, `task: Task`) keeps working, and can add `mapping: slice-epic` to say so; the check starts reporting what the project's types allow.
- No stored value is read or written: the setting is in the file only.
- The default for a config that names nothing stays `feature-epic` until the owner flips it (item 2 at the top).
- One change that is not behaviour: the example config (`config/example.jira.yaml`) and the bootstrap's output now name `slice-epic`, so a new setup copied from either follows the book. The other example files still name their own issue types and are untouched.
- The upstream board's message for a feature with no status now says "its ticket" and not "its epic", since the feature is not an epic under `slice-epic`.

## Not done, and not verified

- Features as a field on the epic (item 3 above).
- Jira Server and Data Center under the book's layout (above).
- Nothing was run against a real Jira. The project issue types request, the `hierarchyLevel` values (-1 sub-task, 0 standard, 1 epic, 2 and up above it) and a standard issue with an epic as its `parent` are written from memory of Jira Cloud's API and tested only against the stand-in.
- Team-managed projects: the epic level is fixed there, and a level above it is a plan matter; the bootstrap says by hand what it cannot do.
- A team that holds one story per platform (`tracker.platformStories`) is a classic-layout notion. It is not refused under `slice-epic`, but it groups the slice-type issues, which are epics there, and has not been thought through for that layout.

## A third mapping: features as epics, slices as stories, tasks tied to their slice by a link (`feature-link`)

Proposed 2 Jan 2027, at the owner's request. Built (RAN-112) except what "Not built" below lists.

**Why.** Many teams find "epic = feature, story = slice" the natural reading. Jira does not let a task be a child of a story (stories, tasks and bugs share one level), and a sub-task cannot be ranked, reviewed or deployed on its own. The book therefore makes the slice the epic. This option keeps the natural reading and ties each task to its slice by an issue link instead of a parent, and the app supplies the grouping Jira's boards cannot: the app reads the links and builds the slice view, roll-up and task lists itself.

**The layout.**

| Thing   | Jira type                                  | Parent or link                                                                                |
| :------ | :----------------------------------------- | :-------------------------------------------------------------------------------------------- |
| Feature | Epic (or Initiative where the plan has it) | none                                                                                          |
| Slice   | Story                                      | parent: its feature epic                                                                      |
| Task    | Task                                       | a link of a configured type to its slice; its Jira parent is left alone (or the feature epic) |
| Defect  | Bug                                        | linked to what it affects, as today                                                           |

Tasks and slices can have different workflows (Jira attaches workflows to issue types), which is what the book's two workflows need.

**Setting.** `tracker.mapping: feature-link`, plus `tracker.taskLink` (a link type name, default "Relates"; the bootstrap proposes a dedicated "is part of" / "has part" type). Tier 1, like the other mapping settings.

**Where the adapter changes** (`packages/adapter-jira`):

- `config.ts`: a third `ISSUE_MAPPINGS` entry, its issue type defaults, `taskLink`, and the scope rules (a story is in a sprint, so sprint scope stays allowed).
- `jira-tracker.ts` `listTasksFor` (about line 1257): today it searches `parent IN (slices)`. With links it reads `issuelinks` of the asked slices, or searches `issue IN linkedIssues(KEY, "<taskLink>")` per slice in groups, then checks each task links to exactly one asked slice. The same change is needed wherever tasks are counted under a slice (the feature story counts near line 462 are feature to slice and stay on `parent`).
- `jira-tracker-writer.ts` `#createTask` (about line 583): write an issue link to the slice instead of `parent`. If the link fails after the task exists, report the task as created but unlinked, and the Setup check lists it.
- `issue-type-check.ts` (the Setup check): under `feature-link` the task type may not be a sub-task; the link type must exist; a task with no slice link, or with two, is a problem; a slice type must sit directly under the feature.
- Not built: the Setup check does not yet report a task with no slice link or with two, and `packages/jira-bootstrap` does not yet know `--mapping feature-link`. Intended for the bootstrap: `--mapping feature-link`, creating the link type where the API allows it and writing `taskLink` into the fragment.
- Web: the Jira panel's mapping choice gains the option (Connections).

**Limits, stated plainly.**

- Jira's own boards still cannot group tasks by slice; the app's boards do. A Jira board can filter by a saved query per slice.
- Reading links costs extra requests (links come with the issue, but a search by link is one query per group of slices). The task list may need the same cut-off and grouping the parent search has.
- A task moved to another slice by changing the link is seen on the next read; nothing caches it.
- Jira Server and Data Center: issue links exist there, so it should work, but it is untested like the rest.

**Not included.** Converting an existing project between mappings; a hand-made slice field; changing what the book says.

**Needs the owner.** The default link type (existing "Relates", or a new dedicated one), and whether the task's Jira parent should be left empty or set to the feature epic.
