# The roadmap

The book, chapter 5: "The roadmap I would aim for is not a separate document. It is the ordered list and the upstream board, redrawn for people who do not read boards." "A date appears only where something outside the program fixes it, such as a needed-by point." "Nothing goes on the roadmap as a bare noun."

This page is that redrawing. It reads the same slices the [Upstream board](board.md#upstream-upstream) reads, in the tracker's own rank, and says them in three bands with no board words in them. It is read-only, and **nothing is stored**: it is drawn from the tracker each time it is opened, and says when it was drawn. To change the roadmap, change the order in the tracker.

It points things out. It moves nothing, decides nothing and asks no model.

## Turn it on

It is on wherever the boards are (`modules.boardSummary`), with nothing to set. To switch it off, or to have it without the boards:

```yaml
modules:
  plan: false
  review: false
  boardSummary: true
  roadmap: false # left out, it follows boardSummary
```

With it off there is no Roadmap tab, `/api/roadmap` and `/api/roadmap.md` do not exist, the page says it is switched off if opened directly, and the `roadmap` command says so.

Try it with sample data: `rangefinder serve --config config/demo.reporting.yaml`, then open Roadmap. The sample has all three bands, a feature with no slices, and forecast ranges.

- **The page** (`/roadmap`) follows the team chosen in the header.
- **`GET /api/roadmap`** (with `?team=` as the boards) is what the page draws. **`GET /api/roadmap.md`** is the same roadmap as Markdown; `?keys=1` adds ticket keys.
- **`rangefinder roadmap [--team name] [--markdown]`** prints it in plain words, or as that Markdown. `--json` prints the API's answer.

## The three bands

| Band      | Holds                                                                                                                                                                                                                                                    | Dates                                 |
| :-------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------ |
| **Now**   | Slices that are claimed or deployed: what the Upstream board shows in its Claimed and Deployed columns. A slice is in Now from the day a team claims it until it is released, so a slice that is deployed and waiting to be switched on is still in Now. | A forecast range for each, see below. |
| **Next**  | Slices that are committed, in the order of the Committed list (ready to start counts as committed, as on the Upstream board).                                                                                                                            | None.                                 |
| **Later** | **Slices** that are sliced and not yet committed, in order, then **features** that are selected or proposed (those whose open slices are all still proposed or selected, and those the tracker lists that have no slice at all).                         | None.                                 |

- **Each row in Now and Next says how far its feature has got**, under the slice's title: "2 of 5 slices released" where the tracker can say how many slices the feature has in all (the sample data and a Jira feature cut into stories can), and "3 released so far (counting the last N days)" where it cannot (a Jira feature cut by platform): only the slices released within `board.releasedWithinDays` are read there, so the line says which days it counted and says nothing when none is released. Where the list of slices read was cut (the same "too many" cut the other boards say), the line adds "may be low: not every slice was read". A slice with no feature has no line. It is the API's `ofFeature`, and it costs no reading beyond those already made.
- **Released and closed work is not on the roadmap.**
- **A slice is in one place.** It is in Now, in Next, or in Later as a sliced slice, or counted under one feature of Later, or counted in the line under Later's heading: "3 more slices have been asked for or chosen under features that are already under way, or under no feature. Nothing has been promised about them." That line is for proposed and selected slices whose feature is already under way (a slice of it is sliced or further on), and for those with no feature: they are not features, so they are not listed, and they are counted so that nothing vanishes. A slice in Selected is a request, not a slice with a card of its own, so it is never listed in a band as a slice.
- **The words on the page keep stage names out.** Next is called "agreed" and Later "cut into slices but not yet agreed, and features chosen or asked for": the roadmap is for people who do not read boards.
- **No dates in Later.** A slice or feature there carries no range and no needed-by point. A date appears there only where something outside the program fixes it, and the roadmap has no way to record one for a slice that is not yet committed.
- **A feature is judged across every team, whichever team is shown.** Whether a feature is under way, how many slices it has and which is its first are facts about the feature. With a team chosen, the team decides which slices and features are shown and nothing else: a feature another team is building is not in this team's Later, and this team's proposed slices of it are in the "more slices" line. For that, one team's roadmap reads the slices of every team as well.
- **A feature in Later is sized by what exists**: "2 slices so far", from its slices that are not out, or "not sliced yet". Never a guess of Rangefinder's. Where a person has written a rough count on the feature it is shown, and with Reporting on it is sized in weeks as a range: see "A roughly sliced feature, in weeks" below. Where other slices of it are already out it says "1 slice still to do (others already released)". It names its first slice (its best-ranked one). A feature with none is pointed out, in these words: "Nothing goes on the roadmap as a bare noun: this feature has no first slice."
- **A feature that could not be read** (its lookup failed, or it is not there) is called "a feature that could not be read", never by its key. Its key shows only with "Show ticket keys".
- **A feature with no slices** is known only where the tracker can list its features. The sample data can, and so can Jira, see below. Where it cannot, the band says "This tracker does not list features, so a feature that has no slices yet is not shown." With a team chosen, a feature with no slices has no team, so it is shown for every team, and the band says so.

### Features with no slices, on Jira

The Jira adapter lists the open epics (the issue type set as the feature, in a status whose category is not Done) and counts the stories under each. Which epics depends on `tracker.scope`:

| `tracker.scope` | Epics listed                                                                                                                                                                                                           |
| :-------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| none            | every open epic of the project                                                                                                                                                                                         |
| `features`      | the open epics named there, in whichever project they live                                                                                                                                                             |
| `label`         | the open epics that carry the label themselves: a feature with no slices has no story to carry it                                                                                                                      |
| `jql`           | the open epics the clause holds of. A clause that only makes sense of a story lists none, or Jira refuses it: the band then says "The features could not be listed, so a feature that has no slices yet is not shown." |
| `sprints`       | **not supported**: an epic is in no sprint, so the band says "This tracker does not list features, so a feature that has no slices yet is not shown."                                                                  |

- **What it costs.** Two searches where there are few: one for the epics and one for the stories under them (parent, type, status and labels only). Each is paged in hundreds, so at most 3 requests for the epics and about 22 for the stories. Nothing is held: each drawing reads again.
- **Bounds.** At most 200 epics, in key order; past that the page says, under "This view is incomplete": "Only the first 200 open features were read, in key order: any after them that have no slices are not shown." At most 2,000 stories are looked through; past that no feature is shown as having no slices, and the page says "Only 2000 stories under the open features were looked through, and there are more: features with no slices are not shown, because the rest could not be told from them."
- With `tracker.platformStories`, several stories are one slice, so the count of stories is used only to tell none from some, and "others already released" rests on the released slices the board reads.
- Tested against a stand-in for Jira, not a real site. Assumed: `statusCategory != Done` and `parent IN (...)` are read by the site as written, and a search result's `status` carries `statusCategory.key`.

## Ordered by slice, not by feature

Within Now and Next the order is the tracker's rank across every feature (for Jira, the backlog's own ranking: see "Rank" in [jira.md](jira.md)). So a feature's first slice can sit well ahead of its last, and each slice names its feature beside it. Later lists its sliced slices first, in the same rank order, then its features in the order of each feature's best-ranked slice, then the features with no slices, by key.

A band says "most important first" only where that is true of it:

- **Only a slice with a place in the tracker's order is numbered.** Slices with no rank come last in their band, in a list with no numbers, and that band says how many of its own there are: "2 of these have no place in the order of importance and come last, without a number." Each band counts its own; there is no one total above both.
- **Where none of a band's slices has a rank**, nothing in it is numbered and its line says "The order of importance is not known here."
- **When the tracker gave no rank at all**, that is every band, the list is in the order the Upstream board falls back to (by key), and the page says so above the bands: "The tracker gave no order of priority, so this list is in the order the Upstream board falls back to, which is not an order of priority." What the tracker said about why is listed under "This view is incomplete".

## Dates: a range, or something outside

**In Now, each slice carries a range, never one date**: "likely by 12 Dec, safely by 9 Jan". The first is the date by which half of the forecast's trials had released it, the second the date by which 85 in a hundred had. Both are [Reporting's forecast](reporting.md#the-forecast) for that same slice, matched by its key: the roadmap works out nothing of its own, so the two pages never give different dates for one slice. It is a range worked out from the weeks that have been. It is not a commitment.

- **The list is in order of importance; the dates are not.** Reporting forecasts the slices furthest along first, so the first slice in the list can be due after the tenth. Wherever the band has dates, its line says so, on the page, in the Markdown, in the picture and at the command line: "Being built, or deployed and waiting to be switched on, most important first. The dates depend on how far along each slice is, so a slice lower down can be due sooner. Each pair of dates is a range worked out from how fast work has gone out lately. It is not a promise."
- **Reporting forecasts ten slices, the ten furthest along.** A slice it did not reach says so in its own line, in place of dates: "no forecast yet: only the ten slices furthest along are forecast". A slice Reporting reached and could give no date says why in Reporting's words.
- Where the two dates are the same day, it says "by 13 Dec (both dates fall in the same week)": the forecast works in whole weeks. It never prints one date twice as if it were a range.
- Where 85 in a hundred trials did not get there within Reporting's horizon, it says "likely by 13 Dec, with no safe date within two years".
- With `modules.reporting` off, no slice has dates and the band says once, for all of them, "No dates: they come from Reporting, which is switched off here." With too little history for a forecast (fewer than 6 whole weeks, or nothing released in them), it says why in Reporting's own words. The band's line then says nothing about dates.

**A needed-by point** is a date fixed by something outside the program: a named point within a milestone, such as "Pilot start". A person writes one on a slice's card ([slicing.md](slicing.md)), and the roadmap reads it for the slices in **Now and Next**: `neededBy: { name, date }`, shown as "Needed by 1 Mar 2027: Pilot start" on the page, in the Markdown, in the picture and at the command line. While none of the slices shown has one, the page says "No needed-by point is recorded on these slices, so no date here is fixed by anything outside the program." No Jira field is read for it.

- **Where it stands against the forecast.** Under a slice with a needed-by point the roadmap says, in plain words (`neededBySaid`): "Late: needed by 1 Mar for Pilot start; likely by 14 Mar" where it is needed before its likely date; "At risk: ... likely by 21 Feb, safely by 14 Mar" where it is needed between the two; that the date has passed; or, with no forecast (Reporting off, a slice it does not reach, or a slice in Next), the date and that there is no forecast to compare it with. Needed on or after the safe date, nothing is said. The forecast is always that of the slice's own team, and a row has one forecast: on one team's roadmap that is the range the row shows; on the roadmap of every team the range the row shows is itself the slice's own team's (asked of Reporting once for each team among the slices in Now) and both the range and the needed-by line say whose it is (`forecastOf`: "likely by 6 Dec, safely by 13 Dec (the claims team's forecast)"). A slice with no team uses every team's forecast and says so ("every team's forecast"). The Upstream board and the slice's page say the same of the same slice ([slicing.md](slicing.md)). It names nobody.
- **The roadmap only reads it**, and from the reading the why already cost: each ticket's comments are listed once for the why and the card together, for at most 30 slices, Now first. Past 30, "This view is incomplete" says how many slices had no notes read.

**Why a slice sits where it does** is shown where a person has written it. On a slice's page, under "Why this position", a signed-in person can write one line on why the slice is ahead of what follows; it is kept as a note on the slice's ticket ([board.md](board.md), "Why this position"). The roadmap reads that note for the slices in **Now and Next** and shows it under the slice as "Why here: ...", in the API's answer (`why`), on the page, in the Markdown, in the picture and in `rangefinder roadmap`. A row with none has nothing in its place.

- **The roadmap only reads it.** Nothing here writes, changes or removes a why, and there is nothing to press.
- **It names nobody.** Who wrote a why, and when, is on the slice's page and is not on the roadmap in any form.
- **When the order has changed since it was written**, the line says so and what it was ahead of then, by title and never by ticket key: `Why here: It unblocks the pilot. (Written when this was ahead of "See the status of a claim". The order has changed since.)` Only a slice that is itself shown in Now or Next on the roadmap being drawn is named: on one team's roadmap another team's slice is "another slice", as is one that is no longer on any list. The line holds a whole why, the sentence and a title cut to 100 characters; past 500 characters it would end in an ellipsis. The why itself is as it was written.
- **At most 30 whys are read for one roadmap**: the slices of Now first, then Next, in the order shown, four at a time. A slice past the thirtieth shows no why.
- **A note that cannot be read, or a tracker that fails on it, leaves the why out** and the roadmap is drawn all the same.
- **What it costs.** One reading of a slice's notes for each slice in Now and Next, up to 30: with Jira, one listing of a ticket's comments each (12 more requests for the sample's 12 slices, counted against the stand-in for Jira; the 14 requests the roadmap made before are unchanged). When at least one why is found, the slices in flight are listed once more to say whether the order has changed; what that list costs Jira beyond the readings already held has not been counted.

## A roughly sliced feature, in weeks

A feature is roughly sliced early, which gives a rough count of slices: a number or a range, written by a person on the feature's page and kept on the feature's ticket ([slicing.md](slicing.md)). In Later:

| The feature has                                                    | It says                                                                                                                      |
| :----------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| no rough count                                                     | "not sliced yet", or "2 slices so far", as before                                                                            |
| a rough count, on the roadmap of every team                        | the count only: "roughly 4 to 7 slices". The band says once that weeks are shown on one team's roadmap                       |
| a rough count, on one team's roadmap, Reporting off                | the count only                                                                                                               |
| a rough count, on one team's roadmap, Reporting on and history     | "roughly 4 to 7 slices, 6 to 14 weeks at the claims team's recent rate if it did nothing else (50% for 4 slices, 85% for 7)" |
| a rough count, on one team's roadmap, Reporting on and no forecast | the count only, and the band says once why there are no weeks, in Reporting's words                                          |
| a rough count, and slices that belong to several teams             | the count, and "its slices belong to several teams, so no weeks are shown"                                                   |

**Weeks are only shown where they are true as read: on one team's roadmap, at that team's own rate, saying whose rate it is.** Every team together releases more in a week than any one of them, so on the roadmap of every team a size in weeks would read as one team's and be too short: none is shown there. A feature with no slices yet has no team, so each team's roadmap sizes it at that team's rate, and says which.

**Weeks of work, never a date, and not a promise.** The low end is the week by which half of the forecast's trials had released the low count of slices; the high end is the week by which 85 in a hundred had released the high count. It is worked out by the method, the seed, the 2,000 trials and the 104-week horizon of [Reporting's forecast](reporting.md#the-forecast), from the same weekly figures: the slices that team released in each whole week of the history. It assumes the team does nothing else. Where any feature carries weeks the band says what they are, once. The rule is `roughWeeks` in `packages/core/src/slicing.ts`, and tests hold it: with one slice released every week, 4 to 7 slices is exactly 4 to 7 weeks.

**Never one number, and held against what exists.**

- **Never one number.** Where the 50% figure and the 85% figure fall in the same week, the words say "about 5 weeks ... (the 50% and the 85% figure for 5 slices are the same week: the history is too even to give a range)": both percentages stay in the wording, and nothing is widened by guesswork. The band's line still says the weeks are not dates and not a promise.
- **A rough count below the slices that exist is pointed out**, and the larger of the two is what is sized: "6 slices so far; roughly 1 slice, which is fewer than the 6 slices that exist, so it is sized from 6" (`existing`).
- **A rough count that has been passed gives no size.** Where none of a feature's slices is open and as many are released as the count's high end says, or more, nothing is known to be still to do: it says "roughly 3 to 5 slices; the rough count has been passed: 6 slices are released and none is open, so no size is shown" (`passed`; "reached" where it is exactly the high end), and shows no weeks.
- **Weeks are for the slices still to do**, never for those released: "roughly 4 to 7 slices; the 2 to 5 slices still to do, not counting those released: 3 to 8 weeks at the claims team's recent rate ..." (`toDo`). Released is counted from the released slices the board reads and, where the tracker says how many of a feature's slices are out, from that, whichever is more.

**What it costs.** One note read from the ticket of each feature in Later, at most 30 (the band says how many were not read): with Jira two requests a feature, one for its ticket and one listing of its comments. Who wrote a count is on the feature's page and never on the roadmap.

## For people who do not read boards

No stage names, no column names, no counts of tasks, and nobody is named: the answer has no field for an owner, an assignee or a stage. Ticket keys are hidden until "Show ticket keys" is ticked, which is remembered in the browser; a slice's key then links to its page in Rangefinder. The page is one column at any width.

## Copies to share

- **Copy as Markdown** copies what `GET /api/roadmap.md` gives. Every piece of text from a ticket is escaped so that it is only ever text, by the same rule as the report, and it carries no links.
- **Download as a picture** saves an SVG made in the page from the answer the page was drawn from. It holds shapes and text only: no link, no script, and nothing fetched from anywhere.

Both carry the date drawn, the team, and the line **"Check with whoever owns priority before sharing."** Both show ticket keys only while "Show ticket keys" is ticked.

## What it costs the tracker

One drawing makes the readings the Upstream board makes (the slices in flight and those released lately, their tasks, each feature's name) and one list of features where the tracker has one (for Jira, see "Features with no slices, on Jira"), one listing of comments for each slice in Now and Next up to 30 (for the why and the slice card together), and for each feature in Later up to 30 one reading of its ticket and one listing of its comments (for its rough count). With a team chosen it reads the list of every team's slices once more, so that a feature is judged the same whoever is looking. With `modules.reporting` on it also asks Reporting for its measures, which are read at most once in five minutes for each team.

## The answer

```ts
{
  drawnAt: string;                      // when it was drawn, ISO 8601
  team: string | null;                  // null: every team
  order: { by: 'rank' | 'key'; note: string | null };
  now: { slices: RoadmapSlice[]; datesNote: string | null };
  next: { slices: RoadmapSlice[] };
  later: { features: RoadmapFeature[]; notes: string[] };
  neededByNote: string | null;          // null once any slice shown carries a needed-by point
  problems: { code: string; message: string }[];
}
RoadmapSlice = {
  key: string; title: string; url: string | null;
  feature: { key: string; title: string } | null;
  ranked: boolean;                                                  // has a place in the tracker's order
  forecast?: { likelyBy: string | null; safelyBy: string | null };  // Now only; days as YYYY-MM-DD
  undated?: string;                                                 // Now only: why this slice has no dates
  neededBy?: { name: string; date: string };                        // Now and Next: from the slice card, where written
  neededBySaid?: string;                                            // late, at risk, past, or not to be compared: in words
  ofFeature?: { released: number; total: number | null; withinDays?: number; mayBeLow?: true };  // Now and Next: how far its feature has got
  why?: string;                                                     // Now and Next: why it is where it is, where written
}
RoadmapResponse.later = { slices: RoadmapSlice[]; features: RoadmapFeature[]; notes: string[] }  // slices: sliced and not committed, no dates
RoadmapFeature = {
  key: string; title: string; url: string | null;
  slices: number;                                                   // open slices that exist, any team
  othersReleased: boolean;                                          // other slices of it are out
  firstSlice: { key: string; title: string } | null;                // null: a bare noun
  rough?: { low: number; high: number };                            // the rough count a person wrote on the feature
  existing?: number;                                                // slices that exist, where the rough count says fewer
  toDo?: { low: number; high: number };                             // slices still to do, where that is not the rough count
  weeks?: { low: number; high: number };                            // one team's roadmap only: weeks of work, as a range. Never a date
  weeksTeam?: string;                                               // with weeks: whose rate they are at
  noWeeks?: 'several-teams';                                        // why it has none: its slices belong to several teams
}
```

A band carries at most 500 entries; past that it is cut, and the page says how many are not shown. A title longer than 300 characters is cut to 300, ending in an ellipsis.

## What is not on it

- **Spikes and enabling work** ([shape.md](shape.md)). The roadmap is of what users will be able to do. A spike is a question and enabling work delivers no user outcome, so neither is listed in any band, and neither is counted in how many slices a feature has.
- **The designer and the technical lead** named in a slice's shape. The roadmap names nobody.

## Not there yet

- **Features with no slices where Jira is scoped by sprints**: an epic is in no sprint.
- **A rank for features.** A feature has no rank of its own: its place in Later is worked out from its slices.
- **A PNG.** The picture is an SVG; making a PNG would need a dependency.
- **Not run against a real tracker**, like the rest: it is tested against the in-memory tracker.
