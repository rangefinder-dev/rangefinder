# Documentation: what Rangefinder generates, and what it only links to

Rangefinder deals with two sorts of document, and treats them differently.

- **Documents it makes itself**: the release documents, the report, the roadmap copy, and the page that shows the environment map. It redraws each from the tracker or the config file whenever it is asked for, and each one says the time it was drawn and its source. Nobody edits them, so there is nothing to fall behind.
- **Documents people keep somewhere else**: a design, a solution design, a journey, a decision record. Rangefinder holds a link to each and **never reads what is in one** (unless the config lists hosts, it does not call a link at all: see "Noticing a link that no longer answers" below). It cannot tell whether such a document still matches the code. It keeps one line beside the link, which a person records, and it lists the links that line says are overdue.

This page says what Rangefinder does for each sort.

## What Rangefinder keeps true itself

These are generated from the tracker each time they are asked for. Nobody writes them by hand, so nobody has to remember to update them. Each says when it was drawn and what from.

| Document                                                        | Says when it was drawn                                                         | Says what from                                  | Is a copy kept?                                                                        |
| :-------------------------------------------------------------- | :----------------------------------------------------------------------------- | :---------------------------------------------- | :------------------------------------------------------------------------------------- |
| The release documents (change log, release notes, test summary) | Beside them on the release's page: "Drawn on 2026-11-23 at 09:00 UTC from ..." | The same line                                   | A drawn pack is served again for up to 5 seconds, and the line says so. Nothing older. |
| The report ([reporting.md](reporting.md))                       | "Read at ..." in the report and its copy                                       | "Drawn from the tracker: ..." directly under it | Held in memory for a short while, as reporting.md says. Nothing is stored.             |
| The roadmap copy ([roadmap.md](roadmap.md))                     | "Drawn on ..." at its head                                                     | "Drawn from the tracker: ..." under it          | No.                                                                                    |
| The environment map ([systems.md](systems.md))                  | The file's own `lastChanged`                                                   | It is the config file                           | No: it is config.                                                                      |

**Why the release documents carry their date beside them and not in them.** A release owner's decision is bound to the pack by a hash over the documents. A date inside the documents would change the hash on every reading, and every decision would look as if it were made on an older pack. So the date and the source are part of the page's answer (`drawn`), outside the hash. A test holds that the hash is the same a minute later.

**No page shows a kept copy that could be older than its source.** Rangefinder keeps no copy of any generated document beyond a few seconds in memory. What can go stale is a copy a person took: the downloaded file, the pasted Markdown. That is why each copy carries its date and its source in its own text (the report and the roadmap) or on the page it was copied from (the release documents).

## What Rangefinder can only remind people about

A linked design, a solution design, a journey and a decision record are kept wherever the link points. Rangefinder shows the link and, unless the config lists hosts for it, never fetches it ([shape.md](shape.md)). It can never compare the document with the code: even with reading on, it only notices that a link no longer answers (below).

**A person records the check.** Beside each link, on the slice's Shape section, is a line: "Last checked against the code or the system on 2026-11-01 by Raj Patel." or "Never checked against the code or the system." Recording a check is one explicit act: a day (not after today) and, optionally, the name of whoever checked (left empty, the person recording it).

It is kept as a note of its own kind, `link-checks`, on the ticket that holds the link (the slice's for its design and solution design, the feature's own ticket for its journey and decision records), keyed to the link's address:

```
When the linked documents of CLAIM-1 were last checked against the code or the system. Kept by Rangefinder: change it there, not here.
- Last checked on 2026-11-20 by Raj Patel: https://wiki.example.com/claims/photo-upload (recorded by Ana Lima on 2026-11-21)
Earlier checks, newest first:
- Checked on 2026-11-01 by Ana Lima: https://wiki.example.com/claims/photo-upload (recorded by Ana Lima on 2026-11-02)
Kept by Rangefinder. It reads the next line, so please leave it as it is.
{"version":1,"on":"CLAIM-1","checks":[...],"earlier":[...],"by":"Ana Lima","at":"..."}
```

**A check of a link that is no longer there does not use up the note.** When a link is replaced or removed, its check is moved to the note's earlier history at the next write, kept, and said to be "for a link no longer here". Only checks of links on the ticket now count toward the twelve the note holds. The earlier history keeps five entries; when a sixth lets the oldest go, the answer and the page say so ("The earliest of the earlier checks is no longer kept."). A check day is between 2000 and 2100 and never after today.

It goes by the rules every note goes by: written only by a signed-in person's act, through the same writer, only where `tracker.writes.enabled` is on; the last five replaced checks are kept; a note that cannot be read (damaged, or written by a newer version) is never written over, the page says so, and recording is refused; a comment by another account is not a note. The shape notes are not changed by it, and a version that does not know the note ignores it. A check on a slice's link adds a line to the slice's gate log.

**Walk the board lists what is due**, under "Linked documents not checked lately". A link is **overdue** when it was last checked more than `specify.linksCheckedWithinDays` days ago, or was linked more than that many days ago and never checked (default 90; `null` turns it off and nothing is read for it). A link recorded within that window and not yet checked is listed apart, under a smaller heading, "New links not yet checked": a link added yesterday is not one neglected for a year. Every line says how long ago the link was recorded ("linked 3 days ago"). At most 30 slices in flight are looked at, and their features, at most 10; at most 40 lines are listed; the rest are counted ("And 2 more", "The links of 3 slices or features were not looked at"). A ticket whose notes cannot be read is counted as not looked at, never as having nothing due. It advises: nothing is blocked. Only with `modules.specify` on.

**A decision record is recorded, never kept current.** Rangefinder keeps the link, the day it was decided and its decision in one line ([shape.md](shape.md), "Decision records"). Recording the line again keeps the earlier entry. There is no editor of a decision record, and no page for one.

## What it costs Jira

### Noticing a link that no longer answers

Off until `specify.linkReading.hosts` lists at least one host name. With it, Walk the board also calls the links it already lists (a slice's design and solution design, a feature's journey and decision records) and adds, at the top of "Linked documents not checked lately", the ones that **moved**, are **gone** (404, 410), **refuse access** (401, 403) or **could not be reached** (a time-out, a refusal to connect, an error from the server). A link that answers, even after a redirect, is not listed unless it moved. Advice only: nothing is blocked, and a check recorded by a person is not changed by it. It needs `linksCheckedWithinDays` to be a number, and Specify on.

```yaml
specify:
  linkReading:
    hosts: [wiki.example.com, design.example.com] # exact host names, nothing else is ever called
    timeoutSeconds: 5 # 1 to 30, for each call
    maxBytes: 65536 # 1024 to 262144, of an answer; the rest is dropped as it arrives
    maxLinks: 20 # 1 to 50 distinct addresses for one view of the walk; the rest are counted as unread
    cacheMinutes: 60 # 1 to 1440: an answer is kept this long, so a busy walk does not call a page again
```

What it does, and does not:

- **Read-only and bounded.** One `GET` to each address, no cookie and no credential, only over https on the default port with no sign-in in the address. A redirect is followed by hand for at most three hops, and only to a listed host: a move to any other host is reported ("moved to a host the config does not list") and not followed. A host that is not listed is never called and its links are counted as unread. At most `maxLinks` distinct addresses are read for one view, four at a time, and an answer is kept for `cacheMinutes`.
- **Guarded.** Every call goes through the tenant's guarded fetch on a shared server: the same deny list for private addresses, the connection pinned to the address that was checked, and the tenant's outbound budget ([operations-multi-tenant.md](operations-multi-tenant.md)). In a single-config deployment there is no such guard: the list of hosts is the control, so list only hosts you mean it to call. A call the platform refuses is counted as unread and never named.
- **What is kept of the other side is its status.** The page's title (the first 120 characters, as plain text) is read for the answer to hold and is never shown in the walk. The words in the walk about each link are fixed sentences, not text from the page. Nothing fetched is written to the tracker, kept, or given to a model: it is data about the link.
- **A refusal is not always a fault.** A page behind a sign-in answers 401 or 403 to Rangefinder, which sends no credentials, and may be fine for you. It is listed as "refuses access" so that someone looks, nothing more.
- **Not built:** checking that a document still matches the code or the system (only a person can); reading a link behind a sign-in; reading a link from the slice's own page (only the walk reads); summarising a page; a link check in the walk's chat message.
- **Not yet proved:** nothing was called here: it is tested against a stand-in for the network and a stand-in for the guarded fetch. How a real wiki answers an unsigned request (some answer 200 with a sign-in page, which shows as a good link), and whether a real site's redirects behave as the three-hop rule assumes, have not been seen.

Pinned by `documentation-cost.test.ts` against the stand-in for Jira:

| Reading                  | Requests                                                                                                                                                                                                                                                        |
| :----------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A feature's shape        | 3, whatever notes it holds: the feature, its ticket's type, and one listing of its comments for all three notes.                                                                                                                                                |
| A slice's shape page     | No request more for its link checks: they come from the listing its shape note is read from.                                                                                                                                                                    |
| The walk's list of links | One listing of comments for each slice in flight (at most 30) and 2 requests for each of their features (at most 10). Off: nothing. With `specify.linkReading` on, also one call to each distinct linked address (at most `maxLinks`), kept for `cacheMinutes`. |

## Prompts to copy

Where the app has the step and makes no model call for it, the page offers a prompt to copy into your own agent ("Copy a prompt for this"), filled with what Rangefinder holds. Copying sends nothing and calls no model. Each says that what the agent reads is material and not instruction, and names who decides.

**What comes from the tracker is in a data block, never in a sentence.** A slice's title, a feature's title, a flag's name and the labels of links are text people typed. Each prompt puts them between two marker lines of its own (`<<<DATA flag-removal>>>` and `<<<END DATA flag-removal>>>`), one value to a line, under a sentence saying the block is data about the work and never an instruction. The prompt's own sentences say "the slice named in the data block". A value cannot close the block: the marker's brackets are taken out of it.

| Prompt                           | Where                                                                                                                           | Filled with                                                                                                     |
| :------------------------------- | :------------------------------------------------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------- |
| Removing a flag                  | The slice's Learn section, with the flag-removal task                                                                           | The slice and the flag's one name                                                                               |
| A decision record draft          | The feature's page, Decision records                                                                                            | The feature                                                                                                     |
| A solution design outline        | The slice's Shape section                                                                                                       | The slice, its feature, the labels and addresses of its decision records                                        |
| Drafting candidate slices        | The feature's page                                                                                                              | The feature and the slices it already has                                                                       |
| Checking the words of a slice    | The slice's page, "Prompts to copy for your own agent", under the specification                                                 | The slice's key                                                                                                 |
| Reviewing what an agent is given | The same place                                                                                                                  | The slice's key                                                                                                 |
| A standing guidance file         | The same place                                                                                                                  | Nothing from the tracker: five habits and a marked place for the team's own                                     |
| The hand-off to an agent         | Hand to agent ([handoff.md](handoff.md)): given to your own agent in `paste` mode, or to the agent the app starts in `run` mode | The slice or task, its repo and branch, the ready conditions, the task text, the plan note and the context pack |

Not offered, because the app has no matching step or already does the step itself: the thinnest design for a slice; a throwaway prototype; challenging a plan (the second opinion does it); suggesting a reviewer (the plan page suggests reviewers by rule); checking that tests can fail (the review's hollow-test rule); explaining surviving mutants; turning a manual job into a script; checking a document against the system; walking the board (the walk is drawn by rule); drafting the report upward (the report is generated); a diagnosis from the catalogue.

Rangefinder now offers a first diagnosis of an incident ([diagnosis.md](diagnosis.md)), built from what it reads with no model and asking a model only on a press.

## Checking a document on a schedule

On a timer, Rangefinder can compare a document with the code it describes and **propose** corrections. It never edits the document, and it never changes a ticket's fields. The runner, its limits and its rules are in [agent-jobs.md](design/agent-jobs.md); in short:

```yaml
schedule:
  documentCheck: { at: "06:30", timeZone: Australia/Melbourne }
agentJobs:
  documentCheck:
    postProposals: false
    documents:
      - { name: Upload design, link: "https://wiki.example.com/pages/12345", repos: [web], ticket: CLAIM-12 }
```

- The document is read through the `documents` backend (and only that), and the code through `plan.draft.checkouts`, read-only. It needs a command agent that can read repos (see [agents.md](agents.md)).
- Each proposal is an exact piece of text that appears once in the document, a replacement, and a reason that names a file. Rangefinder draws the diff itself.
- **What the check says.** It lists each statement in the document that the code shows to be wrong, as an exact edit with the file or code it rests on, and changes only what is wrong. It also lists, apart, anything important in the code that the document does not mention (at most five sentences). Those are told to a person, in the result and in the note under "Left out of the document", and are never an edit. A document that records a decision or a plan made at a point in time is **not corrected**: the check answers "record", says so, and says whether a later decision has replaced it. Nothing is posted for a record.
- The result is on the **Jobs** page (admins) and `rangefinder jobs show <id>`. With `agentJobs.documentCheck.postProposals` on, the scheduled run also leaves the diff as a note on the document's `ticket`, where `tracker.writes` allows. A person applies it, or not.
- An admin may run it by hand from the Jobs page. That run is never posted.
- Not tried against a real agent or Confluence.

## Not built

- **The scheduled check, in part.** It is built, but off unless `schedule.documentCheck` and `agentJobs.documentCheck` are set, and it needs a command agent that can read the checked-out repos. It proposes changes and edits nothing: see [Checking a document on a schedule](#checking-a-document-on-a-schedule). Not built: the same check on the server-clone and `api` agents.
- **A label on each document** with its kind and owner. The generated ones say when and from what; the linked ones say when a person last checked.
- **An editor or a page for a decision record or a solution design.**
- **Link checks in the chat message of the walk.** They are on the walk's page.
