# Audit: which tickets may not need to be open

> This page is about tickets. The record of who did what in Rangefinder (sign-ins, settings, moves) is the audit log: [audit-log.md](audit-log.md).

`rangefinder audit` reads the slices in flight, their tasks and features, and the pull requests that mention them, and points out the tickets that look as if they may not need to be open any more. It is for a team that suspects its tracker has drifted from the work and wants evidence to tidy up with.

**It changes nothing.** It reads the tracker and source control and has no way to write to either. It never closes, moves or comments on a ticket. Every finding is a fact and a "worth a look"; a person who knows the work decides what, if anything, to do.

```
rangefinder audit [--config F] [--team T] [--out DIR] [--json] [--no-source-control]
```

| Option                | Meaning                                                                                               |
| :-------------------- | :---------------------------------------------------------------------------------------------------- |
| `--team T`            | Read one team's slices; `*` for every team. Default: `defaultTeam` from the config, as `slices` does. |
| `--no-source-control` | Read the tracker only. The findings that need pull requests are then not made.                        |
| `--json`              | Print the report as JSON: `{ asOf, warning, searched, counts, findings }`.                            |
| `--out DIR`           | Also write `audit.csv` and `audit.md` to `DIR`. See [Sharing the output](#sharing-the-output).        |

It exits 0 whether or not there are findings. It exits non-zero when the config is wrong (1), the tracker could not be read (3), or `--out` names somewhere it will not or cannot write (5). If the files cannot be written after the audit has run, the report is still printed and the exit code is 5.

## From the app

The Audit page (`/audit`, a tab in the main navigation for everyone signed in, and linked from Walk the board) runs the same audit. It is run when you press "Run the audit", never on opening the page, because it costs tracker and source control readings. A box says whether to look in source control too (the same as leaving out `--no-source-control`), and the team is the one chosen in the menu. The page lists the findings by kind, with the facts behind each and the same warning line when tickets are missing, and offers "Download as CSV" and "Download as Markdown". Both files are made by the server from the one reading the page shows, with the same rules as `--out` below (a leading quote on a cell a spreadsheet could read as a formula; titles as plain text). A download names real tickets, so it is the team's own data; unlike `--out`, a browser download cannot be kept out of a git checkout, so keep it somewhere else.

`GET /api/ticket-audit` (with `?team=` and `?sourceControl=0`) answers `{ report, csv, markdown }`. It is read-only, and a page of another site cannot have one made. It is not `GET /api/audit`, which is the history of changes to settings.

## What is read

The same slices as `rangefinder slices`: every slice that is not yet released, backlog included, for the chosen team. Released slices are not read, so nothing is said about them.

Pull requests are looked for in the repos that a slice's tasks name, using the same matching as the board and a slice's page: a pull request counts for a ticket when its title, branch name or description mentions the ticket's key as a whole word. A pull request counts for a slice when it mentions the slice or any of its tasks, in one of the repos the slice's tasks name.

### When the tracker has more than it returned

**Read the first line of the report.** If the tracker has more slices in flight than `tracker.maxSlices`, the report opens with a warning (the first line of the text and of `audit.md`, and the `warning` field of the JSON) that tickets are missing from it. The audit asks the tracker to keep the least recently updated slices when it has to cut, which the Jira adapter does, so what is left out is the newest work, not the oldest. Even so the report is incomplete: raise `tracker.maxSlices` (up to its maximum) or narrow `tracker.scope`, and run it again. See [jira.md](jira.md). The audit only looks at slices in `tracker.scope`: with `tracker.scope.sprints`, stale tickets outside the sprints are not in the report.

The audit holds a finding back when it would rest on something the tracker did not show, and the notes under "What was read" say which kinds were held back and why:

- **Slices hidden or cut** (more than `tracker.maxSlices`, or slices in a status that is not mapped to a stage): `feature_all_idle` is not reported at all, because a feature's other slices may be among those not read. `same_title` compares only the slices read, and says so.
- **Tasks hidden or cut** (tasks in a status that is not mapped to a stage, or more tasks than the tracker returns): `merged_but_open`, `started_no_code` and `tasks_done_slice_open` are not reported for the slices affected. A task that was not read may be unfinished, and its key was never searched for. The Jira adapter says which slices had a task hidden, and only those are held back; where the tracker cannot say, every slice is. Map the status in `tracker.statusMap` or list it in `tracker.ignoreStatuses` to get these findings back.
- **A team with no slices.** `--team` must match the tracker's team name exactly. When it matches nothing, the report says so and lists the teams that do have slices, so that a mistyped name is not read as a clean bill.

### What source control is asked

The report always says what was and was not looked at:

- Only a slice that could get a finding from pull requests is searched for. A slice at proved or beyond, all of whose tasks are too, is not; nor is one held back because tasks were hidden.
- A slice whose tasks name no repo is not searched, since there is nowhere to look.
- Source control is asked about at most 200 slices, the least recently updated first, in at most 20 repos and 60 searches, for at most five minutes. The report says how many slices were not searched.
- A repo Rangefinder cannot read, or one with more pull requests than the adapter looks through, leaves the slices with tasks there unsearched: an older pull request could be out of sight. Such a repo is not asked again in the same run. With GitHub, `sourceControl.maxPullRequestsScanned` sets how far back is searched ([github.md](github.md)).
- A repo that cannot be reached costs only the slices with tasks there; the other repos' answers are kept. The reason is printed on the terminal (stderr) for whoever is running the audit, and is never put in the report or its files. If no repo can be reached, the audit still runs, on the tracker alone, and says so.
- "Looked for in N repos" counts only the repos that answered in full. The others are listed separately as not searched in full.

A slice that was not searched never gets a finding that depends on pull requests.

## The findings

Each finding has the ticket's key, title, address, stage and last update, its feature, one sentence of evidence and one of suggestion. The tracker's own status name is included only where the model carries one; today it does not, so the stage is what you see. One ticket can have several findings. They are listed kind by kind in the order below, the oldest update first.

| Kind                    | What it means                                                                                                                                                                                                                                                             | What it does not mean                                                                                                                                                |
| :---------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `merged_but_open`       | Every pull request found that mentions the slice or its tasks (or, for a task, the task) is merged, the newest at least 14 days ago, and the ticket is not yet at proved. One still open, or closed without merging, means it is not reported.                            | That the work is finished. More may be planned with no pull request yet, or the code may be merged dark and waiting on testing.                                      |
| `no_activity`           | The slice has not been updated in the tracker for at least 90 days.                                                                                                                                                                                                       | That nobody wants it. Work can go on without the ticket being touched, and a backlog item can be rightly parked.                                                     |
| `started_no_code`       | The slice is in build or in review, has not been updated for at least 30 days, and no pull request mentions it or its tasks in the repos its tasks name.                                                                                                                  | That no code exists. A pull request that does not mention the key, or sits in a repo no task names, is not found.                                                    |
| `tasks_done_slice_open` | The slice has at least one task, every task is at proved or beyond, and the slice itself is not.                                                                                                                                                                          | That the slice is done. It may still need a task nobody has raised.                                                                                                  |
| `no_feature`            | The slice names no feature.                                                                                                                                                                                                                                               | That it should be closed. It may be real work filed in the wrong place, or not a slice at all.                                                                       |
| `same_title`            | Two or more of the slices read have the same title once letter case, runs of spaces, and punctuation or space at either end are ignored. Nothing inside a title is ignored: "C++ upgrade" and "C# upgrade" differ, as do "v1.2" and "v12". The evidence names the others. | That they are duplicates. Two features can each have a slice with the same name. Nor that there are no others: a slice that was not read is not compared.            |
| `feature_all_idle`      | Every slice read of the feature is a `no_activity` slice. Not reported when the tracker hid or cut slices.                                                                                                                                                                | That the feature is dead. With `--team`, only that team's slices are read, and the evidence names the team; another team's slices of the same feature may be moving. |

What the evidence says about pull requests is only what was found:

- It names the repos that were searched and says the pull requests are those "that mention its key" (or its tasks' keys). A pull request that does not mention a key is not known to the audit.
- A slice is not reported as `merged_but_open` when some of its unfinished tasks have merged pull requests and others have none: that is work no pull request found accounts for. A task whose own pull requests are all merged is then reported on its own. When the slice is reported, its tasks are not reported again.
- Where pull requests mention only the slice, the evidence says how many tasks have no pull request found.
- `no_activity` and `tasks_done_slice_open` add what was found for a slice that was searched: how many pull requests are merged, and which are open or were closed without merging.
- A pull request closed without merging shows that code was started, so it stops `started_no_code`; it also stops `merged_but_open`, since not every pull request found is merged.

Four things to know about the dates:

- **Every date is a UTC day,** and is labelled so. Where you are, it may be a day either side.
- **"Not updated since" is the tracker's last-update time.** The model has no record of when a ticket entered its stage, so `started_no_code` says "not updated since", not "in build since".
- **The merge date is the pull request's last change.** Source control gives Rangefinder when a pull request last changed, not when it was merged. A merge cannot be later than that, so "merged at least 14 days ago" holds, but a comment on a long-merged pull request makes it look newer and can hide a finding.
- **A ticket with no time is not guessed about.** A slice whose tracker gives no last-update time gets no `no_activity` or `started_no_code` finding, and the report counts such slices. Tasks carry no time at all. A pull request for which source control gives no time is still a pull request found, but it cannot be shown to have been merged long enough ago, so it stops `merged_but_open`.

## Thresholds

| Constant                     | Default | Config setting            |
| :--------------------------- | :------ | :------------------------ |
| `AUDIT_MERGED_BUT_OPEN_DAYS` | 14 days | `audit.mergedButOpenDays` |
| `AUDIT_NO_ACTIVITY_DAYS`     | 90 days | `audit.noActivityDays`    |
| `AUDIT_STARTED_NO_CODE_DAYS` | 30 days | `audit.startedNoCodeDays` |
| `AUDIT_MAX_SLICES_SEARCHED`  | 200     | not configurable          |

"At least" throughout: a ticket exactly at the threshold is pointed out. See [configuration.md](configuration.md#audit). The report states the thresholds it used.

## Sharing the output

The output contains **ticket keys, titles and addresses, team names, and repo names and pull request numbers**. It contains no secrets: no token, no credential, and none of the reasons an outside system gave for failing (those go to the terminal only). All the same, it is the team's own data. Share it as you would share the tracker itself.

- `--out DIR` creates `DIR` if it is missing and replaces `audit.csv` and `audit.md` there. It makes the directory, and checks that it can write to it, before reading anything, so a run that cannot leave its files costs no requests.
- A directory it creates is readable by its owner only (mode 0700), and the files are too (0600). A directory that already exists keeps the permissions it has.
- It never writes through a link. Each file is written under a new name in `DIR` and renamed into place, so a link called `audit.csv` or `audit.md` is replaced by the file, and whatever it pointed at is left alone.
- It **refuses to write inside a git checkout** (Rangefinder's own, or any other), other than under `config/local/`, which git ignores. Files that name real tickets should not be one `git add` away from being published. Give it a directory outside the repository, such as `~/rangefinder-audit`.
- `audit.csv` has one row per finding, quoted as RFC 4180 has it. A cell is given a leading single quote, so that opening the file in a spreadsheet never runs a formula someone typed into a ticket title, when it begins with `=`, `+`, `-`, `@`, a tab or a carriage return, or has one of those four signs straight after a `;` (some spreadsheets split cells on semicolons). The full-width forms of the signs count as the signs. A cell containing `;` is always quoted.
- `audit.md` has the same summary and findings as readable Markdown. Keys link to the tracker where the address is known; titles are written as plain text and never become links or markup. An email address in a title has its `@` set in a code span, so that a viewer does not turn it into a link.
- On a terminal, titles are printed as one plain line with control, invisible and direction-changing characters removed, and no line is longer than 200 characters. The opening warning, when there is one, runs over as many lines as it needs.
- The config file is not part of the output, and secrets are never in the config: it names environment variables only.

The JSON report is checked against `AuditReportSchema`, exported from `@rangefinder-dev/core`, before it is printed, so anything that reads it can rely on that schema.
