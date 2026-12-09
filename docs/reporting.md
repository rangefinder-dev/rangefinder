# Reporting: flow measures and the five-part report

The book says to give upward reporting its own channel, so that the board stays the team's: a short regular report with the same five parts each time. It says to report trends, with rework and defects next to output, so that bad news arrives as a gradual trend and not as a surprise. And it says to measure throughput and cycle time in place of story points and velocity.

This module does both: a page of flow measures as small plain charts, and the report, made on demand.

**These are measures of the team's system. They are not targets, and they are never per person.** When a measure becomes a target it stops being a good measure. Nothing here is counted, ranked or listed by person, and the data it works from has no field for one.

It reads. It writes nothing, moves nothing, and asks no model: every sentence of the report is made by a fixed rule from what the tracker holds, and each line links to the slice, defect or release it came from. Deciding what to say upward, and saying it, is a person's: the report is something to copy, change and send, never something sent for you.

A report goes upward, so one rule comes before the rest: **nothing is said with confidence unless the data behind it was read.** Where something was not read it says "n/a" or "not known", and why. It never says nought, "nothing" or "none" in its place. And every count of what was left out sits beside the figure it weakens, not at the foot of the page.

**Who can read it.** Anyone signed in can read any team's measures and any team's report, as they can read any team's board. A team is a way of looking, not a wall.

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

With `modules.reporting` off (or left out) there is no Reporting tab, `/api/reporting/...` does not exist (the count of gate comments included), the `report` and `flow` commands say the module is off, and nothing else is any different.

Try it with sample data: `rangefinder serve --config config/demo.reporting.yaml`, then open Reporting. The sample is the book's insurer, with twelve invented weeks of history.

- **The page** (`/reporting`): first, "Decisions needed from you", which is the heart of the report; then the measures; then the report in its five parts. It follows the team chosen in the header, and says when what it shows was read.
- **`rangefinder report [--since YYYY-MM-DD] [--team name] [--out file]`** prints the report as Markdown, or writes it to a file (refused inside a repository: the report names real tickets).
- **`rangefinder flow [--json]`** prints the measures.
- **`rangefinder check`** has a Reporting section: how much history is read, whether it can be, and what the report can and cannot reach (defects, deployments, specifications, releases).

## Where the numbers come from

From the tracker's own record of changes: for each slice and each defect, the time it entered each stage. For Jira that is the issue changelog, read through `tracker.statusMap` (and `tracker.stageLabels`, where a label names a stage), as the boards read a status.

- **The window** is `reporting.weeks` whole weeks, ending at the start of the week now under way. The week under way is never in a weekly figure: it is not over.
- **Weeks are Monday to Sunday in UTC.** There is no setting for another time zone. One clock that never changes keeps a week seven days long through every clock change, and makes two readings of the same history agree. For a team far from Greenwich, the week turns over during Monday morning or Sunday evening, local time.
- **How far the history reaches.** The weekly figures start from the week of the first thing the history knows of. Before that a week is "not known" (a dash on a chart), never nought. From then on a week with nothing in it is a real nought.
- **Entering a stage** means a move into it, or past it. Where a ticket was created is not an entry: a ticket created already released, or already proved, shows no entry, and is **not counted** as released or as done in that week. How many there are is said beside the figure.
- **A status is matched by its id**, where the change gives one, against the names the site's statuses have now. So a status that has been renamed since is still mapped. Where a change gives no id, it is matched by the name it had; `tracker.statusMap` may list former names as well as present ones.
- **A status with no stage is never guessed.** A ticket that **stands** in a status missing from `tracker.statusMap` (or in `tracker.ignoreStatuses`) is left out of the history. A ticket with such a status **in its past** is kept from the first stage that is known after it, and marked as one whose beginning is not known: it is in throughput and work in progress from then on, and out of cycle time. Both are counted, with the status named, in a warning shown beside throughput, cycle time and work in progress, and in parts 1 to 3 of the report.
- **Blocked is not a stage.** A ticket in one of `tracker.blockedStatuses` keeps the stage it had before: it has not moved backwards and it has not entered that stage a second time. Its stay is one continuous stay, its ageing clock keeps running, and the days it was blocked are shown beside its age. (A ticket created blocked, with nothing before it, stands at `tracker.blockedStage`.) Where no status means blocked, whether a ticket was blocked is "not known", never "0 days".
- **A ticket whose beginning the tracker no longer has** (more changes than are kept) is left out of cycle time, and counted as left out.
- **A history that cannot be one** (a change dated before 1990 or more than two days ahead, a time that is no time, an answer in another shape) is the history not being read: the page says so. It is never a measure made from part of it.

**Slices shown from several platform stories** (`tracker.platformStories`). The slice stands, at every moment, where the least advanced of its stories then stood: the rule the boards already show it by. A span of time for the slice starts when the **first** of its stories entered the stage and ends by that rule. So its time from committed to released runs from the first story being committed to the last story being released. When a story joins a slice later (it is raised after the others are under way) the slice as shown steps back; that step is marked, is **not** counted as going backwards or as being reopened, and how many there were is said. If any story of the slice could not be read (released before the window and untouched since, say), the slice is left out and the page says so.

## Every measure

Each is for one team, or for every team together, and each says the count it rests on. With too little to rest on it says "n/a" and why.

| Measure                                                  | Exactly                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Says n/a when                                                                                                                                                                                                        |
| :------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **The team's throughput**                                | Slices entering proved (for the first time) in each week. Proved is the team's done. Slices only, as it always was: defects count in work in progress and in the unplanned share, not in throughput. Tasks are counted apart, in the same way, where the tracker's history has tasks.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | The history reaches no week of the window. For tasks: the history holds none (neither tracker gives them today).                                                                                                     |
| **Slices released** (the slice's own measure, beside it) | Slices entering released (for the first time) in each week. A slice reopened and released again is not delivered twice.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | The history reaches no week of the window.                                                                                                                                                                           |
| **The team's cycle time**                                | Days from entering planning to entering proved, for slices that reached proved in the window. The clock starts when the slice is first in planning (or in ready, the name planning had before), not when it was committed or specified: waiting to be planned is not the team's time. An older history with no entry into planning starts the clock at its first entry into in build instead; the figure says how many were counted that way and that their clocks start later than planning. A slice with neither entry (it skipped both, or was created past them) has nowhere to start its clock: it is left out, and counted. **Numbers before and after the change differ.** A history that entered Ready now starts its clock at Ready, which is earlier than in build was, so its cycle time is longer than the same slice's was measured before. The 4-week trend compares halves of the window, so across the change it mixes the two. Read a cycle time that spans the change as a break in the series, not a slowdown. Median and 85th percentile. | Fewer than 5 such slices.                                                                                                                                                                                            |
| **The slice's cycle time**                               | Days from being committed to entering released, for slices released in the window. A slice that was never at committed is left out, and counted. Median and 85th percentile.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Fewer than 5 such slices.                                                                                                                                                                                            |
| **Work in progress**                                     | Now: the Team board's own count for each column against its limit. Each week: slices and defects standing at each stage at the end of the week.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | The weekly counts are held against the limit only where `board.countBy` is `slice`. Where the limit counts tasks, the weekly counts are shown without it, and say why.                                               |
| **Ageing**                                               | For each slice and defect in planning, in build or in testing now (a task or defect in review is in build's place for this): days in its present stage (blocked days included, and shown), against the 85th percentile of finished stays in that stage in the window.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | The comparison, when fewer than 5 stays in that stage have finished. Blocked days, where the tracker cannot say.                                                                                                     |
| **Defects raised**                                       | Defects created in each week.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | **The tracker reads no defects** (for Jira, `tracker.defects` is not set): "n/a: this tracker reads no defects", for the series, its trend, and the unplanned share. Never 0. Also when the history reaches no week. |
| **Defects found after release**                          | Always n/a today: the tracker does not say where a defect was found, so it cannot be told from one found in testing. Every defect raised is counted instead.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Always.                                                                                                                                                                                                              |
| **Went backwards**                                       | Of the slices that were in flight in the window (in build or beyond at some moment of it), how many moved to an earlier stage from in build or beyond. A move back among the stages before build is re-ordering, not rework. A step back that was a story joining a slice is not counted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | The share, with fewer than 5 such slices. The count is always given.                                                                                                                                                 |
| **Reopened after release**                               | Slices that moved from released (or closed) back to a stage before it, in the window, out of the slices the history knows to have been released.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Never: it is a count.                                                                                                                                                                                                |

**The median** is the middle value, or the mean of the two middle values of an even count. **The 85th percentile** is the nearest-rank one: the smallest of the values that at least 85 in a hundred are at or below. It is always one of the values themselves. A mean is never given alone.

### Gate comments

With moves on ([moves.md](moves.md), "Gates"), a move of a slice that breaks a gate goes ahead with the person's comment, and leaves a line in the slice's gate log. The Reporting page counts those lines under "Gate comments": **for each week, how many, by gate, for the team chosen** (or for every team together). It is `GET /api/reporting/gates?team=...`.

- **Which gates.** Every gate there is here is named, so that one with no comment can be said to have none: with `modules.specify` on that includes `health-signals-before-release` ([operate.md](operate.md)), whose comments come from moves to Released and from release decisions.
- **Never per person.** The count holds a week, a gate and a number. Who wrote each comment is read with the gate log and is in nothing the count gives back: there is no name in it and no field for one. A test holds that.
- **Weeks are Monday to Sunday in UTC**, as everywhere else here: the whole weeks of `reporting.weeks`, and the week under way last (said as such).
- **Where it comes from.** The gate logs of the team's slices in flight and of those released within the weeks read, the 60 changed most lately. Where more slices than that exist, or a log could not be read, a note beside the table says so and that the counts may be short.
- **What counts as one.** A person's comment on the ticket counts once for each gate it answers, however many gate-comment lines it holds for that gate, and only for the gates there are: a line that names an id that is not a gate is not counted. So one comment with 32 lines is not 32.
- **What it cannot count.** A comment whose gate-log line was not written (the person's connection could not write it), a line dropped from a full log, and a move made in Jira itself, which has no comment at all.
- **Flag steps too.** With `modules.release` on, a comment made when a flag step onto a rung users see was recorded with no expectation written ([learn.md](learn.md)) is counted under its gate, whether it is the person's own gate note or, where they have no connection of their own, a line of the gate log Rangefinder keeps. The two gates that come with that module are named only when it is on. With moves off the note beside the table says so in those words: no move makes a gate comment, and the comments counted are those made when a flag step was recorded.
- **In the five-part report too.** With moves on, the report has a short section after part 5, "Gate comments": for each week its period touches, the count by gate ("Week of 2026-11-23: Ready conditions 1, Column limit 2."), for the team the report is for. No names. The page keeps its table.
- **The gates counted** are the gates there are ([moves.md](moves.md), "Gates"): the ready conditions, the column limit, the two into In build that came with slicing (`two-active-slices`, where the slice limit is not `null`, and `too-big`), with `modules.specify` on the health signals before release, and with `modules.release` on the two of Learn. A gate with no comment in a week is named with none.
- It is a count of how often the team's agreements were knowingly set aside, to talk about as a team. It is not a target.

### Trend words

Rising, falling or steady, by one rule, with the two figures beside the word:

> Each trend compares the latest 4 whole weeks with the 4 before them. Rising: up by at least a quarter, and by at least the least change that counts (2 for a count, 1 for an average or a number of days). Falling: down by the same. Otherwise steady. With fewer than 8 whole weeks of history it is n/a.

The trends are: slices reaching proved; slices released; work in progress (the average at the end of a week); items in one stage for more than 14 days (the average at the end of a week); the time from committed to released (the median of each half, needing 3 slices in each); defects raised; moves backwards. No model chooses a word.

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

Where `release.deploymentMeaning` is `deployment` (the default), a released fix version with a release date is a deployment at that date, so deployment frequency has a source; whether a deployment failed, when service was restored and when work began are not known from it, and those measures stay n/a and say so. The `Deployments` port is in place; a pipeline would be a better source. When a source of deployments is added, each measure is worked out only where its inputs exist: a deployment that does not say whether it failed leaves change fail rate n/a, and so on.

### Slice measures

Beside the cycle time are two spans and a stock, for a team and never a person: committed to proved, proved to released, and the slices that are proved or deployed and not yet released (the stock between the team being done and users having it, each week and now). They are slice measures and are never shown under a DORA name.

### The forecast

A range worked out from the weeks that have been. **It is not a commitment.**

For the next slices (at most 10; how many more there are is said): committed work not yet released, nearest to release first, and within a stage in the tracker's order of priority where it has one.

Each of 2,000 trials plays the coming weeks one at a time. Each week releases as many slices as one week of the history did, picked at random, every week equally likely. For the nth slice in line, the first date is the end of the week by which half the trials had released n slices, and the second the end of the week by which 85 in a hundred had.

- Where the two dates are the same, it says "by" once, and that the history was too regular to give a range (half of the trials and 85 in a hundred end in the same week). It never prints one date twice as if it were a range.
- Where fewer than 85 in a hundred trials got there within the horizon (104 weeks), it says so as a range with no end: "from <date>, with no end within the horizon". Never a single confident date.
- A slice that is blocked is marked blocked in its line.
- The week now under way is not counted: the first week played is the next one. So a date may be up to a week late.
- The random numbers come from a seeded generator with a fixed seed, so the same history always gives the same dates.
- It rests on the whole weeks the history reaches, and says how many, and how many slices were released in them.
- n/a with fewer than 6 whole weeks of history, or when nothing was released in them.
- It assumes the coming weeks will be like those, and that slices are much of a size. It knows nothing else about them.

**The roadmap's Later band uses the same method for a rough count.** Where a person has written a rough count of slices on a feature ([slicing.md](slicing.md)), one team's roadmap says how many weeks of work that would be at that team's rate, as a range and never a date (the roadmap of every team shows the count only): the week by which half of the trials had released the low count, to the week by which 85 in a hundred had released the high count. Same weekly figures, same seed, same number of trials and same horizon as the forecast above; nothing else is assumed, and nothing of it is per person.

## The report

**The period.** By default the **last whole week**, Monday to Sunday in UTC: a report made on the same weekday each week then never lists a delivery twice and never misses one. `--since`, or the day chosen on the page, gives another period: from that day to the moment the data was read.

A period never reaches back before the history that was read. If the day asked for is earlier than `reporting.weeks` allows, the report covers the time from the start of the window, and says so under its heading: the heading always names the period really covered. (A day more than 26 weeks back, a day after today, or a day that is none is refused.)

The five parts are always in the book's order.

1. **Delivered.** Slices that entered released in the period, by the history: the title and the first sentence of the intent, grouped by feature.
   - With `modules.release` on and slices released behind a flag, only those whose flag is recorded as on for a group or for everyone are here; the others are under **Deployed, not yet switched on**, each saying where its flag stands (or that nothing is recorded, or that the record could not be read).
   - A slice the history says was released, which the tracker no longer lists, is under **Released, and no longer listed by the tracker**, by its key and its date: that is all that is known of it.
   - A ticket created already released in the period is not listed (its history shows no release), and how many there were is said, by key.
   - Directly under it, one line of **rework for the same period**: defects raised, moves back to an earlier stage, slices reopened after release. Each is n/a where it is not known. The book says to show rework beside output.
2. **In progress.** Each column of the Team board against its limit, by the board's own count, saying what is over. **Unplanned work**, as a share that says what it counts on each side: "of the 5 slices and 2 defects that reached proved in the period, the 2 defects were unplanned". Nothing is set aside for the unexpected beforehand, so it is shown as what happened, not against a reserve. Only defects can be counted as unplanned: a slice carries no mark of urgency. It says n/a where the history could not be read, the tracker reads no defects, or nothing reached proved. Then the slices in planning, in build and in testing, nearest to done first, each with its days in that stage (and blocked days), and whether that is past the 85th percentile; then **what is ageing in planning**, and defects past theirs.
3. **Forecast.** As above, with what it rests on.
4. **Decisions needed from you.** Each with the date by which it matters where one is known, else "No date known". A date that has passed is marked "(overdue)".
   - Open questions on a slice's specification whose answer would change what gets built, with who would know (`modules.specify`).
   - Releases due by 14 days after the period's end with no decision to release, or not to, recorded on any of their slices (`modules.release`). A release with no date is not "due".
   - What is blocked, with the first thing in its way, as the morning summary lists it. A blocked defect is called a defect. The summary lists ten; how many more are blocked is said.
   - The date is the release date of a due release the slice is in. Rangefinder holds no other needed-by date.
5. **What has changed.** Decisions recorded in specifications' decision logs in the period, each with its why (or that none was recorded) and who recorded it; release decisions in the period; and **reversals**: a release decision that differs from the one before it for the same release, and a decision in a specification that was recorded in place of an earlier one ("Decided on 2026-11-26, in place of the decision of 2026-11-23", with the one it replaced). The earlier decision is still listed where it falls in the period, and says it was replaced. A decision in a specification is told as a change only where it was recorded in place of an earlier one.

**Released and not decided.** With `modules.release` on, the report has one more short section after part 5 (and after "Gate comments" where there is one): for each week its period touches, how many slices were in Released with no Learn decision at the end of that week, as in "Week of 2026-11-23: 3." ([learn.md](learn.md)). Released is not done: this is how much has gone out and not yet been looked at.

- **Never per person.** A week and a number: no name, no slice, and no field for either. A test holds that.
- A slice counts from the week it was released until a Learn decision is recorded on it, or it leaves Released. A week still under way is counted as it stands now.
- **Where it comes from.** The history the report has already read (when each slice was released, and when it was closed) and the Learn notes of the slices the tracker still lists, read with each ticket's other notes, once. The bound of 40 tickets read for one report is shared: slices past it, slices whose notes could not be read, and slices closed at a time the history does not give are left out, and a note under the section says how many.
- A slice released before the history window that has not changed since is not in the history, and so not in this count: the Upstream board's line, which reads the slices released in the last 180 days, is the fuller number for today.

**Toil.** With `modules.operate` on and toil items recognised (`tracker.toil`), the report has one more line, under a heading of its own before Trends: "Toil occurrences per week: week of 2026-11-16: 3; week of 2026-11-23: 1." ([operate.md](operate.md)). For each week the period touches, how many times a toil item was recorded as having happened again, by when it was recorded.

- **A count only.** A week and a number: no name, no toil item, and no field for either. A test holds that.
- **Where it comes from.** The occurrences kept on the toil items' own tickets, read as the Toil page reads them: for the team shown, at most 40 toil items, the most recently changed first. How many were not looked at, how many notes could not be read, and whether a note holds more occurrences than it keeps one by one (so that a count may be low) are each said under the line. Against the stand-in for Jira it adds one search and one listing of comments for each toil item looked at, held with the rest of the report for five minutes.
- With Operate off, or no toil item recognised, the line is not there and nothing is read.

Then **Trends**: the words above, with their figures.

**A team that is not known.** Team names are matched exactly. If no ticket carries the name asked for, nothing is read for it, and the page and the report say so, name a team that differs only in letter case where there is one, and list the teams that exist. If the name is a team but the history read holds none of its tickets, parts 1 and 2 say that what was delivered and what is in progress are **not known** for that team, and parts 4 and 5 say "Not known for this team". No part says "nothing" or "none".

**People are named only in decisions and questions, as recorded**: who recorded a decision, who would know an answer. Nowhere else.

**Changing parts 4 and 5.** On the page, the person preparing the report can change, remove and add lines in parts 4 and 5 before copying it. A line whose words are changed keeps the link to the ticket it came from. Those changes are kept **in that page only**. They are not sent anywhere or stored, and they are gone when the page is reloaded or the report is read again.

**Copy and Download.** "Copy as Markdown" and Download give Markdown: every piece of text from a ticket (a title, a question, a reason, a release's name) is put in as text and nothing else, with the characters that could start markup, a link, a table or a tag escaped, by the same rule as the release documents. The only links in it are to the tracker's own ticket addresses. "Copy as plain text" is for where Markdown is not drawn (an email, a chat that draws none): no marks, no escapes, and an ampersand stays an ampersand.

**When something cannot be read**, the report says what is missing in its place, under "What this report could not read". With no history it does not say "nothing was released": it says that is not known. If the report that was made does not fit the shape a report has, the server says so as an error (the log says where), and the page says the report could not be made. It never shows a page that fails to load, and never part of a report.

## What it costs the tracker

Everything is read at most once in **five minutes** for each team looked at, **whatever period is asked for** and however many people open the page. Reading again sooner costs nothing and shows nothing new. Anything recorded or moved from the app (a decision, a flag step, a specification, a move on a board) lets go of what is held, so the report never goes on saying what is no longer so.

For one team, in those five minutes, at most:

- **The teams' names**, once for everyone, before anything is read for a team.
- **The history.** For Jira: up to four searches (stories in flight; stories released and changed in the window; the same two for defects where `tracker.defects` is set), each of at most 300 tickets in pages of 100, the most recently changed first; then the changes of those tickets, asked for 100 tickets at a time and only for the status field (and labels, with `tracker.stageLabels`), following at most 10 pages for each hundred; and the site's statuses by id (two requests, which the adapter holds for five minutes for the boards as well). A cap that was reached is said on the page. A ticket's history is never read one request at a time.
- The Team board's own reading, for the counts and what is blocked, without source control and without flags.
- One list of slices: those in flight, and those released in the window.
- One list of defects, where the tracker reads them.

For reports, and then once in five minutes for each **ticket**, **feature** and **release**, whichever periods name it:

- With `modules.specify` or `modules.release` on: the notes of at most **40 tickets** for one report, one reading of each ticket for its specification, its release decisions and its flag together. Those in a due release come first, then what was delivered, then what is nearest to release. How many were not read is said.
- The features of the slices delivered (at most 10 for one report).
- With `modules.release` on: the list of releases, and the tickets of at most 5 due releases.

What is held is bounded (500 of each kind); past that the oldest is let go, never all of it. One person may have 120 reports built in five minutes; one already built is read freely. A request that a page of another site made is refused: a report costs the tracker readings, so it is held to the same check as the routes that write.

`tracker.scope` narrows the history as it narrows the boards, except by sprint: a window of weeks spans many sprints, so the sprints in scope today are not asked about. Defects are never narrowed, as on the boards.

## What is assumed about Jira

Not checked against a real site:

- The changes are read with `POST /rest/api/3/changelog/bulkfetch`, sending `issueIdsOrKeys` (issue ids), `fieldIds`, `maxResults` and `nextPageToken`, and expecting `issueChangeLogs[].issueId` and `changeHistories[]` with `created` and `items[]` (`fieldId` or `field`, `from`, `to`, `fromString`, `toString`), and a `nextPageToken` while there is more.
- For a status change, `from` and `to` are the ids of the statuses, the same ids `GET /rest/api/3/project/{key}/statuses` gives.
- `created` on a change is taken as milliseconds; seconds and an ISO time are read too.
- A search result carries the issue's `id` beside its `key`.
- Where an issue began is what its first status change says it was changed from; with no change, where it stands now, since it was created.

An answer in any other shape is reported as the tracker being unavailable, with the cause in the server's log. It is never turned into a history that is quietly wrong.

## Spikes and enabling work

Work the boards recognise beside a slice ([shape.md](shape.md)) is counted apart from slices, and this is how:

- **Throughput.** A spike or enabling work is never a slice reaching proved, and never a slice released. It has a series of its own, "Spikes and enabling work reaching proved", shown under the team's throughput and as a column of the weekly table. The series is there only when the history holds such work; with none the measures are exactly what they were.
- **Cycle time and the forecast** are of slices, and do not include it.
- **Work in progress and ageing** include it, since it fills a column like any work. In the list of what is ageing it says what it is: "CLAIM-15 (spike)".
- **The report.** In "unplanned work", the share is of slices and defects that reached proved; a spike or enabling work is in neither number.
- **The names of a designer and a technical lead** kept in a slice's shape are in no measure and no report.

The tracker's history says which kind an item is. For Jira that is `tracker.workKinds` ([jira.md](jira.md)); the sample data has one of each.

## Not there yet

- Tasks in the history, so the team's throughput in tasks says n/a.
- A source of deployments, so the DORA measures say n/a.
- Defects found after release, as above.
- A needed-by date on a slice other than its release's.
- A mark of urgency on anything but a defect, for unplanned work.
- Blocked time from a flag or a link: only a blocked status is in the history.
- For the sample data: no blocked time (the sample has no blocked status), so its blocked days say "not known".

**Names in the output.** The cycle time measure is `cycleTime.planningToTeamDone` (it was `buildToTeamDone`); the release board's defect counts are `defectCounts.proved` and `defectCounts.deployed` (they were `readyForRelease` and `inReleaseTesting`), and its row and stage ids are `proved` and `deployed` (they were `ready-for-release` and `in-release-testing`). Output is written under the new names only. A report or payload saved under the old names is still read, as the new ones.
