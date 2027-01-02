# What your Jira needs

Rangefinder is a lens over Jira. It keeps no statuses, priorities or fields of its own: everything it shows is read from Jira, so anything it cannot show is something Jira does not yet say. This page is for whoever administers the Jira project. It lists what the project needs for each part of Rangefinder to work, what is optional, and what is missing when it is not there.

Nothing here is done by Rangefinder. Change the workflow and fields in Jira, then tell Rangefinder about them in its config ([jira.md](jira.md)). A separate one-off script can do the part of it that Jira's API allows, on a dry run first, and print the config: see [jira-bootstrap.md](jira-bootstrap.md). It is not part of Rangefinder, which never changes Jira's setup. `rangefinder check` reports the gaps it can see: see "Checking" at the end.

## Issue types

There are two ways to lay features, slices and tasks on Jira's issue types, chosen by `tracker.mapping`. Each gives the three names below; a name written in `tracker.issueTypes` wins over it, one at a time.

| Rangefinder | `slice-epic`, the book's (new setups) | `feature-epic` (what a config that names no mapping reads as) | Setting                      |
| :---------- | :------------------------------------ | :------------------------------------------------------------ | :--------------------------- |
| Feature     | Initiative, or none (see below)       | Epic                                                          | `tracker.issueTypes.feature` |
| Slice       | Epic                                  | Story                                                         | `tracker.issueTypes.slice`   |
| Task        | Task                                  | Sub-task                                                      | `tracker.issueTypes.task`    |
| Defect      | Bug                                   | Bug                                                           | `tracker.defects.issueType`  |

**Why the book's layout is different.** The obvious layout (epic for the feature, story for the slice, sub-task for the task) does not work well: in Jira a story, a task and a bug are on the same level under an epic, so a task cannot belong to a story except as a sub-task, and a sub-task cannot be ranked, reviewed and deployed on its own, which a slice's backend and app tasks need. With the slice as the epic, each task has its slice as its parent, a board can group by it, and the epic has a workflow of its own. The cost is the word: in most Jira teams an epic is something large, and here it is a few weeks of work. Say so when you set it up, or people will treat slices as the big containers they are used to. The full reasoning, what changes under each mapping and the options considered are in [design/jira-mapping.md](design/jira-mapping.md).

**Say which one the project uses.** `tracker.mapping: slice-epic`, `feature-epic` or `feature-link` (features are epics, slices are stories, tasks are ordinary tasks tied to their slice by an issue link, `tracker.taskLink`, default "Relates"; the task's Jira parent is its feature epic, and the check reports a missing link type and Rangefinder tasks with no slice link or two; the bootstrap takes `--mapping feature-link` and writes `taskLink`). A config that names neither reads as `feature-epic`, exactly as before the setting existed, and `rangefinder check` (and Settings, Setup check) says so and that a new setup follows the book. It is a setting of the file, like `tracker.issueTypes`. `slice-epic` cannot be used with `tracker.scope.sprints`: an epic is in no sprint, so use `scope.label`, `scope.features` or `scope.jql`.

**A feature with no level above epic.** Jira has a level above epic only on some plans. Where there is none, set `tracker.issueTypes.feature: null`: no feature is read, the Upstream board shows slices only, and no feature can be made from Rangefinder. (The book suggests a field on each epic instead; Rangefinder does not read one yet.)

**What the check says.** It reads the project's issue types, once and read-only, and reports as a problem, naming the setting to change: an issue type the mapping reads that the project does not have; a slice type that is a sub-task; under `slice-epic` a task type that is a sub-task (Jira does not let an epic be the parent of a sub-task) or a slice type that is not at the epic level; under `feature-epic` a task type that is not a sub-task; and a feature type that is not above the slice type. Where Jira does not say a type's level, that part is skipped.

In the rest of this page, "story" means the slice's issue type and "sub-task" the task's, whichever the mapping gives.

A slice is something a user can use when it is released. A task is one change in one repo. A defect is something broken, raised as a ticket of its own: the Team board shows defects in two rows above the slices, and the Release board shows those that are proved or deployed, once `tracker.defects` is set (without it they are not read). Raise a defect as the Bug type, not as a story; a bug raised as a sub-task of a story stays a task of that story. If the project has one story per platform for the same work (an iOS story and an Android story with the same title), keep the titles identical after a fixed prefix and Rangefinder can show them as one slice: see "Stories that are really tasks" in [jira.md](jira.md).

## Statuses

A slice has twelve stages, five of them optional and the upstream board's own. Each Jira status is mapped to one stage in `tracker.statusMap`; several statuses may share a stage. The names are yours: only the meaning matters.

| Stage        | What a slice there means                                                                                                                                                               | Needed?                        | Jira status category |
| :----------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------- | :------------------- |
| `proposed`   | Someone has asked for it. Nothing has been promised.                                                                                                                                   | Optional (upstream)            | To do                |
| `selected`   | The prioritisation session agreed it is worth slicing. While here it is sliced.                                                                                                        | Optional (upstream)            | To do                |
| `sliced`     | Its slices are named and in order. None is promised.                                                                                                                                   | Optional (upstream)            | To do                |
| `committed`  | Sliced, sized as a range, funded, with a needed-by point.                                                                                                                              | Optional (upstream)            | To do                |
| `shaping`    | A team has claimed it, and its designer and technical lead are drawing its screens and solution design. A slice with nothing to design passes through the same day. A defect skips it. | If your workflow has it        | In progress          |
| `specifying` | The slice is shaped; a team is writing what it must do: examples, out of scope, open questions.                                                                                        | If your workflow has it        | In progress          |
| `planning`   | Specified and challenged; the team is planning the tasks and can start. This is what Ready used to be.                                                                                 | If your workflow has it        | In progress          |
| `in-build`   | Being built, reviewed and merged. Cycle time starts at planning, or here where there is no planning.                                                                                   | Yes                            | In progress          |
| `in-testing` | The tester is proving it against its examples, in a test environment.                                                                                                                  | Yes                            | In progress          |
| `proved`     | Proved. Done for the team. Cycle time and throughput stop here.                                                                                                                        | Yes                            | **Done**             |
| `deployed`   | Every part is in production, dark, behind a flag that is off. With the release owner.                                                                                                  | If you deploy ahead of release | Done                 |
| `released`   | Users can use it.                                                                                                                                                                      | Yes                            | Done                 |
| `closed`     | Reviewed against what was expected.                                                                                                                                                    | Optional (upstream)            | Done                 |

`backlog` is also a stage: not ready to start, and Jira says no more than that. It is needed, and it is a To do status.

**Tasks and defects** are not slices, and their workflow has two more stages that a slice does not have: `in-review` (the change is waiting for, or in, review) and `handover` (deployed to the test environment; the engineer walks the tester through it). They also use `planning`, `in-build`, `in-testing`, `proved` and `deployed`, with the same meanings. A task or defect at `proved` is done for the team. A slice is never in review or handover: map those two for the sub-task and bug workflows, and a story that a workflow still puts there reads as In build (review) or In testing (handover).

**Deployed and the Upstream board.** The Upstream board has a Deployed column, between Claimed and Released: a slice whose every part is in production, dark, waiting to be switched on. It draws a slice there only when a Jira status is mapped to `deployed`. With none mapped, a slice whose parts are all in production reads as Proved, so the board draws it in Claimed, and `rangefinder check` says so. Map a status to `deployed` (a status such as "Deployed", "In production, dark") to have the column.

**Done from Proved on.** Proved, Deployed, Released and Closed are in Jira's **Done** category. Everything from Shaping to In testing is **In progress**. Proved is the team's done; the rest of the Done statuses are the release owner's.

**The old ids still read, and are not a mode.** A config written for the earlier stages needs no change to keep working. They are aliases, read one way only:

| Old id                         | Read as      | For                                                            |
| :----------------------------- | :----------- | :------------------------------------------------------------- |
| `ready`                        | `planning`   | a slice; a task or defect keeps `ready` as its Planning column |
| `ready-for-release`            | `proved`     | everything                                                     |
| `in-release-testing`           | `proved`     | everything: it is not `deployed`                               |
| `in-review`                    | `in-build`   | a slice only                                                   |
| `handover`                     | `in-testing` | a slice only                                                   |
| `being-shaped`, `being-sliced` | `selected`   | everything                                                     |

`in-release-testing` is read as `proved`, not `deployed`, because it did not mean that every part is in production. Where your workflow had a status for that, map it to `deployed` yourself. Two things follow from it:

- **Two statuses of one stage may ask which transition.** If "Ready for Release" and "Release Testing" are both mapped to `proved` (the old ids, left as they were), a move into Proved offers both and the person is asked to choose between them by name, as with any two statuses of one stage. Map the second to `deployed`, or merge them in Jira, to stop being asked.
- **A defect in the old Release Testing status now shows on the Team board, at Proved**, where before it was only on the Release board. It is counted in the Proved column, and on the Release board it sits in the Proved column too, not in Deployed. Map the status to `deployed` to have it where it was.

### The default `tracker.statusMap`

Rangefinder has no built-in map: a status that is not listed is reported, never guessed. The starting point in [config/example.jira.yaml](../config/example.jira.yaml) is:

```yaml
tracker:
  statusMap:
    Backlog: backlog
    # Proposed: proposed        # the upstream stages, optional
    # Selected: selected
    # Sliced: sliced
    # Committed: committed
    # Shaping: shaping          # optional
    # Specifying: specifying    # optional
    To Do: planning
    Ready for Dev: planning
    In Dev: in-build
    Code Review: in-review # tasks and defects; a slice reads as in build
    Handover: handover # tasks and defects; a slice reads as in testing
    In QA: in-testing
    Ready for Release: proved
    Release Testing: deployed
    Released: released
    Done: released
    # Closed: closed
```

Three points that matter more than the names:

- **Proved is done.** Put that status in Jira's "Done" category. If it sits under "In progress", Jira treats finished work as unfinished: it rolls over at the end of each sprint and distorts Jira's own charts. Rangefinder does not read the category, only the status you map, so this is for Jira's sake, not the boards'.
- **A stage with no status is an empty column.** If no Jira status means "planning", nothing can ever show under Planning. That is fine if your workflow has no such step: `rangefinder check` lists the stages nothing is mapped to, so that it is a choice and not an accident.
- **Keep statuses few.** Each should mean something a person would act on differently. Two statuses that lead to the same behaviour can share a stage, or be merged in Jira.

**A Jira that cannot say Planning, Shaping, Specifying or Proved.** Not every workflow has a status for each, and that is not wrong. `rangefinder check` says what reads in their place and what it costs, as it does for Sliced:

- With no Shaping status, "a claimed slice reads as the stage before it that has a status or a label (or as Specifying, if that has one), and the Shaping column of the Team board stays empty". A project that has not yet added the status loses only that column.
- With no Specifying status, "a slice that is being specified reads as the stage before it that has a status or a label, and the Specifying column of the Team board stays empty".
- With no Planning status (nor Ready), the slice reads as the stage before it, the Planning column and its limit stay empty, and the cycle time starts when work in build starts instead. The report says how many slices were measured that way.
- With no Proved status (nor Ready for Release), "a slice that has passed its testing reads as In testing until it is deployed or released, and the throughput and the cycle time, which end at Proved, cannot be counted".

Shaping and Specifying have no work-in-progress limit of their own and no column of the morning summary yet: they are columns on the Team board, held together by the shaping limit (`board.shapedLimit`, one).

### Statuses that are not stages

- **A bin** ("Won't do", "Bin"): list it in `tracker.ignoreStatuses`. Its tickets are left out altogether.
- **Blocked** ("Blocked", "On hold"): prefer a link or Jira's flag (below) to a status, because a status cannot say where the ticket was when it was blocked. If the workflow has such a status, list it in `tracker.blockedStatuses`; its tickets are shown as blocked at `tracker.blockedStage`.

### The upstream board's stages

The book's upstream board has eight columns in two sections of four, and Rangefinder's Upstream board (`/upstream`) is exactly those:

| Column    | In the book's words                                                   | Rangefinder's stages                                                      |
| :-------- | :-------------------------------------------------------------------- | :------------------------------------------------------------------------ |
| Proposed  | Asked for. Nothing has been agreed.                                   | `proposed`, and `backlog`                                                 |
| Selected  | Agreed worth slicing. While here it is sliced.                        | `selected` (older files say `being-shaped` or `being-sliced`: still read) |
| Sliced    | Its slices are named and in order. None is promised.                  | `sliced`                                                                  |
| Committed | A slice sized as a range, funded, with a needed-by point.             | `committed`                                                               |
| Claimed   | A team has taken the slice. It stays until its last part is deployed. | `shaping`, `specifying`, `planning`, `in-build`, `in-testing`, `proved`   |
| Deployed  | Every part is in production, dark: ready to switch on.                | `deployed`                                                                |
| Released  | Users can use it.                                                     | `released`                                                                |
| Closed    | Reviewed against what was expected, and a decision made.              | `closed`                                                                  |

Proposed, Selected, Sliced and Committed are the board's Discovery section; Claimed, Deployed, Released and Closed its Delivery section, with a row for each team. A feature (an epic under `feature-epic`, the type above an epic under `slice-epic`) is a card in Proposed and Selected only, and its stage is read from the epic's status through the same `tracker.statusMap`; once it is sliced its card is gone and each of its slices is a card in Sliced.

**A Jira with no Deployed status.** Deployed is the column the release decision is made from, and it needs a status of its own to be drawn: a slice whose every part is in production but not yet switched on, with the status that means that mapped to `deployed`. Where the workflow has no such status, the slice stays at Proved, which the board draws in Claimed, and `rangefinder check` says so. Nothing is invented from flags or labels. A deployed slice does not count against anything on the upstream board: there is no limit on Claimed here.

Five of those stages are new to most workflows. Which of them a slice is at is Jira's to say: Rangefinder never keeps it.

**The statuses to add.** The clearest way is a status for each, in the workflow of the issue type that is a slice (Story, by default):

| Status to add (any name) | Map it to   | Where in the workflow                                     | Jira status category |
| :----------------------- | :---------- | :-------------------------------------------------------- | :------------------- |
| Proposed                 | `proposed`  | where a new story starts                                  | To do                |
| Selected                 | `selected`  | after Proposed                                            | To do                |
| Sliced                   | `sliced`    | after Selected                                            | To do                |
| Committed                | `committed` | after Sliced, before the status that means ready to start | To do                |
| Closed                   | `closed`    | after the released status                                 | Done                 |

```yaml
tracker:
  statusMap:
    Proposed: proposed
    Selected: selected
    Sliced: sliced
    Committed: committed
    Closed: closed
```

With a Proposed status, an existing "Backlog" status can stay mapped to `backlog` (it shows under Proposed, as work nobody has said more about) or be retired. Add only the statuses you will use: each of the five is optional, and one that is missing leaves its column empty (or, for Proposed and Committed, holding only what is at `backlog` and `ready`). Where Jira cannot say `sliced`, a sliced slice reads as Selected and the Sliced column stays empty; `rangefinder check` says so.

**Committed is where a needed-by point belongs.** The book's Committed is a promise: the slice has been sliced, sized as a range, funded, and has a point by which it is needed. Moving a story to Committed in Jira should mean all four are true, and the needed-by point and the size are best recorded on the story then (a due date and an estimate field, say). Rangefinder shows the needed-by point where a slice card has one ([slicing.md](slicing.md)); it does not read the size or the funding from Jira: it shows that the slice is committed, not how big.

**When the workflow cannot be changed: labels.** Some projects share a workflow they do not own. A label can then say the stage: set `tracker.stageLabels` to a label name for any of the five, and put that label on the story. A label only refines what the status says: it can move a story that has not started forward among backlog, proposed, selected, sliced and committed, and can mark a released story closed. It cannot put work into delivery, take it out, or move anything backwards, so a label left on a story after work starts does no harm. "Stages said by a label" in [jira.md](jira.md) has the rules and an example. A status is still better where you can have one: it shows on Jira's own board, it has a history, and nobody has to remember two things.

**The limits on the board.** The book puts a limit of one or two features in Selected, and a slice limit for each team, which lives on the team's own board and not on the upstream one. Those are `board.selectedLimit` and `board.claimedLimit` (for each team) in Rangefinder's config ([board.md](board.md)); Jira needs nothing for them.

**Closed.** A slice is closed when someone has looked at what it did against what was expected of it. Like released work, it stays on the boards for `board.releasedWithinDays` after Jira last updated the ticket, then drops off.

## Fields

| What              | In Jira                                                                                                                    | Setting                                                          | Without it                                                                                                                                                                                                                                                                                                                              |
| :---------------- | :------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owning team       | One field on every slice, task and defect that names the team. One field, not a mixture of sprints, labels and components. | `tracker.owningTeamField` (the field's id)                       | No team filter; every team sees everything. A claim writes this field, so the person's own Jira account needs permission to edit it, and the field must offer the team's name as a value, be a text field, or be Jira's own Team field with each team's id under `tracker.teamIds`. Optionally `tracker.sliceOwnerField` for the owner. |
| Order of priority | Jira Software's Rank: the order of the backlog, changed by dragging. Nothing to add.                                       | Found automatically; `tracker.rankField` if the site has several | The Upstream board is in key order and says so.                                                                                                                                                                                                                                                                                         |
| Blocked by        | An issue link on the blocked ticket, by default the one shown as "is blocked by".                                          | `tracker.blockedByLinkName`                                      | Blockers held only in a status or a comment are not seen.                                                                                                                                                                                                                                                                               |
| Flag              | Jira's "Flagged" field (the impediment flag).                                                                              | `tracker.flaggedField` (the field's id)                          | Flags are ignored.                                                                                                                                                                                                                                                                                                                      |
| Repo              | A label on each task naming its repo, such as `repo:org/name`.                                                             | `tracker.repoLabelPrefix`                                        | Tasks are not tied to a repo: the Release board cannot group by repo, and reviews cannot be matched to tasks.                                                                                                                                                                                                                           |
| Feature           | The slice's parent: an epic under `feature-epic`, the type above it under `slice-epic`.                                    | none                                                             | The slice shows under "No feature".                                                                                                                                                                                                                                                                                                     |
| Priority          | Jira's Priority field on every defect. Decide which priority names mean "fix first".                                       | `tracker.defects.urgentPriorities` (default Highest, High)       | With no priority on a defect it is never urgent: it shows under "Other defects".                                                                                                                                                                                                                                                        |

| Release | Jira's **Fix version** on every story, sub-task and defect that goes out in a release. Versions belong to the project. | none; `modules.release` turns the reading on | No release can be shown: the release pages are empty. |
| Dark | A label on a ticket whose change is merged and inactive: on a sub-task, or on the story when the whole slice is behind a flag. | `release.darkLabel` (default `dark`) | Nothing is shown as dark, and such work is listed under "Needs attention" in a release. |

Rangefinder still takes order from Rank, not Priority. Priority is read on defects only, and only to decide which of the two defect rows a defect is in: the names in `tracker.defects.urgentPriorities` are urgent, whatever their letter case. Use the names your site shows in the Priority field; a site that has renamed them (P1, Blocker) lists its own.

## Fix versions and the dark label

Only with `modules.release` on ([release.md](release.md)).

- **A release is a fix version** of the configured project. Create the version in Jira (Project settings, Releases) and set **Fix version** on each ticket that goes out in it: the story when the slice completes in that release, a sub-task when that change ships in that build, a defect when it is fixed there. Sub-tasks of one story can carry different versions: that is how the parts of a slice ship dark on different schedules.
- Give the version a **release date**. Rangefinder lists the versions not yet released, and those released in the last 90 days by that date; a released version with no date is not listed. Archived versions are never listed.
- To have the technical change log list the commits between two tags, put a line in the version's **description**: `compare: owner/name v1.2.0...v1.3.0`. One line per repo, at most five.
- **The dark label** is added by whoever merges a change that is inactive, and taken off by whoever switches it on. Rangefinder reads it and never changes it. Labels are matched without regard to letter case.
- Rangefinder never marks a version released, and never changes a ticket's fix version. Those stay Jira's.

It makes three kinds of request for this, all reads: the project's versions (`GET /rest/api/3/project/{key}/version`), the issues carrying a version (`fixVersion = <id>`), and which of some issues carry the label. A version is only ever searched for after it has been found among this project's own.

## Releases and deployments

Only with `modules.release` on ([release.md](release.md)).

- **A release is an issue of its own.** Create an issue type for it (for example "Release") and name it in `tracker.releases.issueType`. Link each slice it holds to it with a link type named in `tracker.releases.linkType` (its name, or its outward or inward wording). Its needed-by day is a date field (`neededByField`) or a label with a prefix (`neededByLabelPrefix`); its owner a field (`ownerField`) or a label (`ownerLabelPrefix`). Rangefinder reads it. It never moves it.
- **A deployment is a fix version.** Set it as before. Where one fix version holds more than one deployment, name each ticket's deployment in a text field (`tracker.deployment.field`) or a label (`tracker.deployment.label`, this prefix then the name). Without either, a fix version is one deployment, and the board says so.
- **A site whose fix versions mean a release users see** sets `release.deploymentMeaning: release`.
- Rangefinder keeps the release's flag steps and decision in notes on the release's own issue. That needs `tracker.writes.enabled` as for every note.

## Sprints and boards

Rangefinder does not need sprints. If the team keeps them, the list can be narrowed to a board's current, upcoming and last few closed sprints (`tracker.scope.sprints`, in [jira.md](jira.md)). That needs:

- a Scrum board (a Kanban board has no sprints), and its id: the number after `/boards/` in its address;
- every ticket being worked on to be **in a sprint**. A ticket in no sprint is not listed, however active it is, unless `orJql` lets it through.

## Permissions

The account Rangefinder signs in as needs to browse the project (which is also what lets it see the project's versions) and, for `tracker.scope.sprints`, to see the board. It needs to add comments and create sub-tasks only if `tracker.writes.enabled` is on. A dedicated account is best. It is never used to move a ticket, so it needs no permission to.

## For moving work

Only if `tracker.moves` is switched on ([moves.md](moves.md)). People then move their own work from the boards, each with their own Jira account, and Jira decides what each may do.

**Transitions between the mapped statuses.** A card can be moved to a column only if the workflow has a transition from the issue's current status to a status mapped to that column's stage. Rangefinder makes nothing up: no transition, no move, and the page says "Jira's workflow offers no such move for you from here."

| To move between                                                | The workflow needs a transition                                                        |
| :------------------------------------------------------------- | :------------------------------------------------------------------------------------- |
| any two columns of the Team board                              | between the statuses mapped to those two stages, in the direction of the move          |
| Proposed, Selected, Sliced and Committed on the Upstream board | between the statuses mapped to them; or none at all where labels say the stage (below) |
| Proved, Deployed and Released                                  | between the statuses mapped to them                                                    |
| Released and Closed                                            | between the two statuses; or none where a label says closed                            |

- The simplest workflow for this is one where every status can be reached from every other ("All" transitions). A stricter workflow works too: people are then offered only the moves it allows.
- **Names in the config are the site's own.** `tracker.statusMap`, the issue types and the defect type are written in the names the account in `tracker.auth` is shown. People whose Jira is set to another language are moved by ids, so their language does not matter; the configured account's does.
- **Keep those transitions free of screens and required fields.** A transition that opens a screen, or requires a field (a resolution, say), is never attempted from Rangefinder: the page says the move must be made in Jira. Set a resolution with a post function on the transition if Jira's reports need one. A transition whose condition or validator refuses the person is said as the workflow's refusal, with a link to the issue.
- **One transition between two statuses** where you can. Where several transitions lead to statuses of the same stage, the person is asked to choose between them by name.
- **The workflows of all three issue types.** Stories, sub-tasks and defects are each moved by their own workflow.
- **The platform stories of one slice should share a workflow.** With `tracker.platformStories`, a slice shown from several stories moves its stories together (those the direction of the move is for), and none is changed unless every story that is to move can make the move ([moves.md](moves.md), "A slice shown from several stories"). Where the iOS, Android and web stories are of one issue type in one workflow, what one can do they all can. Where they are not (a different workflow for one platform's stories, a transition one of them lacks, a screen on one of them, a status of one that `tracker.statusMap` does not name), a move may be refused for that one story, and so for all: the page lists each ticket with its reason, and the move is made in Jira. Where their workflows offer different transitions to the same stage, the person is asked to choose once for each lot of stories that are offered the same ones.
- **Everyone who moves a slice needs to see all its stories.** A story the person's account cannot browse refuses the move of the whole slice, before anything is changed.
- **Stages said by a label** (`tracker.stageLabels`) need no transition when the story is already in a status the label can refine: the label is added and the other stage labels are removed. People need the Edit issues permission for that.

`rangefinder check` cannot see any of this: which transitions exist depends on the issue's status and on who is asking. Jira is asked, as the person, when they try.

**Rank needs Jira Software.** Reordering on the Upstream board uses Jira Software's agile API and the Rank field its boards keep. A site without Jira Software has no rank, and the board is then in key order with nothing to reorder.

**What a personal token carries.** An Atlassian API token has no scopes of its own: it can do whatever the account it belongs to can do. So what a person can move is what their account's project permissions allow:

| To                                          | Their account needs |
| :------------------------------------------ | :------------------ |
| see the issue at all                        | Browse projects     |
| move a card to another column               | Transition issues   |
| have a stage's label set, or set a priority | Edit issues         |
| reorder by rank                             | Schedule issues     |

A person without one of these is told "Jira did not allow it: your account does not have the permission there." Nothing is retried with any other account.

## Automations worth having in Jira

These are Jira's to do, not Rangefinder's. They keep the board honest with no one remembering:

- When a release is marked released, move its tickets to the released status, and take the dark label off what it switched on.
- When a sub-task is merged behind a flag that is off, add the dark label, so nobody has to remember to.
- When a defect is created with no owning team, flag it so someone routes it the same day. Rangefinder shows such a defect on every team's board as "No team: needs routing" until it has one, whatever its sprint.
- When a ticket enters a done status, set its resolution, so Jira's reports count it.

## Checking

Run `rangefinder check` after any change. Under the tracker it says:

- which stages no Jira status is mapped to (with, for Specifying, Planning and Proved, a line each saying what reads in their place and what it costs, as above), and, on a line of their own, which of the optional upstream stages neither a status nor a label says ("Optional stages with no status or label: ...");
- every Jira status that is not mapped, with how many tickets it hides and the lines to paste into `statusMap`;
- whether Rank was found, and from which field;
- which sprints are in scope, when the scope is by sprints;
- how many slices were read in flight and released lately;
- how many defects were read and how many are urgent, or that defects are not read because `tracker.defects` is not set.
- for each of the book's three automations (close tickets on release; flag a defect with no team; record when resolved) whether the tracker appears to have it. Rangefinder performs none of them. For Jira this always reads "could not be read", with why and what to look for by hand: Jira's automation rules are not readable at the site's own address with an API token, and Rangefinder never says "there" or "missing" on a guess.
- under "Adoption", whether the status mapped to Proved is in Jira's done category (read from the project's statuses, read-only, once), and the share of slices with no owning-team value. Advice only, each with a "To fix:" line.

With `modules.release` on, under "Proof and release" it says the flag level and where a slice's evidence must be complete, the dark label, who may record a decision, whether anything can be kept, and how many releases it could read.

Under "Settings and store" it says whether moving work is on, how people connect and how many have. It does not check the workflow's transitions: those are not known until a person tries a move.

None of this has yet been run against a real Jira site: see "Not yet proved" in [jira.md](jira.md).

## What a claim writes

A claim is made as the signed-in person, with their own Jira connection, so Jira must let that person edit the owning team field. The slice owner is written as the person's display name, as text: to the field named by `tracker.sliceOwnerField` if it is a plain text field, otherwise as a comment on the ticket. It is not an account id, and a user-picker field is not supported (the claim would be refused by Jira). A team already set is shown and never written over, and an owner already in the owner field is not written over. The tracker is not asked who set an existing team or when, so the refusal says that. A slice that is already started is not claimed again, and where another team holds it, the refusal names that team. A claim made again after part of it was made (the status failed, or one story of several) goes on from there: the owner is not said in a second comment if the signed-in person's own comment among the newest 50 already says it, and stories already started are passed over.
