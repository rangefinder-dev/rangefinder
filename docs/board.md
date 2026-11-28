# Walk the board

The daily ritual in the book is to walk the board from the right: not person by person, but what is closest to done and what is stuck. This module gives the stand-up that reading, in the app and as a short chat message.

It points things out. It never moves a ticket by itself, and it never names or ranks a person.

## Turn it on

```yaml
modules:
  plan: false
  review: false
  boardSummary: true
```

With the module off, `/api/board` does not exist, the boards are not in the navigation and the page says it is switched off if opened directly. The `board` command works regardless of this switch.

With the Specify module on as well, the walk also names the slices in Ready or later whose specification does not meet the ready conditions ("in Ready, but 2 open questions would change what gets built"). It advises, in the app only: it is not in the chat message, and it blocks and moves nothing ([specify.md](specify.md)).

The walk also has two parts that come with slicing ([slicing.md](slicing.md)), each there only when it has something to say, in the app only: **"Active slices"**, when a team has more slices in build than `board.activeSlicesLimit` (two, unless set; `null` for none): the team, how many, and the slices by key ("3 slices for claims are in build. More than 2 active slices is too many for one team: finish one before starting another."); and **"Not named in the form"**, when a slice in flight is not named "Feature, slice N: outcome" (`board.sliceNameForm`): how many, the first ten by key and title, and the rest counted. Both advise. The first has a gate beside it, which asks at the move ([moves.md](moves.md), "Gates"); the second has none.

The walk also has a part "Shaped and not started", when a team has more slices shaped and not started than `board.shapedLimit` (two, unless set): the team, how many, and the slices by key ("3 slices for sales are shaped and not started. More than 2 is shaping too far ahead: start one before shaping another."). A slice counts when it has not reached In build and either sits in Ready or, with the Specify module on, is before Ready and meets every ready condition. With nobody over the limit the part is not there. It advises, in the app only, and it is not a gate: no move is asked for a comment because of it ([shape.md](shape.md), "No more than two shaped and not started").

A spike or enabling work ([shape.md](shape.md)) counts in the columns like any work and can be stuck or blocked like any slice. It is not held to the ready conditions, so it is in neither "Not ready by their specification" nor the ready-conditions part of "Past a gate".

With `tracker.moves` on, the walk also has a part "Past a gate with no comment recorded": the slices sitting where a move through Rangefinder would have asked for a comment (in Ready without the ready conditions, or in a column over its limit) whose gate log holds no comment for that gate and that stage, recorded since the slice last came into it. A column over its limit names the slices that came into it when it was already full, latest first; where the tracker keeps no record of when a slice entered a stage it names none, and says so. With no limits set, the limits meant are the book's suggested ones (Ready 6, In build 4, In testing 3); a column whose limit is set to `null` has no gate. That is how a move made in Jira itself, which Rangefinder does not see when it is made, is pointed out afterwards. Up to ten are listed and the rest counted; at most 30 slices are looked at for one walk, nearest to Ready first. It advises, in the app only, and blocks and moves nothing ([moves.md](moves.md), "Gates"). With the Specify module on it also says how many items in Ready are a spike or enabling work, which are not asked the ready conditions ([moves.md](moves.md), "Gates"). With `modules.specify` and `modules.release` on that includes a slice sitting in Released with no health signal ([operate.md](operate.md)).

With `modules.operate` on and incidents recognised, the walk also has a part "Incidents closed with nothing left behind": the incidents closed in the last 30 days with nothing recorded of what they left behind, oldest closed first, counted, the first 10 listed, each opening its page ([operate.md](operate.md)). The notes of at most 20 closed incidents are read for one walk, and how many were not looked at is said. In the app only: the summary posted to chat says nothing of it. It advises.

The same switch turns on three views to look across the work, described under [The three board views](#the-three-board-views). In the app the morning summary opens from the "Walk the board" button on the Team board (`/board`), as a panel beside it; it is also a page of its own at `/walk`.

## What it says

- **Headline.** One sentence, chosen by fixed rules; the first that applies wins:
  1. a column is over its limit: clear the one nearest to done;
     1a. an urgent defect is blocked, or failing that has gone without an update: it is named before any slice;
  2. something is blocked: the blocked slice nearest to done, and the ticket in its way;
  3. something is stuck: look at the slice that has gone longest without an update;
  4. something is nearly done: finish the slice nearest to done;
  5. a ticket's status disagrees with its evidence: check where it really is;
  6. nothing to report (and if a column is exactly at its limit, it says so).

  Blocked comes after an over-full column, which is the whole team's problem, and before stuck: a stuck slice needs someone to find out why, a blocked one already says why, so it can be acted on this morning.
- **Start nothing new** when any limited column is at or over its limit, with the reason. Defects are in the count, so they can fill a column: "In build is at its limit of 4 tasks and defects."
- **Columns** against their limits: ready, in build, in review, handover, in testing. Each count is exactly the Team board's count for that column: the tasks or slices at the stage and every defect at it, counted once. One rule in the code decides what counts and both views ask it. Where a count holds defects it says how many ("4 of 4, at the limit (2 defects)"), and with a team chosen it says how many defects with no team are shown and not counted.
- **Nearly done:** slices in testing, handover or review, with their task progress. A slice in release testing is past that: like one that is ready for release, it is done for the team, so it is not listed here and a task there counts as done.
- **Stuck:** slices, and defects on the Team board, not updated for `staleAfterDays` whole days: urgent defects first, then the oldest first. Work that has not started (backlog, proposed, being shaped, committed) and work that is done for the team (ready for release, in release testing, released, closed) are never stuck.

- **Blocked:** slices not yet released (or closed) that have something in the way, of their own or of one of their tasks, and defects on the Team board that have something in theirs, and what it is: the blocking ticket's key and title, or the tracker's flag. Urgent defects first, then the most advanced stage first. At most 10 are listed, and 10 blockers of each; the rest are counted. The chat message shows five slices and names two blockers of each.
- **Status disagrees with the evidence:** tasks whose pull requests are all merged while the ticket is still in backlog, ready, in build or in review, such as "CLAIM-12 is in build, but its pull request insurer/claims-service #41 is merged". At most 20. It needs `sourceControl` configured, and a task is matched to a pull request that mentions its key. This section appears only when source control was looked at; when it was not, the summary says nothing on the subject, which is not the same as finding nothing.

- **Status disagrees with the flag:** only with `modules.release` on ([release.md](release.md)). A slice from in testing onward whose flag is recorded as on for everyone while its stage is not Released, such as "QUOTE-5: The flag is recorded as on for everyone, but the stage is not Released." At most 30 slices, those in flight nearest to release first and then those released lately, have their flag read, and at most 20 are listed. With every flag in step the section is not shown; with the module off no flag is read and the summary is exactly what it was. It reads both ways: a slice released lately (or closed) whose flag is recorded as anything less than on for everyone is listed too, such as "CLAIM-2: The stage is Released, but the flag is recorded as on for testers."

A defect in these lists says that it is one ("Urgent defect CLAIM-70", "Defect CLAIM-71") and links to its ticket in the tracker, since a defect has no page in Rangefinder. With a tracker that reads no defects, or has none, the summary is word for word what it is without them. If the defects cannot be read, the summary is made without them and says so at the top.

- **Released and not decided:** only with `modules.release` on ([learn.md](learn.md)). The slices in Released with no Learn decision whose review date is today or past, oldest first (at most ten, the rest counted), such as "QUOTE-1 Quote and buy for one address: the review date, 2026-11-21, passed 7 days ago.", and under them the counts for the team shown: how many are at or past the review date, how many are not yet at it, and how many have no review date. With nothing released and undecided the section is not shown. It advises: nothing is moved or closed by it. In the chat message it is one line, and a count only: "Due for a Learn review: 3 slices released with the review date reached and no decision."

Neither moves anything. A blocker is a ticket or a flag, never a person, and a ticket that is behind its code is for a person to move.

"Updated" is the tracker's last-updated time, the best signal available today. Any edit resets it, including a comment, so a slice can look fresher than it is. If the tracker gives no time for a slice, it is never called stuck.

Where blockers come from depends on the tracker: for Jira, see "Blockers" in [jira.md](jira.md). Only blockers that are still open are shown.

## The three board views

The summary above is a reading for the stand-up. These are the boards themselves, for looking across the work at any time. All three are **read-only** unless the config file switches moves on: a card or chip opens the slice's page in Rangefinder, or its ticket in the tracker, and nothing on them moves a ticket, approves anything or releases anything. With `tracker.moves` on, a person who has connected their own Jira account can move a card to another column, reorder the Upstream board by rank and set a defect's priority, each as themselves, in Jira: [moves.md](moves.md). The boards still keep nothing of their own, and the Walk the board panel and everything else on them is unchanged. They follow the team chosen in the header, and each says so when the tracker hid work or cut a list short.

### Team board (`/board`)

The book has three boards, each answering one question. This is the **Team board**: what are we working on now, and what is stuck? The other two are the **Upstream board** (what have we committed to, and in what order: a row for each feature from proposed to closed) and the **Release board** (what is in the next release, and is it ready: ready for release, in release testing and released). Both are described below.

Its columns are ready, in build, in review, handover, in testing and ready for release. "Show backlog", off unless asked for and remembered, adds one Backlog column on the left, holding every stage before ready: backlog, and the upstream board's proposed, being shaped and committed. This board does not tell those apart with columns, since none of that work has started: with slice cards, a card there says "Proposed", "Being shaped" or "Committed" when it is not plain backlog, and with task cards the lane's heading says it ("Slice committed"). The Backlog column's count is of all of them together, and it has no limit. A slice that is past ready for release is not on this board at all: from there it is the release owner's concern, and belongs to the other two boards. The board decides this by naming its own stages, so a stage added to the workflow later stays off it.

**A high-risk task is marked.** A task card says "High risk" when the task was created with the high tier from an approved plan ([plan-check.md](plan-check.md)). Medium and low say nothing, to keep cards quiet, and no card names a reviewer. The slice's page lists each task's tier in its task table (a task that carries none says "Not said"), and its Plan section says how many high-tier tasks the plan has and whether each has a named reviewer ("1 high-tier task. T1 has a named reviewer: Tom Okafor (tom-okafor).").

**Active slices.** When a team has more slices in build than `board.activeSlicesLimit` (two, unless set; `null` for no advice and no gate), a line above the columns says so, for each such team: "3 slices for claims are in build. More than 2 active slices is too many for one team: finish one before starting another." Slices only: a spike or enabling work is not an active slice. It is counted from the slices the board already holds, and it advises: the gate `two-active-slices` asks at the move ([slicing.md](slicing.md)).

**The top row: production incidents and the build.** Above the lanes, with the board's own answer (the page asks once, as before):

- **Open production incidents**, counted and listed (at most 20, the rest counted), each opening its page in Rangefinder where Operate is on ([operate.md](operate.md): what it left behind is recorded there), with its ticket one more link away; with `modules.operate` off its key opens its ticket where the tracker gave an address. Each has its stage and "No team: needs routing" where it has none. With a team chosen: that team's and those with no team. An incident is a tracker item the file says is one (`tracker.incidents`: an issue type or a label, [configuration.md](configuration.md)); where that is not set the row says "Incidents are not recognised here: tracker.incidents is not set." and never "none open". Closed incidents are not on the board.
- **The state of the main line's latest build**, where source control is connected: for each configured repository (at most 5, in name order; more are counted and said) the first branch of `operate.mainLine` that is there is asked of the code host, which reads the check runs and the combined status of its newest commit. **Green**, **red since when** ("red in insurer/claims-service, since 21 Nov 2026 03:15 UTC": the time the first failing commit after the last green one reached the branch; "since at least ..." when none of the 6 newest commits is green), or **not known** (no check run and no status, still running, the code host did not answer, or no main-line branch was found). It is never green by default: one repo not known makes the whole "not known in 1 of 2 repos". With source control not connected it says "The state of the build is not known: source control is not connected."
- **Commits while red.** While a repo is red, the commits that reached its main line after it went red are listed, oldest first, by title and time: "2 commits reached it while it was red. This is advice: nothing is prevented." They are commits as the code host lists them (a merge may be one or several), so they are not called merges.
- **Which checks are required is not known.** The check runs and the combined status do not say which checks a branch requires, so any failing check makes the build red, and the row says so whenever it is red: "Any failing check counts: Rangefinder cannot tell which checks are required."
- **A repo whose state is not known says why**, in a few words of Rangefinder's own, never the code host's text: no main-line branch was found, the code host could not be reached or refused the request, or reading it failed.
- **The board never waits on the code host.** The state of each repo is **held on the server for 2 minutes** and the row says so ("Build as of 08:58 UTC": the oldest reading it rests on). Repos with nothing fresh are read in the background, 3 at a time, and one view waits **2 seconds in all** for them: past that the board draws and says "not known yet in 2 repos (...): the code host has not answered in time. It is still being read.", and the next view has them. A repo being read is read once however many views ask meanwhile. What is held is forgotten when someone reads afresh (`fresh=1` on `/api/board/columns` or `/api/board/top-row`, and Refresh on "What changed"), under the one bound on reading afresh: once a minute for a person, 6 times a minute for everyone. The Team board page's own Refresh does not send `fresh=1` (it reads the board again after every move too, and cannot tell the two apart), so there the state is at most 2 minutes old.
- **No people**: who raised an incident and who merged are not read into the row. It says when it was read ("Read 23 Nov 2026 09:00 UTC").
- **What it costs.** Where no incident is recognised, the Team board costs the tracker what it did (against the stand-in for Jira, 3 requests for a board of 5 slices); recognising incidents adds two searches (open, and closed lately) for each way of recognising one (a type, a label). The code host is asked for one list of 6 commits a repo and two readings for its newest commit, and two more for each older commit only while the build is red (at most 13 requests a repo). Pinned against the stand-in for GitHub, for 5 repos: 15 requests on the first view when green and 45 when red (four commits read in each), and none on a second view inside the 2 minutes. A top row that cannot be made at all is left out, and the board is as it was.

**Rows by kind of work: defects first.** The book's Team board has its rows by kind of work, in this order: what is fixed first (a production incident, a broken build, a release or high-priority defect), then the other defects, then the slices. Rangefinder draws the first two as lanes above everything else, **Urgent defects** and **Other defects**, whichever kind of card is chosen. Each is there whenever the board was given a defect of its kind, even when every one of them is in backlog and backlog is hidden: a defect must never vanish. They need a tracker that reads defects: the sample data does, and Jira does once `tracker.defects` is set ([jira.md](jira.md), "Defects").

- **What urgent means.** The tracker's adapter decides, from the defect's priority. For Jira, a defect is urgent when its Priority is one of the names in `tracker.defects.urgentPriorities` (by default Highest and High). A defect with no priority is not urgent. Rangefinder does not know about incidents or broken builds from anywhere else: raise them as defects with an urgent priority and they are in the first row.
- **A defect card** sits in the column of the defect's own stage, and has its key (a link to its ticket when the tracker gave an address), its title, its priority in words ("Priority: High", or "No priority"), "Blocked by ..." when it has an open blocker, "No team: needs routing" when it has no owning team (not said where the tracker has no team field, since nobody could have routed it), and "not updated in N days" by the same rule as a slice. A priority name too long for the card is cut, and the whole of it shows on hover.
- **Defects ignore the tracker's scope.** Whatever narrows the list of slices (a sprint, a label, a feature, a JQL clause) does not narrow defects. The failure the book describes is the defect raised in release testing with no sprint and no team, which a board scoped by sprint or team never shows: that defect must not vanish, so no scope applies to it.
- **A defect with no team shows for every team.** With a team chosen in the header, the rows hold that team's defects and every defect that has no owning team, each marked "No team: needs routing". It stays on every team's board until someone gives it a team.
- **Limits count them.** A defect counts against its column's work-in-progress limit, once, at its own stage, whether the limit counts tasks or slices. The heading then says so: "1 defect, 3 tasks · 5 of 4 tasks and defects, over limit". The note under the board says "and each defect once at its stage". The morning summary (Walk the board) counts them by the same rule, so the two never differ.
- **A defect with no team is not counted against one team's limits.** With a team chosen, a defect with no owning team is shown, because someone must route it, but it is not that team's work yet and every team is shown the same one: it is left out of the count, and the column's heading says so: "2 defects (1 with no team, not counted), 3 tasks". With all teams shown it counts. Where the tracker has no team field, no defect has a team and all of them count.
- **A defect past ready for release** is not on this board: from there it is the release owner's, and it is on the [Release board](#release-release). The line under the page's title says how many there are ("2 defects are past this board, with the release owner."), and those words are a link to the Release board, so they are never just absent. A defect at ready for release is on both boards, as a slice at ready for release is.
- **A defect in backlog** is drawn only with "Show backlog", as a slice is. A new bug usually sits in the workflow's first status, so with backlog hidden its row is still there and still counts it: the heading says "2 defects: 1 in build" and beside that "1 in backlog, not shown", with a "Show backlog" button that is the same setting as the tick box. The line under the title says so too when any urgent defect is hidden this way ("1 urgent defect is in backlog, not shown."). A board with no slices at all and defects in backlog says where the defects are; it does not say "Nothing here".
- **The rows fold** like any lane, one by one or with "Collapse all" and "Expand all". The heading counts every defect of the kind and says where they are: "3 defects: 1 ready, 2 in build, 1 blocked, 1 with no team".
- **The filter** matches a defect's key and its title. A row left with nothing is left out; a row cut down says "1 of 3 defects matches the filter".
- **Where there are no lanes** (slice cards without swim lanes, and every view on a phone), the defects are the first cards in each column, under a sub-heading for each kind, and what is in a hidden backlog is said above the columns ("Urgent defects: 2 in backlog, not shown") with the same button.
- **At most 200 defects** are listed, urgent first and then the most recently updated. Past that the page says so at the top, in words that name the Team board, the column counts still count every one, and a heading says how many it lists and how many it does not ("2 defects listed, 3 not listed"). The line under the title counts every defect on the board and how many are urgent from the tracker's counts, not from the cards listed. A cut of the Release board's list is not said here: each board says only its own. If the defects cannot be read at all, the board is shown without them and says at the top "The defects could not be read, so none are shown. Run `rangefinder check` for the cause." What the tracker said goes to the server's log and never to the page.

**Cards: tasks or slices.** "Cards: Tasks / Slices" chooses what a card is. The choice is remembered, and starts as tasks.

- **Tasks** is the book's layout: a lane for each slice, and each task in the column of the task's own stage, which is often not the slice's.
  - Lanes are in feature order (by feature key, slices with no feature last), then by slice key.
  - A lane's heading has the slice's key (the link to its page), its title, its feature, the slice's own stage ("Slice in build"), where its tasks are ("4 tasks: 1 in build, 2 in review, 1 ready for release"; for a slice shown from several stories, one for each platform, also how many are each platform's: "By platform: 2 ios, 2 android", and each task card then says its platform), "n of m tasks done", what blocks it, "not updated in N days" when it is stale, and "open in tracker" when the tracker gave an address.
  - A task card has the task's key (a link to its ticket when the tracker gave an address), its title, its repo when it names one, and "Blocked by ..." when it has an open blocker of its own.
  - A task that is past ready for release, in a slice still on the board, is shown under ready for release: it is done for the team.
  - A slice with no tasks is one card, for the slice, in the slice's own column, marked "No tasks yet".
  - A task in backlog has no column until "Show backlog" is on; the lane's heading still counts it, as "1 in backlog (hidden)".
  - Each lane folds with the button beside its heading, or all at once with "Collapse all" and "Expand all". Folded, a lane keeps its heading and its counts. "Collapse all" folds every lane however many there are, including one that arrives later, and folding one lane never reopens another.
  - At most 50 tasks of a slice are listed, and at most 2,000 across the whole board: the slices nearest to done keep theirs, then by key. The rest are counted in the lane's heading as "not listed", and "n of m tasks done" counts them all. When the 2,000 is reached the page says so at the top, under "This view is incomplete".
- **Slices** is one card for each slice, in the column of the slice's stage: its key (the link to its page), title, feature, a thin bar for "n of m tasks done", and "open in tracker". "Swim lanes by feature" turns this into one row per feature across every column (slices with no feature last), each lane with a one-line count of what it holds and where, folding on its own or all at once.

In both:

- **A column's heading** says what is below it in this view ("3 tasks", or "2 slices", with "1 defect, " before it when there are defects), then its count against its work-in-progress limit, from `board.limits`. The count against the limit is always of what the limit counts (`board.countBy`: tasks by default, each counted at its own stage, or slices) across everything in flight, whichever cards are showing and whatever the filter, so the two numbers can differ.
- **When the limit counted more than is below the heading**, the heading says so, so that "over limit" never points at cards that are not there: "4 tasks listed, 2 not listed", and under it "2 more counted are not shown here" with each reason that applies and how many it accounts for:
  - "in backlog slices while backlog is hidden": the slice is still in backlog, though some of its tasks have moved on;
  - "in slices past this board": the slice is past ready for release, or already released, with a task still at this stage;
  - "beyond those listed for each slice": tasks the server counted but did not list (see the bounds above), so their stage is not known to the page;
  - "not listed by the server": slices the limit counted that the board was not given.

  Work that is on the page under another heading is not reported: with slice cards under a limit that counts tasks, a task counted in build whose slice card sits under ready is in sight. A folded Ready for release strip keeps "listed" and "not listed" and leaves the reasons out.
- **"Over limit"** means the count is more than the limit, as in "5 of 4 tasks, over limit"; "at limit" means it is exactly the limit. Both are said in words. Backlog and ready for release have no limit. Where the count takes in defects it says "tasks and defects" (or "slices and defects").
- **"Blocked by ..."** on a slice appears when the slice or any of its tasks has an open blocker. The first is named (the slice's own before its tasks', then the task nearest to done) and the rest are counted, as in "+2 more".
- **"Not updated in N days"**, or stale, means the tracker has recorded no change to the slice for `board.staleAfterDays` whole days or more: the same rule, and the same caveat about what "updated" means, as "stuck" in the summary. Slices in backlog or ready for release are never called stale, nor is one whose update time the tracker does not give.
- **The filter** matches a slice's key, its title and its feature, with task cards a task's key and title too, and a defect's key and title. A slice that matches keeps all its tasks; otherwise only the matching tasks are shown, the lane's heading says "1 of 4 tasks match" in place of where all its tasks are, and a lane with nothing matching is left out. A matching task that has no column on the page (in backlog while backlog is hidden) makes no lane; the page says "1 match in backlog, not shown" beside how many slices are showing. Tasks that are counted but not listed cannot be matched.
- **Ready for release folds away.** On a wide screen its heading is a button: folded, the column is a narrow strip beside the board with its name and count, and its cards are not drawn. The board is never shorter than the strip, so its count can always be read. It starts open, and the choice is remembered. While it is folded, a lane whose work is all in that column (a slice with every task ready for release, or a feature with every slice there) is left out, so no heading stands over nothing; one line says how many are left out, and opening the column brings them back.
- **Headings stay in view:** on a wide screen the board scrolls inside itself, no taller than the window, and the stage names with their counts stay at the top however far down the cards go.
- **Walk the board** opens the morning summary described above in a panel on the right of the board. It is asked for only when opened, fails on its own with a Retry that leaves the keyboard in the panel, and scrolls separately, so the board stays usable beside it. Refresh, in the header, reads the board and the open panel again, once each. Whether it is open is remembered. The same summary is still a page at `/walk`, which the panel links to; it no longer has a tab of its own.

Everything chosen here (cards, backlog, lanes, what is folded, the filter, the panel) is remembered in this browser only.

On a wide screen every column shows; when they do not fit, the board scrolls sideways inside itself. On a phone the columns stack and each can be folded away; with task cards each column lists its tasks under a sub-heading for each slice (its key, title, feature and where all its tasks are; what blocks it and "not updated in N days" are said once, under the first of its sub-headings in view), with slice cards and "Swim lanes by feature" the features are sub-headings, and Walk the board is a section above the board that folds. In every one of these the defects come first in each column, under "Urgent defects" and "Other defects".

### Upstream (`/upstream`)

Of the book's three boards (upstream, team and release), this is the upstream board: "what have we committed to, and in what order?", for whoever owns priority. It replaces the Features page, and `/features` now leads here.

One row per feature, in the order of commitment (see "Order" below), with slices that have no feature last. The slices are chips, one for each slice, under exactly the book's six columns:

| Column                | The book's meaning                                        | Holds                                                                                                                        |
| :-------------------- | :-------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| Proposed              | Someone has asked for it. Nothing has been promised.      | `proposed`, and `backlog`: a slice the tracker says no more about than "not ready"                                           |
| Being shaped          | The shaping conversation is under way. No estimate yet.   | `being-shaped`                                                                                                               |
| Committed             | Sliced, sized as a range, funded, with a needed-by point. | `committed`, and `ready`: committed work the team can start. A chip at ready says "Ready"                                    |
| In delivery           | The slice is being built.                                 | in build, in review, handover, in testing, ready for release and in release testing together; each chip says which, in words |
| Released, last N days | Users can use it.                                         | slices released within `board.releasedWithinDays`                                                                            |
| Closed, last N days   | Reviewed against what was expected.                       | slices closed within the same window                                                                                         |

Where a slice stands is always the tracker's to say, never this tool's: for Jira, a status mapped to the stage, or a label where the workflow has no such status (see "The upstream board's stages" in [jira-setup.md](jira-setup.md)). A stage nothing in the tracker says leaves its column empty, or, for Proposed and Committed, holding only the backlog and ready slices.

- **A limit on In delivery.** The book: "Put a limit on the number of slices in In delivery. When the limit is reached, a new request cannot enter without something leaving." Set `board.upstreamLimit` to a whole number and the In delivery heading counts against it in words, never by colour alone: "3 of 4 slices", "4 of 4 slices, at limit", "5 of 4 slices, over limit". When it is over, a line under the opening line says so: "In delivery is over its limit of 4: something leaves before something new starts." The count is of the slices in delivery for the team shown, whatever the filter and whichever columns are hidden. Without the setting the heading counts the slices and nothing more is said. The tool only says it: nothing stops a ticket being moved in Jira.

- **Order.** The board is read top to bottom as the order things were committed to, and that order is the tracker's own rank: for Jira, the ranking of Jira Software's backlog, which changes when someone drags a card up or down (see "Rank" in [jira.md](jira.md)). When any slice on the board has a rank:
  - **features (the rows)** are in the order of their best-ranked slice that is not yet released and is in a column that is shown. A released or closed slice is done, however high it once ranked, so it does not lift its feature; and a slice in a hidden column does not either, so with "Show proposed" off no feature is first for a proposed slice that is not on the page (the filter works on the columns shown in the same way). Typing in the filter does not reorder the rows. Features with no such ranked slice come after, in key order, and "No feature" stays last whatever its slices rank;
  - **the chips in a cell** are in rank order, any with no rank after those that have one, and then by key;
  - the one best-ranked **Committed** slice on the board carries a **Next** chip, and the Committed heading carries the line "Committed is worked in rank order. The slice marked Next is first." (on a phone, where there are no column headings, the line is under the counts). The rows are features, so the slice that is next is often not the top chip of the column: that is why it is marked. Both are shown only in rank order, only when there is a Committed slice, only when every Committed slice has a rank, and only while the marked slice is drawn (not left out by the filter, not in a folded row). When some Committed slices have no rank, the line reads "Some committed slices have no rank, so the order of work is not known here." and nothing is marked. In key order neither is shown;
  - the line above the board says **"In the tracker's rank order"**, and when some of the slices shown have no rank, how many: "In the tracker's rank order. 3 slices have no rank and come last". The line is announced to a screen reader when the order is changed;
  - a control, **"Order: Rank / Key"**, puts the board in key order instead ("In key order"). Rank is the choice until someone changes it, and the choice is remembered in the browser.

  When no slice has a rank (the tracker keeps none, or it could not be read) there is no such control, the board is in key order, which is not an order of priority, and the line says **"In key order: the tracker gave no rank"**. When the tracker says why it has none, that is among the reasons the view is incomplete: for Jira that includes a site that is rebalancing its ranks, during which the board is in key order rather than in an order that may be wrong. Only this board says so: the Team board, the Release board and the slice list are in the orders they always were, and do not mention rank.
- **Filter** narrows the chips by key, title or feature and says how many match, as in "Showing 3 of 9 slices"; a row with nothing matching is left out. It works on what is on the page: a slice in a hidden column is neither matched nor counted, so the count and "Nothing matches the filter" are about the columns shown. It never narrows the counts in the headings, and a feature's row keeps the summary of the whole feature and adds how many of its slices match, as in "2 of 7 slices match the filter" (or "2 of the 5 slices in the columns shown match the filter" when a column is hidden). It is remembered in the browser.
- **A column's heading** counts the slices in it across every feature. The Released and Closed headings say the window, as in "Released, last 14 days".
- **Released and not decided.** With `modules.release` on, the Released heading carries one more line: "Released and not decided: 5 slices. 2 at or past the review date, 1 not yet at it, 2 with no review date.", or "Released and not decided: none." It is counted for the team shown, over the slices released in the last 180 days and so not only those inside the column's window, and is read beside the board (`GET /api/learn/released`, one call for this line and for "Due for review"), never as part of it. On a phone, where there are no column headings, the line is above the counts. See [learn.md](learn.md).
- **Due for review.** With `modules.release` on, under the board: the slices whose review date is today or past and that have no Learn decision, oldest first, each with what it was expected to show, and a link to the review dates as a calendar file (`.ics`). Read with the line above, in the same one call. Rangefinder sends nothing by itself.
- **A feature's row** opens with its title, its shape in words, left to right, as in "5 slices: 2 proposed, 1 committed, 2 in delivery", then how many are blocked when any are, and "open in tracker" when the tracker gave the feature an address. A feature whose every slice has been released or closed keeps its row for as long as one of them is inside the window.
- **A chip** is a slice: its key and title, linking to its page. It says "blocked" when the slice or one of its tasks has an open blocker, and "not updated in N days" by the same rule as the team board. A title is shown on two lines at most; when it is cut, the whole of it is the chip's tooltip.
- **A spike or enabling work** is a chip like a slice's, with a plain marker in words after its title: "Spike", or "Enabling work" ([shape.md](shape.md)). It is counted in its column and against the limit on In delivery like any work. The Team board says the same on its cards and in a lane's heading, and the Release board on its cards.
- **Who is shaping it.** With the Specify module on, a chip in Being shaped says who the slice's designer and technical lead are, where its shape names them: "Designer: Dee Okafor. Technical lead: Sam Reyes." They are names somebody typed: roles on the slice, not assignees. They are read beside the board, never as part of it: one more request, `GET /api/shapes?keys=...`, for the slices in Being shaped only, at most 30 of them. With the module off nothing is asked and nothing is shown.
- **Shaped and not started.** When a team has more slices shaped and not started than `board.shapedLimit` (two, unless set; `null` for no advice), a line above the columns says so, for each such team: "3 slices for sales are shaped and not started. More than 2 is shaping too far ahead: start one before shaping another." It advises and is not a gate. With the Specify module off these are the slices sitting in Ready, which the board's own answer already holds. With it on, slices before Ready that meet every ready condition count too, which takes their notes: so that the board itself still reads none, the page asks beside it (`GET /api/shaped-ahead`). See [shape.md](shape.md).
- **Tier and needed-by.** A slice may carry a slice card ([slicing.md](slicing.md)). "Show tier and needed-by" (off until ticked, and remembered in the browser) puts quiet marks on each chip that has one: its tier ("Must have: ...", or "Must have: no reason given"), its needed-by point ("Needed by 1 Mar 2027: Pilot start") and its size only when it is too big. Where a slice has a needed-by point the chip says where it stands against its own team's forecast ("Late: needed by 1 Mar for Pilot start; likely by 14 Mar", "At risk: ...", that the date has passed, or that there is no forecast to compare it with), and one line above the board names the slices that are late, at risk or past. Read beside the board, never as part of it: one request, `GET /api/slice-cards?keys=...`, for at most 30 slices, which reads each ticket's comments once for the card and the why together; with both boxes ticked the whys are not asked for apart. The page says how many slices were not read.
- **Not named in the form.** When a slice that has not gone out is not named "Feature, slice N: outcome" (`board.sliceNameForm`; `null` for no advice), one line above the columns says how many, with a filter beside it, "Show only these". There is no line on any card, and the filter is not remembered. It is counted from the titles the board already holds.
- **Why each is here.** A slice may carry one line saying why it is where it is in the order: see "Why this position" below. "Show why each is here" (off until ticked, and remembered in the browser) puts that line on each chip that has one, as "Why here: ...", cut to one short line; the whole of it is on the slice's page, where the chip leads. Where the order has changed since it was written the chip says "(the order has changed since)".
- **A very long cell** shows its first 20 chips and a "Show N more" button for the rest. The button stays, as "Show first 20 only", to put them away again. Which cells are opened this way is not remembered.
- **Rows fold.** Each feature's name is a button that folds its row down to the one line that says what it holds; "Collapse all" and "Expand all" do every row at once, however many there are and whether or not a filter is hiding some of them.
- **Columns can be hidden.** "Show proposed" hides Proposed and Being shaped, the work nothing has been promised about; "Show released" hides Released and Closed. Both show unless switched off. Hiding a column takes its chips off the page and nothing out of the counts: a row still says "2 proposed". ("Show proposed" replaces the earlier "Show backlog"; a view remembered from before is still read, and starts with every column showing.)
- **Headings stay in view:** on a wide screen the board scrolls inside itself, no taller than the window, and the column names with their counts stay at the top. A feature's name and summary stay in view too, just under them, for as long as any of its row is on screen.
- **On a phone** the rows stack: each feature is a section, with its slices listed under the name of each column it has something in. There are no column headings there, so how many slices each column holds is a short list under the opening line.

Which rows are folded, which columns are hidden and which order was chosen is remembered in the browser, per person. The board follows the team chosen in the header, and says so when the tracker hid work or cut a list short (released slices have a cap of their own: Jira lists at most 100 of them). One answer carries at most 5,100 slices; past that the board keeps those furthest along and says how many it left out.

What "released within" means depends on the tracker: for Jira it is the ticket's last update, see "Recently released slices" in [jira.md](jira.md).

It is served by `GET /api/upstream` (with `?team=` as the other boards), which is not there when `modules.boardSummary` is off.

#### Replenishment (`/replenishment`)

For the replenishment meeting: what to pull into Ready next, and how many. Reached from a link on the Upstream board. **Read-only**: nothing is moved from it and it has no buttons.

- **One or two sentences say it**: "Ready holds 3 of 5 slices: 2 places are free. Next to pull from Committed, in rank order: CLAIM-9, CLAIM-12." When Ready is full or over its limit it says so and that nothing is pulled until something leaves; with no limit set (`board.limits.ready`) it says there is no number of free places.
- **Committed, in rank order**, numbered from the first to pull, each slice with its feature, and "Spike" or "Enabling work" where it is one. **When some committed slice has no rank the list is in key order, is not numbered and is not called an order**: "Some committed slices have no rank, so the order to pull in is not known here."
- **Ready, with its limit and how many places are free.** The count is the number the Team board holds against the limit (slices or tasks as `board.countBy` says, defects included as there); where the limit counts tasks the words say the free places are counted in tasks, and name no number of slices to pull.
- **A limit nobody set is called suggested**, as on the Team board: "Ready holds 3 of 6 slices, its suggested limit: ...".
- At most 100 slices are listed in each; more are counted and said. A team with more slices shaped and not started than `board.shapedLimit` is pointed out. It says when it was read. No person is on it.
- **What it reads: no note.** It makes the readings the Team board makes (the slices in flight with their tasks, and the defects) and counts the slices in Ready as shaped and not started, exactly as the Upstream page does. Pinned against the stand-in for Jira: 3 requests for 60 slices, none of them a listing of comments. **Looking at the slices before Ready too is asked for with a box** on the page ("Also look at the slices before Ready ...", off until ticked and not remembered; `?shaped=1`): only then, and only with Specify on, are the specifications of at most 30 of them read, nearest to Ready first, and the page says which it did, and how many slices before Ready were not looked at (whether or not any team is over its number). `GET /api/replenishment`.

#### Why this position

The book asks for the reason to be written down. Beside a slice's place in the order there is room for one line: why this is ahead of what follows.

- **A person writes it, on the slice's page**, under "Why this position": one line of plain text, at most 240 characters, in their name. It is an explicit act: nothing writes one for you, and reordering a slice does not ask for one.
- **It is a note on the slice's ticket**, of its own kind (`position-why`), written through the same writer as every other note: by the tracker account Rangefinder uses, naming the person, only where `tracker.writes.enabled` is on, and from a request the browser does not say came from another site. Its first line is for whoever opens the ticket ("Why CLAIM-3 is ahead of what follows: ..."). For a slice shown from several stories it is kept like the slice's other notes that are one thing at a time ([jira.md](jira.md), "Notes on a slice shown from several stories"). The act adds a line to the slice's gate log.
- **It records the slice just below it at that moment**: the next slice in the tracker's rank order among the slices in flight of the same team. That is all it knows of the order.
- **It is never deleted and never brought up to date.** When that slice is no longer the one just below, the slice's page says "Written when this was ahead of CLAIM-1. The order has changed since ...", and the why stays as it was written. A person who means something else writes another. Writing another deletes nothing: the earlier ones stay in the same note, the last five, each with its words, who wrote it, when, and the slice it was ahead of then, and the slice's page lists them under the current one. They are in the part of the note people read on the ticket too, under the current one ("Earlier reasons, newest first:"). A seventh why lets the oldest of the earlier ones go, and the answer to that act says so: "The earliest of the earlier reasons is no longer kept."
- **A note of this kind that cannot be read** (typed over, or from a newer version) shows nothing, is said on the page, and is never written over: where the tracker can tell the notes on a ticket apart the new one goes beside it, and otherwise the act is refused.
- **What it costs.** `GET /api/upstream` reads no notes, as before: the board itself is one request and no more. Ticking "Show why each is here" makes one more request, `GET /api/position-whys?keys=...`, for the slices on the page that have not gone out, in the order of the page. At most 30 slices' notes are read for one request, four at a time (with Jira, a listing of a ticket's comments for each, shared with whatever else read that slice in the last moments); the rest are counted in `notRead` and not read. A slice's page makes one request of its own, `GET /api/slices/:key/position-why?with=card`, which brings the slice card with the why from that one listing ([slicing.md](slicing.md)); asked without `with=card` it answers as it always did. With "Show tier and needed-by" ticked, `GET /api/slice-cards?keys=...` takes the place of `GET /api/position-whys` and answers both from one listing of each ticket: five slices cost the stand-in for Jira five listings either way.
- **The roadmap** shows the why under each slice in Now and Next, read-only and with nobody named: see "Why a slice sits where it does" in [roadmap.md](roadmap.md).

| Route                                | What it does                                                                                                                                                                  |
| :----------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/slices/:key/position-why`  | The why, who wrote it and when, what it was ahead of, the slice just below now, and whether it can be kept.                                                                   |
| `POST /api/slices/:key/position-why` | `{ why }`: one person's one act. `writes_off` (409) with writing off; `note_unreadable` (409); 400 for a why that is blank, longer than 240 characters or more than one line. |
| `GET /api/position-whys?keys=A,B`    | The whys of those slices, by key; only slices that have one are named.                                                                                                        |

Trying it: `rangefinder serve --config config/demo.yaml`, open `CLAIM-3`. Its why was written when it was ahead of `CLAIM-1`.

**The roadmap** ([roadmap.md](roadmap.md)) is this board and its order redrawn for people who do not read boards: what is being built now, what is next and what has been asked for, with no stage names and no ticket keys. It reads what this board reads and keeps nothing.

**Not yet:**

- **The needed-by point and the size range.** The book's Committed means sliced, sized as a range, funded, with a needed-by point. Rangefinder reads none of those from the tracker and shows none of them: a slice is in Committed because its status or label says so, and the board cannot say by when it is needed or how big it is.
- **Enforcing the limit.** The limit on In delivery is said, in words. Nothing is refused or moved.
- **A rank for features.** A feature has no rank of its own: its place is worked out from its slices. A feature ranked on a roadmap or a plan above the backlog is not read.
- **Rank anywhere else.** The Team board, the Release board and the slice list do not use it.

### Release (`/release`)

The book has three boards, each answering one question: upstream (what have we committed to, and in what order?), team (what are we working on now, and what is stuck?) and release. This is the **Release board**: what is in the next release, and is it ready? It is for the release owner, testers and product owners.

Three columns: **Ready for release**, **In release testing** and **Released**. The first two hold defects as well as slices, the defects first; Released holds slices only. A slice that has been closed (released, and since reviewed against what was expected) stays in Released for as long as it is inside the window, with "Closed" said on its card; it is counted as released in the opening line and in the heading. Work that is handed over or in testing is not here; it is the team's, on the Board. When any is in testing the page says how many, as "coming next", with a link there.

- **The opening line** says it in words: "3 slices ready for release across 2 repos; 1 is blocked. 1 slice in release testing. 2 slices released in the last 14 days." The repos and the blocked count are of the slices that are ready for release.
- **Released** holds the slices released within `board.releasedWithinDays`, and its heading says the window: "Released, last 14 days". **"Released" is dated by the tracker's last update** to the ticket, not by a release date, which trackers rarely keep: a released ticket that someone comments on comes back into the window, and one released and never touched since drops out after it (for Jira, see "Recently released slices" in [jira.md](jira.md)). Each released card says the day of that last update, in UTC and saying so ("last updated 20 Nov 2026 UTC"), so that people in different time zones read the same day. At most 100 are listed, the most recently updated first; when there were more, the column's heading says so ("100 of 130 slices") and a line above the board says how many are not listed. That line is about the Released column, and is not shown while the column is hidden.
- **A card** is a slice: its key (the link to its page), title and feature; what is blocked and by what; a thin bar for "n of m tasks done" ("No tasks yet" for a slice with none, "No tasks recorded" once it is released); "open in tracker" when the tracker gave an address; and its tasks grouped by repo, each with its stage, so it is plain what would deploy from where.
- **Defects.** The book says a defect in a release is on the release board, and that nothing vanishes. A defect whose own status is ready for release or in release testing is on this board, in the column of its stage. In release testing it has been fixed and is with the release owner; it is on no other board. At ready for release it is on the Team board too.
  - **Where they sit.** In each of the two columns the defects come first, under the sub-headings **Urgent defects** and **Other defects** (each only when it has a defect there), then the slices. What urgent means is what it means on the Team board: the tracker's adapter decides, from the priority.
  - **A defect card** has its key (a link to its ticket when the tracker gave an address: a defect has no page in Rangefinder), its title, its priority in words ("Priority: High", or "No priority"), "Blocked by ..." when it has an open blocker, "No team: needs routing" when it has no owning team (not said where the tracker has no team field), and the day the tracker last recorded a change, in UTC ("last updated 22 Nov 2026 UTC"). Nothing on this board is called stale.
  - **The opening line** counts them by stage, after the slices there, with how many are urgent: "... 1 slice in release testing. 2 defects in release testing, 1 urgent." Both numbers are of every defect at the stage, listed or not: they come from the tracker's counts, never from the cards on the page.
  - **A column's heading** says slices and defects apart, the defects first as they are drawn: "2 defects, 3 slices".
  - **The filter** matches a defect's key and its title, and the line that says how many slices match adds the defects ("Showing 1 of 6 slices · 1 of 3 defects").
  - **With "Group by repo"** the defects sit in a lane of their own, **Defects**, above the repo lanes, since a defect names no repo. Inside it each defect is in the column of its stage, under the same two sub-headings. Its heading counts every defect on the board, listed or not ("3 defects: 1 ready for release, 2 in release testing, 1 urgent, 1 blocked, 1 with no team"), under a filter adds how many match, and it folds like any lane. When the list was cut the heading says how many are not listed, and says of the listed ones what only a card can tell ("6 defects: 1 ready for release, 5 in release testing, 2 urgent, 3 not listed; of those listed, 1 blocked, 1 with no team"); the column of the lane that is short says so too ("3 defects are not listed"). The lane is there whenever a defect is counted, even when none is listed. Its fold is remembered apart from every repo's, whatever a repo is called. On a phone, where the repos are sub-headings inside each column, the defects come before them.
  - **With a team chosen**, the board has that team's defects and every defect with no owning team, as on the Team board.
  - **Released defects are not shown.** There is no Released column for defects: once a defect is released it is on no board, here or anywhere, and the note under the board says so. The Released column and its count are of slices only.
  - **At most 200 defects in each column** are listed, urgent first and then the most recently updated. Each of the two columns has its own room, so any number ready for release never squeezes out one in release testing, and the Team board's own cut never takes a defect from this board. Past 200 the page says so at the top, for that column and in the numbers the page shows ("Only 200 of the 203 defects in release testing are listed on the Release board, urgent ones first and then the most recently updated: the other 3 are counted but not listed."), a heading says how many it lists and how many it does not ("2 defects listed, 3 not listed"), and under the cards the column says "3 defects are not listed"; the opening line counts every one. A column whose defects are counted and none of them listed never says "Nothing here": it says how many are not listed. A very long list under one sub-heading shows its first 20 cards and a "Show N more" button.
  - **Defects are read beside the slices**, by the same one reading the Team board uses, so what the tracker says about them that concerns this board (a status that is not mapped, a list that was not read to its end) is carried here too, once. A cut of the Team board's list is not said here, and a cut of this board's list is not said on the Team board or in the morning summary. If the defects cannot be read, the board is still shown, without them, and says at the top "The defects could not be read, so none are shown. Run `rangefinder check` for the cause."; the cause goes to the server's log. A tracker that reads no defects is asked nothing, and the board is exactly as it was.
- **Plan detail.** When `modules.plan` is on and a plan is kept on the slice, the card also gives the plan's flag ("Dark behind claims.photo", with its description) and whether every task in the plan says it merges dark. That is what the plan says, not a check of the code or of the flag.
- **Headings stay in view:** on a wide screen the board scrolls inside itself, no taller than the window, and the column names with their counts stay at the top. With "Group by repo" a lane's name and summary stay in view too, just under them, for as long as any of the lane is on screen.
- **Controls**, remembered in the browser, per person:
  - a text filter over key, title and feature (for a defect, key and title), which says how many slices and defects match. It narrows the cards, never the counts in the headings. A column or board with nothing left says "Nothing matches the filter".
  - "Group by repo" (off to begin with) turns the board into one lane per repo across the columns, in name order with "No repo" last. A slice with tasks in two repos is in both lanes; in each it lists that repo's tasks and says where the others are ("Also in insurer/ios-app"). A slice with no tasks is under "No repo". Each lane has a one-line count of all it holds, which under a filter adds how many match ("1 of 3 slices matches the filter"), and folds on its own or all at once with "Collapse all" and "Expand all", however many lanes there are and whether or not a filter is hiding some of them. A very long cell of a lane shows its first 20 cards and a "Show N more" button for the rest, which is not remembered.
  - "Show released" (on to begin with) hides the Released column when unticked. The opening line still counts what was released.

- **Open release defects.** A column of its own above the board (the book's Release board has one): the defects **raised against a release** that are **still open**, meaning not yet ready for release. A defect is raised against a release when the tracker names one on it: in Jira its affected versions and its fix versions (`versions`, `fixVersions`), read by the same one search that reads defects, so the board costs the tracker what it did. They are listed by priority, urgent first and then the most recently updated, each with its priority and the releases it names, and they are counted: "3 defects raised against a release are still open, 2 urgent. By priority: Highest 1, High 1, Low 1." At most 50 are listed; past that it says how many are counted and not listed. With a team chosen it holds that team's and those with no team. It is found among the defects the tracker listed for the Team board (at most 200, urgent first). A defect that is fixed and ready for release or in release testing is in its column of the board, as before, and is not here. No person is named. A tracker that reads no defects has no such column.
- **The four rows** (with `modules.release` on), in a small table above the board: **In release testing**; **Ready for release**; **Released, on for some**; **Released, on for everyone**. Each row says how many slices it holds and links to them (at most 100; more are counted). The two released rows come from where each released slice's flag stands, from the flag readings the board already makes for "status against flag" (at most 30 slices): on for testers or for a group is "on for some". A released slice whose flag is off, not recorded or not read is in neither row, and a line says how many. Where slices are released behind no flag (`release.flagLevel: none`) every released slice is on for everyone. The book's wording of the four rows is not recorded in this repository: these four are the ones used.
- **With `modules.release` on** ([release.md](release.md)) the board adds three things, read apart from the board so that a failure costs only them:
  - **The dark marker.** A slice or a task carrying the dark label (`release.darkLabel`) says "Dark" beside its title: merged, and inactive. Rangefinder reads the label; it never adds or removes it.
  - **The releases.** Above the board, the releases the tracker names (in Jira, fix versions): those not yet released and those released lately. Each opens that release's page, with its three groups (proved and ready, dark and safe to ship, merged but neither), its three documents and the owner's decision.
  - **Status against flag.** A slice on this board whose flag is recorded as on for everyone while it is not Released, or which is Released while its flag is recorded as anything less, is named above the board with a link to its page. At most 30 slices have their flag read. Nothing is moved.

On a phone the columns stack as sections, each of which can be folded away, and with "Group by repo" the repos are sub-headings inside each column.

Its limits:

- Reading a plan costs at least one tracker read per slice (more on a ticket with many comments), and none after the tracker stops answering. So plans are read only for slices that are ready for release or in release testing, never for released ones; for at most 30 of them, nearest to release first (in release testing, then ready for release), four at a time. Past 30 the page says how many were not read.
- A plan that cannot be read leaves that one slice without flag detail ("The plan could not be read"); it never fails the page.
- A flag's description is cut at 300 characters.
- With `modules.plan` off no plan is looked for and the page says nothing about flags.
- Released slices are asked of the tracker with a cap of their own; when the tracker cuts its list, the page carries its message (Jira lists at most 100), and this board lists at most 100 of them, the most recently updated first.
- One answer carries at most 5,100 slices; past that the board keeps those nearest to release and says how many it left out.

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
  upstreamLimit: null
  shapedLimit: 2
  activeSlicesLimit: 2
  sliceNameForm: "{feature}, slice {n}: {outcome}"
```

All optional; those are the defaults, and they are the book's. The columns are `ready`, `in-build`, `in-review`, `handover` and `in-testing`. A column left out takes the book's suggested limit: Ready 6, In build 4, In testing 3. The Team board then calls it a suggested limit ("3 of 4 tasks, suggested limit", "5 of 4 tasks, over suggested limit"), and a note under the board says why, so that nobody takes the book's number for one the team chose. A limit the team gives is shown as before, even when it is the same number. The book suggests a team also sets a limit for In review and gives no number for it, so In review has no limit until you give one, and neither does Handover; `rangefinder check` points out an In review with no limit. Set a column to `null` to lift its limit. Limits only advise: nothing is refused or moved. Limits saved from the Settings page are saved for every column, so none of them is called suggested afterwards. The line under the Team board's heading says "over its suggested limit" and "at its suggested limit", and Walk the board says "5 of 3, over the suggested limit". The chat message and the report use the same limits and do not say which are suggested.

`suggestedLimits` is a key Rangefinder writes, not one to edit by hand: a config in use carries it (the columns whose limit is the book's suggestion), so that the config reads back as itself. A file has no need of it. If a file gives it, it must be exactly the columns the book suggests a limit for and `limits` sets none; anything else is refused when the file is loaded, with a message that says what it would have to be. (One other form is read: every column's limit given and each named column at the book's number, which is how a config in use looks written down whole.) `countBy` is `task` (the team board holds the tasks of the slices in build) or `slice`. `in-release-testing`, like `ready-for-release`, is not a column a limit can be set on, and neither is any stage before ready.

`upstreamLimit` is the book's limit on In delivery, for the Upstream board: the most slices that may be in delivery (in build to in release testing) at once, a whole number from 1 to 1000, or `null` (the default) for no limit. It counts slices, whatever `countBy` says, and the Team board's limits are separate from it. See "A limit on In delivery" above.

`releasedWithinDays` is how long a released or closed slice stays listed for the boards that show released work (the upstream and release boards): a whole number of days from 1 to 90. The morning summary does not use it. What "released within" means depends on the tracker: for Jira it is the ticket's last update, see "Recently released slices" in [jira.md](jira.md). The tasks of released slices count towards the same task cap as the tasks of work in flight. `rangefinder check` reads the released slices once with this setting and says how many it found.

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

The defect rows have been tried against the sample data and a stand-in for Jira only. What is assumed about Jira's defects is listed under "Not yet proved" in [jira.md](jira.md).
