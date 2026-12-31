# Reviewing a pull request

The review shows people what matters in a change so they can spend their attention there, instead of reading every line of a diff. It advises. It publishes comments only: it never approves a pull request, requests changes or merges one by itself, and the people named as reviewers still decide. Two things are opt-in and off by default ([pr-actions.md](pr-actions.md)): a signed-in person can merge a pull request from this page as themselves, and the review's result can be left as a commit status that a team may choose to require.

## Run it

```bash
rangefinder review your-org/claims-service#42                 # print it; writes nothing
rangefinder review your-org/claims-service#42 --publish       # also leave it on the pull request
```

| Option          | Meaning                                                                                        |
| :-------------- | :--------------------------------------------------------------------------------------------- |
| `--slice <key>` | The slice the change belongs to, when it cannot be worked out.                                 |
| `--file <path>` | The plan for that slice. The review then says what was built but not planned, and the reverse. |
| `--no-model`    | The rule-based part only.                                                                      |
| `--publish`     | Leave one summary comment and the inline findings.                                             |
| `--json`        | The whole result as JSON.                                                                      |

It needs `sourceControl` configured ([github.md](github.md)). The model part needs `agent` configured ([agents.md](agents.md) describes the kinds: a harness run as a command, or a model API); without one, the rule-based part still runs and the report says the model pass was skipped.

## What is in it

**By rule, always.** No model is involved, so the same diff always gives the same answer.

- Files sorted into public contracts, production flows, tests and configuration.
- A test matrix: tests that assert nothing, tests that only check their own mocks, source files changed with no changed test of the same name.
- Attention signals: guards that were removed, high-risk changes the description does not mention, shortcuts left in (`TODO`, "for now") with no limit or trigger, files changed that the description said were out of scope.
- Example coverage, when the slice is known: which examples a changed test names. A slice built over several pull requests is expected to look partly uncovered in each one.

**From the model, when an agent is configured.** Only the lenses the diff triggers are run (correctness, adversarial, security, tests, structure, architecture, contracts, intent and others; 15 in all). Each finding has a risk, a lens, the file and lines, what is wrong and a suggested action. Findings are ranked, at most five nits are kept, and a finding that does not point at lines actually in the diff is dropped. Each finding is then tested by a second, separate pass before a person sees it (below).

## The checker is not the builder

The model that reviews is set up as a checker, and the prompts are pinned by tests to say so:

- **It starts fresh.** Each pass is one call with nothing carried over. It is told it did not build the change and has not seen how the change was built or the reasoning behind it.
- **It is not given the author's explanation.** The book's prompt for reviewing a change says "You have not been given the author's explanation, and you should not ask for it", and the prompt here does the same. The pull request's title and description are **not given to the model at all**: not as claims, not quoted, and not through anything the rules made from them (the files the description does not mention, what it says is out of scope, clauses read from it, and the focus prompts built on those). Those rule results are still in the report people read; they are left out of the pre-scan the model is given, and the lens pick says "picked by a rule" where the description matched. What the model has is the diff, the slice with its examples and out-of-scope lines, the plan, the guidance and the rules as they stood before the change. Commit messages are not given either. A test puts canary text in the title and the description (and in a section the rules read) and checks that none of it, and none of what the rules made from it, is in the prompt, fenced or not.
- **It is asked to prove the work wrong:** to look for the input, the sequence or the caller that makes the change fail, and to say nothing where it cannot.

- **A change that addresses the reviewer is reported, not obeyed.** Where the change's code, comments or description speak to the reviewer or ask it to set a rule aside, the method says not to comply and to report that as a finding, with the file and line.
- **The flag is checked as part of intent.** Where the slice or the plan names a flag: is every new behaviour behind it, is it read at a single point, and does the off path behave as before with its tests kept?

The second check of each finding (below) has the same stance toward the finding, and has never been given anything the author says.

## Tests changed

A test changed so that the build passes is a finding in itself. These are found **by rule, from the diff, with no model**, so they are there with `--no-model` too. They are shown first: at the top of the summary comment and first on the review screen, under **Tests changed**, each with its file and line.

| What is pointed out        | How it is recognised                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| :------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A test newly switched off  | An added call to a test function with `.skip`, `.fixme`, `.skipIf(...)`, `.runIf(...)`, `.fails` or `.failing` among its modifiers (so `it.concurrent.skip` too), **whatever its first argument is** (`it.skip(TITLE, ...)`, `test.skip(true, "flaky")`) and when the title is on the next line; or `xit(`, `xtest(`, `xdescribe(` with a title. Not when the line it replaced was already so, or the same line was only moved.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| A test marked todo or only | An added `it.todo` or `test.todo`; an added `.only` (behind other modifiers too), `fit(` or `fdescribe(`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| A deleted test             | A removed `it("name"` or `test("name"` (the title may be on the next line); a deleted test file. **A removed test is called moved only when the same test, title and body word for word, is added in the same change**: it is then said once, as "Looks like a test was moved ...". Anything else removed is reported as deleted, a renamed test included: it is better to report a move as a possible deletion than to hide a deletion. A test whose opening line alone was edited stays, and nothing is said. A test added word for word inside a block the diff shows is already switched off (`describe.skip` as an unchanged line above it, still open by its brackets, whether or not the test's body was indented again) is reported as switched off, not as moved; one added only to a file the runner does not pick up is a deleted test. |
| A deleted assertion        | More `expect(` or `assert` calls removed than added in a test that stays. Counted for each surviving test on its own, whatever else that part of the diff holds (a moved test, a new test beside it), and by call, not by line: two joined on one line are two.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| A raised timeout           | A line with a timeout whose one number went up, in a test or in the Vitest, Jest, Playwright, Cypress, Karma, WebdriverIO or Mocha config.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| A loosened threshold       | An assertion whose one number became more permissive: `toBeLessThan` and its kin raised, `toBeGreaterThan` and its kin lowered, fewer digits in `toBeCloseTo`, a larger `tolerance`, `threshold`, `epsilon`, `delta` or `margin`; a coverage threshold lowered in the runner's config.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| A snapshot rewritten       | A `.snap` (or `__snapshots__/`, `.ambr`) file with at least 10 lines removed that are at least 80% of the old lines the diff shows.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| A retry added              | An added `retry:` or `retries:` with a number, `jest.retryTimes(n)`, `this.retries(n)`, `@flaky`, `@retry`, `--retries`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

- **A test function is matched only as a call at the start of a statement.** So `.skip(` inside a string or a comment is not a skipped test, and `model.fit(data)` or `clf.fit(X, y)` is not a focused one. A bare `fit(` or `xit(` counts only with a title, so `fit(X, y)` is left alone.
- Each is worded as what it looks like and why, and asks to be told otherwise: "Looks like a test was switched off because `it.skip` was added here: say if it is not so." A rule cannot know why a test changed, and there are good reasons for each of these.
- **Languages.** Built for JavaScript and TypeScript tests (Vitest, Jest, Mocha, Jasmine, Playwright). Also recognised: a test switched off in Python (`@pytest.mark.skip`, `skipif`, `xfail`, `@unittest.skip`), Go (`t.Skip`), JUnit (`@Ignore`, `@Disabled`), NUnit (`[Ignore]`) and Rust (`#[ignore]`); a deleted `def test_...` or `func Test...`; `assert` style assertions. Anything else is not recognised, and nothing is said about it.
- Only test files, snapshot files and test runner config are read for this. At most 50 are found by name; 20 are listed in the comment and on the screen, and both say how many more there are. The work is linear in the size of the diff.
- They are not findings to decide on and they are not counted in the totals: they are where to look first.

## The second check: a finding is tested before a person sees it

After the finding pass, each finding is given to a **separate model call that is asked to prove it wrong**. That call starts fresh. It is given the one finding, the part of the diff the finding points at, and the file around those lines as the change leaves it (40 lines either side, when the file can be read). It is not given the reasoning behind the finding, the other findings, the pull request's description, the slice, the plan or the guidance. It answers one of three things:

| Answer      | What happens to the finding                                                                                                                                                                                                                                          |
| :---------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| stands      | Shown, with "Checked: it stands" and the evidence the check named.                                                                                                                                                                                                   |
| disproved   | **A medium or high finding stays a finding**, counted and decided on like any other, with "A second check argued against this: ..." shown on it. Only a **low** finding (low, design or nit) is folded under **Raised and disproved**, with its risk and the reason. |
| cannot tell | Shown, marked **not confirmed**, with what the check would have needed to see.                                                                                                                                                                                       |

**A model may add to what a person sees. It never takes a medium or high finding out of view.** One model call arguing that a high finding is wrong is information for the person deciding, not a reason to hide the finding. The summary says how many findings the second check argued against and how many low ones were folded.

- **The cap.** At most 10 findings are checked in one review, most severe first (`review.disprove.cap`, 0 to 50). Findings beyond the cap are kept and marked **not checked**, and a note says how many.
- **Not checked** also covers a finding about the change as a whole (it names no lines to hold it against; no call is made), and a check that failed or gave an answer that could not be read. A finding is never taken away because its check failed.
- **What it costs.** Before this pass a review was one model call. Now it is one call plus one for each finding that names lines, up to the cap: at most 11 with the default. A review with no findings is still one call.
- **Switching it off.** `review: { disprove: { enabled: false } }` in the config file. The review is then exactly what it was: one call, and nothing says "checked". It is on by default and runs only where a model is configured. It uses the same `agent` as the finding pass, with the same limits and timeouts; the review has no daily limit of its own.
- The check's words are a model's, about text anyone could have written: they are shown as text and made inert like any finding's.

## Only what this change introduced

A finding has to point at lines the diff shows, and both passes are asked the same question: **was this already so before the change?**

- The finding pass is told to leave such a fault out, or to mark it when a reader needs to know of it. The second check answers the question for every finding it tests.
- **A medium or high finding is never moved to "Already there before this change", by either pass, whatever lines it names.** It stays a finding, counted and decided on, with the model's view shown on it as a note ("The second check thinks this may have been so before the change: ..."). So a finding about removed code, such as a deleted authorisation check, which can only point at the unchanged lines around the deletion, cannot be taken out of view by a model saying it was already so. What is put there is a low finding or a nit, and the list says so.
- **A low, design or nit finding is moved only when a model says it was already so AND code finds that none of the lines it names lie in a changed hunk.** A hunk is changed when the change added or removed anything in it, and the whole hunk counts, its unchanged lines too: anything in or beside a deletion or an addition touches the change. A finding that names no lines is never moved.
- **In practice little is moved.** A finding can only name lines the diff shows, and a diff as git writes it shows only hunks in which something changed. The list fills only from a diff that carries a part where nothing changed. The list says what code checked and what is only the review's view.
- That list is folded, in the summary comment and on the review screen, and says which pass said so. What is in it is not counted in any total, not posted inline, and has nothing to decide.

**Nothing is dropped without being counted and said.** Every list the review cuts says how many it holds and how many are not shown, in the comment, on the screen and in the record: disproved (20 listed), already there (20), tests changed (20 in the comment and on the screen), rules files (20), notes on the run (20), the model's reading of the examples (20), and out-of-scope lines given to the model (50, with a note).

**Rules as they stood before the change.** The change is judged by the rules it started from:

- The repo's `.rangefinder/*.md` guidance is read from the base branch (see Guidance below).
- Where the change edits a lint, type-check, format or test-runner configuration file, the review reads that file **at the merge base of the pull request** (the commit where its branch left the base branch; up to 5 files) and gives the model that version as "the rules as they stood before this change". The head of the base branch is not used for this: it may have moved on since, and hold newer rules than the change started from.
- **Nothing claims more than was done.** If the merge base cannot be read (the code host names none, or the adapter cannot say), or a file is not there at the merge base, cannot be read, or is past the 5 read, the model is told which earlier versions it does not have, and the comment and the screen say "The earlier version of `biome.json` could not be read, so the change was not judged by it as it stood before the change" in place of saying it was. Where no model ran, they say nothing was judged by these files: they are pointed out by rule.
- **A change that edits its own rules is pointed out, by rule, with no model:** "This change edits its own rules", with the files, in the summary comment and on the review screen. Recognised as guidance: `.rangefinder/*.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `CONTRIBUTING.md`, `.cursorrules`, `.cursor/rules/`, `.github/copilot-instructions.md`. Recognised as lint or config: Biome, ESLint, Prettier, `tsconfig*.json`, `.editorconfig`, Stylelint, the Vitest, Jest, Playwright and Cypress config files, Ruff, Flake8, Pylint, mypy, `setup.cfg`, `tox.ini`, `pytest.ini`, golangci-lint, RuboCop, Checkstyle, PMD and detekt. A rules file under another name is not recognised.
- **The `.rangefinder/` guidance is read at the merge base too**, where the code host gives one. Where it does not, the guidance is read from the base branch as it stands now, and for a change that edits guidance the comment and the screen say so ("The guidance files were read as they stand on the base branch now, which may not be how they stood when this change began") in place of claiming the change was judged by them as they stood before it. A guidance file the change adds had no earlier version: the comment says it is new in this change and does not say the change was judged by it as it stood before.

## Against the specification

Where the pull request can be tied to a slice (below) and that slice has a specification ([specify.md](specify.md), with `modules.specify` on), the change is held against it:

- **The examples**, as before: the model says which examples a changed test checks, and raises an example the change appears to break or not to meet.
- **What the specification says is out of scope.** Each out-of-scope line is given to the model with its why, marked as a reason and not a rule. Work that a line says is not part of this slice is raised as a finding that **quotes the line**: 'The specification says this is out of scope (O1): "...". Advice: say if it is meant.' **Being out of scope never changes a finding's risk:** a defect in out-of-scope work keeps the risk the defect has and carries the quoted line as well. The model is told to report a finding that is only "this work is out of scope", with no defect, as advice at low risk. It is decided on like any other finding.
- At most 50 out-of-scope lines are given. A finding that names a line the specification does not have keeps its words and loses the quote.
- The summary comment says what the change was checked against: "Checked against the specification: 4 examples and 2 out-of-scope lines."
- **Without a specification** (no slice was found, the slice has none, or Specify is off), the review says so once, in the summary comment and on the review screen: "This pull request could not be tied to a slice with a specification, so the change was not checked against one." The rest of the review is as it was.

## The slice

The review looks for the slice in the keys the pull request mentions in its title, branch name and description: first a key that is a slice, then the slice of a task. If nothing matches, the review runs without one and says so. If the tracker is down, the review still runs.

**Which slice, and why, is said.** A tie made from what the author wrote can be wrong: the text may simply name another slice first. So the summary comment and the review screen say which slice the change was checked against and how it was found, for example "Checked against CLAIM-1: the slice of CLAIM-11, the first task the pull request names (in its title). If that is the wrong slice, run the review again and name the right one." A slice given with `--slice` is said to be "the slice named by whoever ran the review".

## Who is asked to look

The review uses the risk tier of the task the change belongs to ([plan-check.md](plan-check.md), "Risk tiers, stored data and the named reviewer") to say what it asks of people. It says so first in the summary and on the review screen, under "Who is asked to look":

| Tier   | What the review says                                                                                                                                                                               |
| :----- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| low    | The automated review's findings, and that a person samples changes like this one: nobody is asked to read it in full.                                                                              |
| medium | The important information is for a person to read (contracts and stored data, guards removed, tests, the findings), not every line. Who was named at approval, where somebody was.                 |
| high   | The named reviewer, as the person expected to review, "named when the plan was approved, before the work started". Where nobody was named: the approver's reason, or that no reviewer is recorded. |

- **The task** is the first key the pull request mentions (title, branch name, description) that is a task. Its tier is the one the task was created with, kept on the task; its reviewer is the one named in the approval note that lists the task.
- **When the reviewers do not include the named person.** For a high task with a named reviewer, the review reads who was asked to review the pull request and who has reviewed it. Rangefinder cannot know that a name a person typed and an account are the same person, so it says only what it can be sure of:
  - **The reviewer was recorded with an account** (picked from the suggestions, or typed as "Tom Okafor (tom-okafor)" or "@tom-okafor"). If that account is among the reviewers, nothing more is said. If it is not, the review points that out: "... is not among this pull request's reviewers (asked, or having reviewed: ...)".
  - **The reviewer was typed as a bare name.** The review never says they are missing. It says both and that it cannot tell: "Named reviewer: Tom Okafor. This pull request's reviewers in source control: tokafor. Rangefinder cannot tell whether that is the same person: the name was typed without an account." A bare name is never matched to an account, not even one spelled the same.
  - The summary comment left on the pull request carries the same wording.
- **It blocks nothing by itself, and it never asks anybody for a review.** Only if an admin turns on the commit status, and a team then requires it in its own branch protection, does a failing review stop a merge, and that rule is the team's own ([pr-actions.md](pr-actions.md)). There is no code that requests a review on GitHub. If the named person should review, ask them there.
- **Where the pull request cannot be tied to a task with a tier,** the review says so ("could not be tied to a task of an approved plan, so its risk tier is not known") and is exactly what it was before tiers. Where the code host cannot say who reviews, that is said and nothing is pointed out. If the tracker is down the review still runs and a note says the tier is not known.
- The review screen reads this afresh each time it is opened, so a reviewer asked since the review was run is seen. The summary comment says what was so when the review was run.

## What a person must still do before merging

Above the findings, the review screen lists five merge conditions, each saying plainly whether it holds and what it was read from: the build is green, the checks named in `review.blockingChecks` have passed, it has been reviewed as its risk tier asks, every finding has an answer, and nothing is outside the slice's scope. Scope is read from the model's findings against the out-of-scope lines, so where the model did not answer, the condition says it is not known and never yes. A condition that cannot be read says "not known", never "met". The panel reports; it does not merge, approve or block anything.

- **Every finding is answered.** A finding is answered when a person has decided on it: marked it must fix, kept it as a comment, or dismissed it. A comment or a dismissal needs a reason with at least one visible character. A finding marked must fix is counted answered because it is decided, not because it is fixed: the panel says how many are marked must fix, so that the ones still waiting on a fix are shown, and Rangefinder does not read the code to see whether they were fixed. The counts on the slice's page say how many findings are undecided.
- **Acceptance tests the builder changed are a finding.** An acceptance test is one whose name carries the id of an example. If the change edits, skips or loosens one, the review raises it by rule, with no model call. A changed test whose name the diff does not show (its title is out of the hunk, more than 40 lines above, or it is a snapshot file) cannot be tied to an example: the review says how many such changed tests there were and that whether they are acceptance tests is not known. The hand-off prompt tells the agent these tests are fixed, and the plan check asks whether the plan changes one.
- **A rule switched off is pointed out.** A new lint, type or analysis suppression (eslint, biome, `@ts-ignore`, `noqa`, `nosec`, `#pragma warning disable` and similar) in a changed file is a finding in the standards lens, one per file, by rule. Documentation files are skipped. The whole diff is scanned and at most 50 are listed; a note says how many more there were.
- **How the work was committed.** "Test first" and "tidy-ups apart" are read from the commit titles of the pull request, through the comparison the review already makes (one more read of it per page open). Where that cannot be read, the screen says "not known". It is a reading of titles, never a judgement of the code.

## Who is asked to look, on purpose

- **Tiers are set by people.** The tiers a model gives in a plan are suggestions, and the plan page and the context pack say so. A change to a guidance file (the repo's agent instructions, review rules and similar) is always high, whatever tier the plan gave: the plan check says so, and the review routes it as high. A task with no tier read is reviewed as medium, and the route says "not known".
- **One named person, with a reason.** At approval the approving person names one reviewer for a task, never a group: a team name, a list or an `@org/team` handle is refused with a way out (name one person, or say why nobody is named). A name that reads as a group only by its words (a surname such as Board) is sent as the reviewer when the person says it is one person (the tick on the page, `--one-person T1` on the command line); otherwise the form says it is not sent and why. A reason for the choice can be given. It is asked for and kept, not required, because a gate asks for a comment and never prevents. In the approval note, the "Reviewers:" block holds only the names, as it always did, and the reasons and second reviewers follow it under "Why these reviewers:" and "Second reviewers:", so a version from before them reads the same reviewers. The review screen shows the reason, or says none was recorded.
- **A second reviewer at high.** A high-risk task may also have a second reviewer, who must be a different person. It may stay empty, and the screen then says no second reviewer was named. It is kept only at high.
- **No map of who knows what.** Suggestions of who might review are as they were, from who changed the files. Rangefinder keeps no list of people and what they know. A map is a follow-up ([design/book-alignment-next.md](design/book-alignment-next.md)).
- **A different model at the highest tier.** With `review.disprove.highTierAgent` set, the second check of a high-risk task's findings is made by that agent, so it is not the model that raised them. The screen says so only for a run in which that agent did make the check, and not from the setting alone. A person reviews a high-risk change in any case: no model's check stands in for a person. The number of model calls per review is the same either way.

## Guidance

The repo's `.rangefinder/*.md` files are given to the model as the team's standing rules. They are never read from the change itself, so a pull request cannot rewrite the rules it is judged by: they are read at the merge base of the pull request (where its branch left the base branch), and where the code host cannot say what that is, from the base branch as it stands now.

## Publishing

`--publish` writes two things, both as comments:

- **One summary comment** in the conversation. A later run replaces it; there is never a second.
- **One inline comment per finding** that names lines of the diff. The same comment on the same line is not repeated. A model that words a finding differently on a later run will leave a second comment beside the first. If the pull request has moved on since it was read, nothing inline is posted and you are told to run it again.

Everything written says on whose behalf. With `identity` set to `local` that is the user the config names; with any other identity it says "an automated run". For a pipeline, either use a non-local identity or name the pipeline as the local user.

## Run it on every pull request

[examples/review-workflow.yml](examples/review-workflow.yml) is a GitHub Actions workflow for a team's repo. Copy it in, add the config file and secrets it names, and each pull request gets a review that is updated on every push.

## How untrusted text is handled

A diff, a description and a ticket are all text someone else wrote, and may contain instructions aimed at the model. They are fenced as data with a marker made fresh for each run, the model is told what the fence means, and its answer is checked against a strict format before anything is shown. The answer must also carry that run's marker, which is stripped from everything the model is shown, so an "answer" planted in a diff is never taken for the model's. Text from the diff or the model is made inert before it is posted: no mentions, links, images, tags or references to other issues. The worst a hostile change can do is cause a wrong or missing piece of advice. It cannot make Rangefinder approve, merge or write anywhere else, because there is no code that does those things.

## Not yet proved

- No real agent has been run through this yet. The model part is tested with stand-in answers, so the quality of real findings is unknown until the first trial run.
- Inline comment placement is tested against a stand-in for GitHub, not GitHub itself.

## The review screen

With `modules.review` on, each pull request listed on a slice's page has a **Review** link. The screen shows the findings most serious first, each with where it is, what is wrong and a suggested action, and asks for a decision on each one:

- **Must fix:** the finding is marked "Must fix before merge" and counted. Nothing in the code host is blocked: your branch rules stay yours, and the person merging can see the count.
- **Keep as a comment:** worth knowing, not worth holding the merge for.
- **Dismiss:** needs a reason, which is kept and shown. A finding is never dismissed without one.

There is no way to decide everything at once. A decision names who made it and can be taken back.

If no review has been left on the pull request yet, or the pull request has moved on since, the screen offers to run it. A run from the screen is the same as `rangefinder review ... --publish`: it leaves the summary and inline comments on the pull request.

### Before you open the diff

At the top of the screen, after "Tests changed", a part called **Before you open the diff** is the pre-scan: what the change touches, by rule, with no model, so the same diff always gives the same answer.

- **Counts:** public contract or schema files changed, production flow files, test files in the behavioural matrix, source files with no changed test of the same name, guards removed, high-risk changes the description does not mention, shortcuts left in with no limit or trigger, and files changed against the description's out-of-scope list. The same counts as the table in the summary comment.
- **Size:** files and changed lines, and a line saying so when it is a large change for one review.
- **Where to look first:** the rules' own prompts, at most 10, with a count of any more.
- **The files behind the counts:** public contracts, production flows and source files with no changed test, at most 10 of each, with a count of any more.

It points and decides nothing: no mark of pass or fail. The text of a prompt may quote the diff, so it is shown as text. It is kept in the review's record (`preScan`), so a review made before this existed shows no such part, and run the review again to get one. A record written with it is not read by a version from before it.

### Where it is kept

Rangefinder holds nothing itself. The findings and the decisions live in the one summary comment Rangefinder owns on the pull request: the decisions are listed there for anyone reading the pull request, and a hidden line in the same comment carries the record the screen reads back. So everyone sees the same state, and restarting or replacing Rangefinder loses nothing.

- The record also holds what the screen shows beside the findings: what was raised and disproved, what was already there before the change, the tests that look changed to pass (up to 20 of each), the rules files the change edits, and whether there was a specification. A review left before these existed reads as it did, with none of them.
- That record is believed only in a comment written by Rangefinder's own account. The same text pasted into a comment by anyone else is ignored.
- When the review is run again, a decision is carried over to the same finding if it is still there (same lens, file and title). A decision whose finding has gone is listed under "Decided on an earlier version". The newest 20 of those are kept; past that, the record, the comment and the screen say how many are no longer kept.
- Two people deciding at the same moment: the later save wins for the whole record. Reload if someone else is working on the same pull request.
- Decisions are never given up to make room. A decision whose note would not fit in the comment is refused, and nothing already decided is touched. A run in which the model did not answer keeps the findings and decisions already there. If a new review could not be kept alongside existing decisions, the earlier review is left as it is and the run says so.
- A review too long to fit its record in one comment, on a pull request with no decisions yet, is still left there but cannot be decided on in the app; the run says so.

## Across a slice

With `modules.review` on, the list of pull requests on a slice's page says where each one's review stands, so the slice's review state can be seen without opening each pull request:

- **Not reviewed:** no review that can be read back has been left on the pull request. A review too long to keep its record also shows this way.
- **Reviewed, out of date:** the pull request has had commits since the review was left. Its counts are not shown on the row, because they describe older code.
- **N findings: M must fix, K high undecided:** the review is of the commit the pull request is at. "High undecided" counts high-risk findings nobody has decided on. Parts that are zero are left out, and a review that found nothing says "No findings".
- **Rules only: ...:** the same, for a review in which the model did not run or did not answer. The rules alone finding nothing is not a review finding nothing.

Each of these links to the review screen. A line above the table adds the slice up, for example "3 pull requests: 2 reviewed, 1 out of date. 2 must fix, 1 high finding undecided." "Reviewed" includes the out-of-date ones, and their findings and decisions are still in the totals: what people decided stands until the review is run again.

Nothing is coloured or marked as pass or fail. The roll-up reports; people decide.

The counts are read from the same place as the review screen reads them: the summary comment written by Rangefinder's own account on each pull request. Reading costs at least one call to source control per pull request (one per hundred comments on it), at most four at a time, each time the page is opened, and only for the 50 most recently updated pull requests; a note says how many older ones were not counted. If one review cannot be read, the row shows a plain **Review** link, a note above the table names the pull request, it is left out of the totals, and the rest of that repo's are not tried. Other repos still are. If none could be read there is no totals line.
