# Operate

A slice is not finished when it is released: someone has to be able to tell whether it is healthy. So before release, say what healthy looks like and where to look (the health signals). When something goes wrong, the first question is "what changed recently". This guide covers what Rangefinder has for that today.

**Rangefinder reads no logs.** Everything below is recorded by people, or read from the tracker and source control it already reads. The one exception is optional: where an admin connects Prometheus or Grafana ([observability.md](observability.md)), the first diagnosis also shows the alerts that are firing and the measures the admin chose, read, with their source and time. It points things out; people decide. Nothing here blocks, moves, releases or switches anything.

| Part                       | Where                                                                                        | Needs                                                                |
| :------------------------- | :------------------------------------------------------------------------------------------- | :------------------------------------------------------------------- |
| Health signals             | The Specification section of a slice's page                                                  | `modules.specify`                                                    |
| A condition before release | A release's page; a gate on the move to Released and on the decision to release              | `modules.specify` (the page and the decision also `modules.release`) |
| What changed recently      | The "What changed" tab, `/changes`, and `GET /api/changes`                                   | `modules.operate`                                                    |
| What an incident left      | An incident's page, `/incidents/KEY`; a gate on its move to a done stage; a part of the walk | `modules.operate`, and incidents recognised (`tracker.incidents`)    |
| The toil list              | The "Toil" tab, `/toil`; one line in the report                                              | `modules.operate`, and toil items recognised (`tracker.toil`)        |

Incidents and toil items are tracker items the file says are such (`tracker.incidents`, `tracker.toil`: [configuration.md](configuration.md)). The Team board's top row shows the open incidents and the state of the main line's build ([board.md](board.md)); each incident there opens its page here.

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
- **On the release's own decision** (where `release.deploymentMeaning` is `deployment`): the same gate is asked, once for the release, naming the slices that lack a signal. The comment is kept whole on the decision, in the release's note of kind `release-record-decision`, and each of those slices gets a line in its gate log that points there.
- **Only with `modules.specify` on.** With it off the gate does not exist: nothing asks it and no report names it.

The line is written by the account in `tracker.auth`, in the gate log Rangefinder keeps, naming the owner: the decision itself is written that way.

**A comment is never cut without its whole text being kept where a person can read it.** A move's gate comment is the person's own comment on the ticket, whole ("Why: ..."), and the gate log's line beside it may be cut to fit; if that comment could not be written the person is told to add it in Jira. A flag step's gate comment is kept whole in the `gate-answer` note beside the flag's record, naming the step (its rung and time), and is shown with that step on the slice's Proof section; the gate log's line may be cut. A release decision's is in the same kind of note, as above.

**The gate answer note.** One on a slice, a list that is only added to. Its first line says what the newest answers ("Gate answer for the release decision for 2026.11 by Ana Lima on 2026-11-27."), then the gates, the slices and the comment in full, then the line Rangefinder reads. It follows the rules every note does: written only for a signed-in person's own act; for a slice shown from several stories, kept by the title key on the story the slice is shown under and read as the union of every counted note of the kind; a note that cannot be read, or a newer version's, is never written over (the act is refused and nothing is recorded, or, where the tracker can tell the notes apart, a new one goes beside it); a comment by another account is not one. It keeps the newest 12 answers; older ones go, and the gate log says how many, the answer to the act that let them go says so beside it ("The oldest gate answer on QUOTE-3 is no longer kept, to make room for this one"), and from then on the slice's Proof section and the release's page say how many older answers are no longer kept. It is kept before the act it answers, so the act is never there without it. **If the tracker then refuses the flag step, the answer stays and never reads as a step's**: the person is told their comment is kept; the Proof section lists it apart under the flag history as a gate answer whose step "was not recorded", saying why (the ticket holds no such step made at that moment); and **only the retry of that very act may take it up**: the next step recorded on the flag, when it is onto the same rung, by the same person, and sent with no comment of its own. That step is shown with the comment and the day it was given, and its gate-log line says it took the answer up. **A retry that carries its own comment supersedes the earlier answer** ("the step was recorded again on 2026-11-27 with a comment of its own, which stands in its place"), and any other step recorded since makes it lapse: either way it is kept and shown under the flag history and answers nothing further. **Where two tries were refused, each leaving an answer, only the later one may be taken up**: the earlier one says that the step was tried again and that try left an answer of its own, which the next such step takes up (or, once it has, which the step recorded on that day took up). It is never said to have been replaced by a comment the retry did not carry. An answer never answers a different later step, so a gate is never skipped: the next step is asked for its own comment. Nothing stored changes for this: which step an answer stands with is worked out on reading. It is read from the same listing of the ticket's comments as the proof, the flag and the decisions: a release's page and a slice's Proof section cost the tracker what they did (against the stand-in for Jira, 8 requests for a release of 2 slices and 66 for 30; 4 for a Proof section).

## What changed recently

The "What changed" tab (`/changes`) and `GET /api/changes?window=24h|3d|7d&team=...`. A list, **newest first**, for the last 24 hours (the default), 3 days or 7 days, of:

| Kind              | From                                                                                                                                                                                                                           |
| :---------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Merge             | Source control, through the port Rangefinder already has: the merged pull requests into a main-line branch (`operate.mainLine`) that name a slice or task of the board, in the repos the tasks name.                           |
| Release           | The tracker's versions marked released on a day the window touches.                                                                                                                                                            |
| Flag step         | The flag steps people recorded on the slices ([release.md](release.md)), each with the flag's one name where one is known ("Flag claims.photo-upload recorded as off"). Only with `modules.release` on.                        |
| Flag change       | With a flag service connected ([launchdarkly.md](launchdarkly.md)): a change in its history ("Flag claims.photo-upload was switched on in production (read from LaunchDarkly)"). A time, a kind and an environment, never who. |
| Moved to Released | The tracker's own record of status changes.                                                                                                                                                                                    |
| Deployment        | Only where `deployments` is set ([deployments.md](deployments.md)): a deployment to an environment named as production, read from GitHub or GitLab, with its state and "read from ..." on the line.                            |

Each line says **when, what, and the slice or feature in plain words, with a link out**: "Merged to main in insurer/claims-service: pull request #17, ... CLAIM-11, a task of Claim for one item (CLAIM-1), part of Make a claim". A pull request opens in source control; a slice and a release open their page here.

- **No people.** Who merged, who recorded a step and what they wrote in its note are read with each item and left behind. A line has no field for a person, and a test holds that.
- **It says what it cannot see**, on the page and in the copy, every time: deployments (Rangefinder is told of none, unless `deployments` is set: then only those GitHub or GitLab reports, to the environments named as production, and a line says it was "read from GitHub deployments", see [deployments.md](deployments.md)); configuration changed outside these systems (a setting changed by hand, a flag switched in a flag service unless one is connected, infrastructure, a secret, a database changed directly); and merges that name no slice or task, because a merge is found by the ticket key it names.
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

## Incidents: what each one left behind

The book's chapter 13: an incident that leaves nothing behind will happen again. So each incident says what it left: **a test** (an https link), **an alert** (its name, at most 200 characters), **a changed instruction** (an https link), **a toil item** (its key), **a slice** (its key), or **"nothing, because ..."** with a reason a person can see (at most 500 characters). One or more of them, at most 20.

**An incident is not a slice.** It has no specification, no plan, no proof, no ready conditions and no slice gates, and it is on no board's columns. It has a page, which is read-only apart from this one note.

**The incident page** (`/incidents/KEY`, `GET /api/incidents/:key`): the title, whether it is open or closed, its stage, when it was opened (the ticket was made) and when it closed, the link out to its ticket, and what it left behind, each thing with who recorded it and the day. **No other person is on the page**: nobody is assigned, named or counted. It says when it was read. A link is shown, never fetched. A key that is not an incident (a slice, a toil item, a defect) is not found. **The page is not team-scoped**: an incident of any team opens for anyone signed in who has its key, as a slice's page does; only the lists (the top row, the walk) go by the team chosen.

**Recording a thing** (`POST /api/incidents/:key/left-behind` with `kind` and `value`) is one signed-in person's explicit act, only where writing to the tracker is on (`tracker.writes.enabled`). A value that is not what its kind takes is refused with the reason and nothing is kept; the same thing twice is refused; a twenty-first is refused, never dropped. **A key is checked against the tracker, with one read of that one ticket**: a slice must be a slice (or a spike or enabling work) the tracker lists in scope, a toil item one it recognises, and never the incident itself. One that is not is refused, saying so. If that read fails the answer says the key could not be checked and nothing is recorded: try again, or record "nothing, because ...". Against the stand-in for Jira the check costs 2 requests for a slice and 1 for a toil item; a link, a name and a reason cost none.

**Where it is kept: a note of its own kind (`incident-left-behind`) on the incident's own ticket**, readable there, written by the account in `tracker.auth` for the person named:

```
What incident OPS-2 left behind: 2 things recorded.
- A test: https://github.example.com/insurer/claims-service/pull/31 (recorded by Priya Nair on 2026-11-18)
- An alert: Receipt upload failures over 5% for 5 minutes (recorded by Sam Okoro on 2026-11-19)
Kept by Rangefinder. It reads the next line, so please leave it as it is.
{"v":1,"incident":"OPS-2","entries":[...]}
```

- **It is only ever added to.** Nothing recorded is edited or removed from here, so there is no earlier version to lose. The data line keeps each person's name, address and the moment; the page shows the name and the day.
- **A note that cannot be read is never written over**: one typed over by hand, one a newer version wrote (another `v`), or one that names another incident. The page says it is there, nothing can be recorded until it is repaired or removed in the tracker, and it is never taken for "nothing recorded" or for "something recorded".
- **A comment by another account is not the note**: only a comment by the account in `tracker.auth` that ends with the marker is read, as for every note.
- **No existing note kind changed.** This is a new marker that an older Rangefinder does not know and passes over.

**Moving an incident** from its page: where `tracker.moves` is on and the person has connected their own Jira account, the page has "Move this incident to" with every stage. It is the same move a card's is, by its own route (`POST /api/incidents/:key/move`, which moves an incident and answers not found for anything read to be something else), as the person, bounded as every move is; the tracker's workflow decides whether the move can be made. The route does not say what the item is to anything that decides a gate: that is read again there, and `POST /api/issues/:key/move` for an incident's key is held to the same gates. A toil item is not moved from here. The route's one read of the item before the move (1 request to Jira, pinned by a test) is a reading for gates and counts against the person's bound on those; past the bound it is not made, and the move is passed on as the ordinary route would take it, to be asked every gate that could apply. Where the tracker could not say what the item is and the move is into In build, the server asks the right-size question too (it may be a slice), and the page shows and answers it in the same place.

**A gate, `incident-leaves-something`** ("Incident closed with nothing left behind"), the eighth in the registry ([moves.md](moves.md), "Gates"), **for incidents only**. Moving an incident to a done stage (Released or Closed) through Rangefinder with nothing recorded asks for a comment, in the same place, and with the comment the move is made. It never prevents. "Nothing, because ..." is something recorded: the gate then asks nothing. **A note that cannot be read makes it ask** ("... cannot be read, so it is not known to have left anything"), and so does a reading that fails. The person's whole comment is their own comment on the incident's ticket ("Why: ..."), and a line of their own gate note beside it. **Where what the item is is known, only its own kind's gates apply**: a slice is never asked this gate, and an incident is never asked a slice's gate or the right-size question, also past the bound on readings for gates. **Where it is not known** (the tracker could not be read, or past the bound the one small read of the item failed), **every gate that could apply to any kind for that stage is asked**: the slice's gates for the stage and this one, each said as "could not be checked just now", and a request that answers only some of them is asked again for the rest. So an incident is never closed past its own gate by answering a slice's, and a slice is never let past its own by answering this one. The server decides the kind itself, from a reading: nothing in the request (the gates it answers, the stories it confirms) and no route chooses it. With `modules.operate` off, or where no incident is recognised, the gate does not exist. **Its comments are not counted in the report**, which counts the gate logs of slices: what the walk lists is the measure here.

**Walk the board** ([board.md](board.md)) has a part "Incidents closed with nothing left behind": the incidents closed in the last 30 days with nothing recorded, **oldest closed first**, counted, the first 10 listed, each opening its page. **The notes of at most 20 closed incidents are read for one walk**, the oldest closed first, and how many were not looked at is said. One whose note cannot be read is listed as that. Recording something, "nothing, because ..." included, takes an incident off the list; a gate comment does not, since the page is where the answer belongs. It advises: nothing is moved or reopened. It is in the app's walk and `GET /api/board`; the summary posted to chat says nothing of it.

**What it costs the tracker**, pinned against the stand-in for Jira: the incident page, 2 requests (the incident, and one listing of its comments; and once for a tracker, who the account is). The walk's part: the reading of incidents the Team board already makes (2 searches for one way of recognising) and one listing of comments for each closed incident looked at: 5 requests for 3 closed incidents, 22 for 25 (20 read, 5 said not to be looked at). The Team board's own cost is what it was. A move of an incident to a stage no slice gate guards costs one reading of that item before the move; nothing is added to a slice's move.

## The toil list

Toil is work done by hand, again and again. A **toil item** is a ticket the file says is one (`tracker.toil`). **Its occurrences are kept in a note of their own kind (`toil-occurrences`) on the toil item's own ticket**:

```
Toil item TOIL-1 has happened 5 times since it was first recorded here.
- 2026-11-21: happened again (recorded by Sam Okoro)
- 2026-11-14: Stuck again after a deploy. (recorded by Sam Okoro)
...
Kept by Rangefinder. It reads the next line, so please leave it as it is.
{"v":1,"item":"TOIL-1","earlier":0,"occurrences":[...]}
```

- **"Happened again" is one act** (`POST /api/toil/:key/occurrences`, optionally with `note`) by a signed-in person, only where writing to the tracker is on. It adds **one dated line**: the moment it was recorded. It can carry a short note of what happened (at most 200 characters; one nobody can see is left out).
- **Who added it is kept in the note** (name and address, in the data line, and the name in the words on the ticket) **and is never shown on the Toil page or counted in the report.**
- **Only ever added to.** The note keeps the newest 120 occurrences one by one; older ones are counted (`earlier`), and the first line always says how many times in all. Where a count could miss some of those, it says "at least".
- A note that cannot be read is never written over, a comment by another account is not the note, and no existing note kind changed, exactly as above.

**The Toil page** (`/toil`, `GET /api/toil?team=...`): the open toil items by how often each was recorded as having happened in **the last 30 and the last 90 days**, the most often lately first, **by team** (the team chosen in the header: its own and those with no team, and no other team's titles). It says the windows and when it was read ("... up to 23 Nov 2026 09:00 UTC, when this was read"), and for each item the day it last happened. **No people.** An item whose note cannot be read says so, and is not counted as none.

- **Bounded, and the cut said.** The occurrences of **at most 40 toil items** are read for one view, the most recently changed first (a toil item that happened again lately has changed lately); past that the page says how many were not looked at.
- **What it costs**, pinned against the stand-in for Jira: one search and one listing of comments for each item looked at. 3 requests for 2 toil items, 41 for 60 (20 said not to be looked at). "Happened again" costs 8.
- **Creating a toil item is text to copy.** Rangefinder creates none: the one path that creates tickets makes the tasks of an approved plan under a slice, and cannot make an item of another type or label. The page says how a toil item is recognised here and gives a few lines to start one in the tracker.

**The report** ([reporting.md](reporting.md)) gains one line, "Toil occurrences per week": a count for each week of the period. No name and no item.

## First diagnosis

An incident's page, and a red build on the Team board, have a **First diagnosis**: what changed just before, when it started, the errors someone pasted, and what is linked, shown with no model. A model can be asked for hypotheses on a press of its own button, and what it says is shown apart as advice. Logs are not read: the errors are what a person pasted. Where an admin has connected Prometheus or Grafana ([observability.md](observability.md)), the firing alerts, the measures the admin chose around the time the incident was raised, and links to dashboards are listed beside what changed, each with its source and the time it was read, and never interpreted. See [diagnosis.md](diagnosis.md). A person's own words can be saved on the incident as a note of kind `first-diagnosis`; nothing else is stored.

## Settings

```yaml
modules:
  operate: true # the What changed tab, incidents' pages and their gate, and the Toil tab. Left out, it is off.
operate:
  mainLine: [main, master] # the branches a merge into which is listed. This is the default.
```

Both are the config file's alone. Health signals and their gate need no setting of their own: they come with `modules.specify`. Incidents and the toil list have no setting of their own either: they come with `modules.operate` where `tracker.incidents` and `tracker.toil` say how one is recognised ([configuration.md](configuration.md)), and recording needs `tracker.writes.enabled`.

## Trying it with sample data

```bash
rangefinder serve --config config/demo.operate.yaml
```

Open `CLAIM-1`: its specification has two health signals, one with a link and somebody to tell and one with a name only. Open release 2026.11 from the Release board: each slice says whether it has health signals, and recording a decision to release asks for a comment because two of its slices have none. Open "What changed" and choose 7 days.

The Team board's top row shows one open incident, OPS-1, and a main line that is red with two commits made while it was. Open OPS-1 and record what it left. OPS-2 is closed and left a test and an alert; OPS-3 is closed with nothing recorded, and "Walk the board" lists it. The "Toil" tab has two toil items, one that has happened five times in 90 days and one twice: press "happened again". Moving an incident needs moves on as well (`tracker.moves`, as in `config/demo.gates.yaml`). Everything is invented and held in memory until the server stops.

## Upgrading

- **Slices already Released.** From this version on, with `modules.specify` on, there is one more gate. Slices released before it have no health signals. So where moves and `modules.release` are on, **the walk of the board lists every slice released within `board.releasedWithinDays` that has no health signal**, under "Past a gate with no comment recorded", until a signal is written on it or somebody adds a gate comment saying why. Nothing is blocked and nothing is moved. (The walk reads the slices released lately only with `modules.release` on.)
- **Release decisions.** With `modules.specify` and `modules.release` both on, a decision to release slices with no health signal now answers 409 `comment_needed` until it carries `comment` and `gates`. Anything of your own that posts to `/api/releases/:id/decision` must send them, or the slices must have their signals.
- **The specification note.** A specification that holds, or has held, a health signal is version 3 and cannot be read by an older Rangefinder, which says so and leaves it alone. One that never held one is unchanged. There is no way back down for such a note.
- **The release decision note and the flag record are not changed.** Their stored shape is exactly what it was: an older Rangefinder reads every decision and every flag step this version writes, with or without a gate comment. The comment is in a new kind of note, `gate-answer`, whose marker an older version does not know and passes over: it shows the decision or the step without the comment.
- **Several notes of a list kind are read together.** Where a slice holds more than one counted note of flag steps, release decisions, evidence, gate-log lines or gate answers (another version wrote one beside the first, say), every one is read and the union is shown in time order. A slice's notes are held for two seconds for the readers of one page, so a note another process has just added shows after that.
- **The report** names one more gate where Specify is on.
- **Incidents and toil.** With `modules.operate` on and `tracker.incidents` set, an incident moved to Released or Closed through Rangefinder with nothing recorded is asked for a comment, and the walk lists incidents closed in the last 30 days with nothing recorded: all of those closed before this version are such, until something is recorded on each ("nothing, because ..." included). Nothing is blocked. Two new kinds of note are written (`incident-left-behind`, `toil-occurrences`), on incidents' and toil items' own tickets and nowhere else; an older Rangefinder passes over both. A story labelled as an incident or a toil item is no longer moved as a slice: an incident is moved as itself, and a toil item is not moved from here.

## Not built

- **Logs are not read.** A first diagnosis shows the errors a person pastes and nothing from a log. Alerts and measures are read only where `observability` is set ([observability.md](observability.md)), and only the alerts the service lists as firing and the measures an admin wrote. The release board shows no measures after a release.
- **A scheduled document check, on some agents.** Built for a command agent that reads the checked-out repos (see [documentation.md](documentation.md#checking-a-document-on-a-schedule)). Not built for the server-clone and `api` agents.
- **A flag service, unless one is connected.** A flag switched in one is not seen; only the steps recorded through Rangefinder are. With `flagService` set ([launchdarkly.md](launchdarkly.md)), "What changed recently" also lists the changes in the service's own history for the flags that slices here name, as "Flag change" lines (a time, a kind, an environment, never who), marked as read from the service. Only the flags of the slices changed most lately are asked about (at most 40 slices and 30 flags), and a flag with no name on a slice is not asked about. What the service says never replaces a recorded step.
- Deployments are read only from GitHub or GitLab, where `deployments` is set ([deployments.md](deployments.md)): a deployment made by a tool that does not report there is not here, and a deployment is not matched to the slices it carried.
- Rangefinder creates no incident and no toil item: each is made in the tracker.
- An incident's gate comments are not counted in the report, and the summary posted to chat says nothing of incidents closed with nothing recorded: both are on the walk in the app.
- Nothing links an incident to the merges or flag steps near it: "What changed" is read beside it, by a person.

## Not yet proved

Nothing here has been run against a real Jira or a real GitHub (nor, for [observability.md](observability.md), a real Prometheus or Grafana). In particular: that GitHub's list of pull requests gives `merged_at` for each merged one, as its single pull request does; that the fix versions' release day in your site is the day they were released; that a comment added to a toil item changes the ticket's `updated` time (the Toil page reads the most recently changed first); and that Jira gives `created` for an incident as the day it was opened.
