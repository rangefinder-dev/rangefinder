# The gate log

Each slice has a gate log: a running list of what passed through Rangefinder's gates for that slice, who did it and when. It is shown on the slice's page in the web app, under **Gate log**, newest first.

## What is recorded

One line for each of these, once it has succeeded:

| Act                                             | Line                                                                                                                                                                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A plan is submitted on the slice's page         | `Plan <hash> submitted (2 tasks)`                                                                                                                                                                                  |
| A plan is approved, in the app or by command    | `Plan <hash> approved: 2 tasks created, 0 already there`                                                                                                                                                           |
| A review is left on a pull request of the slice | `Review of owner/repo#42 at <commit>: 3 findings (1 high)`                                                                                                                                                         |
| A person records a proof of an example          | `Proof by hand: CLAIM-1-E1 passed in pre-production with the flag on`                                                                                                                                              |
| A person overrides a failing run                | `Override by hand: CLAIM-1-E1 passed in pre-production with the flag on although the run is failing, because: <their reason>`                                                                                      |
| A person confirms a test still fits new wording | `Confirmed that the test for CLAIM-1-E1 still fits its wording (8b78ae), in pre-production`                                                                                                                        |
| A build reports evidence                        | `Evidence from a run in pre-production with the flag on, commit 5f3a9c1: 2 examples passed` (by "an automated run")                                                                                                |
| A person records a step of the flag             | `Flag recorded as on for testers`, or `..., with 2 things pointed out first: <their reason>`                                                                                                                       |
| A release owner records a decision              | `Release 2026.11: decided to release, on pack <hash>`, on each slice of the release                                                                                                                                |
| A reviewer decides on a finding                 | `owner/repo#42: finding "<title>" marked must fix`, `kept as a comment`, `dismissed` or `decision undone`                                                                                                          |
| Act                                             | Line                                                                                                                                                                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A plan is submitted on the slice's page         | `Plan <hash> submitted (2 tasks)`                                                                                                                                                                                  |
| A plan is approved, in the app or by command    | `Plan <hash> approved: 2 tasks created, 0 already there`                                                                                                                                                           |
| A review is left on a pull request of the slice | `Review of owner/repo#42 at <commit>: 3 findings (1 high)`                                                                                                                                                         |
| A reviewer decides on a finding                 | `owner/repo#42: finding "<title>" marked must fix`, `kept as a comment`, `dismissed` or `decision undone`                                                                                                          |
| A person changes the slice's specification      | `Specification: example CLAIM-1-E3 added ("<title>")`, `question Q1 answered: "<decision>"`, `three-perspectives session ended (2 examples added)`, and the like: one line for each act ([specify.md](specify.md)) |
| A person writes why a slice is where it is      | `Why this position: "<the why>" (written when ahead of CLAIM-1)` ([board.md](board.md), "Why this position")                                                                                                       |
| A move through Rangefinder breaks a gate        | `Gate comment [column-limit] on the move to In build: <reason> Comment: <the person's words>`: one line for each gate broken ([moves.md](moves.md), "Gates")                                                       |

The plan's hash is cut to its first 12 characters and the commit to its first 7. A review is logged only when it found which slice the pull request belongs to, and only when the pull request is in a repo one of that slice's tasks names: a pull request can mention any key, and that alone does not let it write to that slice's ticket. The counts on a review line are what that run found; when the model did not run the line ends `(rules only)`, and earlier findings may still stand on the pull request. The same thing by the same person twice running is one line.

Nothing is recorded for an act that was refused or failed, and reading a page records nothing.

## Where it is kept

In the tracker, as one note on the slice's ticket, beside the plan and its approval. Rangefinder keeps no database of its own. Each entry is one line of that note:

```
2026-11-23 09:05  Ana Lima: Plan 0123456789ab submitted (2 tasks)
```

The time is UTC, to the minute. New lines are added at the end. When the note is full, the oldest lines are dropped and the first line becomes `(earlier entries dropped)`. The page shows the newest 100 entries; the note may hold more.

The log needs writing to the tracker to be switched on. Without it nothing is recorded, and entries recorded earlier can still be read.

**One kind of line is not written by Rangefinder's account.** The line for a move that broke a gate is written by the person who made the move, with their own Jira connection, as a note of their own on the ticket (a comment whose last line is `rangefinder:gate-comment`, with one `Gate comment [gate-id] ...` line for each gate). It needs `tracker.moves`, not `tracker.writes`.

**A gate comment is never signed.** With signed notes on ([signed-notes.md](signed-notes.md)), the gate log note Rangefinder keeps is signed like any other note it writes, and the slice's page says whether it is still as written. A gate comment is a person's own comment, written with their own connection, so Rangefinder holds no key to sign it with; the page counts them apart as the person's own.

**A gate comment is a person's own Jira comment, and is trusted as that and no further.** Anyone who can comment on the ticket can write one, under their own Jira name. So from such a comment only its gate-comment lines are read, and every other line is ignored: it cannot put a plan, a review, a release decision or anything else into the log. Who made it is the comment's author as Jira reports it ("author not known" where Jira gives none), never a name written in it, so it cannot claim to be another person's. When is the time Jira says the comment was made, never a time written in it. The slice's page shows these beside the log, in order of time; the walk and the count of gate comments read them; and everything else that goes by the gate log, such as which tasks a plan made, reads only the log Rangefinder keeps itself.

## What it is not

- **It is best effort.** A line is written after the act it records. If the line cannot be written, the act still stands and nobody is told: a plan is never refused because its log line failed.
- **It never holds the person up for long.** Writing the line is given five seconds. After that the act is answered and the line may or may not land.
- **Two acts close together can lose one line.** The note is read, added to and written back, which takes several requests to the tracker. If two people act on one slice within those seconds, one line can overwrite the other. Two first-ever lines at once can each create a note in Jira; only the oldest is then read and added to, and the other stays on the ticket.
- **It is a record of convenience, not an audit trail.** The log is a note on a ticket. Anyone who may edit comments in the tracker can change or delete it, and the page shows whatever the note says. Lines that do not read as entries are left out of the page. For proof of who approved what, use the tracker's own history and the pull request.

Names and descriptions in the log are shown as plain text and cut to one short line each.

## Right-size line at the claim

The line for the right-size question now reads `Right size at the pull: "Can this get from planning to proved in a week or two?" answered yes.` Lines written with the earlier question ("Is this small enough to finish in a few days?") stay valid and are read as before.
