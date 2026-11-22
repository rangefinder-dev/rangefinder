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
- **Nearly done:** slices in testing, handover or review, with their task progress.
- **Stuck:** slices not updated for `staleAfterDays` whole days, oldest first. Backlog, ready for release and released are never stuck.

- **Blocked:** slices not yet released that have something in the way, of their own or of one of their tasks, and what it is: the blocking ticket's key and title, or the tracker's flag. Most advanced stage first. At most 10 slices, and 10 blockers of each, are listed; the rest are counted. The chat message shows five slices and names two blockers of each.
- **Status disagrees with the evidence:** tasks whose pull requests are all merged while the ticket is still in backlog, ready, in build or in review, such as "CLAIM-12 is in build, but its pull request insurer/claims-service #41 is merged". At most 20. This section appears only when source control was looked at; when it was not, the summary says nothing on the subject, which is not the same as finding nothing.

Neither moves anything. A blocker is a ticket or a flag, never a person, and a ticket that is behind its code is for a person to move.

"Updated" is the tracker's last-updated time, the best signal available today. Any edit resets it, including a comment, so a slice can look fresher than it is. If the tracker gives no time for a slice, it is never called stuck.

Where blockers come from depends on the tracker: for Jira, see "Blockers" in [jira.md](jira.md). Only blockers that are still open are shown.

## Settings

```yaml
board:
  limits:
    ready: 6
    in-build: 4
    in-testing: 3
  staleAfterDays: 3
  countBy: task
```

All optional; those are the defaults, and they are the book's. The columns are `ready`, `in-build`, `in-review`, `handover` and `in-testing`; review and handover have no limit unless you give one. A column left out keeps its default; set it to `null` to lift its limit. `countBy` is `task` (the team board holds the tasks of the slices in build) or `slice`.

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

## Not wired yet

Both new readings exist as functions and are tested, and the board summary carries blockers as soon as the tracker supplies them. Two things are still to be connected by whoever owns the server and the command:

- **Status against evidence** needs the caller to ask source control which tasks have all their pull requests merged, pass that to `findStatusMismatches`, and give the result to `summariseBoard` as `mismatches`. Until then the section never appears.
- **The page** in the web app does not draw either section yet.
