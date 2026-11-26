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

| Band      | Holds                                                                                                                            | Dates                                 |
| :-------- | :------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------ |
| **Now**   | Slices in delivery: exactly what the Upstream board counts in its In delivery column (in build until it is out).                 | A forecast range for each, see below. |
| **Next**  | Slices that are committed (ready to start counts as committed, as on the Upstream board) or being shaped.                        | None.                                 |
| **Later** | **Features**, not slices: those whose open slices are all still proposed, and those the tracker lists that have no slice at all. | None.                                 |

- **Released and closed work is not on the roadmap.**
- **A slice is in one place.** It is in Now, or in Next, or counted under one feature of Later, or counted in the line under Later's heading: "3 more slices have been asked for under features that are already above, or under no feature. Nothing has been promised about them." That line is for proposed slices whose feature is already in Now or Next, and for proposed slices with no feature: they are not features, so they are not listed, and they are counted so that nothing vanishes.
- **A feature in Later is sized only by what exists**: "2 slices so far", from the slices it has, or "not sliced yet". Never a guess. It names its first slice (its best-ranked one). A feature with none is pointed out, in these words: "Nothing goes on the roadmap as a bare noun: this feature has no first slice."
- **A feature with no slices** is known only where the tracker can list its features. The sample data can. **The Jira adapter cannot yet**: on Jira, Later holds the features whose slices are all proposed, and the band says "This tracker does not list features, so a feature that has no slices yet is not shown." With a team chosen, a feature with no slices has no team, so it is shown for every team, and the band says so.

## Ordered by slice, not by feature

Within Now and Next the order is the tracker's rank across every feature (for Jira, the backlog's own ranking: see "Rank" in [jira.md](jira.md)). So a feature's first slice can sit well ahead of its last, and each slice names its feature beside it. Later is in the order of each feature's best-ranked slice, then the features with no slices, by key.

- When some slices in Now or Next have no rank, they come last in their band and a line says how many: "2 of these have no place in the order of priority and come last."
- When the tracker gave no rank at all, the bands fall back to the order the Upstream board falls back to (by key), and the page says so: "The tracker gave no order of priority, so this list is in the order the Upstream board falls back to, which is not an order of priority." What the tracker said about why is listed under "This view is incomplete".

## Dates: a range, or something outside

**In Now, each slice carries a range, never one date**: "likely by 12 Dec, safely by 9 Jan". The first is the date by which half of the forecast's trials had released it, the second the date by which 85 in a hundred had. Both are [Reporting's forecast](reporting.md#the-forecast) for that same slice, matched by its key: the roadmap works out nothing of its own, so the two pages never give different dates for one slice. It is a range worked out from the weeks that have been. It is not a commitment.

- Reporting takes the slices nearest to release first, so a slice lower in the rank order can carry an earlier range than one above it. The order on the roadmap is the order of priority; the range is how soon it is likely to be out.
- Reporting forecasts the first 10 slices in line. A slice past that has no dates, and the band says how many: "2 of these have no dates: Reporting forecasts only the first 10 slices in line."
- Where the two dates are the same day, it says "by 13 Dec (the history was too regular to give a range)", as Reporting does. It never prints one date twice as if it were a range.
- Where 85 in a hundred trials did not get there within Reporting's horizon, it says "likely by 13 Dec, with no safe date within two years".
- With `modules.reporting` off, no slice has dates and the band says "No dates: they come from Reporting, which is switched off here." With too little history for a forecast (fewer than 6 whole weeks, or nothing released in them), it says why in Reporting's own words.

**A needed-by point** is a date fixed by something outside the program. Nothing records one on a slice yet, so the page says "Needed-by points are not recorded yet, so no date here is fixed by anything outside the program." The place for it is built: a slice in the API's answer may carry `neededBy: { name, date }`, and the page, the Markdown and the picture show it as "Needed by 1 Mar 2027: Renewal season" when it is there. It is always absent today. No Jira field is read for it.

**Why a slice sits where it does** has a place in the same way: an optional `why` line on a slice, shown as "Why here: ..." when present, absent today, and with nothing in its place on a row that has none.

## For people who do not read boards

No stage names, no column names, no counts of tasks, and nobody is named: the answer has no field for an owner, an assignee or a stage. Ticket keys are hidden until "Show ticket keys" is ticked, which is remembered in the browser; a slice's key then links to its page in Rangefinder. The page is one column at any width.

## Copies to share

- **Copy as Markdown** copies what `GET /api/roadmap.md` gives. Every piece of text from a ticket is escaped so that it is only ever text, by the same rule as the report, and it carries no links.
- **Download as a picture** saves an SVG made in the page from the answer the page was drawn from. It holds shapes and text only: no link, no script, and nothing fetched from anywhere.

Both carry the date drawn, the team, and the line **"Check with whoever owns priority before sharing."** Both show ticket keys only while "Show ticket keys" is ticked.

## What it costs the tracker

One drawing makes the readings the Upstream board makes (the slices in flight and those released lately, their tasks, each feature's name) and one list of features where the tracker has one. With `modules.reporting` on it also asks Reporting for its measures, which are read at most once in five minutes for each team.

## The answer

```ts
{
  drawnAt: string;                      // when it was drawn, ISO 8601
  team: string | null;                  // null: every team
  order: { by: 'rank' | 'key'; note: string | null };
  now: { slices: RoadmapSlice[]; datesNote: string | null };
  next: { slices: RoadmapSlice[] };
  later: { features: RoadmapFeature[]; notes: string[] };
  neededByNote: string | null;          // null once any slice carries a needed-by point
  problems: { code: string; message: string }[];
}
RoadmapSlice = {
  key: string; title: string; url: string | null;
  feature: { key: string; title: string } | null;
  forecast?: { likelyBy: string | null; safelyBy: string | null };  // Now only; days as YYYY-MM-DD
  neededBy?: { name: string; date: string };                        // always absent today
  why?: string;                                                     // always absent today
}
RoadmapFeature = {
  key: string; title: string; url: string | null;
  slices: number;                                                   // open slices that exist
  firstSlice: { key: string; title: string } | null;                // null: a bare noun
}
```

A band carries at most 500 entries; past that it is cut, and the page says how many are not shown.

## Not there yet

- **Needed-by points and the why** are not recorded anywhere, so neither is ever shown.
- **Features with no slices on Jira**: the Jira adapter does not list features.
- **A rank for features.** A feature has no rank of its own: its place in Later is worked out from its slices.
- **A PNG.** The picture is an SVG; making a PNG would need a dependency.
- **Not run against a real tracker**, like the rest: it is tested against the in-memory tracker.
