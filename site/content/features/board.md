---

title: The board and the walk
summary: What is at a limit, what is nearly done, and what has not moved, drawn from the tracker each time.
---

[[shot board]]

The Team board shows a team's slices in columns, from Committed to In testing. Above the columns it shows what the team needs to know first: open production incidents, and whether the build of the main line is green, red since when, or not known.

Limits are advice. A column over its suggested limit says so in words, and nothing is refused. A slice or a defect that has not changed in three days is called not updated, with the days.

## Walk the board

[[shot walk]]

The daily ritual in the book is to walk the board from the right: not person by person, but what is closest to done, and what is stuck. The walk gives that reading as a page, and as a short message posted to chat on a schedule.

- What is over its limit, so the team starts nothing new and helps clear it.
- What is blocked, and by what.
- What has not moved.
- Linked documents that have not been checked against the code lately.

It never names or ranks a person.

## Moves

Where the config allows it, a person can move their own card from the board. The move is made in Jira, as that person, with their own Jira account. The app moves nothing by itself and keeps no stage of its own. A move that breaks a rule asks why: see [gates that comment](/features/gates/).

## In the docs

Read [walk the board](doc:board), [moving work](doc:moves) and [the Team Teams chat post](doc:teams).
