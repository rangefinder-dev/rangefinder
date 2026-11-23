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

With the module off, `/api/board` does not exist, the page is not in the navigation and says it is switched off if opened directly. The `board` command works regardless of this switch.

The same switch turns on three views to look across the work, described under [The three board views](#the-three-board-views). The morning summary is at `/walk` in the app; `/board`, where it used to be, is now the column board, which links to it.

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

### Board (`/board`)

A column for each stage in workflow order: ready, in build, in review, handover, in testing, ready for release, in release testing. "Show backlog" adds backlog on the left. Released slices are not in the tracker's list of work in flight, so there is no column for them.

- **A column's heading** carries its count against its work-in-progress limit, from `board.limits`. The count is of what the limit counts (`board.countBy`: tasks by default, each counted at its own stage, or slices), which is why it can differ from the number of cards under it; the cards are always slices. A column with no limit says how many slices it holds.
- **"Over limit"** means the count is more than the limit, as in "5 of 4 tasks over limit"; "at limit" means it is exactly the limit. Both are said in words. Backlog, ready for release and in release testing have no limit.
- **A card** is a slice: its key (the link to its page), title, feature, a thin bar for "n of m tasks done", and "open in tracker" when the tracker gave an address.
- **"Blocked by ..."** appears when the slice or any of its tasks has an open blocker. The first is named (the slice's own before its tasks', then the task nearest to done) and the rest are counted, as in "+2 more".
- **"Not updated in N days"**, or stale, means the tracker has recorded no change to the slice for `board.staleAfterDays` whole days or more: the same rule, and the same caveat about what "updated" means, as "stuck" in the summary. Slices in backlog, ready for release or in release testing are never called stale, nor is one whose update time the tracker does not give.
- **Headings stay in view:** on a wide screen the board scrolls inside itself, no taller than the window, and the stage names with their counts stay at the top however far down the cards go.
- **Controls:** a text filter over key, title and feature; "Swim lanes by feature", which turns the board into one row per feature across every column (slices with no feature last), each lane with a one-line count of what it holds and where, and each one folding on its own or all at once with "Collapse all" and "Expand all" (on a phone, where the columns stack, the features are sub-headings inside each column instead); "Show backlog". They are remembered in the browser, per person. The filter narrows the cards, never the counts against the limits.

On a wide screen every column shows; when they do not fit, the board scrolls sideways inside itself. On a phone the columns stack and each can be folded away.

### Upstream (`/upstream`)

Of the book's three boards (upstream, team and release), this is the upstream board: "what have we committed to, and in what order?", for whoever owns priority. It replaces the Features page, and `/features` now leads here.

One row per feature, in key order, with slices that have no feature last. The slices are chips under six columns:

| Column                | Holds                                                                                 |
| :-------------------- | :------------------------------------------------------------------------------------ |
| Backlog               | slices not yet ready                                                                  |
| Ready                 | slices ready to start                                                                 |
| In delivery           | in build, in review, handover and in testing together; each chip says which, in words |
| Ready for release     | done for the team                                                                     |
| In release testing    | with the release owner                                                                |
| Released, last N days | slices released within `board.releasedWithinDays`                                     |

- **Filter** narrows the chips by key, title or feature and says how many match; a row with nothing matching is left out. It never narrows the counts in the headings. It is remembered in the browser.
- **A column's heading** counts the slices in it across every feature. The Released heading says the window, as in "Released, last 14 days".
- **A feature's row** opens with its title, its shape in words, left to right, as in "6 slices: 2 in backlog, 1 in delivery, 3 released", then how many are blocked when any are, and "open in tracker" when the tracker gave the feature an address. A feature whose every slice has been released keeps its row for as long as one of them is inside the window.
- **A chip** is a slice: its key and title, linking to its page. It says "blocked" when the slice or one of its tasks has an open blocker, and "not updated in N days" by the same rule as the team board.
- **Rows fold.** Each feature's name is a button that folds its row down to the one line that says what it holds; "Collapse all" and "Expand all" do every row at once.
- **Backlog and Released can be hidden** with "Show backlog" and "Show released". Both show unless switched off. Hiding a column takes its chips off the page and nothing out of the counts: a row still says "2 in backlog".
- **Headings stay in view:** on a wide screen the board scrolls inside itself, no taller than the window, and the column names with their counts stay at the top.
- **On a phone** the rows stack: each feature is a section, with its slices listed under the name of each column it has something in.

Which rows are folded and which columns are hidden is remembered in the browser, per person. The board follows the team chosen in the header, and says so when the tracker hid work or cut a list short (released slices have a cap of their own).

What "released within" means depends on the tracker: for Jira it is the ticket's last update, see "Recently released slices" in [jira.md](jira.md).

It is served by `GET /api/upstream` (with `?team=` as the other boards), which is not there when `modules.boardSummary` is off.

**Not yet:**

- **Order of commitment.** The book's upstream board is read top to bottom as the order things were committed to. The tracker's rank is not read today, so nothing here is in priority order: features are in key order, and so are the chips within a cell. The page says so.
- **A text filter.** The Features page had none, and this one has none.

### Release (`/release`)

The book has three boards, each answering one question: upstream (what have we committed to, and in what order?), team (what are we working on now, and what is stuck?) and release. This is the **Release board**: what is in the next release, and is it ready? It is for the release owner, testers and product owners.

Three columns of slices: **Ready for release**, **In release testing** and **Released**. Work that is handed over or in testing is not here; it is the team's, on the Board. When any is in testing the page says how many, as "coming next", with a link there.

- **The opening line** says it in words: "3 slices ready for release across 2 repos; 1 is blocked. 1 slice in release testing. 2 slices released in the last 14 days." The repos and the blocked count are of the slices that are ready for release.
- **Released** holds the slices released within `board.releasedWithinDays`, and its heading says the window: "Released, last 14 days". **"Released" is dated by the tracker's last update** to the ticket, not by a release date, which trackers rarely keep: a released ticket that someone comments on comes back into the window, and one released and never touched since drops out after it (for Jira, see "Recently released slices" in [jira.md](jira.md)). Each released card says the day of that last update. At most 100 are listed, the most recently updated first, and the page says how many more there were.
- **A card** is a slice: its key (the link to its page), title and feature; what is blocked and by what; a thin bar for "n of m tasks done"; "open in tracker" when the tracker gave an address; and its tasks grouped by repo, each with its stage, so it is plain what would deploy from where.
- **Plan detail.** When `modules.plan` is on and a plan is kept on the slice, the card also gives the plan's flag ("Dark behind claims.photo", with its description) and whether every task in the plan says it merges dark. That is what the plan says, not a check of the code or of the flag.
- **Headings stay in view:** on a wide screen the board scrolls inside itself, no taller than the window, and the column names with their counts stay at the top.
- **Controls**, remembered in the browser, per person:
  - a text filter over key, title and feature, which says how many slices match. It narrows the cards, never the counts in the headings.
  - "Group by repo" (off to begin with) turns the board into one lane per repo across the columns, in name order with "No repo" last. A slice with tasks in two repos is in both lanes; in each it lists that repo's tasks and says where the others are ("Also in insurer/ios-app"). A slice with no tasks is under "No repo". Each lane has a one-line count of what it holds, and folds on its own or all at once with "Collapse all" and "Expand all".
  - "Show released" (on to begin with) hides the Released column when unticked. The opening line still counts what was released.

On a phone the columns stack as sections, each of which can be folded away, and with "Group by repo" the repos are sub-headings inside each column.

Its limits:

- Reading a plan costs at least one tracker read per slice (more on a ticket with many comments), and none after the tracker stops answering. So plans are read only for slices that are ready for release or in release testing, never for released ones; for at most 30 of them, nearest to release first (in release testing, then ready for release), four at a time. Past 30 the page says how many were not read.
- A plan that cannot be read leaves that one slice without flag detail ("The plan could not be read"); it never fails the page.
- A flag's description is cut at 300 characters.
- With `modules.plan` off no plan is looked for and the page says nothing about flags.
- Released slices are asked of the tracker with a cap of their own; when the tracker cuts its list, the page carries its message.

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

`releasedWithinDays` is how long a released slice stays listed for the boards that show released work (the upstream and release boards): a whole number of days from 1 to 90. The morning summary does not use it. What "released within" means depends on the tracker: for Jira it is the ticket's last update, see "Recently released slices" in [jira.md](jira.md). The tasks of released slices count towards the same task cap as the tasks of work in flight. `rangefinder check` reads the released slices once with this setting and says how many it found.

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
