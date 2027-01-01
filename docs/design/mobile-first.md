# Mobile first

Rangefinder is used on a phone as much as on a desk, so every page has to work at the width of a
phone first. The rules, in the order they were chosen:

1. **Nothing scrolls sideways under 40rem.** A wide table is drawn as one stacked block for each row,
   with each value under the name of its column. The names are put on the cells from the table's own
   header row by `stack-tables.ts`, once for the whole page, so no page has to know about it. The
   header row stays for screen readers and is taken off the screen. The first column is the block's
   title. Boards keep their own sideways-scrolling columns on purpose, and the nav links scroll in
   their row.
2. **A label and its box stay together.** Settings fields are one to a row on a phone, the box as wide
   as the screen; where there is room they sit side by side. The list controls keep a label and its
   box on one line.
3. **A button that only says "open" or "close" is a small icon button with a name** (`icon-button`,
   with `aria-label` and a tooltip), so its word does not take a line of a small screen. The Fold away
   / Change button on Connections is the first.
4. **One guard:** `packages/e2e/tests/mobile.spec.ts` opens each main page at 390px and fails if the
   page scrolls sideways or anything pokes out past the right edge.

## A UI library

No UI kit is adopted. The recommendation was a small headless layer (Radix UI) for dialogs, menus and
collapsing, with our own CSS. So far nothing needed one: a native `details` or a button with
`aria-expanded` does each job, and a new runtime dependency needs a design-doc justification and the
owner's sign-off. Radix is adopted only when a piece appears that the platform does not give us
(a focus-trapped dialog, a menu with typeahead) and the justification is written here at that point.
