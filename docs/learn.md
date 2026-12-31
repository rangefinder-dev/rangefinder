# Learn

Released is not done. Before a slice is switched on, write down what you expect to see and when you will look. When that day comes, look, and decide: continue, change, or stop. That decision is what closes the card. Work that is released and never looked at again is the commonest waste.

Learn is the part of Rangefinder that keeps those two things (the expectation and the decision) on the slice's ticket, asks for a comment where one is missing, and counts what is released and not yet decided. **It decides nothing, closes no card, removes no flag and sends nothing.** Every write is one signed-in person's explicit act.

Learn is part of proof and release ([release.md](release.md)). It is there when `modules.release` is `true`, and has no setting of its own. With the module off, nothing here exists: no section, no route, no gate, no count.

## Where it is kept

In the tracker, on the slice's ticket, as two notes Rangefinder writes and reads back, in the same way as "why this position" and the shape of a slice.

| Note                | Holds                                                                                             | Written by                     |
| :------------------ | :------------------------------------------------------------------------------------------------ | :----------------------------- |
| `learn-expectation` | What we expect to see, the review date, who wrote it and when, and the last five earlier versions | A signed-in person, in the app |
| `learn-decision`    | The decision that stands, and the last five it replaced, each as it was made                      | A signed-in person, in the app |

Each note is lines of plain words for whoever reads the ticket, a line asking them to leave it alone, and one line of data. Both need `tracker.writes.enabled`; with it off everything can be read and nothing can be kept, and the section says so.

- **A note that cannot be read is never written over.** One written by a newer version (any field this version does not know) or edited into something else is said to be so on the slice's page, shows nothing, and every write to it is refused (409 `note_unreadable`). Where the tracker shows one slice from several stories (`tracker.platformStories`) and can tell the damaged note apart, the new note goes beside it, as for every other kind of note: see "Notes on a slice shown from several stories" in [jira.md](jira.md).
- **Writing another deletes nothing.** The version before stays in the note, newest first: the last five. When a sixth would be kept, the earliest is let go, and the answer to the act that let it go says so.
- **This is a record of convenience**, like every note: anyone who may edit comments in the tracker can change it.
- An older Rangefinder does not know either kind and leaves both as they are.

## The expectation

One to three lines of what we expect to see, each optionally with a number and where it is measured, and a review date: "put the decision in the diary".

- Each line is free text, one plain line of at most 240 characters. The number (60) and where it is measured (120) are optional.
- **The review date must be a real date in a year from 2000 to 2100**, written `YYYY-MM-DD`: the 30th of February is refused, and so is the year 202 or 20226, with the reason in plain words ("The review date must be a real date between the years 2000 and 2100, written YYYY-MM-DD."). A note kept before this rule is still read as it is. **A date already past is allowed, and said**: the answer carries "The review date, 2026-11-01, is already past: it was kept as written."
- Who wrote it and when are taken from the sign-in and the clock. A request that carries either is refused.
- It leaves a line in the slice's gate log: "Expectation written: 2 lines, review on 2026-12-10".

What the ticket shows:

```text
What we expect to see once CLAIM-7 is on for users, and when we will look: review on 2026-12-10.
- More claims are sent with a photo. Number: 30% of claims. Measured in: Claims dashboard.
- Fewer calls about claim status.
Written by Ana Lima on 2026-11-28.
Earlier versions, newest first:
- 2026-11-20, Ben Okoro, review on 2026-12-01: People use it.
```

It is shown in the **Learn** section of the slice's page, with the review date said against today ("Review on 2026-12-10, in 12 days.", "The review date, 2026-11-01, passed 27 days ago."), and on a release's page beside the slice, read apart from the pack: it is no part of the pack's hash or of a release decision.

## Before it is switched on

**On for users without an expectation** is a gate (`expectation-before-on`) in the registry of [moves.md](moves.md). Like every gate it asks for a comment and never prevents.

- **Recording a flag step onto a rung users see.** The ladder's rungs that users see are "on for a group" and "on for everyone" ([release.md](release.md)). When a person records such a step and the slice has no expectation, nothing is recorded and the answer is 409 `comment_needed`, naming the gate; whatever the ladder itself points out (rehearsal, proof, a skipped rung) comes in the same answer, so there is one confirmation and not two. Sent again with `comment` and `gates: ["expectation-before-on"]`, the step is recorded. The step's own record says the gate among what was pointed out. Steps down, "off" and "on for testers" ask nothing.
- **The move to Released**, where moves are on (`tracker.moves`): the same gate, asked by the ordinary flow of a move.
- **The comment, and who writes it.** For a move it is written as every gate comment is, with the person's own Jira connection. For a flag step it is the person's own gate note where moves are on and they have a connection of their own. **Where moves are off, or the person has no connection, the comment is written by the account in `tracker.auth`, as a line of the gate log Rangefinder keeps, naming the person.** That is the owner's decision: the flag step itself is recorded by that account in the person's name, so its comment is too, and a person is never stopped from recording a step for want of a connection. Such a line is the service account's writing and says whose words it holds; it is not that person's own Jira comment. Nothing is logged as a failure for it. Both kinds are counted in the report's gate comments.
- **It answers the walk.** A comment given at the flag step, written either way, answers the walk for this gate for this slice from then on: the slice is not listed under "Past a gate with no comment recorded" for `expectation-before-on` when it later sits in Released. It answers no other gate.
- A note that is there and cannot be read asks for the comment too: it is not known to hold an expectation.

## The decision

Having looked, a person records **continue**, **change** or **stop**, with a line of why and what was seen against each expectation: **met**, **not met** or **could not tell**, each with a line.

- **Read these again.** Where the slice's feature has a fund note ([slicing.md](slicing.md)), the Learn section shows it above the decision under "Read these again": the range the feature was funded as, its assumptions and its stop conditions. The book: a feature's funding is read again at each Learn checkpoint. It is shown only; who wrote it is on the feature's page. A slice with no feature, or a feature with no fund note, shows nothing in its place.
- **By a named person, on a date**: from the sign-in and the clock.
- **Against each expectation.** The request answers the slice's expectations in their order, and one that leaves an expectation out is refused, saying how many there are. The decision keeps each expectation in full as it stood (its words, its number and where it is measured), so a later rewording does not change what was decided on. With no expectation written, a decision is still recorded and says nothing of what was seen. **Where the expectation is there and cannot be read**, the decision is recorded too and says exactly that: never that none was written.
- **A change may name the follow-up slice**, as a key or in words. **A stop says what happens to the flag.** Neither field is taken with another decision.
- **Never edited.** A later decision replaces: the earlier ones stay in the note exactly as they were made and are shown as "Replaced by a later decision", the same rule as release decisions. The last five replaced are kept.
- It leaves a line in the gate log: "Learn decision: continue. It did what we expected."

What the ticket shows:

```text
Learn decision for CLAIM-7: change. Decided by Ana Lima on 2026-12-10.
Why: People send photos, but most are refused as blurred.
- Expected: More claims are sent with a photo. Number: 30% of claims. Measured in: Claims dashboard. Seen: met. 34% in two weeks.
Follow-up: CLAIM-31
Earlier decisions, since replaced, newest first:
- 2026-12-01, Ben Okoro: stop. Why: Too early to tell. What happens to the flag: Left on for the pilot group.
```

**Who may record it: any signed-in person. This is an open decision for the owner.** The intent is "the slice's owning team's people, or the release owners". Rangefinder knows the release owners (`release.owners`) and knows which team owns a slice, but it does not know which people are in a team: a sign-in carries no team. Limiting the decision to release owners alone would shut out the team that wrote the expectation, so until a person's team is known the rule is the weaker one, and the name and date on every decision say who it was.

## Closing the card

**To Closed without a Learn decision** is the second gate (`learn-decision`): where moves are on, a move to Closed of a slice with no decision asks for a comment and then moves. **Rangefinder never closes a card by itself**: recording a decision moves nothing, and whoever decides moves the card.

Where the tracker has no Closed stage mapped (no status mapped to `closed` in `tracker.statusMap` and no `closed` label in `tracker.stageLabels`), the Learn section works all the same and says "No Closed stage is mapped for this tracker, so a card cannot be shown as closed here."

## Released and not decided

Counted per team: the slices in Released with no Learn decision, in three parts.

| Part                       | Means                                                          |
| :------------------------- | :------------------------------------------------------------- |
| Review date not reached    | An expectation is written and its review date is still to come |
| At or past the review date | The review date is today or earlier: it is due                 |
| No review date             | No expectation was written                                     |

- **The Upstream board** says it on the Released column: "Released and not decided: 5 slices. 2 at or past the review date, 1 not yet at it, 2 with no review date." ([board.md](board.md)).
- **Walk the board** lists those at or past their review date, oldest first, with the counts.
- **The five-part report** counts them at the end of each week of its period ([reporting.md](reporting.md)).
- **The roadmap does not show it.**
- It is a count of the team's system. **Nothing is counted per person**, and no answer has a place for a name.

What is read: the slices in Released that were released in the last 180 days, at most 60, the longest untouched first; more than that are said to be unread. A slice whose notes cannot be read is left out and said. A slice already Closed is not counted: the walk points it out under its gate when it was closed with no decision.

## The diary

- **Due for review**, on the Upstream page: the slices whose review date is today or past and that have no decision, oldest first, each with what it was expected to show. **It says what it could not read**: how many released slices hold a Learn note that could not be read (whether they are due is not known), and how many were not looked at; with either, it does not say "Nothing is due" as if that were known.
- **A calendar file.** "Review dates as a calendar file (.ics)" gives the review dates of the team shown: one all-day event for each slice that has a review date and no decision (released, or from in testing onward). The title is in plain words, "Learn review: " and the slice's title; the description is what the slice was expected to show. **No ticket keys unless asked** (`?keys=1`), **no people** (no organiser, no attendee, no address) and no alarm. A person adds it to their own calendar. **The tool sends nothing by itself.**
  - **An event is known by its slice and its tracker, never by its date** (its `UID` is made from both and is not the key). When a review date is changed and the file is taken in again, a calendar moves the event it has; `LAST-MODIFIED` (when the expectation was last written) and `SEQUENCE` (which grows each time it is written) tell it that the event changed.
  - **It never holds a date that is not one.** An event whose review date is not a real day from 2000 to 2100 is left out.
  - **It says when it may be incomplete**, in the calendar's own description (the calendar's `DESCRIPTION`): how many slices' notes could not be read, how many were not looked at, how many were left out for their date.
- **The morning message.** Where a notifier is configured ([board.md](board.md)) and something is due, the walk-the-board message gains one line: "Due for a Learn review: 3 slices released with the review date reached and no decision." The count only: no slice and no person is named.

## Reminders in the app

Where a review date has come, the person who wrote the expectation is reminded in the app and nowhere else. **Nothing is sent**: no email, no push notification, no chat message.

- **On the home page** (Slices), a part "Reviews due" lists the slices whose review date is today or past, with no decision, for expectations the person wrote, each with how long ago the date passed. With none due the part is not there.
- **On Upstream, in "Due for review"**, the entries the person wrote the expectation for say "You wrote this expectation." for them alone. Everyone else's view of the same list is as it was.
- **From the command line**, `rangefinder learn due [--team T] [--json]` prints the team's list as the Upstream page shows it (needs `modules.release`; reads only). It has no signed-in person, so it is not filtered to one.
- **Whose.** "Wrote" is matched on the name the expectation note was written under, which is the person's sign-in name at the time. A person whose name has changed, or two people with one name, may see another's or miss their own. It is a reminder, not a record: the diary above is the list for the team. The shared lists and counts still name nobody, and nothing is counted per person; `GET /api/learn/mine` answers only the person asking, in the shape of the diary.
- Nothing is read that the diary does not read: one reading of the released slices serves the Upstream page's list and the marks on it.

## The flag-removal prompt

The flag is removed once the decision is made. When a Learn decision is recorded and the slice's flag is still recorded on the ladder (any step recorded, at whatever rung), the Learn section prompts the person to raise the flag-removal task, with the text to use ready to copy: the flag by its one name (the approved plan's, or the name a person recorded: [release.md](release.md), "The flag's one name"; otherwise "the flag of CLAIM-7"), where the ladder says it stands, the decision, and the review question with what was seen.

- **Copy the text**, and raise the task wherever tasks are raised.
- **Or raise it in the tracker** with the button: one task under the slice, created through the same writer as the tasks of an approved plan, with the same credential rules (`tracker.writes.enabled`, the account in `tracker.auth`, saying on whose behalf). It is the person's explicit act. There is one such task for a slice: asking twice creates nothing twice. Several people asking at the same moment make one task and one line. It leaves a line in the gate log, "Flag-removal task raised: CLAIM-99", and the page names the task from then on.
- **Copy only** for a slice shown from several stories: Rangefinder cannot say which story the task belongs under, so nothing is created there.
- **Never automatic.** Recording a decision raises nothing.

**The release flag has a prompt of its own.** Once the release flag is recorded and every slice of a release has a Learn decision, the release's page prompts for a separate removal task ([release.md](release.md), "Removing the flags"). Both tasks say to close only after the review has been held, and the slice's says that a release flag holding the slice is removed by that other task. The Learn decision is still the slice's: `learn-decision` is asked on the move to Closed.

The ladder has no rung for "removed", so the prompt stays for as long as a step is recorded; once the task is raised the page says which task it is.

**A prompt to copy for whoever takes the task.** Beside the task's text is "Copy a prompt for this: removing the flag": a prompt for the person's own agent, filled with the slice and the flag's one name. It asks the agent to list every place the flag is read and every test that sets it before changing anything, to remove the check and the old path one repository at a time, to leave behaviour with the flag on unchanged, and to list stored data the old path used as a separate task for a person. Copying it sends nothing and calls no model ([documentation.md](documentation.md), "Prompts to copy").

## The API

Every route answers 404 with `modules.release` off. Every write is a POST of JSON by a signed-in person, and is refused (403 `cross_site`) when the browser says it came from another site.

| Route                                           | Does                                                                                |
| :---------------------------------------------- | :---------------------------------------------------------------------------------- |
| `GET /api/slices/:key/learn`                    | The Learn section: the expectation, the decisions, the flag-removal prompt, notices |
| `POST /api/slices/:key/learn/expectation`       | Writes the expectation: `{ lines: [{ expect, number?, measuredIn? }], reviewOn }`   |
| `POST /api/slices/:key/learn/decision`          | Records a decision: `{ decision, why, seen: [{ result, line }], followUp?, flag? }` |
| `POST /api/slices/:key/learn/flag-removal-task` | Raises the flag-removal task. The body is `{}`                                      |
| `GET /api/learn?keys=K1,K2`                     | The expectations of up to 50 slices, for a release's page                           |
| `GET /api/learn/released?team=`                 | Both of the next two together, from one reading: what the Upstream page asks        |
| `GET /api/learn/undecided?team=`                | Released and not decided, per team                                                  |
| `GET /api/learn/due?team=`                      | Due for review, with the expectation beside each                                    |
| `GET /api/learn/mine`                           | The same, for the expectations the person asking wrote: their own reminders         |
| `GET /api/learn/reviews.ics?team=&keys=1`       | The review dates as a calendar file                                                 |

Refusals: 400 `bad_request` (with a reason where what was seen does not answer each expectation), 404 `slice_not_found`, 409 `writes_off`, 409 `note_unreadable`, 409 `nothing_to_raise`, 409 `copy_only`, 502 `not_kept` (the note could not be read back as written).

## What it costs the tracker

- **A slice's Learn section:** one read of the slice and one reading of its comments for both notes; once a decision is recorded, also the flag's record, the plan note and the gate log. For a slice that has a feature, also the feature's fund note: one reading of the feature's ticket and one listing of its comments (two requests against the stand-in for Jira), and the feature's name where a fund note is found.
- **Released and not decided, due for review, the calendar file:** one list of the slices released in the last 180 days (two searches), and **one listing of each slice's comments, which serves both notes** (at most 60 slices).
- **The Upstream page makes one call** (`GET /api/learn/released`) for both of its Learn parts, and the server reads the released slices once for it. Against the stand-in for Jira that is 7 requests for 2 released slices and 67 for 60. Before this was put right the page made two calls that each read both notes of every slice apart: 17 requests for 2 slices and 253 for 60. A test holds the numbers. Nothing is held on the server between requests, so Refresh reads again.
- **The walk** reads each released slice's Learn notes once for its gates and its count together (and people's own gate comments once more: those are other notes). The morning message pays the list and one listing for each slice when it is sent.
- **The report** asks nothing more of the tracker's lists: it uses the history it has already read, and reads the Learn notes with each ticket's other notes, once, within the same bound of 40 tickets.

## Trying it with sample data

`rangefinder serve --config config/demo.release.yaml` has three slices to try it on: QUOTE-1 is released with an expectation whose review date passed a week ago and nothing decided (it is listed under "Due for review"); QUOTE-7 was closed on a recorded decision to continue; QUOTE-6 is released with neither. Every name and number in them is invented.

## Upgrading

Slices that are already Released, or already Closed, when this version arrives have no expectation and no decision. Nothing is blocked and nothing is moved. See "Upgrading" in [moves.md](moves.md) for what the walk says of them.

## Not built

- Who may record a Learn decision is any signed-in person: see above.
- No reminder is sent on a review date: no email, no push, no message. The reminders below are shown in the app, and the diary is a list and a calendar file.
- The review date is a day, with no time and no time zone: "today" is the day in UTC.
- Without a flag service connected ([launchdarkly.md](launchdarkly.md)) the prompt does not know when the flag was removed. With one, the prompt says beside the record whether the service still has the flag, or when it was removed (read from its own history), and where no step is recorded but the service shows the flag, the prompt rests on its reading and says so. The service never closes the task or removes anything: it is read only, and the removal is a person's.

## Not yet proved

- The two notes have been written and read back against the stand-ins for Jira, not against Jira Cloud.
- The calendar file has been checked against the format as remembered (RFC 5545: line ends, folding at 75 octets, escaped text, all-day dates), not opened in a calendar application.
