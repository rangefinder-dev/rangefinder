# Proof and release

Deploy is a technical event: frequent, dull, and invisible to users, because the work goes to production dark, behind a flag that is off. Release is a business decision with a named owner. This module is about the gap between the two: what has been proved, what is dark, where each flag stands, and what a release holds. It points things out and keeps the record. **It does not decide to release, and it does not sign anything off.** It never marks a version released, switches a flag, or moves or closes a ticket.

Off by default. Turn it on with `modules.release: true`. With it off, nothing here exists: no page, no section, no route, no command.

```yaml
modules:
  release: true
release:
  flagLevel: all-or-nothing # or targeted, or gradual
  environments: [test, pre-production, production]
  darkLabel: dark
  owners: [product.owner@example.com]
```

Every setting under `release` is the config file's alone. None can be changed from the app. See [configuration.md](configuration.md).

## Where it is all kept

In the tracker, on the slice's ticket, as notes Rangefinder writes and reads back: the same way the plan is kept. Rangefinder holds none of it.

| Note               | Holds                                                           | Written by                                                      |
| :----------------- | :-------------------------------------------------------------- | :-------------------------------------------------------------- |
| `proof`            | The evidence for each example, by environment and flag state    | `rangefinder evidence report` in a build, and people in the app |
| `flag`             | Each step of the slice's flag, as a person recorded it          | People in the app                                               |
| `release-decision` | The release owner's decision for each of the last five releases | A release owner in the app                                      |

Each note is a line of words for whoever reads the ticket, a line asking them to leave it alone, and one line of data. One of each per slice, replaced in place. All of this needs `tracker.writes.enabled`; with it off everything can still be read and nothing can be recorded, and the pages say so.

A note counts only if the tracker's adapter says Rangefinder's own account wrote it (for Jira, see "Writing to Jira" in [jira.md](jira.md)). A note that someone has typed over, or copied from another ticket, holds no data and is ignored. A record too big to keep in one note is refused whole, never cut. As with the gate log, anyone who may edit comments in the tracker can change these notes: they are a record of convenience, and the tracker's own history is the audit trail.

## Evidence, keyed to examples

Proof is decided before the build and drawn from the acceptance examples. So evidence is recorded per example, and carries the example's wording as a hash. **When the wording of an example changes, its evidence is void**, everywhere: in the grid, in whether the slice is proved, in the release groups, in the documents, and in a decision made before the change.

One piece of evidence says: which example, passed or failed or not run, by a run (`automated`) or by a person, in which environment, with the slice's flag on or off (or `n/a` when nobody said), where it came from (a commit and a link to the run, or the person and their note), and when.

### From a build

```bash
rangefinder evidence report --slice CLAIM-1 \
  --junit reports/*.xml \
  --environment pre-production --flag on \
  --commit "$GIT_SHA" --run-url "$RUN_URL"
```

It reads JUnit XML, finds the tests that name an example of the slice, and keeps what they show on the slice. A test names an example by carrying the example's id in its name or its suite's name, such as `it('[CLAIM-1-E1] records the claim')`: the id as a whole word, letter case ignored. It is the same convention the review uses ([review.md](review.md)).

- Of the tests naming an example, one failure fails it; otherwise one pass passes it; when every one was skipped it was not run.
- Tests that name no example of the slice are **counted and said, never guessed at**.
- A test that names something shaped like an example of this slice (`CLAIM-1-` and more) that the slice does not have is **reported**, and nothing is recorded for it. An id that does not start with the slice's key cannot be told from an ordinary word, so only that shape is reported.
- With `--flag off`, the tests that name none of the slice's examples are the rest of the system, and how they did is recorded as a pass or a failure "of the system with the flag off". With none of them run, no such pass is recorded.
- Several runs merge by example, environment and flag state: the newest wins, and what it replaced goes to a history of at most 60 entries (the oldest go first, and sooner if the note is full). The last ten runs keep their counts.
- Nothing of a test's own name is kept or printed: only the slice's example ids, counts, and tags made of letters, digits, hyphens and underscores.
- It writes that one note and a line in the gate log, as the tracker's service account, and nothing else. It is the only way a run's evidence is ever written: the app has no route for it.
- It exits 0 when the evidence was recorded, whatever the tests did: the evidence of a failure is evidence too, and failing the build is the test step's job. Exit codes are those of the other commands: 1 for the config (the module or tracker writes off), 2 for usage, 3 when the tracker cannot be reached, 5 for an input that cannot be used (a slice that is not there, a file that is not a JUnit report).

The JUnit file comes from a build, and a build runs whatever a pull request holds, so the file is read as hostile. A file with a document type is refused outright, so no entity is ever defined, expanded or fetched; `&lt; &gt; &amp; &quot; &apos;` and numbered characters are read and any other `&name;` stays the text it is. Files over 20 MB, nested more than 32 deep, or with more than 50,000 test cases are refused. UTF-8 and UTF-16 (with a byte order mark), ISO-8859-1 and Windows-1252 are read; anything else is refused. Every refusal is a short fixed sentence that quotes none of the file, and nothing is recorded.

A workflow to copy is in [examples/evidence-workflow.yml](examples/evidence-workflow.yml).

### From a person

In the Proof section of a slice's page, anyone signed in can record, for one example in one environment: passed or failed, flag on or off, and a note. It is their act: it is marked as a person's, named from their sign-in, and written to the gate log. The request has no field for who, when or what kind, and one that sends such a field is refused: evidence cannot be made to look like a run's from a browser.

### Proved

A slice is **proved in an environment** when every one of its examples has passing evidence there, from a run or a person, made **with the flag on**, against the example as it is worded now. A pass whose flag state nobody recorded does not count, and the page says which examples those are.

With an all-or-nothing flag there is one more condition: a recorded **pass of the system with the flag off** in the same environment. That is the only proof that shipping it dark breaks nothing. A build records it with `--flag off`; a person records it in the Proof section.

Where a slice must be proved depends on the flag (`release.proveIn` overrides it):

| `release.flagLevel` | Proved in                           | Needs                                                      |
| :------------------ | :---------------------------------- | :--------------------------------------------------------- |
| `all-or-nothing`    | `pre-production`                    | every example with the flag on, and the system with it off |
| `targeted`          | the last environment (`production`) | every example with the flag on (by its testers)            |
| `gradual`           | the last environment (`production`) | every example with the flag on (by its testers)            |

Rangefinder never invents a number. A slice with no acceptance examples is "n/a: the slice has no acceptance examples, so there is nothing to prove it against", not 0 of 0.

## The dark marker

A ticket carrying the label in `release.darkLabel` (default `dark`) is merged and inactive. Rangefinder reads the label and shows it: on the slice's Proof section (the slice and its tasks), on the Release board's cards, and in the release groups. **It does not add or remove the label.** That is done in Jira, by the person who merged the work dark and the person who switched it on. Moving a card in Rangefinder ([moves.md](moves.md)) does not touch it either: a move changes a status, a rank or a priority, and the dark label is none of those.

## The flag ladder

`release.flagLevel` decides the rungs:

| Level            | Rungs                                                                    |
| :--------------- | :----------------------------------------------------------------------- |
| `all-or-nothing` | off, on for everyone                                                     |
| `targeted`       | off, on for testers, on for everyone                                     |
| `gradual`        | off, on for testers, on for a named group or percentage, on for everyone |

**Where the state comes from.** The source of truth ought to be whatever switches the flag. Which that will be is not decided, so for now a person records each step: `release.flags.kind: recorded`, the only kind there is. The state sits behind a port (`Flags`) with that one adapter. A flag service is added by writing another adapter that reads it; it has no "record", so nobody is then asked to record anything, and nothing else changes. No adapter can switch a flag: the port has no method for it.

A person records a step in the Proof section: which rung, for a group which group or what percentage, a note, and, for a rung customers see (a group, or everyone), **whether turning it off was rehearsed**, with a note. Turning the flag off is the rollback, so it is rehearsed before the flag is on for customers.

**Advice, never a block.** Before a step onto a rung customers see is recorded, Rangefinder points out any of these that apply:

- turning it off has not been rehearsed;
- the slice is not proved where its flag level says it must be (or that cannot be known, because it has no examples);
- the step skips a rung.

The person then gives a reason and goes ahead, or does not. If they go ahead, the step is recorded with what was pointed out and their reason, and the gate log says so. Nothing is ever refused for these reasons.

Nothing recorded is nothing known: Rangefinder does not assume a flag is off.

**Status against flag.** A slice whose flag is recorded as on for everyone while its stage is not Released, or whose stage is Released (or Closed) while its flag is recorded as anything less, is pointed out: on the slice's Proof section, on the Release board, on the release's page, and (for a slice from in testing onward, at most 30 of them) in the walk-the-board summary. Whichever is behind is for its owner to put right. Rangefinder moves nothing. A slice with no step recorded is never pointed out.

## Releases

A release is a Jira **fix version** of the configured project. The Release board lists the versions not yet released and those released in the last 90 days (by the version's release date; a released version with no date is not listed), each a link to its page at `/releases/<id>`.

### The three groups

Whoever assembles a release sees its tickets in three groups. Only the last needs attention.

| Group                 | A ticket is here when                                                                                                                                                            |
| :-------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dark and safe to ship | It carries the dark label, its flag (a task's: its slice's) is not recorded as on for anyone, and, for an all-or-nothing flag, the system has a recorded pass with the flag off. |
| Proved and ready      | It is a slice, does not carry the dark label, and is proved where its flag level says.                                                                                           |
| Merged but neither    | Anything else, with the reason in a sentence. What cannot be known is here too, saying so.                                                                                       |

The tickets grouped are the slices carrying the release, and the tasks carrying it whose slice does not: a sub-task that ships dark in this build while its slice completes in a later one. A task whose slice also carries the release is listed under that slice. Defects are listed apart, and a ticket of any other type is named in a note and is in no group.

The page also lists:

- **Defects fixed** (carrying the release and done for the team), **in this release and still open**, and **known and deferred**: every open defect that does not carry the release, urgent first, at most 50 named and the rest counted. With `tracker.defects` not set, it says "n/a" and why.
- **Examples changed after they were proved**: slices holding evidence for wording an example no longer has.

### The three documents

None is written by hand, and none is written by a model. Each is Markdown, made afresh from the tracker and source control each time the page is read, shown as text with **Copy** and **Download**.

| Document             | For                          | From                                                                                                                                        |
| :------------------- | :--------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------ |
| Technical change log | audit, engineers             | Source control: the merged pull requests that mention a ticket carrying the release, with number, title, repo and merge commit.             |
| Release notes        | business, support, customers | One line for each slice in "Proved and ready": its title and the first sentence of its intent, grouped by feature. Nothing dark.            |
| Test summary         | whoever approves             | Examples proved by environment, the runs' counts, people's proofs with their names, defects fixed and deferred, what is not proved and why. |

The change log also lists the commits between two refs when the release names them and the source control can compare: put a line such as `compare: owner/name v1.2.0...v1.3.0` in the version's description in Jira. With no source control configured the change log says so, and invents nothing. Every piece of text from a ticket, a pull request or a commit is escaped, so nothing in it can start markup where a document is pasted.

The three documents and the list of tickets together are the **pack**, and the pack has a hash.

### The decision

The release owner records **release** or **do not release**, with a reason. It is their act, in their name.

- **Who.** Only an address in `release.owners`, compared exactly but for letter case, and only when the identity provider says the address is verified (as for `admins`). With local identity the one local person may. Nobody else is offered the form, and the server refuses anyone else.
- **On what.** The request carries the hash of the pack the person was shown. The server makes the pack again; if the hash is not the same, nothing is recorded and the person is told to read it again. Nobody can decide on a pack they were not shown.
- **Where.** It is written on each slice carrying the release, as the `release-decision` note, with the pack's hash and the list of tickets at that moment, and as a line in each slice's gate log. A release with more than 30 slices, or with more tickets than are read, is refused a decision and says why: it would rest on tickets nobody read.
- **Afterwards.** If the pack changes (a ticket joins or leaves, evidence changes, an example is reworded), the decision is shown as **made on an older pack**. It is not withdrawn and not renewed: it is for the owner to decide again.

That is all it does. Marking the version released, switching the flag and moving the tickets are done where they always were, by the people who do them.

## On the pages

- **A slice's page** has a **Proof** section: whether the slice is proved and why not; the examples against the environments (Passed, Failed, Not run, None or Void, with who or which run); the last run's counts; the flag ladder with where it stands and its history; and what is dark. It shows nothing that is empty.
- **The Release board** shows the dark marker on slices and tasks, lists the releases, and points out status against flag.
- **A release's page** (`/releases/<id>`) has the three groups, the defects, the documents and the decision.

## Commands

```bash
rangefinder evidence report --slice K --junit F... --environment E [--flag on|off] [--commit sha] [--run-url url]
rangefinder evidence show <slice>          # the grid, whether it is proved, the flag, what is dark
rangefinder release show <version>         # the three groups, by the release's name or id
rangefinder release pack <version>         # prints the three documents
rangefinder release pack <version> --out <dir>   # writes change-log.md, release-notes.md, test-summary.md
```

`--out` is refused inside a git checkout, as the audit's is: the documents name real tickets. `rangefinder check` has a "Proof and release" section saying how the module is set up, who may decide, whether anything can be kept, and whether the releases can be read. There is no command that records a decision: that is done in the app, by a signed-in owner.

## Limits

- At most 200 tickets of a release are read; past that the page says so and no decision can be recorded.
- At most 30 slices of a release are read in full (their examples, evidence, flag and decisions): each is four reads of the tracker. Past that the rest are said to be unread.
- A slice's evidence holds at most 400 combinations of example, environment and flag state.
- A slice's flag record holds at most 40 steps.
- Two things recorded on one slice in the same few seconds can lose one of the two: each note is read, added to and written back.
- Where the tracker shows one slice from several stories (`tracker.platformStories`), writing is off, so nothing here can be recorded for such a slice.

## Not yet proved

- The Jira requests for versions and for issues by fix version and label are written from memory of Jira Cloud's REST API and have only been run against a stand-in. See [jira-setup.md](jira-setup.md).
- GitHub's comparison of two refs and its merge commit field likewise.
- The JUnit reader has been tried on the shapes Vitest, Jest and Maven Surefire write as remembered, not on a collection of real reports.
- No flag service has been connected: only the recorded adapter exists.
