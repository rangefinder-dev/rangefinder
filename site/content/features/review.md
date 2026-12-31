---

title: The review page
summary: A pull request read for what matters, so people spend their attention there. It never approves, and blocks nothing unless a team chooses to require its optional status.
---

[[shot review]]

The review page shows people what matters in a change, instead of asking them to read every line of a diff. The checker is not the builder: it starts fresh, is not given the author's explanation of the change, and is asked to prove the work wrong.

## By rule

These need no model and always run.

- Contracts touched, and guards removed.
- Hollow tests, and example coverage: which of the slice's examples have a test.
- Tests changed to make the build pass. These are shown first.
- Acceptance tests the builder changed.
- Rules switched off, and a change that edits its own rules.
- How the work was committed: tests before code, tidy-ups in commits of their own.
- One named reviewer for a task, with the reason, and a second at high risk.

## The merge conditions

Above the findings is a panel of the book's five conditions for merging: the build is green, the blocking checks passed, it was reviewed as its risk tier asks, every finding has an answer, nothing is outside the slice's scope. Each says what is known and what is not, and why. The panel reports. It never blocks, and the people on the pull request decide.

## From a model, if you configure one

Ranked findings, each tested by a second, separate pass that tries to disprove it before a person sees it. What is disproved is listed apart with the reason, and never silently dropped. At the highest risk tier the second check uses a different model, and a person reviews in any case. Only what the change introduced is raised; what was already there is listed apart.

You can print a review, or leave it on the pull request as comments, as the signed-in person. {{name}} never approves or requests changes. Where an admin has turned it on, a signed-in person can merge a pull request from its review page, as themselves, with their own GitHub account, after a confirmation of what will merge; and the review's result can be left as a commit status that a team may choose to require. See [merging as yourself](doc:pr-actions).

Read more in [reviewing a pull request](doc:review).
