# Proof and release

Deploy is a technical event: frequent, dull, and invisible to users, because the work goes to production dark, behind a flag that is off. Release is a business decision with a named owner. This module is about the gap between the two: what has been proved, what is dark, where each flag stands, and what a release holds. It points things out and keeps the record. One rule runs through it: **a failure sticks and is seen; nothing is proved by default; whatever is not known is said.** **It does not decide to release, and it does not sign anything off.** It never marks a version released, switches a flag, or moves or closes a ticket.

Off by default. Turn it on with `modules.release: true`. With it off, nothing here exists: no page, no section, no route, no command.

```yaml
modules:
  release: true
release:
  flagLevel: all-or-nothing # or targeted, gradual, or none
  environments: [test, pre-production, production]
  darkLabel: dark
  owners: [product.owner@example.com]
```

Every setting under `release` is the config file's alone. None can be changed from the app. See [configuration.md](configuration.md).

## Where it is all kept

In the tracker, on the slice's ticket, as notes Rangefinder writes and reads back: the same way the plan is kept. Rangefinder holds none of it.

| Note                  | Holds                                                                                                                   | Written by                                                      |
| :-------------------- | :---------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------- |
| `proof:<environment>` | The evidence for each example in that one environment, by flag and kind                                                 | `rangefinder evidence report` in a build, and people in the app |
| `flag`                | Each step of the slice's flag, as a person recorded it                                                                  | People in the app                                               |
| `release-decision`    | Release owners' decisions for the last few releases (five entries)                                                      | A release owner in the app                                      |
| `gate-answer`         | The whole comment given when a decision or a flag step broke a gate, with the act it answers ([operate.md](operate.md)) | People in the app                                               |

With an environment map in the config file, every piece of evidence says whether it was made against a stand-in or the real system, and an example proved only against a stand-in is pointed out, here and on a release's page: see [systems.md](systems.md). A slice's flag has one name (`flag-name`, below, "The flag's one name").

Learn keeps two more notes on the slice, the expectation and the Learn decision: see [learn.md](learn.md). Health signals are a part of the specification: see [operate.md](operate.md). Operate keeps two kinds of note on tickets that are not slices: what an incident left behind, on the incident's own ticket, and a toil item's occurrences, on the toil item's (see [operate.md](operate.md)); no note of a slice changed for either.

**Two refused tries at one flag step** each leave a gate answer. Only the later one may be taken up by the retry; the earlier says that the step was tried again and that try left an answer of its own, and never that the retry carried a comment it did not ([operate.md](operate.md), "The gate answer note").

Each note is a line of words for whoever reads the ticket, a line asking them to leave it alone, and one line of data, replaced in place. There is one proof note for each environment, so that a build of one environment never rewrites another's. All of this needs `tracker.writes.enabled`; with it off everything can still be read and nothing can be recorded, and the pages say so.

A note counts only if the tracker's adapter says Rangefinder's own account wrote it (for Jira, see "Writing to Jira" in [jira.md](jira.md)). A note that someone has typed over, or copied from another ticket, holds no data and is ignored.

**This is a record of convenience, unless notes are signed.** Anyone who may edit comments in Jira can change or delete these notes, and the pages show whatever the notes say. The tracker's history shows that a comment was edited and by whom; it is not proof of what a build or a person recorded here. **Signed notes** (off by default; [signed-notes.md](signed-notes.md)) add a signature line to each note Rangefinder writes, so that the slice's page can say whether a note is "written by Rangefinder", "edited since Rangefinder wrote it", "written before signing was on" or "signed with a key that is no longer held". That is advice: it tells you a note was edited, it does not stop the edit, and a note that fails it is still shown and still counts. It cannot see an older valid version put back, or a signature line taken off.

### Writes are checked, never assumed

- **Read back.** After writing a note Rangefinder reads it again. If what it wrote is not there (someone else wrote in between), it reads, merges and writes again, up to four times in all, and then fails with an error that says nothing was kept. It never reports a write it has not seen.
- **Two builds at once.** Two jobs of one pipeline, one with the flag on and one with it off, may report at the same moment. Within one process, writes to one slice queue. Across processes each job, having written, waits a moment (1.5 seconds; `RANGEFINDER_EVIDENCE_SETTLE_MS` changes it) and looks a second time, so the job whose write was replaced notices and merges again. Both results are kept.
- **A note that cannot be read is never treated as empty.** If a proof, flag or decision note is there and Rangefinder cannot read it (a newer version wrote it, or it is damaged), the page says so, that part of the picture is said to be unknown, and every write to it is refused with one fixed phrase: "There is a note on the ticket that Rangefinder could not read: it was written by a newer version, or it is damaged. Nothing was written, so that it is not overwritten." Remove or repair the note on the ticket to go on.
- **A result dated in the future** (more than five minutes ahead of the clock) is refused from the command line, and one found in a note is left out, with a line on the page saying how many were.

## Evidence, keyed to examples

Proof is decided before the build and drawn from the acceptance examples. So evidence is recorded per example, and carries the example's wording as a hash. **When the wording of an example changes, its evidence is void**, everywhere: in the grid, in whether the slice is proved, in the release groups, in the documents, and in a decision made before the change.

One piece of evidence says: which example, passed or failed or not run, by a run (`automated`) or by a person, in which environment, with the slice's flag `on`, `off` or `n/a`, where it came from (a commit and a link to the run, or the person and their note), and when. One result is held for each combination of **example, environment, flag state and kind**: a person's result never replaces a run's, and a run's never replaces a person's.

### A failure sticks

- A failure newer than a pass undoes it. The cell reads **Failed since it passed**, the slice is not proved, and that is so in the grid, the release groups, the three documents and the pack. It stays so until the same kind of evidence passes again.
- A failure with the flag on, or with no flag state said (`n/a`), counts against the example. With the flag off the slice's examples are not expected to pass, so such a run speaks for the system, not the example. A failing run cannot be filed where it dents nothing by leaving the flag out: `evidence report` **requires** `--flag on`, `--flag off` or `--flag n/a`.
- When a run and a person disagree, the cell reads **Run and person disagree**, both results are drawn, and the example is not proved until the failing kind passes again, or a person **overrides** it.
- **Override.** A person may record a pass by hand although the run is failing, as a named choice with a reason. It is refused unless a failing run is actually recorded there. It then counts as proved, and is shown as an override wherever the result is shown: in the cell, in the release group's reason, in the test summary and in the gate log. The same goes for the system with the flag off.
- The page draws **every** result a cell holds, newest first: none is hidden behind another.

### From a build

```bash
rangefinder evidence report --slice CLAIM-1 \
  --junit reports/ \
  --environment pre-production --flag on \
  --commit "$GIT_SHA" --run-url "$RUN_URL"
```

It reads JUnit XML, finds the tests that name an example of the slice, and keeps what they show on the slice.

**Naming an example.** A test names an example by carrying its id in its name or its suite's name, letter case ignored. Two forms are read:

| Form        | Example                                          | With the wording's short hash |
| :---------- | :----------------------------------------------- | :---------------------------- |
| Hyphens     | `it('[CLAIM-1-E2] refuses a blur')`              | `[CLAIM-1-E2@8b78ae]`         |
| Underscores | `void claim_1_e2_refuses_a_blur()`, `CLAIM_1_E2` | `CLAIM_1_E2_8b78ae`           |

The underscore form is for languages whose test names cannot hold a hyphen. The id must not run on: `CLAIM_1_E21` and `CLAIM-1-E21` do not name `CLAIM-1-E2`, and `XCLAIM_1_E2` does not either. In the underscore form more words may follow after an underscore (`claim_1_e2_refuses`), and nothing may come directly before the key but a non-letter that is not an underscore.

**Example ids are positional.** `CLAIM-1-E2` is the second example of the slice as it stands. Insert or remove an example above it and the id now belongs to different wording. That is why evidence is tied to the wording's hash, and why a tag can carry it.

**Tied to the wording.** Each example's short hash (the first six characters) is shown beside it on the slice's page and by `evidence show`, to copy into the tag.

- A tag with the **current** hash says which wording the test proves. The result counts.
- A tag with an **old** hash is reported as "a test names the old wording", and nothing is recorded for it.
- A tag with **no** hash counts as before, with one exception: when the example's wording has changed since a run last proved it, the result is recorded but marked "the test is not shown to have changed with the wording". It proves nothing until a person confirms on the slice's page that the test still fits (their act, in their name, in the gate log), or the tag carries the new hash. An example counts as tagged with the hash only when every test naming it carries it.

**What it records.**

- Of the tests naming an example, one failure fails it; otherwise one pass passes it; when every one was skipped it was not run.
- Tests that name no example of the slice are **counted and said, never guessed at**.
- A test that names something shaped like an example of this slice that the slice does not have is **reported**, and nothing is recorded for it.
- **A slice shown from several stories** (`tracker.platformStories`): `--slice` takes the key of any of its stories. The stories are read then, the evidence is recorded for the slice, and the first line says which slice that is ("CLAIM-31 is one of the stories of a slice shown from 3 stories (...). The evidence is recorded for that slice, CLAIM-30."). **A tag must use the example's id as the slice's page shows it**, which is named after one key only. A tag that uses another story's key (`[CLAIM-31-E1]`) is reported as naming a story, and nothing is recorded for it. An id to use is named only when the tag carries the hash of an example's wording (`[CLAIM-31-E1@8b78ae]`), which says which example it meant; never by the number in the tag. Otherwise the slice's examples are listed with their words. With no specification the command says that the ids follow the story the slice is shown under and will change with it; and when evidence recorded before names ids the slice no longer has, it says that tests tagged with them no longer match and what the ids are now. When the stories cannot be read, or the key names a platform's story that is outside the scope, nothing is recorded and the command says why (exit 5).
- `--flag n/a` is for a slice with no flag. A pass recorded with it proves only where `release.flagLevel` is `none`; anywhere else the command warns, the pass proves nothing, and a failure still counts.
- **The system with the flag off** is recorded only from `--flag off --whole-suite`: the build declares that these files are the whole suite. It is recorded with its numbers (tests, failures outside the slice's examples, skips, commit), as a pass when none of those failed and at least one ran. Without `--whole-suite` nothing is recorded about the system, and the command says why: one passing untagged test is not the system.
- A flag-off pass is **pointed out, not blocked**, when its commit differs from that of the newest flag-on run in the same environment, or when it held fewer than half as many tests as that run.
- The last ten runs keep their counts, and the page lists them all.
- Nothing of a test's own name is kept or printed: only the slice's example ids, counts, and tags made of letters, digits, hyphens and underscores.
- It writes one proof note and a line in the gate log, as the tracker's service account, and nothing else. It is the only way a run's evidence is ever written: the app has no route for it, on purpose: the app signs in people only and has no credential for a build, so a CI job reports with the CLI (which holds the tracker's service account), not by posting JUnit to the server. A slice's proof (examples against environments, flag, dark label) is read in the app under "Proof and learning" on the slice's page.
- It exits 0 when the evidence was recorded, whatever the tests did: the evidence of a failure is evidence too, and failing the build is the test step's job. Exit codes are those of the other commands: 1 for the config (the module or tracker writes off), 2 for usage (a missing `--flag` among them), 3 when the tracker cannot be reached, 5 for an input that cannot be used (a slice that is not there, a file that is not a JUnit report, a note that cannot be read or kept).

**Which files.** `--junit` takes files, directories (every `.xml` file under them, eight levels deep, links not followed) and patterns with `*`, and may be repeated. One report reads at most 2,000 files and 200 MB in all; more is an error that says so, and nothing is recorded. `--at` gives the time the tests ran when it is not now.

The JUnit file comes from a build, and a build runs whatever a pull request holds, so the file is read as hostile. A file with a document type is refused outright, so no entity is ever defined, expanded or fetched; `&lt; &gt; &amp; &quot; &apos;` and numbered characters are read and any other `&name;` stays the text it is. Files over 20 MB, nested more than 32 deep, or with more than 50,000 test cases are refused. UTF-8 and UTF-16 (with a byte order mark), ISO-8859-1 and Windows-1252 are read; anything else is refused. Every refusal is a short fixed sentence that quotes none of the file, and nothing is recorded.

A workflow to copy is in [examples/evidence-workflow.yml](examples/evidence-workflow.yml): a job after the merge, one for each flag state.

### From a person

In the Proof section of a slice's page, anyone signed in can record, for one example in one environment: passed or failed, flag on or off, a note of at most 300 characters, and whether it is an override of a failing run. It is their act: it is marked as a person's, named from their sign-in, and written to the gate log. The request has no field for who, when or what kind, and one that sends such a field is refused: evidence cannot be made to look like a run's from a browser. Characters that turn text round or hide in it are taken out of a note on the way in, and the note is shown on the page as plain text beside the result.

### Proved

A slice is **evidence complete in an environment** when every one of its examples stands as passed (or overridden) there, **with the flag on**, against the example as it is worded now, with no newer failure, no disagreement and no unconfirmed wording. A pass whose flag state nobody recorded does not count, and the page says which examples those are. Nothing is proved by default.

With an all-or-nothing flag there is one more condition: a recorded **pass of the system with the flag off** in the same environment, from a declared whole suite or from a person. That is the only proof that shipping it dark breaks nothing.

Where a slice must be proved depends on the flag (`release.proveIn` overrides it):

| `release.flagLevel` | Proved in                           | Needs                                                           |
| :------------------ | :---------------------------------- | :-------------------------------------------------------------- |
| `all-or-nothing`    | `pre-production`                    | every example with the flag on, and the whole suite with it off |
| `targeted`          | the last environment (`production`) | every example with the flag on (by its testers)                 |
| `gradual`           | the last environment (`production`) | every example with the flag on (by its testers)                 |
| `none`              | the last environment (`production`) | every example, with flag state `n/a` or on                      |

Rangefinder never invents a number. A slice with no acceptance examples is "n/a: the slice has no acceptance examples, so there is nothing to prove it against", not 0 of 0.

## The tester's two questions

The Proof section of a slice asks two questions that the evidence cannot answer for itself:

1. **Are the tests part of the automated build?**
2. **Is anything left to test by hand?**

- Each has a recorded answer: **yes**, **no** or **not said**, with one line in the person's own words (up to 300 characters). Until somebody answers, a question is "not said".
- **An answer is a person's act.** It is recorded from the slice's page by a signed-in person, carries their name and the day, can be changed, and can be taken back to "not said". It is kept as one note on the slice's ticket, beside the proof notes, readable there in plain words; each answer also leaves a line in the slice's gate log.
- **Shown on a release's page beside the slice**, as two plain lines: "Tests part of the automated build: yes. ..." and "Anything left to test by hand: not said." They are read apart from the release pack and are not part of it, so answering one does not change the pack's hash or a decision made on it.
- **They advise. Nothing is gated on them:** they do not change whether a slice is proved, which group it falls in, or whether a release can be decided. A slice where both are "not said" is treated exactly as before.
- Cost: one more note read for each slice's Proof section, and one read per slice (at most 50 slices) when a release's page is opened.
- **A note that is there and cannot be read is spared**, like every other note: one written by a newer version (any field this version does not know) or edited into something else is said to be so on the slice's page, its answers are not shown, it is never written over and nothing in it is stripped. Answering is refused, naming the story the note is on where that is known, until it is repaired or removed in the tracker.

## The dark marker

A ticket carrying the label in `release.darkLabel` (default `dark`) is merged and inactive. Rangefinder reads the label and shows it: on the slice's Proof section (the slice and its tasks), on the Release board's cards, and in the release groups. **It does not add or remove the label.** That is done in Jira, by the person who merged the work dark and the person who switched it on. Moving a card in Rangefinder ([moves.md](moves.md)) does not touch it either: a move changes a status, a rank or a priority, and the dark label is none of those.

## The flag ladder

`release.flagLevel` decides the rungs:

| Level            | Rungs                                                                    |
| :--------------- | :----------------------------------------------------------------------- |
| `all-or-nothing` | off, on for everyone                                                     |
| `targeted`       | off, on for testers, on for everyone                                     |
| `gradual`        | off, on for testers, on for a named group or percentage, on for everyone |
| `none`           | none: slices are released behind no flag, and there is nothing to record |

**Where the state comes from.** The source of truth ought to be whatever switches the flag. Which that will be is not decided, so for now a person records each step: `release.flags.kind: recorded`, the only kind there is. The state sits behind a port (`Flags`) with that one adapter. A flag service is added by writing another adapter that reads it; it has no "record", so nobody is then asked to record anything, and nothing else changes. No adapter can switch a flag: the port has no method for it.

**A flag service, read beside the record.** With `flagService` set ([launchdarkly.md](launchdarkly.md)), what LaunchDarkly says of the flag is shown beside what people recorded, marked "Read from LaunchDarkly", on the slice's Proof section, on each slice of a release's page, in Operate's "What changed recently" and in Learn's flag-removal prompt. It is a second, read-only source, not the one `release.flags` names: the record on the slice is untouched, nobody is asked to stop recording steps, no stage is set by what the service says, and a difference between the two is advice that names both. The service is looked up by the flag's one name, as the key.

**On for users without an expectation.** Before a step onto a rung users see (a group, or everyone) is recorded, Rangefinder looks for the slice's expectation: what it should show once it is on, and when somebody will look ([learn.md](learn.md)). With none written, the step is held by a gate (`expectation-before-on`): nothing is recorded, the answer is 409 `comment_needed` naming the gate, and with the person's comment the step is recorded. It asks for a comment and never prevents. What the ladder itself points out, below, comes in the same answer, and one box answers both.

A person records a step in the Proof section: which rung, for a group which group or what percentage, a note, and, for a rung customers see (a group, or everyone), **whether turning it off was rehearsed**, with a note. Turning the flag off is the rollback, so it is rehearsed before the flag is on for customers.

**Advice, never a block.** Before a step onto a rung customers see is recorded, Rangefinder points out any of these that apply:

- turning it off has not been rehearsed;
- the slice is not proved where its flag level says it must be (or that cannot be known, because it has no examples);
- the step skips a rung; or no flag step is recorded at all, so there is nothing to step up from.

The person then gives a reason and goes ahead, or does not. If they go ahead, the step is recorded with what was pointed out and their reason, and the gate log says so. Nothing is ever refused for these reasons.

Nothing recorded is nothing known: Rangefinder does not assume a flag is off.

**"Off" can always be recorded.** The record holds at most 40 steps and must fit in one note. When it is full, the oldest steps are dropped to make room, the page says how many are no longer kept, and the step is recorded. Turning a flag off is the rollback: its record is never refused for want of room.

**Status against flag.** A slice whose flag is recorded as on for everyone while its stage is not Released, or whose stage is Released or Closed (each called by its own name) while its flag is recorded as anything less, is pointed out: on the slice's Proof section, on the Release board, on the release's page, and in the walk-the-board summary, in both directions (slices from in testing onward and those released lately, at most 30 of them). Whichever is behind is for its owner to put right. Rangefinder moves nothing. A slice with no step recorded is never pointed out.

### The flag's one name

One slice, one flag, one name: the same in every repository, in the configuration, and on the ticket.

- **Where the name comes from.** The approved plan, where it gives one (`flag.name`). Otherwise a person records it on the slice's Proof section, as a small note of its own kind, `flag-name`:

```
The flag of CLAIM-1 is named claims.photo-upload. Kept by Rangefinder: change it there, not here.
Recorded by Ana Lima on 2026-11-21.
Earlier names, newest first:
- claims-photo-upload, until 2026-11-21 (recorded by Raj Patel on 2026-11-20)
Kept by Rangefinder. It reads the next line, so please leave it as it is.
{"version":1,"sliceKey":"CLAIM-1","name":"claims.photo-upload","by":"Ana Lima","at":"...","earlier":[...]}
```

- **A plan that is kept and not approved names nothing**, and the page says so. An approval counts only when it is of the plan kept now.
- **Two different names are pointed out**: the approved plan names it one way and a person recorded another. The approved plan's is the one shown, and where the approved plan names the flag the page offers no form to record over it. The plan model holds one flag for the whole plan, so two tasks of one plan cannot name different flags; what can differ is the plan's name and the recorded one.
- **Where it is shown.** On the ladder, beside each slice on a release's page, on the flag-step lines of "What changed recently" ("Flag claims.photo-upload recorded as on for testers"), and in the flag-removal task and its prompt ([learn.md](learn.md)).
- The note goes by the rules every note goes by: a signed-in person's act (`POST /api/slices/:key/proof/flag-name`, with no field for who), the last five names kept (when a sixth lets the oldest go, the answer and the page say so), a note that cannot be read never written over, a line in the gate log. The name is read from the same reading of the ticket's notes as the rest of the Proof section, so it costs Jira nothing more; it is no part of the documents or the pack's hash.

### The move to Released is offered, never made

When the flag is recorded as **on for everyone** and the slice is **not yet in Released**, the slice's Proof section and the release's page offer the move: "If it is released, move it there." It is the person's own act through the ordinary move ([moves.md](moves.md)): as themselves, with their own Jira connection, every gate asked as usual and never preventing. Nothing is sent until the button is pressed. Rangefinder never moves a slice because a flag step was recorded. Where moves are off, or the person has not connected, the words stand and the move is made in the tracker.

## A deployment and a release are two things

A **deployment** is a technical event: a bundle of code reaching production, usually dark. A **release** is a business decision: a named piece of value that users get when its flag goes on. They are kept apart.

- **A deployment is a fix version** of the configured project. Where a site records more than one deployment in a fix version, `tracker.deployment` (a text field, or a label with a prefix) names which one each ticket is in: see [jira-setup.md](jira-setup.md), "Releases and deployments".
- **A release is an issue of its own**, of the type in `tracker.releases.issueType`, with the slices it holds linked to it (`tracker.releases.linkType`). Its state stays in Jira: Rangefinder reads it and never moves it. It has a name, an outcome, an owner and a needed-by date. It is at `/release-records`.
- **`release.deploymentMeaning`** says which reading a site uses. `deployment` (the default) is the one above. `release` keeps the earlier reading for a site whose fix versions mean a release users see: the decision, the documents and the flag are then on the fix version and on each slice, exactly as before, and the release issues at `/release-records` still read, but nothing there takes over from the fix version: the flag, decision and documents stay where they were.
- **`release.deploymentMarker`** is the word the deployment board puts on a task that is merged and not proved. Left out, it is `release.darkLabel`.

**Upgrading.** The default is `deployment`, so on upgrade DORA reads deployments from released fix versions (deployment frequency gets a source: see [reporting.md](reporting.md)) and the release's flag, decision and documents are the release issue's. A site that treats fix versions as releases users see should set `release.deploymentMeaning: release` before upgrading.

### Needed-by belongs to the release

A slice held by one release takes its needed-by day from the release. A slice's own needed-by can no longer be set: the slice card has no such field, and a request that sends one is refused. A value written on a card before that stays, is shown beside the release's as an exception when it is earlier, and is used only while the slice is in no release. To change a slice's needed-by, put it in a release and set the date on the release. A slice in two releases takes none from either. The release page forecasts the release from its slices: how many are proved, how many are not, and how long slices have taken from committed to proved at this team, in a range, never one date. With fewer than 10 slices proved the forecast says the sample is small. It is advice and moves nothing.

### Two flag levels

The release has one flag, recorded in steps like a slice's (off, testers, group, everyone), on the release's own issue in a note of kind `release-flag`. A slice held by exactly one release is held against that release's flag: a slice is Released when the release flag is on for customers, not when its own flag is. A slice in two releases is held against neither. A slice in no release is held against its own flag, as before. The slice flags stay: they say what is dark inside the release. A step to on for a group or everyone asks the `expectation-before-on` gate for a comment, as a slice's does, and never prevents. A one-slice release is still a release: its flag is the release flag.

### Documents per deployment and per release

With `deploymentMeaning: deployment` a release's page shows the release notes of each release (what users get), and a fix version's page shows its change log and test summary (what went out). The combined pack, its hash and the decisions made on it are unchanged and still read.

### The decision moves to the release

The decision to release is recorded on the release's own issue, in a note of kind `release-record-decision`, with the same rules as before: only a listed owner, only for what they were shown (the hash covers the release, its slices with their stages and the release flag's rung), never edited, and a replaced decision is marked. The gate `health-signals-before-release` is asked there. A gate comment, on the decision or on a step of the release flag, is kept whole in a note of its own kind on the release (`release-gate-answer`), and each slice that broke the gate has a gate-log line. Decisions and comments let go past the note's bounds are counted on the page and in each slice's gate log, never silently; the decision page reads the older fix-version decisions of at most 30 slices and says so. A release with a slice that cannot be read is refused a flag step or decision (`release_not_whole`). Decisions made on a fix version before still show, as made on the deployment. `learn-decision` stays on the slice: it is asked on the move to Closed.

### Removing the flags

When the release flag is recorded and every slice of the release has a Learn decision, the release's page prompts for a removal task of its own, apart from each slice's. The slice's task and the release's task both say to close only after the review has been held. Where a release holds more than 30 slices the prompt says it is not looked at. Raising it is a person's act, once however often asked (`POST /api/release-records/:key/flag-removal`).

### The deployment board

`/deployment` is the board of one deployment: its tasks and defects, never slices, in columns by how far each has come (being fixed, ready to deploy, in pre-production, passed pre-production, deployed) and rows by what holds it up (blocking, not proved, dark, proved scope). "Can go" is advice. With `modules.plan` on it adds a line when a plan kept on a slice in the deployment says a task touches stored data or a contract: such a deployment is risky in itself, as a flag does not take it back.

Where `deployments` is set ([deployments.md](deployments.md)), the page also lists, as read from GitHub or GitLab, the deployments whose ref is the fix version's name (with or without a leading "v"), with their environment and state. The columns stay the tracker's: nothing is moved, and where a deployment succeeded and no card is at Deployed (or every card is at Deployed and none succeeded) the page says so and leaves it to a person.

## Releases

A release page of the older kind is a Jira **fix version** of the configured project. The Release board lists the versions not yet released and those released in the last 90 days (by the version's release date; a released version with no date is not listed), each a link to its page at `/releases/<id>`.

### The three groups

Whoever assembles a release sees its tickets in three groups, each ticket with its reason in a sentence.

| Group                 | A ticket is here when                                                                                                                                                                                                                                                                                                                     |
| :-------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dark and safe to ship | It carries the dark label, and its flag (a task's: its slice's) is not on for customers. With an all-or-nothing flag: not recorded as on, and a recorded pass of the system with the flag off. With a targeted or gradual flag: a **recorded** state of off or on for testers. Nothing recorded is not safe: nobody knows who can see it. |
| Proved and ready      | It is a slice, does not carry the dark label, and is proved where its flag level says.                                                                                                                                                                                                                                                    |
| Needs attention       | Anything else. What cannot be known is here too, saying so.                                                                                                                                                                                                                                                                               |

**Merged or not.** Where source control is configured, each ticket's pull requests are looked at. A ticket with a pull request still open is in Needs attention, saying "Not merged" and which. Where source control cannot say (none is configured, no pull request mentions the ticket, or the search failed), the reason says that whether it is merged is **not known** and why; the group is then decided by the rest.

The tickets grouped are the slices carrying the release, and the tasks carrying it whose slice does not: a sub-task that ships dark in this build while its slice completes in a later one. A task whose slice also carries the release is listed under that slice. Defects are listed apart, and a ticket of any other type is named in a note and is in no group.

**A slice shown from several platform stories (`tracker.platformStories`) is one ticket here.** In Jira each platform's story carries the fix version on its own; the release's page folds the stories into their slice:

- one item for the slice, under the key it is shown under, in one group, with its stories listed under it: "CLAIM-31 [And] ...: in this release, carries the dark label";
- when only some of its stories carry the release the reason says which do and which do not: "Of its 3 stories, CLAIM-30 and CLAIM-31 carry this release; CLAIM-32 does not." The group is not changed by this: the page says it, and whoever assembles the release decides what it means;
- **the slice is dark only when every one of its stories in the release carries the dark label.** Where some do and some do not, the reason says which, and the slice is placed as not dark: it has to be proved to be in "Proved and ready", and is otherwise in "Needs attention";
- its stage is the slice's (the least advanced of its stories); whether it is merged goes by its stories that carry the release and their tasks in it, and not by a story that does not;
- evidence, the flag and the decision are the slice's: the union of what its stories hold, read once, and a decision is written once, on the story the slice is shown under;
- the stories are folded into slices **first**, in one reading, and the bound of 30 slices read in full is on slices: sixteen slices of two stories each are all read;
- **a platform's story that carries the release and is out of scope** (or in a status that is left out) is read for its own notes: when a slice in view records the same title and its notes or pointers name the story, the story is that slice's, and is listed inside the slice's item, once ("CLAIM-12 carries this release and is no longer shown as part of this slice (out of scope, or in a status that is left out): it is counted here, with its slice."). When nothing says which slice it is a story of, it is listed once, in Needs attention, saying that nothing kept on it can be read and nothing can be kept on it; **a decision is then written on every slice that can hold one and not on that ticket**, the page lists the tickets left out with why ("A decision is written on 2 slices of this release and not on CLAIM-40: ..."), and a decision's "on N of N" counts the slices it can be written on. Only when no slice of the release can hold a decision is recording one refused, as `decision_has_no_slice` (a release of more than 30 slices is still `release_too_big`, and one with more tickets than were read is `release_not_whole`);
- a sub-task under one of its stories counts as under the slice, whichever of the stories carry the release.

The release's list of tickets, and so the pack's hash and what a decision records, still names every story.

The page also lists:

- **Defects fixed** (carrying the release and done for the team), **in this release and still open**, and **known and deferred**: every open defect that does not carry the release, urgent first, at most 50 named and the rest counted. With `tracker.defects` not set, it says "n/a" and why.
- **Examples changed after they were proved**: slices holding evidence for wording an example no longer has.

### The three documents

None is written by hand, and none is written by a model. Each is Markdown, made afresh from the tracker and source control, shown as text with **Copy** and **Download**. **Download release pack**, above them, saves all three as one Markdown file (`<release>-release-pack.md`, each under its own heading, with the pack's hash in a comment first): the same text `rangefinder release pack` prints.

| Document             | For                          | From                                                                                                                                                                                                                 |
| :------------------- | :--------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Technical change log | audit, engineers             | Source control: the merged pull requests that mention a ticket carrying the release, with number, title, repo and merge commit.                                                                                      |
| Release notes        | business, support, customers | One line for each proved slice **whose flag is recorded as on for everyone** (or that has no flag), grouped by feature. Proved slices not yet on for everyone are under "Proved, not yet switched on". Nothing dark. |
| Test summary         | whoever approves             | The results for each example, automated and by hand, overrides marked; every run drawn on, with its counts; the system with the flag off; defects fixed and deferred; what needs attention and why.                  |

The change log also lists the commits between two refs when the release names them and the source control can compare: put a line such as `compare: owner/name v1.2.0...v1.3.0` in the version's description in Jira. At most five such lines are read. A line that cannot be read does not use one of the five and is said; lines past the fifth are said; a comparison that fails or is slow says so for that line and leaves the rest of the log as it is. GitHub lists a comparison's commits a page of 100 at a time and at most 250 in all: when there are more, the log says how many commits are not listed. With no source control configured the change log says so, and invents nothing.

Every piece of text from a ticket, a pull request or a commit is escaped, so nothing in it can start markup where a document is pasted. Bare addresses and mentions are broken too (`https://`, `www.` and `@name`), so that a chat tool or a wiki does not turn a ticket's text into a link or a notification.

### The pack and its hash

The pack's hash covers exactly: the version's id, its name and whether the tracker marks it released; the keys of the tickets in the release; where each slice's flag stands (its rung, or nothing recorded); and the full text of the three documents. Evidence, groups, reasons and defects are covered through the documents, which state them. Nothing else is covered: a change to a ticket that alters none of those leaves the hash as it was.

### The decision

The release owner records **release** or **do not release**, with a reason. It is their act, in their name.

- **Health signals.** With `modules.specify` on, a decision to **release** while a slice of the release has no health signal is held by a gate (`health-signals-before-release`): the answer is 409 `comment_needed` naming the gate and the slices, nothing is recorded, and with the owner's comment the decision is recorded. The comment is kept whole in a note of its own kind (`gate-answer`) beside the `release-decision` note, which is not changed for it, with the decision it answers, the gates and the slices it was about, and is shown with the decision; the gate log of each such slice gets a line that points to it. It asks for a comment and never prevents. A decision not to release asks nothing. See [operate.md](operate.md).
- **Who.** Only an address in `release.owners`, compared exactly but for letter case, and only when the identity provider says the address is verified (as for `admins`). With local identity the one local person may. Nobody else is offered the form, and the server refuses anyone else.
- **On what.** The request carries the hash of the pack the person was shown. The server makes the pack once more; if the hash is not the same, nothing is recorded and the person is told to read it again. Nobody can decide on a pack they were not shown.
- **Where.** It is written on each slice carrying the release, as the `release-decision` note, with the pack's hash and the list of tickets at that moment, and as a line in each slice's gate log. A release with more than 30 slices, or with more tickets than are read, is refused a decision and says why: it would rest on tickets nobody read.
- **How it is shown.** Every decision the slices hold for the release is listed, newest first, with who made it and on how many slices it is held: "recorded on 2 of 3 slices" when a write failed part way. Two owners who decided differently are both shown. A decision is called current only when it is the newest, every slice holds it, and it was made on the pack as it is now. Anything less is said to be less.
- **Deciding again never edits.** A decision is never changed, and never removed to make way for another. An owner who decides again records a new entry; their earlier decision for the release stays in the note exactly as it was made, marked as replaced, and is listed under the new one as "Replaced by a later decision of Ana Lima" (in `rangefinder release show`, "Decision, since replaced by a later one of Ana Lima"). Only the newest can be current. One note holds twenty decisions (fewer when they would not fit). Past that, decisions are let go in this order: those already replaced, of whatever release, the oldest first; only when none is left, the oldest that stands for another pack. A decision that stands for the pack in hand is never let go: if the note still has no room, the decision is refused for that slice in plain words, nothing is written there, and the release shows it as partly recorded. What is let go is never silent: the answer to the person who decided names each one ("To make room on CLAIM-1, 1 older release decision is no longer kept there: release, by Owner 0 for 2025.1 on 2025-10-01."), and the slice's gate log gets a line naming them. A specification's decision log lets nothing go at all: at 60 decisions one more is refused.
- **Afterwards.** If the pack changes (a ticket joins or leaves, evidence changes, an example is reworded, a flag moves, the version is marked released), the decision is shown as **made on an older pack**. It is not withdrawn and not renewed: it is for the owner to decide again.

That is all it does. Marking the version released, switching the flag and moving the tickets are done where they always were, by the people who do them.

## Released is not done

A release decision says the work may go out. It says nothing of whether the work did what it was for. That is Learn: the expectation written before the flag is on, the decision to continue, change or stop made on the review date, the count of what is released and not yet decided, and the prompt to remove the flag once the decision is made. It is part of this module and is described in [learn.md](learn.md).

Every request that writes anything in this module is refused when the browser says it came from another site.

## On the pages

The Proof section also carries the tester's two questions (above), and a release's page shows their answers beside each slice.

- **A slice's page** also has a **Learn** section ([learn.md](learn.md)): the expectation, the Learn decision and those it replaced, and the flag-removal prompt.
- **A slice's page** has a **Proof** section: whether the slice is proved and why not, and what is worth a look; the examples against the environments, each with its short hash and every result held (Passed, Overridden, Failed, Failed since it passed, Run and person disagree, Unconfirmed wording, Flag not said, Not run, None or Void, with who or which run, and a person's note as text); the system with the flag off and its numbers; every run reported; the flag ladder with where it stands and its history; and what is dark. It shows nothing that is empty.
- **The Release board** shows the dark marker on slices and tasks, lists the releases, and points out status against flag.
- **A release's page** (`/releases/<id>`) has the three groups, the defects, the documents and the decisions. Beside each slice it says what the slice is expected to show and its review date, or that nothing is written down; like the tester's two questions, that is read apart from the pack and is no part of its hash. With `modules.specify` on it also says whether the slice has health signals ([operate.md](operate.md)), read apart in the same way.

## Commands

```bash
rangefinder evidence report --slice K --junit PATH... --environment E --flag on|off|n/a \
  [--whole-suite] [--commit sha] [--run-url url] [--at time]
rangefinder evidence show <slice>          # the grid with short hashes, whether it is proved, the flag, what is dark
rangefinder release show <version>         # the three groups and the decisions, by the release's name or id
rangefinder release pack <version>         # prints the three documents
rangefinder release pack <version> --out <dir>   # writes change-log.md, release-notes.md, test-summary.md
```

`--out` is refused inside a git checkout, as the audit's is: the documents name real tickets. `rangefinder check` has a "Proof and release" section saying how the module is set up, who may decide, whether anything can be kept, and whether the releases can be read. There is no command that records a decision: that is done in the app, by a signed-in owner.

## What it costs

- **A slice's Proof section:** one read of the slice, one reading of its comments (every note comes from that one reading), one list of its tasks and one search for the dark label.
- **The releases list** (`/release-records`): one search of release issues, however many there are; each slice is read once and shared. Against the stand-in for Jira that is 1 search for the releases, and with the tracker 3 requests however many releases. The release flag is one read of a release's note, up to 30 releases.
- **The deployment board:** four reads, however many tickets: the versions, the version's tickets, the open tasks of their slices and the defects. With `modules.plan` on, advice reads the plan of each slice in the deployment, one reading of comments each, at most 30.
- **A release's page:** one search for the release's tickets; for each slice read in full (at most 30), one read of the slice and one reading of its comments; one search for their tasks; one read for each feature (at most 20); one search for open defects; one search of pull requests for each repo (at most 20); one request for each `compare:` line (at most five, each of up to three pages).
- **Health signals on a release's page** (only with `modules.specify` on): nothing more. Each slice's specification comes from the same listing of its comments, and the list is answered from the page's own reading, held for five seconds ([operate.md](operate.md)).
- With `tracker.platformStories`, a slice's comments are one listing for each of its stories, shared for two seconds by everything its page asks for; a release's page reads each slice once however many of its stories carry the release. A write is dearer: see the counts in [jira.md](jira.md).
- A pack is held for five seconds, so a page, its reload and a decision made from it do not each pay that again. It is dropped the moment anything is recorded through Rangefinder. A decision makes the pack once, not twice.

## Limits

- At most 200 tickets of a release are read; past that the page says so and no decision can be recorded.
- At most 30 slices of a release are read in full. Past that the rest are said to be unread.
- A note holds at most 30,000 characters. Each environment has its own proof note, holding at most 400 results in force (one for each example, flag state and kind), 60 superseded results as history, 40 records of the system and the last ten runs.
- When a proof note is full, the **oldest superseded history is dropped first**, then older runs' counts. Results in force are never dropped. If it is still too big, the write is refused and the message says exactly what to do: delete Rangefinder's proof note for that environment on the ticket (its evidence then starts afresh from the next run), or split the slice.
- A person's note on a result is at most 300 characters.
- A slice's flag record holds at most 40 steps; the oldest are dropped first, and the page says how many.
- The decision note holds the newest five decisions, one for each release and owner.
- One evidence report reads at most 2,000 JUnit files, 200 MB in all, 20 MB a file and 50,000 test cases.
- Where the tracker shows one slice from several stories (`tracker.platformStories`), evidence, flag steps and decisions are the union of what its stories hold, and are written as that union on the story the slice is shown under: see "Notes on a slice shown from several stories" in [jira.md](jira.md) for which notes count and what happens when its stories or its title change.
- **The pack's hash knows a slice shown from stories by its title**, not by the story it is shown under: the documents are hashed as they read with the slice's key put as its title, and without the sentence listing which of its stories are in view. When the lead story leaves scope the slice is the same slice, and a decision recorded on the pack is still current. The tickets carrying the release are in the hash as before, so a story joining or leaving the release still changes it.
- A note of evidence, of the flag or of decisions that cannot be read is not written over: what is recorded goes in the slice's own note beside it, and the page names the story the damaged note is on.
- A slice's note holds at most 20 release decisions. Past that the oldest are let go, the release's page says how many ("2 older release decisions are no longer kept on this slice"), and a decision made on the pack in hand is not among them.

## Not yet proved

- The Jira requests for versions and for issues by fix version and label are written from memory of Jira Cloud's REST API and have only been run against a stand-in. See [jira-setup.md](jira-setup.md).
- GitHub's comparison of two refs, its paging and its merge commit field likewise.
- The second look after a write has been tried with two writers against the Jira stand-in, not against Jira Cloud, whose own delay between a write and its reading back is not known.
- The JUnit reader has been tried on the shapes Vitest, Jest and Maven Surefire write as remembered, not on a collection of real reports.
- The LaunchDarkly adapter has only been run against a stand-in written from memory of its API, and how a flag's targeting becomes a rung is a heuristic. See [launchdarkly.md](launchdarkly.md), "What is not verified".

## Open defects raised against a release

A release's page points out, in one line, when defects raised against that release are still open: "2 defects raised against 2026.11 are still open, 1 of them urgent. This is advice: nothing is prevented.", with the defects under it by priority (at most 50, the rest counted). It is asked beside the pack (`GET /api/releases/:id/open-defects`) and is no part of the pack, its hash or the decision: one list of the releases and one reading of defects (against the stand-in for Jira, 2 requests), and the page's own cost is what it was. When there are none, nothing is said. **When the defects could not be read it says so** ("The defects could not be read, so it is not known whether any raised against 2026.11 is still open."), and so does the Release board's column: that is never shown as none open. Only when this request itself fails is nothing said. See "Open release defects" in [board.md](board.md) for what counts as one.
