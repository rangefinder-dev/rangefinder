# Shape

The book, chapter 7: between slicing and specifying, a slice is **shaped**. A designer and a technical lead work out what it looks like and how it will be built, enough to specify it. A slice is ready for its plan when it is shaped **and** specified. There is no Ready column for a slice: it is Committed until a team claims it, then Specifying, then Planning.

Rangefinder does not do the shaping and does not hold the design. It keeps a few links and two names on the ticket, answers two more ready conditions from them, and points out a team that has shaped further ahead than it is building. It advises only. Nothing here approves, blocks or moves anything, and nothing is written except by a signed-in person's own act.

It is part of Specify: off unless the config says `modules.specify: true`. With it off there is no Shape section, none of the routes below exist, and nothing is read for it. (The count of slices sitting in Planning, under "No more than two", is the one thing that works with the module off.)

## Where "discovery" fits

Where an organisation calls the work before delivery "discovery", it maps onto four of the book's steps, and onto what Rangefinder shows of each:

| The book's step | What happens                                                                                  | Here                                                                                                                                                                    |
| :-------------- | :-------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Idea            | Someone asks for something. Nothing is promised.                                              | The slice is in Proposed on the Upstream board.                                                                                                                         |
| Slice           | The feature is cut into versions that could each be released on its own.                      | The slices under the feature, in the tracker's rank order.                                                                                                              |
| Shape           | A designer and a technical lead work out what one slice looks like, and how it will be built. | The slice is in Selected (rough design, with the feature) or Committed (being prepared for the team). Its design and solution design are linked, and the two are named. |
| Specify         | Examples, what is out of scope, open questions, the three perspectives.                       | The slice's specification ([specify.md](specify.md)).                                                                                                                   |

**Discovery ends with one slice that is ready, not with a document about the whole feature.** That is why the links are kept on the slice, why the ready conditions are answered slice by slice, and why shaping several slices ahead is pointed out. The feature carries only what is true of all its slices: its journey, and the decisions already made.

## The links

| On        | Link             | What it is                                                                   |
| :-------- | :--------------- | :--------------------------------------------------------------------------- |
| A slice   | Design           | What the slice looks like.                                                   |
| A slice   | Solution design  | How it will be built.                                                        |
| A feature | Journey          | The journey the feature's slices are steps of.                               |
| A feature | Decision records | Decisions already made that every slice of the feature lives with. Up to 10. |

- **A link is an address and an optional short label.** The address is at most 500 characters and the label is one line of at most 80.
- **Only `https:` addresses**, by the rule every link out of Rangefinder goes by: absolute, https, no user name in it, nothing a parser would have to repair, and a host that reads as what it is. Anything else is refused whole, with nothing written.
- **Links are shown, never fetched.** Nothing reads what a link points at: not the server, not the page, not a model. No request is made to a link's host, and the document store (`documents`, Confluence) is never asked about one. A link to a Confluence page is a link like any other.
- **On the page a link opens in a new tab** and says so, and its label is shown as text, never as markup.
- **A slice with no design says so in a line.** In place of a link, the shape may hold one line (at most 300 characters) saying why none is needed: "No user interface: a nightly job." The same for the solution design. A slice has the link or the line, never both: setting one takes the other away.

## Decision records

A decision record is a recorded document: dated, and then left alone. Rangefinder builds no page for one and no editor. The link is the feature's; what more is kept is the **day it was decided** and its **decision in one line** (at most 200 characters, stated as a rule or a direction), both optional.

They are kept in a note of their own kind, `decision-records`, on the feature's own ticket beside the shape note, keyed to the link's address. The stored shape of the `feature-shape` note is unchanged, and a version that does not know the new note ignores it:

```
Decision records of the feature CLAIM: when each was decided and what it says. Kept by Rangefinder: change it there, not here.
- Decided 2026-10-20: Every claim in the pilot is assessed by a person before it is paid. https://wiki.example.com/claims/adr-7 (recorded by Priya Nair on 2026-11-25)
Kept by Rangefinder. It reads the next line, so please leave it as it is.
{"version":1,"featureKey":"CLAIM","facts":[...],"earlier":[...],"by":"Priya Nair","at":"..."}
```

- **The feature's page lists them newest first** by the day decided, those with no day after them in the order they were linked, each with its one line.
- **Recording is one explicit act** (`POST /api/features/:key/shape` with `type: describe-decision-record`, `url`, and `decidedOn` and `decision`), only for an address linked now. Recording again keeps the earlier entry (the last five; when a sixth lets the oldest go, the answer says so); with neither a day nor a line, what was recorded is taken away and kept as earlier, **whether or not the address is still linked**. The day is between 2000 and 2100 and never after today.
- **What was recorded of a link that has been removed does not use up the note.** It is moved to the earlier history at the next write, kept, and said to be "for a link no longer here". Only records linked now count toward the ten.
- **A note that cannot be read is never written over**: the page says so, lists the links without their days and lines, and recording is refused.
- **What belongs in the line.** What you mean to constrain: how a thing is decided, not this feature's current values. A reader, and an agent more so, will take everything in a decision record as a rule.

Each link also says when it was last checked against the code or the system, as a person recorded it: see [documentation.md](documentation.md).

## The names

The designer and the technical lead of a slice: two optional names, free text, as typed, at most 80 characters each.

- They are **roles on the slice, not assignees**. Rangefinder cannot know who they are: it shows what somebody typed.
- They are shown on the slice's page, and on the Upstream board's chip for a slice in Selected or Committed.
- **They are in no report and on no roadmap.** Reporting measures the system and never a person, and the roadmap names nobody. A test holds both.

## How it is kept

A slice's shape is one note on the slice's ticket, of its own kind (`shape`). A feature's is one note on the feature's own ticket (`feature-shape`), which in Jira is the epic. Each has a part for people and one line Rangefinder reads:

```
Shape of CLAIM-1. Kept by Rangefinder: change it there, not here.
Design: Receipt photo screens https://design.example.com/claims/receipt-photo
Solution design: Photo upload, solution design https://wiki.example.com/claims/photo-upload
Designer: Dee Okafor
Technical lead: Raj Patel
Earlier links, newest first:
- Design until 2026-11-25: First sketches https://design.example.com/claims/sketches (set by Priya Nair on 2026-11-20)
Kept by Rangefinder. It reads the next line, so please leave it as it is.
{"version":1,"sliceKey":"CLAIM-1","design":{...},"solutionDesign":{...},"designer":"Dee Okafor","technicalLead":"Raj Patel","by":"Priya Nair","at":"2026-11-25T09:00:00.000Z","earlier":[...]}
```

The rules are the ones the specification and "why this position" are kept by:

- **A person's explicit act, and only that.** Each act does one thing: link the design, say why none is needed, take one away, name the designer. Nothing happens as you type, and nothing writes one for you.
- **Through the same writer as every other note**: by the tracker account Rangefinder uses, naming the person, only where `tracker.writes.enabled` is on, and from a request the browser does not say came from another site. An act on a slice adds a line to its gate log (`Shape: the design is linked: https://...`). A feature has no gate log.
- **A slice shown from several stories** (`tracker.platformStories`) has one shape, kept like its other notes that are one thing at a time: the counted one written last is the slice's, and a write replaces it where it is ([jira.md](jira.md), "Notes on a slice shown from several stories").
- **A note that cannot be read is never written over.** Typed over, or written by a newer version: it shows nothing, the page says so, and both shape conditions say they could not be known. Where the tracker can tell the notes on a ticket apart the new one goes beside it; otherwise the act is refused.
- **A replaced link is kept.** The last five, in the same note, each with who had set it, when, and until when. A sixth lets the oldest go, and the answer to that act says so: "The earliest of the earlier links is no longer kept."
- **One act at a time** for a slice, within one server process.

**The feature's note needed one thing the writer could not do before:** write on a ticket that is not a slice. It is one new method, `upsertFeatureNote`, which writes only on an issue of the feature type, and the tracker's `getFeatureNote` reads it back. A tracker adapter without them shows the feature's links as not available.

## Two more ready conditions

"Ready" now means shaped and specified, so the ready conditions go from six to eight ([specify.md](specify.md), "The ready conditions"):

| Condition                          | Met when                                                                     |
| :--------------------------------- | :--------------------------------------------------------------------------- |
| 7. The slice has a design          | A design is linked, or the shape says in a line why none is needed.          |
| 8. The slice has a solution design | A solution design is linked, or the shape says in a line why none is needed. |

They advise like the others, and like the others they are read by the gate into Planning ([moves.md](moves.md), "Gates"): a slice that fails only these is asked for a comment when it is moved into Planning through Rangefinder, and then moves. A condition is met by the link being there. Rangefinder does not know whether the design is any good, or whether the address still answers.

**After an upgrade.** A slice that met the six conditions and already sits in Planning does not meet these two until its shape has a design and a solution design, or says why not. Until then the walk of the board lists it as not ready by its specification and as past the ready-conditions gate with no comment recorded, and a move into Planning asks for a comment. Nothing is blocked. See "Upgrading" in [moves.md](moves.md).

## Two limits, one for each depth of shaping

Shaping happens at two depths, and each has its own limit.

- **First depth: features in Selected.** While a feature is in Selected it is sliced, with the rough design and direction. The limit on that is the Upstream board's own: one or two features in Selected (`board.selectedLimit`, suggested 2 until it is set). Over it, the board says slicing runs ahead of delivery. See [board.md](board.md).
- **Second depth: a committed slice being prepared for the team**, with a designer and a technical lead named on its card. That is the limit below: slices shaped in detail and not started. It is kept as it was.

**An open question, kept and not guessed at.** This limit (`board.shapedLimit`, "no more than two slices shaped and not started") was written before the board's Selected column existed. Whether the book's chapter 7 still says it in these words, or has folded it into the limit on Selected, was not checked: the book is not available where this was built. It is kept as it is, and the question is for the owner to answer against the chapter.

## No more than two shaped and not started

The book: shaping far ahead is waste. No more than two slices shaped and not started.

- **What is counted.** A Committed slice that meets all eight ready conditions: shaped and specified, and not yet claimed by a team. They are counted for each owning team, and slices with no team together. A claimed slice (Specifying to Proved) is never counted, and a spike or enabling work never is. Shaping runs beside the upstream columns, one slice ahead of the team: the slice that will be claimed next is being shaped while the team builds this one.
- **An open question for the owner, not guessed at.** Should a claimed slice still in Specifying that meets every ready condition count too? It is shaped and has not started building, so it could. It does not count now: the count is of Committed slices only. If the answer is yes, the change is one filter in `packages/server/src/shaped-ahead.ts`.
- **Where it is said.** A team with more than the limit is pointed out on the Upstream board, above the columns, and in Walk the board under "Shaped and not started", with the slices named. `rangefinder check` says the limit in force in its config section; it has no board section that reads the tracker, so it counts nothing.
- **It advises. It is not a gate in this version.** No move is asked for a comment because of it and nothing is refused. A gate may follow.
- **The number.** `board.shapedLimit`, a whole number from 1 to 1000, default 2: the book's. `null` turns the advice off, and nothing is then counted or read. It can be changed from the Settings page like the other limits.
- **What it costs.** Slices in Planning are counted from the list the board already has. Whether a slice is shaped is known only from its notes, so with `modules.specify` on, the notes of Committed slices are read: at most 30 slices, in the order of Committed, four at a time; the rest are counted as not looked at and are not in the count. With the module off nothing can be known to be shaped, so nothing is counted and nothing is read. So that `GET /api/upstream` still reads no notes, the Upstream page asks for this beside the board (`GET /api/shaped-ahead`).

## Slicing comes before it

What is kept of slicing and funding is in [slicing.md](slicing.md): a slice's card (tier, needed-by point, size, what was deferred), a rough count and a fund note on the feature, the name form, and the limit on active slices with its gate. The limit here is on slices shaped and not started; the limit there is on slices in build.

## Spikes and enabling work

Two kinds of work the boards recognise beside a slice:

- a **spike**: a time-boxed question;
- **enabling work**: work that delivers no user outcome and makes later slices possible.

They are real work, so the boards show them. They are not slices, so the rules about slices do not hold them.

| Where                  | What happens                                                                                                                           |
| :--------------------- | :------------------------------------------------------------------------------------------------------------------------------------- |
| Recognised             | By a Jira issue type or a label, set in the config file: `tracker.workKinds` ([jira.md](jira.md), "Spikes and enabling work").         |
| On the boards          | Shown where a slice would be, with a plain marker in words: "Spike", "Enabling work". On the Upstream, Team and Release boards.        |
| Column limits          | Counted like any work, and the column-limit gate asks about them like any slice.                                                       |
| Ready conditions       | Not held to them. The ready-conditions gate never asks (a spike has no examples), the walk does not list them, and their page says so. |
| Shaped and not started | Not counted.                                                                                                                           |
| Reporting              | Counted apart from slices: see [reporting.md](reporting.md), "Spikes and enabling work".                                               |
| Roadmap                | Not listed and not counted: the roadmap is of what users will be able to do.                                                           |

The sample data has one of each: `CLAIM-15`, a spike, and `CLAIM-16`, enabling work.

## What a model is asked

Only through "Gather from sources" ([specify.md](specify.md)), and only as offers a person accepts one at a time:

- **The states nobody drew.** From the examples, the states and cases they imply that none covers. Each comes back as a question.
- **Against a decision record.** Where a decision record linked on the feature appears to be contradicted by an example or a decision of this slice.

The model is given the label and the address of each link, as text. It is never given a linked page, and nothing fetches one.

## Routes

| Route                           | What it does                                                                                                                                           |
| :------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/slices/:key/shape`    | The slice's shape, the two conditions, its feature's links, and whether it can be kept.                                                                |
| `POST /api/slices/:key/shape`   | One act: `set-link`, `none-needed`, `clear` (each with `what`: `design` or `solution-design`), or `set-name` (`role`: `designer` or `technical-lead`). |
| `GET /api/features/:key/shape`  | The feature's journey and decision records.                                                                                                            |
| `POST /api/features/:key/shape` | One act: `set-journey`, `clear-journey`, `add-decision-record`, `remove-decision-record`.                                                              |
| `GET /api/shapes?keys=A,B`      | The designer and the technical lead of those slices, for the Upstream board. At most 30 are read; the rest are counted in `notRead`.                   |
| `GET /api/shaped-ahead?team=`   | Slices shaped and not started, by team. Part of the boards (`modules.boardSummary`), whether or not Specify is on.                                     |

Refusals: `writes_off` (409) with writing off; `note_unreadable` (409); `shape_refused` (400) for an act that changes nothing or cannot be done, with the reason; `bad_request` (400) for an address that is not https or a text that is too long; 404 for a slice or feature that is not there.

Trying it: `rangefinder serve --config config/demo.specify.yaml`, open `CLAIM-1` for a shaped slice, and the Upstream board for `RENEW-3`, which is in Selected.

## Not built

- **A "draft solution design" offer from a model.** Rangefinder asks no model to draft a solution design, a design or a decision record. The Shape section and the feature's page offer a prompt to copy into your own agent instead ([documentation.md](documentation.md), "Prompts to copy").
- **A gate on shaped and not started.** It advises only.
- **Reading a link.** No page behind a link is fetched, checked or summarised, and a link that no longer answers is not noticed.
- **Recognising spikes and enabling work anywhere but Jira and the sample data.**
- **A time box on a spike.** Rangefinder knows that a ticket is a spike, not how long it was given or whether that has run out.
- **Not yet proved:** like the rest of the Jira adapter, writing a note on an epic and reading work of another issue type are tested against a stand-in and have not been run against a real site.
