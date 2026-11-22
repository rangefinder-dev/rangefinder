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
  2. something is stuck: look at the slice that has gone longest without an update;
  3. something is nearly done: finish the slice nearest to done;
  4. nothing to report (and if a column is exactly at its limit, it says so).
- **Start nothing new** when any limited column is at or over its limit, with the reason.
- **Columns** against their limits: ready, in build, in review, handover, in testing.
- **Nearly done:** slices in testing, handover or review, with their task progress.
- **Stuck:** slices not updated for `staleAfterDays` whole days, oldest first. Backlog, ready for release and released are never stuck.

"Updated" is the tracker's last-updated time, the best signal available today. Any edit resets it, including a comment, so a slice can look fresher than it is. If the tracker gives no time for a slice, it is never called stuck.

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

## Not built yet

The design also calls for two things this version does not do: saying what is **blocked and why** (the tracker port does not read blockers yet), and flagging a ticket whose **status disagrees with its evidence** (merged, yet still "in build").
