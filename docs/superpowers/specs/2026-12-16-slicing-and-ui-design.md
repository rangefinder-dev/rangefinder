# Slicing from the UI, and a shared look

Status: awaiting approval. Covers RAN-7 (stories RAN-8 to RAN-16) and the UI revamp.

## Intent

A person can make a feature, cut it into slices, order them and use suggestions without opening Jira. Jira stays the source of truth: every feature and slice made here is a real Jira issue. At the same time the UI gets one consistent look, because it now feels cluttered, things do not line up or overlap, and board columns do not separate.

## Goals

- Create a feature (RAN-8) and a slice (RAN-9) from the UI as Jira issues.
- See a feature's slices in one list (RAN-10); edit and delete them (RAN-11); reorder them (RAN-12).
- Ask for suggested slices, read them beside the real ones, copy one into a slice, dismiss one (RAN-13 to RAN-15).
- Show slices with no owning team instead of hiding them (RAN-16).
- One spacing scale, shared layout pieces, visible column dividers on every board, nothing overlapping at phone or desktop width.

## Non-goals and anti-goals

- No moving a feature between stages (separate story). No bulk create or delete.
- Anti-goal: Rangefinder keeping work state of its own. Anything that matters is in Jira.
- Anti-goal: anything done without a person's click, or with anyone's credential but their own.

## Rules kept

- Writes only as the signed-in person, with their own Jira credential, on an explicit act, never from an agent. Gates still only comment.
- Secrets by env var name only; no client values in the repo.

## Decisions (yours)

- Create makes the Jira issue.
- Delete asks the person to type the slice key before anything is deleted.
- Order of work is interleaved: shared design foundation, then slicing screens built on it, then the other pages.
- Revamp covers the whole app.

## Decisions (my calls, say if wrong)

1. **Switch for creating.** A new `tracker.authoring.enabled` (default off), separate from `writes` (notes) and `moves`. It uses the same per-person credential as moves.
2. **A new slice gets the feature's Owning team** (and so cannot vanish from the board; RAN-16 still covers older ones). The create form shows the team it will use.
3. **Reorder uses Jira rank** (already supported for moves) and is limited to slices of one feature.
4. **Delete** is Jira's delete. If Jira refuses (permission), Rangefinder says so and changes nothing. It never deletes a feature, only a slice.
5. **Dismissed suggestions** are recorded as a note on the feature (work state lives in the tracker), so they stay dismissed on other devices.
6. **Copy a suggestion** opens the add-slice form filled in; the person edits and saves, which makes the issue. Nothing is created by asking for suggestions.
7. **Edit** changes the Jira summary and the one-line outcome (description), nothing else.

## Approaches considered

- **A. Foundation first, then slicing on it, then the rest (chosen).** Smallest first PR, new screens never use the old CSS, the old look shrinks page by page. Cost: two looks for a while.
- B. Restyle everything in one PR then slice. One huge review, delays slicing.
- C. Slicing with local styles, polish later. Adds more inconsistent CSS.

## The shared look (first PR)

- Tokens: spacing scale 4/8/12/16/24/32 (replacing ad hoc px), type scale, one radius, border and divider colours, light and dark.
- Pieces in `packages/web/src/ui/`: `PageHeader`, `Panel`, `Board` and `BoardColumn` (fixed gutters, a divider line between columns, sticky column headers, cards that never overlap: min-width 0 and wrapping), `DataTable`, `FormField`, `ConfirmByTyping`.
- Rule: new CSS uses tokens only; the upstream, team and release boards move onto `Board` in the same PR so the column dividers are visible straight away.
- Tests: component tests for each piece, plus a check that no CSS file adds raw px spacing outside the token file.

## Slicing build order (each its own PR, each ends with a working screen)

1. Jira adapter: create issue (feature as Epic, slice as Story under it with Owning team), edit, delete, behind `tracker.authoring.enabled`. Port method, adapter, fake, tests.
2. RAN-8 create feature, RAN-9 add slice, RAN-10 list slices.
3. RAN-11 edit and delete (typed confirmation), RAN-12 reorder.
4. RAN-16 unowned slices shown and flagged.
5. RAN-13 to RAN-15 suggestions: ask, copy into a slice, dismiss.

Then one PR per remaining page group moving it onto the shared pieces.

## Left to the builder

Exact visual values (colours, type sizes) inside the constraints above, API route names, drag mechanics for reorder (a keyboard-usable move up and down is required either way).

## Proving

Everything is tested against the fake tracker. Real-Jira proof happens on rangefinder.atlassian.net after each PR, with the person as the signed-in user.
