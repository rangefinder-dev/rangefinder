# What your Jira needs

Rangefinder is a lens over Jira. It keeps no statuses, priorities or fields of its own: everything it shows is read from Jira, so anything it cannot show is something Jira does not yet say. This page is for whoever administers the Jira project. It lists what the project needs for each part of Rangefinder to work, what is optional, and what is missing when it is not there.

Nothing here is done by Rangefinder. Change the workflow and fields in Jira, then tell Rangefinder about them in its config ([jira.md](jira.md)). `rangefinder check` reports the gaps it can see: see "Checking" at the end.

## Issue types

| Rangefinder | Jira, by default | Setting                      |
| :---------- | :--------------- | :--------------------------- |
| Feature     | Epic             | `tracker.issueTypes.feature` |
| Slice       | Story            | `tracker.issueTypes.slice`   |
| Task        | Sub-task         | `tracker.issueTypes.task`    |
| Defect      | Bug              | `tracker.defects.issueType`  |

A slice is something a user can use when it is released. A task is one change in one repo. A defect is something broken, raised as a ticket of its own: the Team board shows defects in two rows above the slices, once `tracker.defects` is set (without it they are not read). Raise a defect as the Bug type, not as a story; a bug raised as a sub-task of a story stays a task of that story. If the project has one story per platform for the same work (an iOS story and an Android story with the same title), keep the titles identical after a fixed prefix and Rangefinder can show them as one slice: see "Stories that are really tasks" in [jira.md](jira.md).

## Statuses

Rangefinder has nine stages. Each Jira status is mapped to one stage in `tracker.statusMap`; several statuses may share a stage. The names are yours: only the meaning matters.

| Stage                | What a ticket there means                                                   | Needed?                 | Jira status category |
| :------------------- | :-------------------------------------------------------------------------- | :---------------------- | :------------------- |
| `backlog`            | Asked for or being broken down. Not ready to start.                         | Yes                     | To do                |
| `ready`              | Specified and challenged. Can be started.                                   | Yes                     | To do                |
| `in-build`           | Being built. Cycle time starts here.                                        | Yes                     | In progress          |
| `in-review`          | The change is waiting for, or in, review.                                   | If your workflow has it | In progress          |
| `handover`           | Deployed to the test environment; the engineer walks the tester through it. | If your workflow has it | In progress          |
| `in-testing`         | The tester is proving it against its examples.                              | Yes                     | In progress          |
| `ready-for-release`  | Proved. Done for the team. Cycle time stops here.                           | Yes                     | **Done**             |
| `in-release-testing` | With the release owner, being tested for release.                           | If you test releases    | Done                 |
| `released`           | Users can use it.                                                           | Yes                     | Done                 |

Three points that matter more than the names:

- **Ready for release is done.** Put that status in Jira's "Done" category. If it sits under "In progress", Jira treats finished work as unfinished: it rolls over at the end of each sprint and distorts Jira's own charts. Rangefinder does not read the category, so this is for Jira's sake, but it is the commonest fault in a board.
- **A stage with no status is an empty column.** If no Jira status means "handover", nothing can ever show under Handover. That is fine if your workflow has no such step: `rangefinder check` lists the stages nothing is mapped to, so that it is a choice and not a surprise.
- **Keep statuses few.** Each should mean something a person would act on differently. Two statuses that lead to the same behaviour can share a stage, or be merged in Jira.

### Statuses that are not stages

- **A bin** ("Won't do", "Bin"): list it in `tracker.ignoreStatuses`. Its tickets are left out altogether.
- **Blocked** ("Blocked", "On hold"): prefer a link or Jira's flag (below) to a status, because a status cannot say where the ticket was when it was blocked. If the workflow has such a status, list it in `tracker.blockedStatuses`; its tickets are shown as blocked at `tracker.blockedStage`.

### The upstream board's stages

The book's upstream board has Proposed, Being sliced, Committed, In delivery, Released and Closed. Rangefinder has no stage that tells "proposed" from "being sliced", and no "closed":

| Book                                        | Rangefinder today                                          |
| :------------------------------------------ | :--------------------------------------------------------- |
| Proposed, Being sliced                      | `backlog` (both; they look the same)                       |
| Committed                                   | `ready`                                                    |
| In delivery                                 | `in-build`, `in-review`, `handover`, `in-testing` together |
| Released                                    | `released`                                                 |
| Closed (reviewed against what was expected) | not shown                                                  |

If your Jira has statuses for Proposed and Being sliced, map both to `backlog` for now.

## Fields

| What              | In Jira                                                                                                                        | Setting                                                          | Without it                                                                                                    |
| :---------------- | :----------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------ |
| Owning team       | One field on every story, sub-task and defect that names the team. One field, not a mixture of sprints, labels and components. | `tracker.owningTeamField` (the field's id)                       | No team filter; every team sees everything.                                                                   |
| Order of priority | Jira Software's Rank: the order of the backlog, changed by dragging. Nothing to add.                                           | Found automatically; `tracker.rankField` if the site has several | The Upstream board is in key order and says so.                                                               |
| Blocked by        | An issue link on the blocked ticket, by default the one shown as "is blocked by".                                              | `tracker.blockedByLinkName`                                      | Blockers held only in a status or a comment are not seen.                                                     |
| Flag              | Jira's "Flagged" field (the impediment flag).                                                                                  | `tracker.flaggedField` (the field's id)                          | Flags are ignored.                                                                                            |
| Repo              | A label on each task naming its repo, such as `repo:org/name`.                                                                 | `tracker.repoLabelPrefix`                                        | Tasks are not tied to a repo: the Release board cannot group by repo, and reviews cannot be matched to tasks. |
| Feature           | The story's parent epic.                                                                                                       | none                                                             | The slice shows under "No feature".                                                                           |
| Priority          | Jira's Priority field on every defect. Decide which priority names mean "fix first".                                           | `tracker.defects.urgentPriorities` (default Highest, High)       | With no priority on a defect it is never urgent: it shows under "Other defects".                              |

Rangefinder still takes order from Rank, not Priority. Priority is read on defects only, and only to decide which of the two defect rows a defect is in: the names in `tracker.defects.urgentPriorities` are urgent, whatever their letter case. Use the names your site shows in the Priority field; a site that has renamed them (P1, Blocker) lists its own.

## Sprints and boards

Rangefinder does not need sprints. If the team keeps them, the list can be narrowed to a board's current, upcoming and last few closed sprints (`tracker.scope.sprints`, in [jira.md](jira.md)). That needs:

- a Scrum board (a Kanban board has no sprints), and its id: the number after `/boards/` in its address;
- every ticket being worked on to be **in a sprint**. A ticket in no sprint is not listed, however active it is, unless `orJql` lets it through.

## Permissions

The account Rangefinder signs in as needs to browse the project and, for `tracker.scope.sprints`, to see the board. It needs to add comments and create sub-tasks only if `tracker.writes.enabled` is on. A dedicated account is best.

## Automations worth having in Jira

These are Jira's to do, not Rangefinder's. They keep the board honest with no one remembering:

- When a release is marked released, move its tickets to the released status.
- When a defect is created with no owning team, flag it so someone routes it the same day. Rangefinder shows such a defect on every team's board as "No team: needs routing" until it has one, whatever its sprint.
- When a ticket enters a done status, set its resolution, so Jira's reports count it.

## Checking

Run `rangefinder check` after any change. Under the tracker it says:

- which stages no Jira status is mapped to;
- every Jira status that is not mapped, with how many tickets it hides and the lines to paste into `statusMap`;
- whether Rank was found, and from which field;
- which sprints are in scope, when the scope is by sprints;
- how many slices were read in flight and released lately;
- how many defects were read and how many are urgent, or that defects are not read because `tracker.defects` is not set.

None of this has yet been run against a real Jira site: see "Not yet proved" in [jira.md](jira.md).
