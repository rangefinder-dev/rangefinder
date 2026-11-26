# Reporting: flow measures and the five-part report

The book says to give upward reporting its own channel, so that the board stays the team's: a short regular report with the same five parts each time. It says to report trends, with rework and defects next to output, so that bad news arrives as a gradual trend and not as a surprise. And it says to measure throughput and cycle time in place of story points and velocity.

This module does both: a page of flow measures as small plain charts, and the report, made on demand.

**These are measures of the team's system. They are not targets, and they are never per person.** When a measure becomes a target it stops being a good measure. Nothing here is counted, ranked or listed by person, and the data it works from has no field for one.

It reads. It writes nothing, moves nothing, and asks no model: every sentence of the report is made by a fixed rule from what the tracker holds, and each line links to the slice, defect or release it came from. Deciding what to say upward, and saying it, is a person's: the report is something to copy, change and send, never something sent for you.

## Turn it on

```yaml
modules:
  plan: false
  review: false
  boardSummary: true
  reporting: true
reporting:
  weeks: 12 # how many whole weeks of history: 6 to 26. Optional.
```

With `modules.reporting` off (or left out) there is no Reporting tab, `/api/reporting/...` does not exist, the `report` and `flow` commands say the module is off, and nothing else is any different.

Try it with sample data: `rangefinder serve --config config/demo.reporting.yaml`, then open Reporting. The sample is the book's insurer, with twelve invented weeks of history.

- **The page** (`/reporting`): the measures, then the report. It follows the team chosen in the header.
- **`rangefinder report [--since YYYY-MM-DD] [--team name] [--out file]`** prints the report as Markdown, or writes it to a file (refused inside a repository: the report names real tickets).
- **`rangefinder flow [--json]`** prints the measures.
- **`rangefinder check`** has a Reporting section: how much history is read, whether it can be, and what the report can and cannot reach (defects, deployments, specifications, releases).

## Where the numbers come from

From the tracker's own record of changes: for each slice and each defect, the time it entered each stage. For Jira that is the issue changelog, read through `tracker.statusMap` (and `tracker.stageLabels`, where a label names a stage), exactly as the boards read a status.

- **The window** is `reporting.weeks` whole weeks, ending at the start of the week now under way. The week under way is never in a weekly figure: it is not over.
- **Weeks are Monday to Sunday in UTC.** There is no setting for another time zone. One clock that never changes keeps a week seven days long through every clock change, and makes two readings of the same history agree. For a team far from Greenwich, the week turns over during Monday morning or Sunday evening, local time.
- **How far the history reaches.** The weekly figures start from the week of the first thing the history knows of. Before that a week is "not known" (a dash on a chart), never nought. From then on a week with nothing in it is a real nought.
- **A status with no stage is never guessed.** A ticket that is in, or passed through, a status missing from `tracker.statusMap` is left out of the history, and the page says how many and which status. The same goes for a status in `tracker.ignoreStatuses`.
- **A ticket whose beginning the tracker no longer has** (more changes than are kept) is left out of cycle time, and counted as left out.

**Slices shown from several platform stories** (`tracker.platformStories`). The slice stands, at every moment, where the least advanced of its stories then stood: the rule the boards already show it by. A span of time for the slice starts when the **first** of its stories entered the stage and ends by that rule. So its time from committed to released runs from the first story being committed to the last story being released. If any story of the slice could not be read (released before the window and untouched since, say), the slice is left out and the page says so.

## Every measure

Each is for one team, or for every team together, and each says the count it rests on. With too little to rest on it says "n/a" and why. It is never nought and never a guess.

| Measure                                                  | Exactly                                                                                                                                                                                                                                                                   | Says n/a when                                                                                                                                                          |
| :------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The team's throughput**                                | Slices entering ready for release (for the first time) in each week. Tasks are counted apart, in the same way, where the tracker's history has tasks.                                                                                                                     | The history reaches no week of the window. For tasks: the history holds none (neither tracker gives them today).                                                       |
| **Slices released** (the slice's own measure, beside it) | Slices entering released (for the first time) in each week. A slice reopened and released again is not delivered twice.                                                                                                                                                   | The history reaches no week of the window.                                                                                                                             |
| **The team's cycle time**                                | Days from entering in build to entering ready for release, for slices that reached ready for release in the window. The clock starts when the slice enters in build, not when it is ready: waiting to start is not building. Given as the median and the 85th percentile. | Fewer than 5 such slices.                                                                                                                                              |
| **The slice's cycle time**                               | Days from committed to released, for slices released in the window. Median and 85th percentile.                                                                                                                                                                           | Fewer than 5 such slices.                                                                                                                                              |
| **Work in progress**                                     | Now: the Team board's own count for each column against its limit. Each week: slices and defects standing at each stage at the end of the week.                                                                                                                           | The weekly counts are held against the limit only where `board.countBy` is `slice`. Where the limit counts tasks, the weekly counts are shown without it, and say why. |
| **Ageing**                                               | For each slice and defect in ready, in build, in review, handover or in testing now: days in its present stage, against the 85th percentile of finished stays in that stage in the window.                                                                                | The comparison, when fewer than 5 stays in that stage have finished.                                                                                                   |
| **Defects raised**                                       | Defects created in each week.                                                                                                                                                                                                                                             | The history reaches no week, or the tracker reads no defects.                                                                                                          |
| **Defects found after release**                          | Always n/a today: the tracker does not say where a defect was found, so it cannot be told from one found in testing. Every defect raised is counted instead. It would need a field or a link on the defect naming the release it was found in.                            | Always.                                                                                                                                                                |
| **Went backwards**                                       | Of the slices that were in build or beyond at some time in the window, how many moved to an earlier stage from in build or beyond. A move back among the stages before build is re-ordering, not rework, and is not counted.                                              | The share, with fewer than 5 such slices. The count is always given.                                                                                                   |
| **Reopened after release**                               | Slices that moved from released (or closed) back to a stage before it, in the window.                                                                                                                                                                                     | Never: it is a count.                                                                                                                                                  |

"Entering" a stage means the first time at that stage **or beyond it**, so a slice that skips a stage is still measured.

**The median** is the middle value, or the mean of the two middle values of an even count. **The 85th percentile** is the nearest-rank one: the smallest of the values that at least 85 in a hundred are at or below. It is always one of the values themselves. A mean is never given alone.

### Trend words

Rising, falling or steady, by one rule, with the two figures beside the word:

> Each trend compares the latest 4 whole weeks with the 4 before them. Rising: up by at least a quarter, and by at least the least change that counts (2 for a count, 1 for an average or a number of days). Falling: down by the same. Otherwise steady. With fewer than 8 whole weeks of history it is n/a.

The trends are: slices reaching ready for release; slices released; work in progress (the average at the end of a week); items in one stage for more than 14 days (the average at the end of a week); the time from committed to released (the median of each half, needing 3 slices in each); defects raised; moves backwards. No model chooses a word.

### The DORA measures

As the book has them: five measures in two groups. Throughput: change lead time, deployment frequency, failed deployment recovery time. Instability: change fail rate, deployment rework rate.

DORA measures **deployments**. The book separates a deployment (a technical event) from a release (a business decision), and Rangefinder knows releases, not deployments. So today all five say **n/a**, each with what it would need:

| Measure                         | Needs                                                              | Beside it, under its own name                           |
| :------------------------------ | :----------------------------------------------------------------- | :------------------------------------------------------ |
| Change lead time                | when work on each deployed change began, and when it was deployed  | the time from committed to released (slices)            |
| Deployment frequency            | a record of each deployment to production                          | slices released each week                               |
| Failed deployment recovery time | which deployments failed, and when service was restored            | nothing                                                 |
| Change fail rate                | whether each deployment failed in production                       | defects raised each week; slices reopened after release |
| Deployment rework rate          | which deployments were unplanned, made to put right an earlier one | the share of slices that went backwards                 |

A measure of slices is never shown under a DORA name. No stand-in from merge time is offered either: it would cost a reading of source control for every slice, and would still not be a deployment.

The `Deployments` port is in place, with no adapter. When a source of deployments is added, each measure is worked out only where its inputs exist: a deployment that does not say whether it failed leaves change fail rate n/a, and so on.

### The forecast

For the next slices (at most 10): committed work not yet released, nearest to release first, and within a stage in the tracker's order of priority where it has one.

Each of 2,000 trials plays the coming weeks one at a time. Each week releases as many slices as one week of the history did, picked at random, every week equally likely. For the nth slice in line, the **50% date** is the end of the week by which half the trials had released n slices, and the **85% date** the end of the week by which 85 in a hundred had. It is always the two dates, never one.

- The random numbers come from a seeded generator with a fixed seed, so the same history always gives the same dates.
- The first week played is the one after the week now under way.
- It rests on the whole weeks the history reaches, and says how many, and how many slices were released in them.
- n/a with fewer than 6 whole weeks of history, or when nothing was released in them. Past 104 weeks it gives no date.
- It assumes the coming weeks will be like those, and that slices are much of a size. It knows nothing else about them.

## The report

For a period: by default from the start of the last whole week (a Monday, in UTC) to now; or from a day you choose, within the last 26 weeks.

1. **Delivered.** Slices that entered released in the period, by the history: the title and the first sentence of the intent, grouped by feature. With `modules.release` on and slices released behind a flag, only those whose flag is recorded as on for a group or for everyone are here; the others are under **Deployed, not yet switched on**, each saying where its flag stands (or that nothing is recorded, or that the record could not be read).
2. **In progress.** Each column of the Team board against its limit, by the board's own count, saying what is over. **Unplanned work** as a share of what the team finished in the period: of the slices and defects that reached ready for release, how many were defects. Nothing is set aside for the unexpected beforehand, so it is shown as what happened, not against a reserve. Only defects can be counted as unplanned: a slice carries no mark of urgency. It says n/a where the history could not be read, the tracker reads no defects, or nothing was finished. Then the slices in build, in review, handover and in testing, nearest to done first, each with its days in that stage and whether that is past the 85th percentile; and defects past theirs.
3. **Forecast.** As above, with what it rests on.
4. **Decisions needed from you.** Each with the date by which it matters where one is known, else "No date known".
   - Open questions on a slice's specification whose answer would change what gets built, with who would know (`modules.specify`).
   - Releases due by 14 days after the period's end with no decision to release, or not to, recorded on any of their slices (`modules.release`). A release with no date is not "due".
   - What is blocked, with the first thing in its way, as the morning summary lists it.
   - The date is the release date of a due release the slice is in. Rangefinder holds no other needed-by date.
5. **What has changed.** Decisions recorded in specifications' decision logs in the period, each with its why (or that none was recorded) and who recorded it; release decisions in the period; and **reversals**: a release decision that differs from the one before it for the same release. A reversal is told for release decisions only: a decision in a specification does not say which earlier one it replaces.

Then **Trends**: the words above, with their figures.

**People are named only in decisions and questions, as recorded**: who recorded a decision, who would know an answer. Nowhere else.

**Changing parts 4 and 5.** On the page, the person preparing the report can change, remove and add lines in parts 4 and 5 before copying it. Those changes are kept **in that page only**. They are not sent anywhere or stored, and they are gone when the page is reloaded or the report is read again.

**Copy and Download** give the report as Markdown. Every piece of text from a ticket (a title, a question, a reason, a release's name) is put in as text and nothing else: characters that could start markup, a link, a table or a tag are escaped, by the same rule as the release documents. The only links in it are to the tracker's own ticket addresses. Lines you typed are put in as text too.

**When something cannot be read**, the report says what is missing in its place, under "What this report could not read". With no history it does not say "nothing was released": it says that is not known.

## What it costs the tracker

Everything is read at most once in **five minutes** for each team looked at, however many people open the page. Reading again sooner costs nothing and shows nothing new.

One reading of the page, at most:

- **The history.** For Jira: up to four searches (stories in flight; stories released and changed in the window; the same two for defects where `tracker.defects` is set), each of at most 300 tickets in pages of 100, the most recently changed first; then the changes of those tickets, asked for 100 tickets at a time and only for the status field (and labels, with `tracker.stageLabels`), following at most 10 pages for each hundred. A cap that was reached is said on the page. The Jira adapter holds its own reading for five minutes, and drops it when work is moved from the boards. A ticket's history is never read one request at a time.
- The Team board's own reading, for the counts and what is blocked, without source control and without flags.
- One list of slices in flight.
- For the report: one list of slices with those released in the period; one list of defects; the features of the slices delivered (at most 10).
- With `modules.specify` or `modules.release` on: the notes of at most **40 tickets**, one reading of each ticket for its specification, its release decisions and its flag together. Those in a due release come first, then what was delivered, then what is nearest to release. How many were not read is said.
- With `modules.release` on: the list of releases, and the tickets of at most 5 due releases.

`tracker.scope` narrows the history as it narrows the boards, except by sprint: a window of weeks spans many sprints, so the sprints in scope today are not asked about. Defects are never narrowed, as on the boards.

## What is assumed about Jira

Not checked against a real site:

- The changes are read with `POST /rest/api/3/changelog/bulkfetch`, sending `issueIdsOrKeys` (issue ids), `fieldIds`, `maxResults` and `nextPageToken`, and expecting `issueChangeLogs[].issueId` and `changeHistories[]` with `created` and `items[]` (`fieldId` or `field`, `fromString`, `toString`), and a `nextPageToken` while there is more.
- `created` on a change is taken as milliseconds; seconds and an ISO time are read too.
- A search result carries the issue's `id` beside its `key`.
- Where an issue began is what its first status change says it was changed from; with no change, where it stands now, since it was created.

An answer in any other shape is reported as the tracker being unavailable, with the cause in the server's log. It is never turned into a history that is quietly wrong.

## Not there yet

- Tasks in the history, so the team's throughput in tasks says n/a.
- A source of deployments, so the DORA measures say n/a.
- Defects found after release, as above.
- A needed-by date on a slice other than its release's.
- A mark of urgency on anything but a defect, for unplanned work.
