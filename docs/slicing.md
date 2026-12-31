# Slicing

The book, chapters 4 to 6 (Fund, Idea, Slice): a feature is funded as a range with assumptions and stop conditions; it is roughly sliced early, which gives a rough count; each slice is named for what the user can do (never by number), has a tier, takes its needed-by from its release, and is small, medium or too big; and a team has one or two active slices.

Rangefinder keeps what people write of that as notes on the tickets, and points things out from them. It decides nothing, creates no ticket and moves none. Every note here goes by the rules every note goes by ([jira.md](jira.md), "Notes"): it reads in Jira as plain words, it is written only by a signed-in person's explicit act and only where `tracker.writes.enabled` is on, a slice shown from several stories keeps it as it keeps its other notes that are one thing at a time, a note that is damaged or of a newer version is never written over, a comment by another account that imitates one is ignored, and writing another keeps the last five before it.

Try it with sample data: `rangefinder serve --config config/demo.reporting.yaml`. The sample has two slices claimed with a slice card (one carrying an older needed-by point, earlier than its release), a proposed slice marked too big with what was deferred, a rough count on the feature with no slices, and a fund note on "Cancel a policy". With `config/demo.yaml` none of it is there.

## The notes

| Kind          | On                       | Holds                                                                    |
| :------------ | :----------------------- | :----------------------------------------------------------------------- |
| `slice-card`  | the slice                | Tier and its why, size, what was deferred and where it went, by and when |
| `rough-count` | the feature (Jira: epic) | A rough count of slices as a number or a range, by and when              |
| `fund`        | the feature (Jira: epic) | The funded range in free text, assumptions, stop conditions, by and when |

Each keeps its last five earlier versions, newest first, and says in the answer to the act when the earliest is let go.

## The slice card

On a slice's page, under "Slice card". One act keeps the whole card:

- **Tier**: must have, fast follow or nice to have, with one line of why. A must-have is asked for its why. One kept without it says **"no reason given"** wherever it is shown, and nothing is stopped: the why never blocks. A why that is given must hold a character that can be seen, by the one rule every reason goes by.
- **Needed-by point**: not set on the card. A slice's needed-by is worked out from the release that holds it (see [release.md](release.md), "Needed-by belongs to the release"). The card page shows the release's date and says where to set it: on the release. **Migration:** a card written before this change keeps its `neededBy` as it was. It is still shown, still used when the slice is in no release, and still shown as an exception when it is earlier than the release. Writing the card again carries it forward unchanged, but the page and `POST /api/slices/:key/card` can no longer set or change it: a request that sends `neededBy` is refused as a bad request.
- **Size**: small, medium or too big. Too big is sliced again.
- **Deferred**: up to ten lines, each what was deferred and the slice it went to (a key, or words).

The first line of the note on the ticket reads, for example, "Slice card for CLAIM-2: must have (The pilot cannot start without it.). Size: too big." The act adds a line to the slice's gate log.

**Where it is shown.**

- **The slice's page.** The card arrives with "Why this position", in that one request (`GET /api/slices/:key/position-why?with=card`): both are notes on the one ticket, and one listing of its comments serves both.
- **The Upstream board.** "Show tier and needed-by" (off until ticked, remembered in the browser) puts quiet marks on each chip: the tier ("Must have: ...", or "Must have: no reason given"), the needed-by point ("Needed by 1 Mar 2027: Pilot start"), and the size only when it is too big ("Too big: slice it again"). The board itself still reads no notes: ticking the box makes one request, `GET /api/slice-cards?keys=...`, which reads the card and the position why of each slice from ONE listing of its comments, so with "Show why each is here" ticked as well the whys are not asked for apart. At most 30 slices are read for one view; the page says how many were not.
- **The roadmap**, below.

Nobody is named beside a card on a board or the roadmap: who wrote it is on the slice's page.

## Needed-by points on the roadmap

The roadmap's `neededBy` is filled from the slice's release (or, for a slice in no release, from an older card value) for the slices in **Now and Next** (Later lists features, not slices). The line "No needed-by point is recorded on these slices..." goes once one is shown.

**Where a slice stands against its needed-by point is said**, in plain words, held against both ends of its forecast:

| It says                                                                        | When                                                                                                              |
| :----------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------- |
| "late: needed by 1 Mar for Pilot start; likely by 14 Mar"                      | needed before the day it is likely out by (Reporting's 50% date)                                                  |
| "at risk: needed by 1 Mar for Pilot start; likely by 21 Feb, safely by 14 Mar" | needed on or after the likely day and before the day it is safely out by (the 85% date), or there is no safe date |
| "needed by 1 Mar for Pilot start, which has passed"                            | the needed-by date is before today, whatever the forecast                                                         |
| "needed by 1 Mar for Pilot start; there is no forecast to compare it with"     | Reporting is off, does not forecast the slice, or the slice is not being built yet                                |
| nothing                                                                        | needed on or after the safe date                                                                                  |

- **Always the slice's own team's forecast.** A team's roadmap holds a slice against the range that row shows. The roadmap of every team, the Upstream board of every team and the slice's page ask Reporting for the forecast of the slice's own team and say whose it is ("... (the claims team's forecast)"), so a slice is never late in one place and fine on its team's roadmap. That is one reading of Reporting for each team with such a slice, each held for five minutes.
- **Where.** On the roadmap (`neededBySaid`, a line under the slice on the page, in the Markdown, in the picture and at the command line), on the Upstream board (on the chip; and one line above the board names the slices that are late, at risk or past, `atRisk`) and on the slice's page. A slice that is out says nothing. It is never per person.
- The Upstream board reads one list of slices more, only when a card it read has a needed-by point, to know whose each slice is and where it stands.

**What it costs.** Nothing more than the whys cost: the roadmap reads each ticket's comments once for the why and the card together, for at most 30 slices, Now first. Past 30 the roadmap says how many were not read. Counted against the stand-in for Jira (`slicing-cost.test.ts`): five slices in Now and Next cost 9 requests before and 9 after; the Upstream page's notes for five slices cost 5 listings for the whys alone and 5 for the whys and the cards together.

## A rough count, and Later sized as a range

On a feature's page a person writes a rough count of its slices, from a rough slicing: a number, or a range (`{ low, high }`, whole numbers from 1 to 200).

The roadmap's **Later** band then sizes the feature:

- **No rough count**: as before, "not sliced yet" or "2 slices so far".
- **A rough count, on the roadmap of every team**: the count only, "roughly 4 to 7 slices" (after "2 slices so far; " where slices exist), and the band says once that weeks are shown on one team's roadmap. All teams together release more in a week than any one of them, so weeks there would not be true as read.
- **A rough count, on one team's roadmap, with Reporting on**: weeks as a range at that team's own rate, saying whose, and never a date: "roughly 4 to 7 slices, 6 to 14 weeks at the claims team's recent rate if it did nothing else (50% for 4 slices, 85% for 7)". With Reporting off, or too little history, the count only; where Reporting is on and cannot give weeks, the band says why once, in Reporting's words.
- **A feature whose slices belong to several teams** shows the count and says "its slices belong to several teams, so no weeks are shown".

**Exactly how the weeks are worked out** (`roughWeeks` in `packages/core/src/slicing.ts`, with tests). The input is the slices that team released in each whole week of Reporting's history: the very figures Reporting's forecast for that team is made from. By the forecast's own method, seed, number of trials (2,000) and horizon (104 weeks): each trial plays the coming weeks one at a time, each releasing as many slices as one week of the history did, picked at random with every week equally likely, and notes the week in which it had released the low count and the week in which it had released the high count. **The low end is the week by which half of the trials had released the low count. The high end is the week by which 85 in a hundred had released the high count.** It assumes the team does nothing else, that the coming weeks are like those of the history, and that slices are much of a size. With fewer than six whole weeks of history, nothing released in them, or a high end past the horizon, there are no weeks and the band says why. With one slice released every week, 4 to 7 slices is exactly 4 to 7 weeks.

**Never one number, and held against what exists.**

- **Never one number.** Where the 50% figure and the 85% figure fall in the same week, the words say "about 5 weeks ... (the 50% and the 85% figure for 5 slices are the same week: the history is too even to give a range)": both percentages stay in the wording, and nothing is widened by guesswork. The band's line still says the weeks are not dates and not a promise.
- **A rough count below the slices that exist is pointed out**, and the larger of the two is what is sized: "6 slices so far; roughly 1 slice, which is fewer than the 6 slices that exist, so it is sized from 6" (`existing`).
- **A rough count that has been passed gives no size.** Where none of a feature's slices is open and as many are released as the count's high end says, or more, nothing is known to be still to do: it says "roughly 3 to 5 slices; the rough count has been passed: 6 slices are released and none is open, so no size is shown" (`passed`; "reached" where it is exactly the high end), and shows no weeks.
- **Weeks are for the slices still to do**, never for those released: "roughly 4 to 7 slices; the 2 to 5 slices still to do, not counting those released: 3 to 8 weeks at the claims team's recent rate ..." (`toDo`). Released is counted from the released slices the board reads and, where the tracker says how many of a feature's slices are out, from that, whichever is more.

**What it costs.** One note read from the ticket of each feature in Later, at most 30 (the band says how many were not read): with Jira, two requests a feature, one for its ticket to see that it is a feature and one listing of its comments. One feature in Later takes the stand-in's roadmap from 11 requests to 13. The weeks are worked out from Reporting's own reading, held for five minutes.

## The name form

The book says a slice is named for what the user can do, "Claim for one item", and **not by number**. Rangefinder points out a slice named by number: the word "slice" and then a number, as in "Claims, slice 3: photo" or "slice #4". That is fixed in the code, never a pattern read from a file, and it reads the first thousand characters of a title in one pass. `board.sliceNameForm` holds a **template**; the default is `{outcome}`, which holds a title to nothing but that. A team that wants its slices held to a template of its own sets one (the old form, `{feature}, slice {n}: {outcome}`, is one) and **keeps it**: a team that set it before is held to it as it was. `null` turns the advice off.

- **The template.** Literal text, and three placeholders: `{feature}` and `{outcome}` stand for any text that is not empty, `{n}` for one or more digits. Each may be used once, a template has at least one, and two never stand side by side (literal text parts them). A brace that is not one of these is refused, as is a template longer than 200 characters or of more than one line. Letter case is ignored and the whole title has to fit. `{feature} / {n} / {outcome}` and `S{n} {outcome}` are templates.
- **It is never a pattern.** A template is matched by code that takes its parts in order and works out, in one pass over the title for each, where each can end: the work grows with the title's length and with nothing else, and nothing in a title or a template can make it go back. A title of 10,000 characters is matched in a few milliseconds.
- **`board.sliceNamePattern` is gone.** It held a regular expression, and an ordinary pattern could keep the server busy for seconds on one ordinary title, with nobody else answered meanwhile. A config that still sets it is refused at start-up: "board.sliceNamePattern is no longer a setting ... Set board.sliceNameForm to a template instead, such as "{feature}: {outcome}", or to null for no advice".
  With `tracker.platformStories`, a platform prefix ("[iOS] ...") is taken off a title before the pattern is tried.

- **The Upstream board** says it in one line, "7 slices are named by number. The book names a slice for what the user can do, such as "Claim for one item".", with a filter beside it, "Show only these". For a team's own template it says "7 slices are not named in the form "...".". There is no line on any card.
- **Walk the board** has a part "Named by number" (or "Not named in the form"): how many, the first ten by key and title, and the rest counted.
- **A model asked for candidate slices** is told to name each for what the user can do and not by number, unless a team's own template is set.

Only a slice that has not gone out is held to the form: what is released is not renamed, and a spike or enabling work is not a slice. It is advice: nothing is renamed, blocked or moved. It costs the tracker nothing: titles are already read.

## Active slices

A team has one or two active slices. An active slice is a slice a team has claimed and not yet proved: Planning to In testing, the slices being built (never a spike or enabling work). `board.sliceLimit` is the number: 2 by default, the book's, called a suggestion until a team sets it; `null` turns both the advice and the gate off. `board.activeSlicesLimit` is retired and still read.

- **The Team board** says, above the columns, "3 slices for claims are in build. More than 2 active slices is too many for one team: finish one before starting another."
- **Walk the board** has a part "Active slices" with the same words and the slices by key.
- **The gate `two-active-slices`** (its id is unchanged; it is now the slice-limit gate) asks for a comment at the claim, the move from Committed to Shaping, when the slice's team already has that many slices from Planning to In testing. See [moves.md](moves.md), "Gates".

## The two gates into In build

Both ask for a comment and never prevent a move ([moves.md](moves.md), "Gates").

| Id                  | Asks when a slice is moved into In build and                                                                                                                                                                                                                                                                                                      |
| :------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `two-active-slices` | at the claim, its team already has `board.sliceLimit` slices from Planning to In testing                                                                                                                                                                                                                                                          |
| `too-big`           | its slice card marks it too big; or the card is there and cannot be read (damaged, or of a newer version), which is treated as a reading that failed: the gate asks, says "Too big to start could not be checked: the slice card on CLAIM-15 cannot be read.", and the move goes ahead with the comment. A slice with no card at all is not asked |

Right-sizing as "one question at the pull" is not built: there is no question flow.

## Fund notes, and the feature's page

A feature's page (`/features/KEY`, reached from a slice's page, and from the roadmap's Later band with "Show ticket keys" ticked) lists the feature's slices in the tracker's order, read-only, each with its stage, and holds the two notes of the feature:

- **The rough count**, above.
- **How it was funded**: the funded range in free text ("8 to 14 weeks of one team"), assumptions and stop conditions as lines (up to ten of each), by and when. **No money figure is asked for or read**: the range is words.

**Beside each Learn decision.** The Learn section of a slice's page shows its feature's fund note under "Read these again", above the decision: the range, the assumptions and the stop conditions ([learn.md](learn.md)). It costs two requests of Jira for the feature's ticket and comments; a slice with no feature costs nothing.

## Offers from a model

With `modules.specify` on and an `agent` configured, a model can draft three things. Each goes through the mechanism of "Gather from sources" ([specify.md](specify.md)): one prompt and no tools, every text fenced as untrusted with a marker made for that run, the answer read strictly item by item, what is left out counted and said, the same limits a day, and an agent's own words never shown. **The model is given only text Rangefinder already holds and what the person pastes. Everything it returns is an offer to read and copy, one at a time. Rangefinder creates nothing.**

| Offer                                     | The model is given                                                                             | Where              |
| :---------------------------------------- | :--------------------------------------------------------------------------------------------- | :----------------- |
| Candidate slices for a feature            | The feature's title, the titles and intents of its slices, and what the person pastes about it | The feature's page |
| A one-page summary of a request           | The pasted request                                                                             | `/request`         |
| Overlap between a request and what exists | The pasted request, and the titles of the features and slices there are. Titles only.          | `/request`         |

- **Candidate slices** are text to copy into the tracker. One that repeats an existing slice is left out.
- **The summary** is in the book's shape: who asked, the outcome wanted, what is known, what is not. What the request does not say is said to be not said, never filled in.
- **Overlap** is advice. An overlap that names a title that was not given is left out and counted: a model cannot invent what exists. Nothing is asked of the tracker until sign-in, the configuration and the day's limits have been checked. Then one list of the slices in flight is read and the names of at most 100 features, four at a time; at most 300 slice titles are given. The page says how many slices and features were not read or not given.
- **Limits with no store.** These three offers are counted for the day by `specify.limits` whether or not a `store` is configured: in the store where there is one, and otherwise in the server's memory, as the second opinion on a plan is, so asking a model is never unbounded. The count in memory starts again when the server does.

### Suggested slices on the feature's page

The candidates are shown in their own panel, "Suggested slices", beside the table of the feature's real slices (side by side where there is room, one above the other on a phone), marked "Suggestions, not tickets". A suggestion is never in the table of slices. Each shows its name and its one-line outcome, and has three acts:

- **Use as a slice** (only where `tracker.authoring.enabled` is on) opens the "Add a slice" form with that name and outcome in it. The person edits them and saves, which makes the slice through the same route as any other. Asking for suggestions, and using one, create nothing until that save.
- **Copy** puts the words on the clipboard, for where authoring is off.
- **Dismiss** hides the suggestion, now and on later asks. Where `tracker.writes.enabled` is on, it is kept as a note of the kind `dismissed-suggestions` on the feature's own ticket, written only as the signed-in person's own act and never by an agent, so it holds on every device and after a reload, and Rangefinder keeps nothing of its own. The note holds the names, made one in letter case, spacing and punctuation (so "Show the Total!" and "show the total" are one suggestion), at most 40, in the order dismissed; past 40 the oldest is let go and the page says so. It follows the rules of the feature's other notes: who and when are kept, the five lists before it stay in the note, a note that cannot be read (written by a newer version, or damaged) is left as it is and nothing is written over it, and only a note written by Rangefinder's own account counts. A dismissal that changes nothing writes nothing.

The page says how many suggestions of an ask are hidden, with **Show dismissed** to see them and **Restore** to bring one back (which takes its name out of the note). Where writing is off, **Dismiss** hides the suggestion for that page view only: the page says it is not kept, and it returns on the next ask.

Rangefinder holds no description of a feature (only its key, title and address), so the candidate slices are drafted from the title, the existing slices and whatever the person pastes.

## The API

| Route                                           | What it does                                                                                                              |
| :---------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/slices/:key/card`                     | The slice card, its earlier versions, and whether it can be kept.                                                         |
| `POST /api/slices/:key/card`                    | `{ tier?, tierWhy?, size?, deferred? }` (no `neededBy`: it comes from the release): the whole card, one person's one act. |
| `GET /api/slice-cards?keys=A,B&team=`           | The cards and the position whys of those slices, and where each stands against its needed-by point.                       |
| `GET /api/features/:key/slicing`                | The feature's slices in order, its rough count and its fund note.                                                         |
| `POST /api/features/:key/rough-count`           | `{ low, high }`.                                                                                                          |
| `POST /api/features/:key/fund`                  | `{ range, assumptions, stopConditions }`.                                                                                 |
| `POST /api/features/:key/slice-candidates`      | `{ description? }`: asks the agent; answers with candidates. Part of Specify.                                             |
| `POST /api/features/:key/dismissed-suggestions` | `{ dismiss?: [name], restore?: [name] }`: one person's act; keeps the dismissed names on the feature.                     |
| `POST /api/requests/summary`, `.../overlap`     | `{ text }`: asks the agent; answers with the summary, or the overlaps. Part of Specify.                                   |

A write is refused with `writes_off` (409) where writing is off, `note_unreadable` (409) where a note is there that cannot be read, 403 from another site, and 400 for what is not in the form above (a date outside 2000 to 2100 says so in plain words).

## Not there yet

- **Right-sizing as a question at the pull.** The `too-big` gate reads the size a person wrote; nothing asks the question.
- **A slice found sitting in build past `two-active-slices`** is not listed under "Past a gate with no comment recorded": which of a team's slices came in last is not what the gate knows. The team over its number is pointed out by the advice.
- **Settings.** `board.sliceLimit` and `board.sliceNameForm` are set in the file only, not on the Settings page.
- **Not run against a real tracker or a real model**, like the rest: tested against the in-memory tracker, the stand-in for Jira and a stand-in for a model.
