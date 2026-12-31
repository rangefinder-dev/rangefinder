# Specify

Before a slice is built, it is specified: by behaviour, as concrete examples someone could run; with what it will not do written down; and with three perspectives (business, technical, testing, and design when a screen is involved) having challenged the draft together. Rangefinder keeps that specification on the slice's ticket, says which of eight conditions for "ready to build" it meets and why (six of the specification's own, and two that say the slice is shaped: [shape.md](shape.md)), and can have a model gather material for it from sources you give it.

Specify advises only. It never approves a specification, never blocks a slice and has no code that moves one. Nothing a model drafts is added unless a signed-in person accepts that one item. "AI gathers, people decide", and whoever puts their name to a specification is responsible for it, whoever or whatever drafted it.

Off unless the config says `modules.specify: true`. With it off nothing here exists: no section on the page, no routes, and every slice is read exactly as before.

## What a specification holds

| Part               | What it is                                                                                                                                                                                                                                                              |
| :----------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Examples           | Each with an id that never changes, a title, and Given / When / Then. Each says where it came from: the ticket's description, a person, or drafted by a model and accepted by a named person on a date.                                                                 |
| Out of scope       | What this slice will not do, each line with the later slice it belongs to when someone has said.                                                                                                                                                                        |
| Why                | One line on any example or out-of-scope line: the rule, the risk, the cost or the number it serves. Optional on each line. See "Write down why".                                                                                                                        |
| Open questions     | What has not been decided, who would know, and whether the answer would change what gets built. Answering one records a decision.                                                                                                                                       |
| Decision log       | What was decided, when, why, and who put their name to it.                                                                                                                                                                                                              |
| Sessions           | Each three-perspectives session: when, who was named for the business, technical and testing view (and design, if any), who recorded it, and what changed in the specification while it was open.                                                                       |
| Health signals     | Up to five lines saying what healthy looks like once the slice is released, where to look (a name, or an https link that is shown and never fetched) and optionally who is told when it is not. Information: they are no ready condition. See [operate.md](operate.md). |
| Tester's statement | The tester's own word that test scenarios are drafted from the examples: who and when. It speaks for the examples as they were then, and lapses when they change.                                                                                                       |

Every text is one line of plain text, at most 600 characters (a title 120, a name 80, a why 300). There are at most 40 examples, 30 out-of-scope lines, 40 questions and 60 decisions. One more than fits is refused, never dropped.

### What is left out or dropped, said in one place

Nothing a person wrote in a specification is ever cut to make it fit: it is refused whole, with the reason. These things are left out or dropped, and each is deliberate:

- **Sessions:** the newest 12 are kept. A thirteenth drops the oldest. It is a history, and no rule reads further back than the last one.
- **A removed question** is gone from the list. If it was open and its answer would have changed the build, a line stays in the decision log: "Question removed without an answer", with who removed it.
- **Transcripts:** an uploaded VTT or SRT file is read as who said what. Cue numbers, timings and styling are left out.
- **Confluence pages:** macros are left out with everything inside them, as are images, attachments, scripts and styles. A tag that never ends takes the rest of the page with it.
- **What a model returns:** an item that is not in the form asked for, or is past the number taken (12 examples, 12 decisions, 12 undecided, 8 questions, 8 states nobody drew, 5 against a decision record), is left out, and the page says how many were.
- **The readable part of the note on the ticket** lists the latest 5 decisions and 3 sessions. The line Rangefinder reads holds them all.

## What the evidence rests on, and exploratory time

On a slice's evidence page each example says what its evidence rests on: **test evidence** (an automated test result recorded against the example in that environment) or **a person's check only** (someone stated it was checked, with no test result). An example with neither is said to have none. This is read from what is recorded; nothing new is written for it.

The tester can also record **exploratory time**: how many minutes were spent exploring beyond the examples, and one plain line of what was found or looked at (up to 6000 minutes and 300 characters). It is kept as a note on the slice's ticket of its own kind, `proof-exploratory`, replaced in place, like the other proof notes (the readable lines of the note keep the words of up to five earlier records, newest first, while the data holds only the latest), and read with the proof page at no extra request. It needs `tracker.writes.enabled`, a gate-log line is made, and it is never counted per person.

## Write down why

The book: "A requirement with no reason can only be obeyed or fought." Each example and each out-of-scope line may carry one line of why: the rule, the risk, the cost or the number it serves, so that a person or an agent can tell when following the letter would defeat the purpose.

- **Optional on each line.** A line with no why has none; nothing is kept blank.
- **A reason, never a requirement.** A why is shown beside its line and marked as the reason, on the page, in the note on the ticket, in `rangefinder specify show` and in the context pack ([plan-check.md](plan-check.md)).
- **It is one person's one act**, like everything else here: "Say why" or "Change the why" beside a line, or the why field when an example or an out-of-scope line is added or an example is edited. The same rules hold as for any act: against the specification you were shown, one at a time, only where writing to the tracker is on, a note that cannot be read never written over, and a slice shown from several stories as described below. Saved blank, the why is taken away. The gate log gets `Specification: why written for example CLAIM-1-E1` (or `changed for`, or `removed from`).
- **Changing a why does not change the example.** An example is identified by its Given, When and Then and nothing else. Writing, changing or removing its why leaves its wording hash as it was, so a plan written against it is not stale, evidence recorded for it still counts, the session that went through it still covers it and the tester's statement does not lapse. Rewording an example keeps its why.
- **The decision log already had a reason** for each decision, and still does. The form for recording, answering or replacing a decision asks for it in plain words; a decision recorded without one is kept all the same (an older client may send none) and it is pointed out wherever the log is read: "No reason given." on the page, in `rangefinder specify show` and in the readable part of the note on the ticket. Nothing is held back for want of a reason.

**The version of the note.** A specification no line of which says why is kept as before, as version 1: a note written before whys existed reads as it did and is never said to be damaged. What is identical, said exactly, since a note has two parts:

- **The line Rangefinder reads (the data line) is the same character for character.** A version 1 specification that is read and written back with nothing changed has the same data line it had, and so does one whose only changes since are to other fields.
- **The part people read may differ, in one way.** A decision recorded with no reason is now pointed out there as "No reason given.", so a note written before that, holding such a decision, has that sentence added to its readable part the next time the note is written for any act. Nothing a person wrote is changed, and nothing reads the readable part back.

The other choice would have been to keep such a decision's readable line as it was until the decision itself is touched. A decision is never edited, so that line would have stayed unmarked for good: the claim is made true by saying what differs instead. From the first why to the last the note is version 2. That is so that a Rangefinder from before whys says of such a note what it says of any newer version ("kept by a newer version ... Upgrade this deployment") and leaves it alone; with the version left at 1 it would have met a field it does not know and called the note unreadable. Take the last why away and the note is version 1 again. See "Upgrading" in [moves.md](moves.md).

**Version 3: health signals.** The same rule again. A specification that holds a health signal ([operate.md](operate.md)) is version 3 from its first signal on, and stays so when the last is removed, because it keeps the highest id it gave so that none is given twice; one that never held a signal is kept character for character as before.

## The review holds a change against the specification

When a pull request is reviewed ([review.md](review.md), "Against the specification") and can be tied to a slice with a specification, the review is given two things from it:

- **The examples**, which it already had: it says which a changed test checks, and raises one the change appears to break or not to meet.
- **The out-of-scope lines, each with its why.** The why is given marked as a reason, not a rule, as it is everywhere else. Work that a line says is not part of this slice is raised as advice at low risk, with the line quoted, for a person to say whether it is meant.

Nothing is written to the specification by a review, and a review never reads the open questions, the decision log or the sessions. Where there is no specification the review says so once. Only with `modules.specify` on: with it off no specification is read for a review.

## Which examples win

**Where a slice has a specification, a reading of that slice carries the specification's examples. Otherwise it carries the ones in the ticket's description, as before.**

- That holds wherever one slice is read by its key: its page, the context pack, the plan check, and the review (including a review that finds its slice through one of its tasks).
- **A list of slices is not changed.** The slice list, the boards and `rangefinder slices` are as the tracker gives them, and a slice in a list carries the description's examples. Nothing in Rangefinder reads examples from a list; anything of your own that reads `/api/slices` for examples should ask for the slice by its key.
- Starting a specification carries the description's examples over **exactly**: the same ids and the same words, so their wording hashes are unchanged and a plan or evidence recorded against them still stands. If one cannot be carried over as it is (longer than 600 characters, a line break in it, more than 40 of them), starting is refused, the reason names the example and what to change in the ticket, and nothing is written.
- From then on the description's examples are not read for that slice: change them in the specification.
- An example is identified by its wording, exactly as before (a hash of its Given, When and Then). Reword one and a plan written against the old wording is stale, the session that went through it no longer covers it, and the tester's statement lapses. A title is a label: changing it invalidates nothing.
- A specification comment that cannot be read (someone edited it into something else, or two different examples share an id) is not used: the description's examples stand, and the page says so. Starting a specification then writes a new one beside that comment, which is left as it is, where the tracker says which comment it is (Jira does); the page says which of the two will happen. The comment that cannot be read is never offered as a choice of which specification is the slice's, and a request that names it is refused with nothing written.

## The ready conditions

**Checking the words (the book's chapter 8 and example prompt 25).** Under "Prompts to copy for your own agent" on the slice's page, the words of the slice (title, intent, examples, out-of-scope lines) are checked against the program's list of business terms, which is `specify.terms` in the config file: each term has one meaning and the other words the list says not to use (`notThese`). By rule, with no model, it finds a word the list says not to use, with the line it is in, and a word the list gives to two terms. The same words always give the same answer. It reports: nothing is renamed, nothing is kept, and the product owner decides which word stands. With no list set it says so. With `specify.termsModelPass: true` (off by default) and an agent set, a button asks the agent once for the book's three findings (a term used in more than one sense, a concept with more than one name, a term not on the list) over the list and the slice's words, under `specify.limits` like any other use of the agent. The model has no tools and is not given the code, so the third finding is only about the slice's own words; the copy prompt on the same page, filled with the list, is for the person's own agent, which can read the code. What a model says is shown as text and advice. Not built: a list of terms kept in the tracker and edited in the app (it is in the file, and changed as code is), a term list for each feature, and a check of the code by Rangefinder.

There are eight: the book's five, one more that the specification says why, and two that say the slice is shaped ([shape.md](shape.md)). A slice is ready when it is shaped and specified. Each is answered "Met" or "Not met" with the reason in plain words, on the slice's page, by `rangefinder specify check` and, for slices in Planning or later, in the walk of the board. They advise. Nothing is blocked by them.

| Condition                                                     | Met when                                                                                                                                                                                                                                                                                                                                        |
| :------------------------------------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The three perspectives have been through it together       | A session has ended, none is still open, and the examples are worded as they were when the last one ended. The reason says who was named and who recorded it. A session in which nothing at all changed still meets it, with a note: "be suspicious". When one person is named for every view, it is still met, and the reason says so plainly. |
| 2. Every acceptance criterion is an example someone could run | There is at least one example, each has a Given, a When and a Then, and no vague wording was found in a Then ("works as expected", "is handled", "the right thing happens", "an appropriate message", "TBD" and the like). A rule about wording only: it does not know whether a Then can really be seen, or whether an example is true.        |
| 3. What is out of scope is written down                       | There is at least one out-of-scope line. If nothing is out of scope, write that down.                                                                                                                                                                                                                                                           |
| 4. No open question remains that would change what gets built | No question is open whose answer a person said would change the build.                                                                                                                                                                                                                                                                          |
| 5. The tester has test scenarios drafted from the examples    | Someone has said so, and the examples have not changed since. When that person is not the one named as the testing view in the last session, the reason says so.                                                                                                                                                                                |
| 6. The specification says why                                 | At least one example or out-of-scope line has a why. It points out a specification with no reasons at all; it never asks for one on every line. The reason counts them: "2 of 3 lines say why they are there."                                                                                                                                  |
| 7. The slice has a design                                     | A design is linked in the slice's shape, or the shape says in a line why none is needed (a slice with no user interface says so). Read from the shape note, not from the specification.                                                                                                                                                         |
| 8. The slice has a solution design                            | A solution design is linked in the slice's shape, or the shape says in a line why none is needed. A link being there is all that is known: nothing reads what it points at.                                                                                                                                                                     |

**Slices that were ready before the sixth condition existed.** A specification that met the five and has no why on any line does not meet the sixth. A slice already in Planning with such a specification is listed by the walk of the board as not ready by its specification, and as past the ready-conditions gate with no comment recorded, and a move into Planning asks for a comment, until one line of the specification says why or a gate comment is recorded ([moves.md](moves.md), "Upgrading"). Nothing is blocked.

**Slices that were ready before the seventh and eighth existed.** The same holds for the two that come from the shape. A slice already in Planning whose shape links no design and no solution design, and does not say why none is needed, is listed by the walk of the board as not ready by its specification and as past the ready-conditions gate with no comment recorded, and a move into Planning asks for a comment, until the shape has both or says why not, or a gate comment is recorded ([moves.md](moves.md), "Upgrading"). Nothing is blocked.

With no specification none of the first six is met; the two from the shape are answered from the shape note whether or not there is a specification. A spike or enabling work is not held to any of them ([shape.md](shape.md), "Spikes and enabling work"). The sixth advises like the others, and comes last in what the walk of the board says of a slice. Like the others it is read by the gate into Planning ([moves.md](moves.md), "Gates"): a slice whose specification fails only this one is asked for a comment when it is moved into Planning through Rangefinder, and then moves.

**What a session records, honestly.** The names of the views are free text, typed by whoever starts the session, and are shown as typed. What Rangefinder knows is who was signed in when the session was started and ended, and it shows that beside the names ("recorded by ..."). It cannot know who was in the room.

**What counts as a change in a session:** examples added, reworded and removed; out-of-scope lines added and removed; questions raised and answered; decisions recorded. "No changes to the draft" means none of those.

## On the slice's page

A "Specification" section. While a specification is shown there, the page's own "Examples" list is left out, so the examples appear once. With no specification yet, or if the section cannot be read, the page's own list stays: examples never disappear from the page.

- Everything is one act by one person: add, edit or remove an example; add or remove an out-of-scope line; add, answer or remove a question; record a decision; start and end a session; state that test scenarios are drafted. Nothing happens as you type; a form does one thing when its button is pressed.
- Who may change it: any signed-in person, where writing to the tracker is on. The same rule as the plan.
- An act is made against the specification you were shown. If someone changed it meanwhile, yours is refused, nothing of yours is written, and the page offers to read it again.
- Acts on one slice are taken one at a time. Of several sent at the same moment, one is kept and the others are told to read again. That holds within one server process; see "Not yet proved" for two.
- The same answer to a question sent twice (a reply that got lost, a double press) is one decision: the second is told it had already been done.
- **The decision log never edits.** No act changes or removes a line of it. A decision, or the answer to a question, is changed by recording another in its place: "Replace" beside a decision that stands opens the form, and what is recorded is a new line that names the earlier one. The earlier line stays exactly as it was written, by whoever wrote it, and is shown as "Replaced on 2026-11-26 by a later decision", on the page, in `rangefinder specify show` and in the comment on the ticket. A question the earlier decision answered is answered by the new one. Only a decision that stands can be replaced, so a replacement made from a page that is out of date is refused; answering an answered question a second time is refused as before. The gate log gets `Specification: decision of 2026-11-23 replaced: "<the new decision>"`. A specification that holds a replaced decision cannot be read by a Rangefinder older than this change ([moves.md](moves.md), "Upgrading").
- A part that is empty is not shown. The decision log shows its newest five lines, the rest a press away; the newest three sessions are listed.
- What you have typed into an open form, and the offers of your last gathering, are held in the tab's memory: they are still there after Refresh and after a request fails. They are never put in the browser's storage, and closing the tab loses them.

### A slice shown from several stories

With `tracker.platformStories` ([jira.md](jira.md), "Notes on a slice shown from several stories"), a slice shown from several platform stories has one specification. It is the one written last among the specifications that record the slice's title, on whichever of its stories; each act replaces that note where it is when it is on a story the slice is shown from now, and otherwise makes a note, carrying all of it, on the story the slice is shown under. **A specification keeps the key it was made under**: its examples stay `CLAIM-30-E1` when a story with a lower number comes to lead the slice, and when CLAIM-30 itself leaves scope (the other stories hold a pointer to it, so it is still read), so tests tagged with those ids and the evidence recorded for them still match; the slice's page says "This slice was CLAIM-30 when its specification was first kept." Where two of its stories hold differing specifications the page says which is used and a person can choose. A specification on one of its stories that records another title is not the slice's: the page says it is there, it feeds no examples, and the slice's own is written beside it. It can be taken up for the slice, as a copy with its decision log, when no story in scope carries that title any more; the original stays as it is. A specification note that cannot be read (typed over, or of a newer version) on one of the slice's stories is named and left as it is, and the slice's specification is kept beside it. "Does not read as one" is said only of a note that does not parse or is of a newer version.

### With writing to the tracker off

Everything can still be drafted, checked and copied, and the page says that it cannot be kept. Each act is applied to a draft held in that tab only (`POST /api/slices/:key/specify/try`, which writes nothing); the ready conditions are worked out for the draft; "Copy the draft as text" puts it on the clipboard.

## Smaller things the book asks for

All advice. None stops a move, changes the ready conditions or changes the shape of anything already kept.

- **"Can a flag or the next slice undo this?"** An optional question on a decision (and on the answer to an open question). Left alone, nothing changes. Answered No, the form shows the four kinds of decision that cannot be undone (stored data, a contract or interface other teams depend on, an external integration that cannot be unsent, a regulatory commitment), and asks for the technical lead's name in the why text: a sentence is added to the why line, which stays one line of at most the usual length, and a line that would be too long is refused rather than cut. A decision is still the same line it always was.
- **Accessibility examples.** On a slice with a linked design, the page offers "Accessibility examples": the agent is asked for examples about keyboard use, screen readers and the like, as offers a person accepts one at a time, like the others. They need the same agent as a gather, and they have no source passage, which the offer says. With the Specify module on, `rangefinder check` says when a repository's standing guidance names no accessibility level at all, the plan check says so on a pack, and the page says when a linked design has no example that mentions an assistive tool (a screen reader, a keyboard, voice control). There is no ready condition for it.
- **How long an open question has waited.** Each open question shows its age in days, from the day it was raised, as of the time the page was read. With `specify.questionWaitDays` set, those older than it are pointed out. It is off (`null`) unless set. No person is named.
- **Authority at commitment** (chapter 18). When a slice is committed, one note of its own kind (`authority`) on the ticket says in a sentence what the slice owner settles alone, what goes up, and, where the owner is a proxy, who the real decider is. A signed-in person writes it from the slice's page; the slice owner is the one the claim already records, so the note holds none of its own. Earlier versions are kept (the last five). It is shown on the slice card from Committed onwards, and is read once with the other notes of a request. With `specify.authorityAtCommitment: true`, a slice from Committed to Proved with no such note is pointed out, and with it off (the default) nothing is said. Nothing waits on the note.

## Gather from sources

"Gather from sources" asks the configured `agent` to read what you give it and draft four things:

- **examples**, each citing the source it came from and quoting the passage;
- **decisions the sources say were already made**, each with its passage, as candidates for the decision log;
- **what has not been decided, and who would know**;
- **what a sceptical tester would ask** of the draft as it stands. Where the draft holds a why, that includes this: where an example's wording and its why pull in different directions, so that following the letter of the example would defeat the reason given, the model is asked to say so, as a question about that example. It is an offer like any other: it names what the words ask for and what the why asks for, it rewords nothing, and a person accepts it (as an open question), changes it or dismisses it.

Two more are asked of the draft itself, not of the sources ([shape.md](shape.md)):

- **the states nobody drew**: where the draft has examples, the states and cases they imply that no example covers (nothing there yet, too many, the same thing done twice, a failure part of the way, a person who may not). Each is a question. The model is told never to say what should happen in such a state, and an item that carries anything but the question is left out whole;
- **against a decision record**: where the slice's feature links decision records, the places where a record appears, from its label alone, to be contradicted by an example or a decision of this slice. The model has not read the record and is told to say "appears" and not to judge which is right. An offer names the record by its label; one that names a record that was not given is left out.

Both are shown under headings of their own, and each is accepted as an open question, like a tester's question: a person chooses whether its answer would change the build. Neither is ever applied.

What comes back is shown as offers. Each is accepted, changed and then accepted, or dismissed, one at a time. There is no "accept all", and Accept does one thing however often it is pressed.

### What is and is not guaranteed about answers

The model is told to list gaps and not to fill them. That is a request to a model. What the code does:

- **An undecided item has two fields, the question and who would know.** An item that carries anything else (an answer, a suggestion, a view on urgency) is left out whole.
- **Whether an answer would change what gets built is never the model's to say.** The model is not asked, and an offered question cannot be accepted until you choose Yes or No yourself. Nothing is chosen for you.
- **A decision is offered only when the words it quotes are found in the source it names** (letter case, spacing and quote marks aside). The rest are under "Not found in your sources", folded away, with why: a model can dress its own answer as something already decided.
- **An example whose quoted passage is not found** is still offered, with a warning on it.
- **Only what is shown is sent.** Accepting an offer sends the words on the screen and nothing else of the model's.

What it does not do: read the meaning of a question's own words. A model can still phrase a guess as a question ("Is the cap 500? It should be."), and can quote a real passage beside a decision the passage does not support. Such an offer is shown to you like any other. A person reading each item before accepting it is the check, and the only one.

### Who drafted it

An accepted item is recorded as "drafted by (the configured agent's name), accepted by (you), on (date)", with the source it cited. **The drafter's name is not taken from the page.** The server remembers each gathering it issued (for two hours, in memory, for the person who asked and the slice it was for), an accepted item points back at its offer, and the server records what it knows. If it cannot tie the item to a gathering it issued (a restart, another server process, someone else's gathering, more than two hours ago), the item is recorded as written by you, and the page says so.

### What you can give it

| Source         | Bounds                                                                                                                                                                                                                                                                                                                                          |
| :------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pasted text    | Up to 5 items of 60,000 characters each through the API; the page offers one box.                                                                                                                                                                                                                                                               |
| Uploaded files | Up to 5, each at most 150,000 bytes. Plain text, markdown, and VTT or SRT transcripts. What a file is, is decided from its bytes, never its name. Refused: anything that is not valid UTF-8 text, anything with control characters, a PDF, an Office file, RTF, and a file that begins as an HTML or XML document. The refusal says which file. |
| Links to pages | Up to 5, only where `documents` is configured. See below.                                                                                                                                                                                                                                                                                       |
| All together   | 300,000 characters of text. More is refused, with the size, before anything is asked of a model. Two files of the largest size reach it.                                                                                                                                                                                                        |

- **Markup inside a text file is not removed.** A markdown file with HTML in it, or a text file that holds a fragment of HTML, is read as the text it is and sent as such, fenced. Only a file that starts as an HTML or XML document is refused. On the page, everything is shown as text.
- The request for a gathering may be up to 3 MB, more than any other request (1 MB), so that the most the form allows arrives and is refused in this route's own words where it is too much.
- Too much is refused whole. Nothing you gave is cut to fit.

### What is sent to the model, and what is kept where

- **Sent to the model's provider, for that one request:** the slice's key, title and intent; the draft specification as it stands (examples and out-of-scope lines with their whys, open questions, decisions recorded); and the full text of every source you gave.
- **Also sent, where there are any: the label and the address of each link kept in the shape** of the slice and of its feature (design, solution design, journey, decision records). Text Rangefinder already holds, fenced as untrusted like the rest. **Never the page a link points at:** no link is followed, and the prompt says the pages were not read.
- **The model is given one prompt and no tools.** With a model API (`agent.kind: api`) it has none at all. With a command-line harness it is run as for the plan check, read-only.
- **Every source is fenced as untrusted data**, with a marker made for that one run. A source that says "ignore your instructions" can at most change the text of an offer, which a person then reads. The reply must carry that run's marker, so text planted in a source cannot pose as the model's answer.
- **Kept by Rangefinder of your sources: nothing.** They are held in memory for the request and then gone: never written to disk, to the store, to the tracker or to a log.
- **Kept in memory, for two hours:** that a gathering was issued, for whom and for which slice, the agent's name, and for each offer the label of the source it cited. Not the offers' words and not the sources.
- **Kept in the tracker:** only what a person accepts, as part of the specification, and one line in the gate log for that act. A gathering itself writes nothing and logs nothing.
- **Kept in the store, where one is configured:** a count of gatherings for the day, by a hash of the person's id.

### Limits

- One gathering at a time for a person, and two at once overall.
- `specify.limits.perPersonPerDay` (default 30) and `specify.limits.perDay` (default 200), set only in the config file. A day is a UTC day. They are counted in the store, so **without a `store` nothing is counted** and only the one-at-a-time rule holds; `rangefinder check` says which applies.
- **Only a gathering that gave you offers is counted.** One that is refused before the model is asked is not counted, and one where the agent failed, did not answer, or answered nothing that could be read is taken off the count again. The provider may still have charged for a call that failed: the count is of what you got, not of what was spent.
- The agent's own time limit and size limits apply ([agents.md](agents.md)). A gathering cannot be cancelled once the model has been asked.
- A failure is said in fixed words. What the agent printed goes to the server's log, never to the page.

## Offers for slicing

The same mechanism drafts three more things, none of them part of a specification ([slicing.md](slicing.md), "Offers from a model"): candidate slices for a feature (on the feature's page), and a one-page summary of a pasted request and its overlap with the features and slices there are (at `/request`, linked from the Upstream board). Each is one prompt with no tools, fenced as above, read strictly, and counted towards the same limits as a gathering. The model is given only text already held and what the person pastes; for overlap, titles only. What comes back is text to read and copy: nothing is kept, nothing is accepted into anything, and Rangefinder creates nothing. With no `store` these three are still counted for the day, in memory, by the same numbers; a gathering itself is counted only where there is a store, as before.

## Documents: Confluence pages by link

```yaml
documents:
  kind: confluence
  baseUrl: https://your-site.atlassian.net # the site address only: no path, not even /wiki
  emailEnv: RANGEFINDER_CONFLUENCE_EMAIL
  tokenEnv: RANGEFINDER_CONFLUENCE_TOKEN
  allowedSpaces: # space keys exactly as in a page's address; no wildcard
    - CLAIMS
  timeoutSeconds: 15 # one request; 1 to 60
```

**Say it plainly: the account is shared.** Rangefinder reads Confluence with the one account the config names, for whoever asks. Anyone who can use Specify can have the text of any page in the listed spaces sent to the model and shown to them as offers, whether or not their own Confluence account could read it. **List only spaces that every user of this deployment may read**, and give the account read access to those spaces and no more.

**Which links are read.** The addresses people copy from a browser:

- `https://<site>/wiki/spaces/<KEY>/pages/<number>` followed by anything: the title, a query, a fragment. None of what follows the number is checked, used or sent.
- `https://<site>/wiki/pages/viewpage.action?pageId=<number>`.

**Which are refused, and what the refusal says:**

| Refusal                                               | When                                                                                                                                                                                           |
| :---------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "not to the document site this deployment reads"      | Another host, a look-alike host, a port, credentials in the address, anything not https. Before any request.                                                                                   |
| "in a space this deployment is not set up to read"    | The link names a space that is not listed (before any request), or the page turns out to be in one.                                                                                            |
| "Short links cannot be read here"                     | `/wiki/x/<code>`. A short link names no page until the site follows it, redirects are never followed, and the rule for decoding the code could not be confirmed. Copy the page's full address. |
| "not to a page"                                       | An attachment, a search, the API, a page address with no number.                                                                                                                               |
| "not found, or the account used here may not read it" | No such page, a draft, a page in the bin, or no permission.                                                                                                                                    |
| "too large to read"                                   | See the bounds below.                                                                                                                                                                          |

- **The page's real space decides.** Whatever the link says, the page is fetched and Confluence is asked which space it is in. If that space is not listed, none of the page's text is used. A link that names another listed space than the page's own (a page that was moved) is read.
- Requests are `GET` only, to the configured site only, built from the configuration and the page's number. Redirects are never followed. The token is sent nowhere else. One page costs two requests.
- **Bounds, so that one page cannot hold up the server:** an answer over 2 MB is not read; storage text over 1,000,000 characters is refused before any work is done on it; reducing a page to text may take half a second and hands the server's other work its turn as it goes; a page that comes to more than 200,000 characters of text is refused. Each is a refusal of the whole page ("too large to read").
- The page's storage format is reduced to plain text: tags are dropped, the ends of paragraphs, headings, list items and table rows become line ends, entities are decoded once. Quotes in a tag are respected, so nothing of an attribute is read as text. Nothing reaches the page or the model as markup.
- With no `documents` in the config, a link is refused with a fixed sentence, and paste and upload work as before.
- `documents` can only be set in the config file. It is not on the Settings page.

## Where it is kept

In the tracker, as a note on the slice's ticket, beside the plan. Rangefinder keeps none of it.

**What people see on the ticket.** The note begins with the specification in words, and ends with one line that Rangefinder reads:

```
Specification of CLAIM-1. Kept by Rangefinder: change it there, not here.

Examples

CLAIM-1-E1
  Given a policy holder with an active policy
  When they submit a claim for one item with a photo of the receipt
  Then the claim is recorded and appears in the claims team queue
  Why: A claim nobody can find again is a complaint to the regulator, and each one costs a week.

Out of scope
- Automatic approval of small claims. In this slice every claim is assessed by a person. (later: CLAIM-2)
  Why: Approving without a person needs the claims history, and nobody has agreed how far back it goes.

Open questions
- Q1: What is the largest amount that can be claimed for one item during the pilot? Who would know: Head of claims. Its answer would change what gets built.

Everything below this line is for Rangefinder. Do not edit it.
{"version":2,"sliceKey":"CLAIM-1","examples":[{"id":"CLAIM-1-E1", ..., "why":"A claim nobody can find again is a complaint to the regulator, and each one costs a week."}, ...], ...}
```

Only that last line is read back. The words above it are for whoever opens the ticket and are never parsed: editing them changes nothing, and they are written again with the next change.

- **One note while it fits.** The marker is `specification-v1`. A note holds 30,000 characters, the readable part included.
- **Two when it does not.** The decision log and the sessions move to a second note, `specification-log-v1`, and the first says what it expects the second to hold and carries any lines the second may not have yet. So if the second note cannot be written, the act is still kept and reads back whole, the page says "the decision log could not be written just now", and the next change writes it. If the first cannot be written, nothing is written. When the specification fits one note again it goes back to one.
- If it would not fit even so, it is refused whole, with the reason, and the ticket is left as it was.
- Each note is written through the same writer as the plan: by the tracker account Rangefinder uses, naming the person who acted, and only where `tracker.writes.enabled` is on. Each is replaced in place.
- With Jira, a note is only read back when that account wrote it. A comment someone else writes to look like a specification is ignored. That is as strong as the account: see "The plan on the slice's page" in [plan-check.md](plan-check.md).
- **Repeats are never accepted on reading.** The same decision written twice is one. Two different decisions under one id are a problem the page states, and neither is shown. Two different examples under one id mean the whole comment is not used.
- **A newer version is never written over.** If the line Rangefinder reads says it was written by a newer version than this one, the specification is not shown here and every act is refused until the deployment is upgraded.
- Each act adds one line to the slice's [gate log](gate-log.md), such as `Specification: example CLAIM-1-E3 added ("Unreadable photo")`.

## What it costs the tracker

- A specification's notes are held for five seconds after they are read, in the server's memory, and dropped when something is written from this server. So the several requests of one page share one reading. A change made by another server, or by hand in the tracker, can take up to five seconds to show.
- Reading one slice costs one reading of the ticket's comments more than before (two when the specification is in two notes and the history is wanted). For a slice shown from several stories (`tracker.platformStories`) one reading is one listing for each of its stories, shared for two seconds by everything the slice's page asks for.
- **A view of the walk** reads the specification of each slice in Planning or later, up to 20 of them, four at a time: with Jira, one listing of a ticket's comments for each (two for a specification kept in two notes). Twenty slices is twenty to forty requests the first time, and none for the next five seconds. The other boards and the slice list read no specification at all.

## On the boards

With both `modules.specify` and `modules.boardSummary` on, the walk of the board has a part "Not ready by their specification": each slice in Planning or later (and not yet proved) that has a specification which does not meet the ready conditions, as "CLAIM-2 ...: in Planning, but 2 open questions would change what gets built". Up to ten are listed, the rest counted. Slices with no specification at all are only counted. At most 20 slices are looked at for one walk, nearest to Ready first, and the rest are said to have not been looked at.

It advises. It blocks nothing and moves nothing, and there is nothing in it to press. It is not in the summary posted to chat.

## The command line

```bash
rangefinder specify show CLAIM-1    # the specification as text, then the eight conditions
rangefinder specify check CLAIM-1   # the eight conditions, each with its reason
```

Both read only, take `--json`, and work whether or not the module is on. For a spike or enabling work `specify check` says so first ("CLAIM-15 is a spike, not a slice: the ready conditions do not apply to it. They are listed for reference."), and with `--json` it carries `kind` and `applies`; `rangefinder slices` marks such a line "(spike: the ready conditions do not apply)". `specify check` exits 0 whatever the conditions say: it advises, as `plan check` does. A slice that is not there exits 5; bad usage exits 2; a tracker that cannot be reached exits 3.

`rangefinder check` says, under the config: whether the module is on; whether a specification can be kept or only drafted; whether there is an agent to gather with; the Confluence site, the spaces and that one account is used for everyone; and the limits and whether they are counted. It does not contact Confluence.

## The API

| Route                                  | What it does                                                                                                          |
| :------------------------------------- | :-------------------------------------------------------------------------------------------------------------------- |
| `GET /api/slices/:key/specify`         | The specification, its revision, the eight conditions, and whether gathering is available.                            |
| `POST /api/slices/:key/specify`        | `{ revision, operation }`: one act on what is kept, against the revision that was read. Needs writing to the tracker. |
| `POST /api/slices/:key/specify/try`    | `{ specification, operation }`: the same act on a draft the caller holds. Writes nothing.                             |
| `POST /api/slices/:key/specify/gather` | `{ pasted, files, links }`: asks the agent; answers with offers, each with an id, and an id for the gathering.        |

Every `POST` must be JSON sent as JSON, and is refused (`403 cross_site`) when the browser says it came from another site (`Sec-Fetch-Site: cross-site`, or an `Origin` that is not this deployment's), as the routes that write as a person are. With the module off each answers `404`.

| Code                                   | Meaning                                                                                                    |
| :------------------------------------- | :--------------------------------------------------------------------------------------------------------- |
| `writes_off`                           | Writing to the tracker is off, so nothing can be kept. Use `/try`.                                         |
| `specification_changed`                | What is kept has changed since the revision sent, or changed while this act was being written. Read again. |
| `specification_newer`                  | The ticket holds a specification kept by a newer version. Nothing is changed here.                         |
| `specify_refused`                      | The act cannot be done as asked. The reason says why, in a sentence the rules made.                        |
| `specification_too_long`               | It would not fit its notes. Nothing was written.                                                           |
| `gather_not_configured`                | There is no `agent`.                                                                                       |
| `documents_not_configured`             | A link was given and there is no `documents`. No link was read.                                            |
| `source_refused`                       | A file is not text, or a link was refused. The reason says which, and which rule, in fixed words.          |
| `sources_too_large`                    | The sources together are over 300,000 characters.                                                          |
| `gather_person_running`, `gather_busy` | You already have one running; two are running already.                                                     |
| `gather_daily_limit`                   | The person, or everyone together, has gathered as often today as the config allows.                        |
| `gather_failed`                        | The agent could not be run, or answered nothing that could be read. One of two fixed sentences.            |
| `documents_unavailable`                | Confluence could not be reached. The cause is in the server's log.                                         |
| `cross_site`                           | The browser said the request came from another site.                                                       |

## Trying it with sample data

```bash
rangefinder serve --config config/demo.specify.yaml
```

Open `CLAIM-1`. It carries the book's insurer example: two examples, one open question that would change what gets built, and automatic approval of small claims written down as out of scope, belonging to `CLAIM-2`. The out-of-scope line and the first example say why; the second example does not. It has two health signals, one with a link and somebody to tell and one with a name only. Three of the eight conditions are not met, and the page says why. Edits are kept in memory until the server stops. That config has no `agent`, so the page says gathering is not available; add one ([agents.md](agents.md)) to try it.

## What the gather prompt asks

"Gather from sources" asks what the book's prompts for questioning a specification, drafting acceptance examples and gathering a decision ask, inside the app's own rules (sources fenced, every item cited and quoted, nothing kept until a person accepts it):

- **Challenges** are the questions of a sceptical tester who has to prove the slice works: a rule with no example, an error or an empty state, a limit or a boundary, a step repeated or abandoned, anything that depends on another system, a line that says how to build it where it should say what the user experiences, and a requirement that gives no reason. Questions only, never answered, the most telling first.
- **Examples** are one behaviour each, in the business's own words, covering the normal case, every rule and every failure, as far as the sources support. An example that would rest on the model's own assumption is not offered as an example: it is asked as a question. (The book marks such an example ASSUMED; here it is not offered at all, because an offer must quote its source.)
- **Decisions** are said in one sentence, with the reasons the source gives and, where it says them, who decided and when, what was rejected and what would reopen it. Where two sources disagree, both are returned and neither is chosen.

Not gathered: an "out of scope" list from the sources. Out-of-scope lines are written by people on the specification.

## Not built

- **A draft of a design (as opposed to a solution design) from a model.** Only a draft solution design is offered, as a background run ([shape.md](shape.md), "A draft solution design"). The two offers above are questions about what is already written.
- **Reading a linked page.** The gather never fetches the links in a slice's shape. (Walk the board can call them, only to see whether they still answer, and only where the config lists hosts: [documentation.md](documentation.md#noticing-a-link-that-no-longer-answers); nothing it reads goes to a model.) To have a page read, give it as a source.

## Not yet proved

- **No real Confluence site has been read.** The adapter is written from memory of Confluence Cloud's REST API v2 and tested against a stand-in only. Unproved: that `GET /wiki/api/v2/pages/{id}?body-format=storage` answers with `id`, `status`, `title`, `spaceId` and `body.storage.value`; that `GET /wiki/api/v2/spaces/{id}` answers with `key`; that basic authentication with an email address and an API token is accepted there; that page addresses are as described above; that a page the account cannot read answers `404`. Confluence Data Center has other addresses and is not supported.
- **Short links are not read.** Their code is believed to be the page's number in another form, but that could not be confirmed here, so they are refused with words that say what to paste instead.
- **No real model has gathered anything.** The prompt and the reading of its answer have been exercised against stand-ins. How good the offers are, how often a model quotes a passage that is not there or phrases an answer as a question, and what a gathering costs are unknown.
- **One server process is assumed** for three things: acts on a slice being taken one at a time, a gathering being remembered so that an accepted item can be tied to it, and the five-second holding of what was read. With two processes, two acts at the same instant can each write, and the later write stands (each reads the ticket back after writing, so the one that lost may be told the specification changed, but that depends on timing); an item accepted on another process than the one that gathered is recorded as written by the person; and a change can take five seconds to show on the other process.
- The plain-text reduction of storage format is a single pass, not an HTML parser. It is tested against hostile and broken markup for what it must never do (leave a tag, show an attribute, keep a macro's contents, take long); how readable its output is for real pages with tables and layouts has not been judged.
- Whether a note with a readable part and one long line survives a real Jira comment unchanged is the same open question as for a long plan ([jira.md](jira.md), "Not yet proved").
- How slow a view of the walk is on a real site has not been measured.
