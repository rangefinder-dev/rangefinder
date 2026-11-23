# Walk the board

The daily ritual in the book is to walk the board from the right: not person by person, but what is closest to done and what is stuck. This module gives the stand-up that reading, in the app and as a short chat message.

It points things out. It never moves a ticket, and it never names or ranks a person.

## Turn it on

```yaml
modules:
  plan: false
  review: false
  boardSummary: true
```

With the module off, `/api/board` does not exist, the boards are not in the navigation and the page says it is switched off if opened directly. The `board` command works regardless of this switch.

The same switch turns on three views to look across the work, described under [The three board views](#the-three-board-views). In the app the morning summary opens from the "Walk the board" button on the Team board (`/board`), as a panel beside it; it is also a page of its own at `/walk`.

## What it says

- **Headline.** One sentence, chosen by fixed rules; the first that applies wins:
  1. a column is over its limit: clear the one nearest to done;
  2. something is blocked: the blocked slice nearest to done, and the ticket in its way;
  3. something is stuck: look at the slice that has gone longest without an update;
  4. something is nearly done: finish the slice nearest to done;
  5. a ticket's status disagrees with its evidence: check where it really is;
  6. nothing to report (and if a column is exactly at its limit, it says so).

  Blocked comes after an over-full column, which is the whole team's problem, and before stuck: a stuck slice needs someone to find out why, a blocked one already says why, so it can be acted on this morning.
- **Start nothing new** when any limited column is at or over its limit, with the reason.
- **Columns** against their limits: ready, in build, in review, handover, in testing.
- **Nearly done:** slices in testing, handover or review, with their task progress. A slice in release testing is past that: like one that is ready for release, it is done for the team, so it is not listed here and a task there counts as done.
- **Stuck:** slices not updated for `staleAfterDays` whole days, oldest first. Backlog, ready for release, in release testing and released are never stuck.

- **Blocked:** slices not yet released that have something in the way, of their own or of one of their tasks, and what it is: the blocking ticket's key and title, or the tracker's flag. Most advanced stage first. At most 10 slices, and 10 blockers of each, are listed; the rest are counted. The chat message shows five slices and names two blockers of each.
- **Status disagrees with the evidence:** tasks whose pull requests are all merged while the ticket is still in backlog, ready, in build or in review, such as "CLAIM-12 is in build, but its pull request insurer/claims-service #41 is merged". At most 20. It needs `sourceControl` configured, and a task is matched to a pull request that mentions its key. This section appears only when source control was looked at; when it was not, the summary says nothing on the subject, which is not the same as finding nothing.

Neither moves anything. A blocker is a ticket or a flag, never a person, and a ticket that is behind its code is for a person to move.

"Updated" is the tracker's last-updated time, the best signal available today. Any edit resets it, including a comment, so a slice can look fresher than it is. If the tracker gives no time for a slice, it is never called stuck.

Where blockers come from depends on the tracker: for Jira, see "Blockers" in [jira.md](jira.md). Only blockers that are still open are shown.

## The three board views

The summary above is a reading for the stand-up. These are the boards themselves, for looking across the work at any time. All three are **read-only**: a card or chip opens the slice's page in Rangefinder, or its ticket in the tracker, and nothing on them moves a ticket, approves anything or releases anything. They follow the team chosen in the header, and each says so when the tracker hid work or cut a list short.

### Team board (`/board`)

The book has three boards, each answering one question. This is the **Team board**: what are we working on now, and what is stuck? The other two are the **Upstream board** (what have we committed to, and in what order: a row for each feature from backlog to released, which the Features view will become) and the **Release board** (what is in the next release, and is it ready: ready for release, in release testing and released, which the Release view will become).

Its columns are ready, in build, in review, handover, in testing and ready for release. "Show backlog", off unless asked for and remembered, adds backlog on the left. A slice that is past ready for release is not on this board at all: from there it is the release owner's concern, and belongs to the other two boards. The board decides this by naming its own stages, so a stage added to the workflow later stays off it.

**Cards: tasks or slices.** "Cards: Tasks / Slices" chooses what a card is. The choice is remembered, and starts as tasks.

- **Tasks** is the book's layout: a lane for each slice, and each task in the column of the task's own stage, which is often not the slice's.
  - Lanes are in feature order (by feature key, slices with no feature last), then by slice key.
  - A lane's heading has the slice's key (the link to its page), its title, its feature, the slice's own stage ("Slice in build"), where its tasks are ("4 tasks: 1 in build, 2 in review, 1 ready for release"), "n of m tasks done", what blocks it, "not updated in N days" when it is stale, and "open in tracker" when the tracker gave an address.
  - A task card has the task's key (a link to its ticket when the tracker gave an address), its title, its repo when it names one, and "Blocked by ..." when it has an open blocker of its own.
  - A task that is past ready for release, in a slice still on the board, is shown under ready for release: it is done for the team.
  - A slice with no tasks is one card, for the slice, in the slice's own column, marked "No tasks yet".
  - A task in backlog has no column until "Show backlog" is on; the lane's heading still counts it, as "1 in backlog (hidden)".
  - Each lane folds with the button beside its heading, or all at once with "Collapse all" and "Expand all". Folded, a lane keeps its heading and its counts. "Collapse all" folds every lane however many there are, including one that arrives later, and folding one lane never reopens another.
  - At most 50 tasks of a slice are listed, and at most 2,000 across the whole board: the slices nearest to done keep theirs, then by key. The rest are counted in the lane's heading as "not listed", and "n of m tasks done" counts them all. When the 2,000 is reached the page says so at the top, under "This view is incomplete".
- **Slices** is one card for each slice, in the column of the slice's stage: its key (the link to its page), title, feature, a thin bar for "n of m tasks done", and "open in tracker". "Swim lanes by feature" turns this into one row per feature across every column (slices with no feature last), each lane with a one-line count of what it holds and where, folding on its own or all at once.

In both:

- **A column's heading** says what is below it in this view ("3 tasks", or "2 slices"), then its count against its work-in-progress limit, from `board.limits`. The count against the limit is always of what the limit counts (`board.countBy`: tasks by default, each counted at its own stage, or slices) across everything in flight, whichever cards are showing and whatever the filter, so the two numbers can differ.
- **When the limit counted more than is below the heading**, the heading says so, so that "over limit" never points at cards that are not there: "4 tasks listed, 2 not listed", and under it "2 more counted are not shown here" with each reason that applies and how many it accounts for:
  - "in backlog slices while backlog is hidden": the slice is still in backlog, though some of its tasks have moved on;
  - "in slices past this board": the slice is past ready for release, or already released, with a task still at this stage;
  - "beyond those listed for each slice": tasks the server counted but did not list (see the bounds above), so their stage is not known to the page;
  - "not listed by the server": slices the limit counted that the board was not given.

  Work that is on the page under another heading is not reported: with slice cards under a limit that counts tasks, a task counted in build whose slice card sits under ready is in sight. A folded Ready for release strip keeps "listed" and "not listed" and leaves the reasons out.
- **"Over limit"** means the count is more than the limit, as in "5 of 4 tasks, over limit"; "at limit" means it is exactly the limit. Both are said in words. Backlog and ready for release have no limit.
- **"Blocked by ..."** on a slice appears when the slice or any of its tasks has an open blocker. The first is named (the slice's own before its tasks', then the task nearest to done) and the rest are counted, as in "+2 more".
- **"Not updated in N days"**, or stale, means the tracker has recorded no change to the slice for `board.staleAfterDays` whole days or more: the same rule, and the same caveat about what "updated" means, as "stuck" in the summary. Slices in backlog or ready for release are never called stale, nor is one whose update time the tracker does not give.
- **The filter** matches a slice's key, its title and its feature, and with task cards a task's key and title too. A slice that matches keeps all its tasks; otherwise only the matching tasks are shown, the lane's heading says "1 of 4 tasks match" in place of where all its tasks are, and a lane with nothing matching is left out. A matching task that has no column on the page (in backlog while backlog is hidden) makes no lane; the page says "1 match in backlog, not shown" beside how many slices are showing. Tasks that are counted but not listed cannot be matched.
- **Ready for release folds away.** On a wide screen its heading is a button: folded, the column is a narrow strip beside the board with its name and count, and its cards are not drawn. The board is never shorter than the strip, so its count can always be read. It starts open, and the choice is remembered.
- **Headings stay in view:** on a wide screen the board scrolls inside itself, no taller than the window, and the stage names with their counts stay at the top however far down the cards go.
- **Walk the board** opens the morning summary described above in a panel on the right of the board. It is asked for only when opened, fails on its own with a Retry that leaves the keyboard in the panel, and scrolls separately, so the board stays usable beside it. Refresh, in the header, reads the board and the open panel again, once each. Whether it is open is remembered. The same summary is still a page at `/walk`, which the panel links to; it no longer has a tab of its own.

Everything chosen here (cards, backlog, lanes, what is folded, the filter, the panel) is remembered in this browser only.

On a wide screen every column shows; when they do not fit, the board scrolls sideways inside itself. On a phone the columns stack and each can be folded away; with task cards each column lists its tasks under a sub-heading for each slice (its key, title, feature and where all its tasks are; what blocks it and "not updated in N days" are said once, under the first of its sub-headings in view), with slice cards and "Swim lanes by feature" the features are sub-headings, and Walk the board is a section above the board that folds.

### Features (`/features`)

One row per feature, in key order, with slices that have no feature last. Each row opens with the feature's title (a link to the tracker when it has an address) and its shape in words, nearest to done first: "5 slices: 1 in testing, 2 in build, 2 ready". Its slices are then laid out left to right under the stage headings, as chips that link to the slice; a blocked slice says "blocked".

Released slices are not shown, because the tracker lists only work in flight. A feature with nothing on the right may still have released slices.

### Release (`/release`)

What is on its way out, in four sections: in release testing; ready for release; in testing; handed over, waiting for testing. It opens with one line, such as "3 slices ready for release across 2 repos; 1 is blocked", which counts only the slices that are ready for release, followed by how many are in release testing when any are ("1 slice in release testing.").

For each slice: its key, title and feature; its blockers; and its tasks grouped by repo, each with its stage, so it is plain what would deploy from where.

When `modules.plan` is on and a plan is kept on the slice, the row also gives the plan's flag ("Dark behind claims.photo", with its description) and whether every task in the plan says it merges dark. That is what the plan says, not a check of the code or of the flag.

Its limits:

- Reading a plan costs at least one tracker read per slice (more on a ticket with many comments), and none after the tracker stops answering, so plans are read only for the slices in these four sections, for at most 30 of them, nearest to release first, four at a time. Past 30 the page says how many were not read.
- A plan that cannot be read leaves that one slice without flag detail ("The plan could not be read"); it never fails the page.
- A flag's description is cut at 300 characters.
- With `modules.plan` off no plan is looked for and the page says nothing about flags.

## Settings

```yaml
board:
  limits:
    ready: 6
    in-build: 4
    in-testing: 3
  staleAfterDays: 3
  countBy: task
  releasedWithinDays: 14
```

All optional; those are the defaults, and they are the book's. The columns are `ready`, `in-build`, `in-review`, `handover` and `in-testing`; review and handover have no limit unless you give one. A column left out keeps its default; set it to `null` to lift its limit. `countBy` is `task` (the team board holds the tasks of the slices in build) or `slice`. `in-release-testing`, like `ready-for-release`, is not a column a limit can be set on.

`releasedWithinDays` is how long a released slice stays listed for the boards that show released work (upstream and release, which are being built; no page shows released slices yet): a whole number of days from 1 to 90. The morning summary does not use it. What "released within" means depends on the tracker: for Jira it is the ticket's last update, see "Recently released slices" in [jira.md](jira.md). The tasks of released slices count towards the same task cap as the tasks of work in flight. `rangefinder check` reads the released slices once with this setting and says how many it found.

## Post it to chat

To Microsoft Teams, as a card (see [teams.md](teams.md) for setting up the channel):

```yaml
notifier:
  kind: teams
  urlEnv: RANGEFINDER_TEAMS_WEBHOOK
server:
  publicUrl: https://rangefinder.your-company.example
```

With `server.publicUrl` set, each slice in the card links to its page and the card has an "Open the board" button; without it the card has no links.

To Slack, or anything else that takes a webhook:

```yaml
notifier:
  kind: webhook
  urlEnv: RANGEFINDER_CHAT_WEBHOOK
  format: slack
```

`urlEnv` is the **name** of the environment variable holding an incoming-webhook address. Anyone with the address can post to the channel, so it is a secret and never goes in the file. For `webhook`, `format` is `slack`, `plain-json`, or `teams` (one plain text block; prefer `kind: teams`).

```bash
rangefinder board            # print it
rangefinder board --send     # print it and post it
```

### On a schedule

The server can post it by itself:

```yaml
schedule:
  boardSummary:
    at: 08:45
    days:
      - mon
      - tue
      - wed
      - thu
      - fri
    timeZone: Australia/Melbourne
```

`at` is a 24-hour time in `timeZone`, which is required (a server's own zone is rarely the team's) and keeps the time fixed when the clocks change. `days` defaults to Monday to Friday. It needs a tracker, `notifier` set and the module on, and start-up fails if either is missing. The server's log says when the next one is due.

- It is sent once for each due time and never retried. If the tracker or the chat tool is down at that moment, that day's is missed and the log says so.
- It is not sent more than 15 minutes late. If the server was down or asleep for longer than that at the time, that day's is skipped.
- **Run the schedule in one instance.** Each running server with a schedule posts its own copy, so with several replicas give the setting to one of them, or use the command below from your own scheduler instead.

Or run `rangefinder board --send` from a scheduler you already have (cron, a scheduled pipeline, a Kubernetes CronJob running the same image). Titles from the tracker are made harmless before posting: no mentions, no links, bounded length.

## Not yet proved

The Slack and Teams message shapes are written from their published formats and have not been posted to a real channel. Send one to a test channel first.
