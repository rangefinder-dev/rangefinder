# Operate

A slice is not finished when it is released: someone has to be able to tell whether it is healthy. So before release, say what healthy looks like and where to look (the health signals). When something goes wrong, the first question is "what changed recently". This guide covers what Rangefinder has for that today.

**Rangefinder has no access to logs, measures or alerting, and is given none here.** Everything below is recorded by people, or read from the tracker and source control it already reads. It points things out; people decide. Nothing here blocks, moves, releases or switches anything.

| Part                       | Where                                                                           | Needs                                                                |
| :------------------------- | :------------------------------------------------------------------------------ | :------------------------------------------------------------------- |
| Health signals             | The Specification section of a slice's page                                     | `modules.specify`                                                    |
| A condition before release | A release's page; a gate on the move to Released and on the decision to release | `modules.specify` (the page and the decision also `modules.release`) |
| What changed recently      | The "What changed" tab, `/changes`, and `GET /api/changes`                      | `modules.operate`                                                    |

Incidents and toil items are recognised (`tracker.incidents`, `tracker.toil`: [configuration.md](configuration.md)), and the Team board's top row shows the open incidents and the state of the main line's build ([board.md](board.md)). Not built yet: a record of what an incident left behind (a test, an alert, a changed instruction, a toil item or a slice) with its gate and its page, and a toil list. See "Not built".

## Health signals

A section of the slice's specification ([specify.md](specify.md)): **up to five lines**, each saying

- **what healthy looks like**, in a line (at most 600 characters);
- **where to look**: a name ("the claims intake dashboard") or a link (at most 300 characters). A link must start with `https://` and pass the same rule every link in Rangefinder goes by; anything else that reads as a link (`http://`, a script, a bare `host:port`) is refused with the reason, and nothing is kept. **A link is shown, never fetched**: Rangefinder does not open it, check it or read what is behind it;
- and optionally **who is told when it is not so** (at most 200 characters).

Adding one and removing one are each one act by one signed-in person, like everything else in a specification: against the specification you were shown, one at a time, only where writing to the tracker is on, a note that cannot be read never written over, and for a slice shown from several stories the same one specification. A sixth is refused, never dropped. A text nobody can see is refused by the shared rule for a person's words. Each act leaves a line in the gate log: `Specification: health signal added ("...")` or `removed`.

**They are information.** There is no ninth ready condition: a slice is ready to build with or without them, and the eight conditions are what they were. They are asked for later, before release (below).

**Where they are kept.** With the specification, in its note on the slice's ticket, readable there:

```
Health signals (what healthy looks like once this is released)
- Fewer than 1 in 100 submitted claims fail to reach the claims team queue. Where to look: https://dashboards.example.com/claims/intake. Told when it is not: The claims on-call engineer.
```

**The version of the note.** A specification that has never held a health signal is kept exactly as before: version 1, or 2 where a line says why, the same data line character for character. From its first signal on the note is version 3, so that a Rangefinder from before health signals says of it "kept by a newer version ... Upgrade this deployment" and leaves it alone. **It stays version 3 when the last signal is removed**, because the data line then still holds the highest id it has given (`counters.healthSignal`), which an older version does not know; the part people read is then what it was before signals.

**An id is never given twice in one specification.** `H2` removed and another added is `H3`, also when `H2` was the highest and also when every signal had been removed. A note kept before the specification held that mark works it out from the ids it holds and from how many the slice's gate log says were ever added (one more reading, for that one act on such a note), and holds the mark from then on.

**In the context pack** ([plan-check.md](plan-check.md)) they are listed inside the slice's fence, under the examples, and the agent is told in Rangefinder's own words that they are information and not requirements: plan nothing for them that no example asks for, and never open a link in them. A pack for a slice with no signals is what it was.

## A condition before release

**On a release's page** each slice says whether it has health signals: "Health signals: 2 written.", "none written", "not known" (its specification is there and cannot be read), or "not asked of a spike" / "of enabling work". It is kept beside the pack, like the tester's two questions, so it is no part of the pack's hash and changes no decision already made. `GET /api/releases/:id/health-signals` is what the page asks; it exists only with `modules.release` and `modules.specify` both on.

- **It costs the tracker nothing more than the page already does.** The release's page reads each of its slices in full (at most 30): the slice, and one listing of its comments for its proof, its flag and its decisions. The specification comes from that same listing, and the health list is answered from that reading, held for five seconds. Against the stand-in for Jira a release's page costs the same number of requests with Specify on as with it off, and the health list adds none. (Before this it was read apart: 7 requests for 2 slices and 105 for 50, on every view.)
- **It says how many slices it did not look at.** A release with more slices than are read in full says "Health signals were not looked at for 5 slices of this release". Such a release is refused a decision in any case.

**A gate, `health-signals-before-release`** ("Released without health signals"), in the registry with the others ([moves.md](moves.md), "Gates"). Like every gate it asks for a comment and never prevents:

- **On the move to Released** through Rangefinder: a slice with no health signal (no specification, a specification with none, or one that cannot be read) is held until the person gives a comment, and then moves. The comment is their own gate note, counted in the report.
- **On a release owner's decision to release** ([release.md](release.md), "The decision"): when any slice of the release has none, the answer is 409 `comment_needed` naming the gate, how many slices and which (the first five by key). Nothing is recorded. With the comment the decision is recorded. **The comment is kept whole, in a note of its own kind (`gate-answer`) beside the decision note** on each slice of the release: which decision it answers (the release, who decided and when), the gates, the slices it was about, every word of the comment, who and when. It is readable there on the ticket, and shown with the decision on the release's page. The form says so. **The release decision note itself is not changed**: it is byte for byte what it is for the same decision with no gate comment. **Each slice that broke the gate gets a line in its gate log that points there** and holds none of the owner's words: "Gate comment [health-signals-before-release] on the release decision for 2026.11: ... Comment: see the gate answer for the release decision for 2026.11 on this ticket, which holds it in full." That line is counted in the report like any gate comment, and it answers the walk for that gate for that slice wherever the slice stands afterwards. A decision not to release asks nothing, and holds no gate comment. The gate is worked out from what the pack already read: nothing is read again for it.
- **A spike or enabling work is not asked**, as for the ready conditions. When one is moved to Released its gate log gets one fixed line, "Health signals not asked on the move to Released: this is a spike, and a spike is not held to them." It is not a gate comment and is not counted. In a release decision it is passed over.
- **Only with `modules.specify` on.** With it off the gate does not exist: nothing asks it and no report names it.

The line is written by the account in `tracker.auth`, in the gate log Rangefinder keeps, naming the owner: the decision itself is written that way.

**A comment is never cut without its whole text being kept where a person can read it.** A move's gate comment is the person's own comment on the ticket, whole ("Why: ..."), and the gate log's line beside it may be cut to fit; if that comment could not be written the person is told to add it in Jira. A flag step's gate comment is kept whole in the `gate-answer` note beside the flag's record, naming the step (its rung and time), and is shown with that step on the slice's Proof section; the gate log's line may be cut. A release decision's is in the same kind of note, as above.

**The gate answer note.** One on a slice, a list that is only added to. Its first line says what the newest answers ("Gate answer for the release decision for 2026.11 by Ana Lima on 2026-11-27."), then the gates, the slices and the comment in full, then the line Rangefinder reads. It follows the rules every note does: written only for a signed-in person's own act; for a slice shown from several stories, kept by the title key on the story the slice is shown under and read as the union of every counted note of the kind; a note that cannot be read, or a newer version's, is never written over (the act is refused and nothing is recorded, or, where the tracker can tell the notes apart, a new one goes beside it); a comment by another account is not one. It keeps the newest 12 answers; older ones go, and the gate log says how many, the answer to the act that let them go says so beside it ("The oldest gate answer on QUOTE-3 is no longer kept, to make room for this one"), and from then on the slice's Proof section and the release's page say how many older answers are no longer kept. It is kept before the act it answers, so the act is never there without it. **If the tracker then refuses the flag step, the answer stays and never reads as a step's**: the person is told their comment is kept; the Proof section lists it apart under the flag history as a gate answer whose step "was not recorded", saying why (the ticket holds no such step made at that moment); and **only the retry of that very act may take it up**: the next step recorded on the flag, when it is onto the same rung, by the same person, and sent with no comment of its own. That step is shown with the comment and the day it was given, and its gate-log line says it took the answer up. **A retry that carries its own comment supersedes the earlier answer** ("the step was recorded again on 2026-11-27 with a comment of its own, which stands in its place"), and any other step recorded since makes it lapse: either way it is kept and shown under the flag history and answers nothing further. **Where two tries were refused, each leaving an answer, only the later one may be taken up**: the earlier one says that the step was tried again and that try left an answer of its own, which the next such step takes up (or, once it has, which the step recorded on that day took up). It is never said to have been replaced by a comment the retry did not carry. An answer never answers a different later step, so a gate is never skipped: the next step is asked for its own comment. Nothing stored changes for this: which step an answer stands with is worked out on reading. It is read from the same listing of the ticket's comments as the proof, the flag and the decisions: a release's page and a slice's Proof section cost the tracker what they did (against the stand-in for Jira, 8 requests for a release of 2 slices and 66 for 30; 4 for a Proof section).

## What changed recently

The "What changed" tab (`/changes`) and `GET /api/changes?window=24h|3d|7d&team=...`. A list, **newest first**, for the last 24 hours (the default), 3 days or 7 days, of:

| Kind              | From                                                                                                                                                                                                 |
| :---------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Merge             | Source control, through the port Rangefinder already has: the merged pull requests into a main-line branch (`operate.mainLine`) that name a slice or task of the board, in the repos the tasks name. |
| Release           | The tracker's versions marked released on a day the window touches.                                                                                                                                  |
| Flag step         | The flag steps people recorded on the slices ([release.md](release.md)). Only with `modules.release` on.                                                                                             |
| Moved to Released | The tracker's own record of status changes.                                                                                                                                                          |

Each line says **when, what, and the slice or feature in plain words, with a link out**: "Merged to main in insurer/claims-service: pull request #17, ... CLAIM-11, a task of Claim for one item (CLAIM-1), part of Make a claim". A pull request opens in source control; a slice and a release open their page here.

- **No people.** Who merged, who recorded a step and what they wrote in its note are read with each item and left behind. A line has no field for a person, and a test holds that.
- **It says what it cannot see**, on the page and in the copy, every time: deployments (Rangefinder is told of none); configuration changed outside these systems (a setting changed by hand, a flag switched in a flag service, infrastructure, a secret, a database changed directly); and merges that name no slice or task, because a merge is found by the ticket key it names.
- **A source that is not connected costs its own kind only.** With source control not connected, or not answering, the releases, flag steps and moves still show, and a note says merges are not listed. The same holds for each of the others.
- **Team.** The team chosen in the header: its slices' merges, flag steps and moves. Releases are the whole project's and are listed whichever team is chosen, and a note says so.
- **Copy as Markdown** puts the same lines, in the same order, on the clipboard, with what it cannot see. Text from the tracker and from source control is escaped.
- **Nothing is cut without saying so.** At most 200 lines are listed; the count of older ones not shown is said.

How fresh it is, and what to know about the times:

- **Merges, releases and flag steps are read each time the page asks.** (The lists of slices are held by the Jira adapter for a few seconds, like everywhere else.)
- **Moves to Released come from the tracker's history of status changes, which the Jira adapter holds for up to 5 minutes.** A move made a minute ago may not be listed yet. The page says so, says "Oldest reading: ..." with the time the oldest reading it rests on was made, and **Refresh reads all of it again**: the page then asks with `fresh=1`, and the server drops what its tracker holds before reading. What the tracker holds is held for everyone, and it cannot drop only what this page reads, so one person may have it dropped at most once a minute, and everyone together at most 6 times a minute: asked sooner, the answer is from what is held, and says which bound it was. The bound for everyone holds however many people ask (the record of who asked when forgets people past 500, and cannot be used to exceed it).
- **A merge is placed by when it was merged** (GitHub's `merged_at`), not by when its pull request last changed, so an old merge somebody commented on today is not listed as a fresh one. Where a source gives no merge time, the line itself says "merged ... at a time not known; last changed 2026-11-23 08:00 UTC", is placed by that time, and a note counts such lines.
- **A release has a day and no time, and the day is the tracker site's own local day.** On a site east of UTC "today" is already tomorrow by UTC. So a release is listed when its day falls from one day before the window to one day after now, it is shown as a date and never as a time, and a note says so. Nothing is missed in any time zone; at the edges a release a day outside the window may be listed.

### What it costs

One view asks the tracker for: the slices in flight and those released within the window (two lists), the history of status changes, the tasks of those slices, the features, the versions, and **one reading of the comments of each slice whose flag steps are read, at most 40**, the most lately changed first; past 40 a note says how many were not read. Against the stand-in for Jira that is 14 requests for 2 slices and 54 for 60. Source control is asked once for each repo the tasks name, at most 10, and a note says how many repos were not searched. Nothing is kept between views. The route is refused to a page of another site, like every route that costs readings.

## Settings

```yaml
modules:
  operate: true # the What changed tab and /api/changes. Left out, it is off.
operate:
  mainLine: [main, master] # the branches a merge into which is listed. This is the default.
```

Both are the config file's alone. Health signals and their gate need no setting of their own: they come with `modules.specify`.

## Trying it with sample data

```bash
rangefinder serve --config config/demo.operate.yaml
```

Open `CLAIM-1`: its specification has two health signals, one with a link and somebody to tell and one with a name only. Open release 2026.11 from the Release board: each slice says whether it has health signals, and recording a decision to release asks for a comment because two of its slices have none. Open "What changed" and choose 7 days. Everything is invented and held in memory until the server stops.

## Upgrading

- **Slices already Released.** From this version on, with `modules.specify` on, there is one more gate. Slices released before it have no health signals. So where moves and `modules.release` are on, **the walk of the board lists every slice released within `board.releasedWithinDays` that has no health signal**, under "Past a gate with no comment recorded", until a signal is written on it or somebody adds a gate comment saying why. Nothing is blocked and nothing is moved. (The walk reads the slices released lately only with `modules.release` on.)
- **Release decisions.** With `modules.specify` and `modules.release` both on, a decision to release slices with no health signal now answers 409 `comment_needed` until it carries `comment` and `gates`. Anything of your own that posts to `/api/releases/:id/decision` must send them, or the slices must have their signals.
- **The specification note.** A specification that holds, or has held, a health signal is version 3 and cannot be read by an older Rangefinder, which says so and leaves it alone. One that never held one is unchanged. There is no way back down for such a note.
- **The release decision note and the flag record are not changed.** Their stored shape is exactly what it was: an older Rangefinder reads every decision and every flag step this version writes, with or without a gate comment. The comment is in a new kind of note, `gate-answer`, whose marker an older version does not know and passes over: it shows the decision or the step without the comment.
- **Several notes of a list kind are read together.** Where a slice holds more than one counted note of flag steps, release decisions, evidence, gate-log lines or gate answers (another version wrote one beside the first, say), every one is read and the union is shown in time order. A slice's notes are held for two seconds for the readers of one page, so a note another process has just added shows after that.
- **The report** names one more gate where Specify is on.

## Not built

- **An incident record** (what an incident left behind: a test, an alert, a changed instruction, a toil item, a slice, or "nothing, because ..."), an incident page, its gate `incident-leaves-something`, and the walk's list of incidents closed with nothing recorded. What is built of it: incidents are recognised by a configured issue type or label, and the tracker adapters read those open and those closed in the last 30 days, with their stage and when they closed ([configuration.md](configuration.md), `tracker.incidents`); the open ones are on the Team board's top row. The gate registry still sees slices only.
- **A toil list** (occurrences that grow, a Toil page, and a line in the report). What is built of it: a toil item is recognised the same way (`tracker.toil`) and the adapters read the open ones; nothing shows them yet.
- Deployments are not read: the `Deployments` port has no adapter.

## Not yet proved

Nothing here has been run against a real Jira or a real GitHub. In particular: that GitHub's list of pull requests gives `merged_at` for each merged one, as its single pull request does; and that the fix versions' release day in your site is the day they were released.
