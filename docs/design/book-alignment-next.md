# Following the book: what is not built yet

A review of the product against the book found gaps. Most are closed in the pull requests that name this file. What is left is here, each with a size (S: a day or less; M: a few days; L: a week or more) and why it was not built.

Rules that hold for every item: Rangefinder is a lens over the tracker, the code host and the documents. It writes only as a signed-in person's own act, with their own credential. A gate comments and never prevents. Models and agents never approve, merge or move a ticket. Nothing is counted per person.

**Unverified shapes.** Where an item needs a code host or tracker answer, the shape of that answer would be written from memory, without a real host to check against. Say so in its docs when it is built, and check it against a real one first.

## Review chapter

| Item                                                                                                                        | Size | Why it is not built                                                                                                                                                                                                                                                                                                                                                                                           |
| :-------------------------------------------------------------------------------------------------------------------------- | :--- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Time to a first review of each change, as a team measure (never per person, never a target)                                 | L    | The source-control port lists reviewers only: it carries no time a review was asked for or given. It needs a new port method (for example `reviewTiming`), code written for each host's adapter, and a place in Reporting. The answers' shapes would be from memory and unchecked. A cheaper proxy is the time tasks spend In review, from the stage history; it would be labelled as that, and it is S to M. |
| Time waiting for plan review                                                                                                | M    | There is no time a plan was put forward for review. The approval note has a time for the approval, not for the ask.                                                                                                                                                                                                                                                                                           |
| A map of who knows what, from file history                                                                                  | M    | Suggestions of who might review already come from who changed the files, and a person confirms. A map that is kept needs a place to keep it and a way to say it is out of date, and it comes close to a list of people. It is left until the owner says where it may live.                                                                                                                                    |
| A named approver for the highest tier, by that name                                                                         | S    | A high task already needs a named reviewer, or a line saying why none is named, at approval, and the review page shows it ([plan-check.md](../plan-check.md), [review.md](../review.md)). The book's word "approver" and a second approver for the highest tier are not separate yet.                                                                                                                         |
| "Do not raise what was answered" in the review prompt, and a mark for "blocks merge" or "for consideration" on each finding | M    | The review keeps no record of which findings were answered.                                                                                                                                                                                                                                                                                                                                                   |
| A model's suggestion of a reviewer, and each person's load beside it                                                        | M    | A load per person is a per-person count. It would need a team-level form first.                                                                                                                                                                                                                                                                                                                               |

## Prompts

Not offered yet: the book's prompts 3, 4 and 19, the mutation prompts (14 and 15), the broader standing guidance of prompt 1, the tester's five questions, and the second opinion's four checks (the plan check covers them for a plan). Each is S to M, and each needs a golden prompt test. No real model was run for the prompts changed with this work, so they are unproven against one.

## Terms

The business terms list is in the configuration file (`specify.terms`), and only an admin edits it there. Putting it in a note owned by the product owner would be M, and needs a decision on who may edit it. Adding sections for terms or security to the specification itself is L: the specification is versioned and strict, and a new section touches about fifteen files (the health signals are the model to copy).

## Measures

| Item                                                                                            | Size | Why it is not built                                                                                                     |
| :---------------------------------------------------------------------------------------------- | :--- | :---------------------------------------------------------------------------------------------------------------------- |
| A place on the slice page to choose a rework cause, and a table of causes on the Reporting page | M    | The route and the team count exist ([reporting.md](../reporting.md), "Rework by cause"). The page and the table do not. |
| Time in each column as a share of cycle time                                                    | M    | The history holds the times; the share by column is not drawn.                                                          |
| Questions raised during the build, as a count                                                   | M    | No record of a question is kept apart from the decision log.                                                            |
| Defects found before and after release                                                          | M    | The tracker does not say where a defect was found.                                                                      |
| A monthly question to the team about load and clarity                                           | S    | Not a tool's measure. Left to the retrospective.                                                                        |

Refused on purpose: "reviews per person each week". It is a count per person.

## Security chapter

None of this is built. Each piece is advice only, in the existing way: a comment, never a block.

| Item                                                                                                                                    | Size                                           | Notes                                                                                                                                                                        |
| :-------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A security readiness section in the specification and in release readiness: a threat model linked, or declared not needed with a reason | M (release readiness) to L (the specification) | The release record is the cheaper place. The specification is versioned and strict.                                                                                          |
| A pen test required before release for slices flagged high risk, as an advising release condition                                       | M                                              | Needs a way to flag a slice as high risk, and a link or a note that the test was done.                                                                                       |
| A critical-patch kind of urgent defect on the boards                                                                                    | M                                              | A defect has no kind today; it is urgent from its priority, read by each tracker's adapter. A kind needs a field to read in each tracker, written from memory and unchecked. |
| A link to a software bill of materials on the release documents                                                                         | S                                              | There is no supply-chain artifact on the main branch to link to yet.                                                                                                         |

## Needed-by

Done in the same series: a slice's needed-by is worked out from its release and can no longer be set on the slice card ([slicing.md](../slicing.md)). Left: a value written on a card before then stays as it was and cannot be edited or cleared from the page. A way to clear one is S, if the owner wants it.
