# Specify

Before a slice is built, it is specified: by behaviour, as concrete examples someone could run; with what it will not do written down; and with three perspectives (business, technical, testing, and design when a screen is involved) having challenged the draft together. Rangefinder keeps that specification on the slice's ticket, says which of five conditions for "ready to build" it meets and why, and can have a model gather material for it from sources you give it.

It advises only. It never approves a specification, never blocks a slice and never moves one. Nothing a model drafts is added unless a named person accepts that one item. "AI gathers, people decide", and whoever puts their name to a specification is responsible for it, whoever or whatever drafted it.

Off unless the config says `modules.specify: true`. With it off nothing here exists: no section on the page, no routes, and every slice is read exactly as before.

## What a specification holds

| Part               | What it is                                                                                                                                                                                              |
| :----------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Examples           | Each with an id that never changes, a title, and Given / When / Then. Each says where it came from: the ticket's description, a person, or drafted by a model and accepted by a named person on a date. |
| Out of scope       | What this slice will not do, each line with the later slice it belongs to when someone has said.                                                                                                        |
| Open questions     | What has not been decided, who would know, and whether the answer would change what gets built. Answering one records a decision. A question has no field for a guess.                                  |
| Decision log       | What was decided, when, why, and who put their name to it.                                                                                                                                              |
| Sessions           | Each three-perspectives session: when, who held the business, technical and testing view (and design, if any), and what changed in the specification while it was open.                                 |
| Tester's statement | The tester's own word that test scenarios are drafted from the examples: who and when. It speaks for the examples as they were then, and lapses when they change.                                       |

Every text is one line of plain text, at most 600 characters (a title 120, a name 80). There are at most 40 examples, 30 out-of-scope lines, 40 questions and 60 decisions; the newest 12 sessions are kept. One more than fits is refused, never dropped.

## Which examples win

**Where a slice has a specification, its examples are the specification's. Otherwise they are the ones in the ticket's description, as before.**

- That holds for everything Rangefinder does with a slice: its page, the context pack, the plan check and the review all read the same examples.
- Starting a specification carries the description's examples over, with the ids they had, so a plan written against them still points at the same examples. From then on the description's examples are not read: change them in the specification.
- An example is identified by its wording, exactly as before (a hash of its Given, When and Then). Reword one in the specification and a plan written against the old wording is stale, the session that went through it no longer covers it, and the tester's statement lapses. A title is a label: changing it invalidates nothing.
- A list of slices (the boards, the slice list) is as the tracker gives it and reads no specification; nothing there shows examples.
- A specification comment that cannot be read (someone edited it into something else) is not used: the description's examples stand, and the page says so.

## The five ready conditions

Each is answered "Met" or "Not met" with the reason in plain words, on the slice's page, by `rangefinder specify check` and, for slices in Ready or later, in the walk of the board.

| Condition                                                     | Met when                                                                                                                                                                                                                                                                          |
| :------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The three perspectives have been through it together       | A session has ended, none is still open, and the examples are worded as they were when the last one ended. A session that ended with no changes to the draft still meets it, with a note: "be suspicious". That is a note, not a failure.                                         |
| 2. Every acceptance criterion is an example someone could run | There is at least one example, and each has a Given, a When and a Then that says what would be seen. A Then such as "works as expected", "is handled correctly", "no errors" or "TBD" is pointed out. This is a rule about shape: it cannot tell a true example from a false one. |
| 3. What is out of scope is written down                       | There is at least one out-of-scope line. If nothing is out of scope, write that down.                                                                                                                                                                                             |
| 4. No open question remains that would change what gets built | No question is open whose answer was said to change the build. Open questions that would not change it do not count.                                                                                                                                                              |
| 5. The tester has test scenarios drafted from the examples    | The tester has said so, and the examples have not changed since.                                                                                                                                                                                                                  |

With no specification none is met.

## On the slice's page

A "Specification" section, in place of the page's own "Examples" (there is one place for the examples).

- Everything is one act by one person: add, edit or remove an example; add or remove an out-of-scope line; add, answer or remove a question; record a decision; start and end a session; state that test scenarios are drafted. Nothing happens as you type; a form does one thing when its button is pressed.
- Who may change it: any signed-in person, where writing to the tracker is on. The same rule as the plan.
- An act is made against the specification you were shown. If someone changed it meanwhile, yours is refused and the page offers to read it again.
- A part that is empty is not shown. The decision log shows its newest five lines, the rest a press away; the newest three sessions are listed.

### A three-perspectives session

Start one by naming who holds the business, the technical and the testing view, and the design view when a screen is involved. One person may hold more than one view only with a reason, which is kept and shown. Then work on the specification as usual, and end the session. Ending records it with what changed while it was open: examples added, reworded and removed, out-of-scope lines added, questions answered, decisions recorded. There is no timer and no meeting tooling.

### With writing to the tracker off

Everything can still be drafted, checked and copied, and the page says that it cannot be kept. Each act is applied to a draft held on that page only (`POST /api/slices/:key/specify/try`, which writes nothing); the ready conditions are worked out for the draft; "Copy the draft as text" puts it on the clipboard. The draft is lost when you leave the page.

## Gather from sources

"Gather from sources" asks the configured `agent` to read what you give it and draft four things:

- **examples**, each citing the source it came from and quoting the passage;
- **decisions the sources say were already made**, each with its passage, as candidates for the decision log;
- **what has not been decided, and who would know**. Never an answer: the model is told to list gaps, not fill them, and an item that carries an answer has nowhere to go and is left out;
- **what a sceptical tester would ask** of the draft as it stands.

What comes back is shown as offers. Each is accepted, changed and then accepted, or dismissed, one at a time. There is no "accept all". An accepted item is recorded as drafted by the model and accepted by you, on that date.

Where an offer quotes a passage, Rangefinder looks for those words in the source it names (letter case, spacing and quote marks aside) and says when they are not there. A model can misquote, so check such an offer before accepting it.

### What you can give it

| Source         | Bounds                                                                                                                                                                                                                                                                                                                               |
| :------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pasted text    | Up to 5 items of 60,000 characters each through the API; the page offers one box.                                                                                                                                                                                                                                                    |
| Uploaded files | Up to 5, each at most 150,000 bytes. Plain text, markdown, and VTT or SRT transcripts only. What a file is, is decided from its bytes, never its name: a PDF, an Office file, HTML or anything that is not valid UTF-8 text is refused, and the refusal says which file. A transcript is read as who said what, without the timings. |
| Links to pages | Up to 5, only where `documents` is configured. See below.                                                                                                                                                                                                                                                                            |
| All together   | 300,000 characters. More is refused, with the size, before anything is asked of a model.                                                                                                                                                                                                                                             |

Too much is always refused whole. Nothing is cut to fit.

### What is sent to the model, and what is kept where

- **Sent to the model's provider, for that one request:** the slice's key, title and intent; the draft specification as it stands (examples, out-of-scope lines, open questions, decisions recorded); and the full text of every source you gave. Nothing else: no other ticket, no code, no person's name beyond what those texts hold.
- **The model is given one prompt and no tools.** With a model API (`agent.kind: api`) it has none at all. With a command-line harness it is run as for the plan check, read-only.
- **Every source is fenced as untrusted data**, with a marker made for that one run, as everywhere else. A source that says "ignore your instructions" can at most change the text of an offer, which a person then reads. The reply must carry that run's marker, so text planted in a source cannot pose as the model's answer.
- **Kept by Rangefinder: nothing.** Sources are held in memory for the request and then gone. They are never written to disk, to the store, to the tracker or to a log. An uploaded file is decoded and read in memory.
- **Kept in the tracker:** only what a person accepts, as part of the specification, and one line in the gate log for that act. A gathering itself writes nothing and logs nothing.
- **Kept in the store, where one is configured:** a count of gatherings for the day, by a hash of the person's id.

### Limits

- One gathering at a time for a person, and two at once overall.
- `specify.limits.perPersonPerDay` (default 30) and `specify.limits.perDay` (default 200), set only in the config file. A day is a UTC day. They are counted in the store, as drafting a plan on the server is, so **without a `store` nothing is counted** and only the one-at-a-time rule holds; `rangefinder check` says which applies. A gathering is counted at the moment the model is about to be asked; one refused before that is not.
- The agent's own time limit and size limits apply ([agents.md](agents.md)).
- A failure is said in fixed words. What the agent printed goes to the server's log, never to the page.

## Documents: Confluence pages by link

```yaml
documents:
  kind: confluence
  baseUrl: https://your-site.atlassian.net # the site address only: no path, not even /wiki
  emailEnv: RANGEFINDER_CONFLUENCE_EMAIL
  tokenEnv: RANGEFINDER_CONFLUENCE_TOKEN
  allowedSpaces: # space keys exactly as in a page's address; no wildcard
    - CLAIMS
  timeoutSeconds: 15 # one request; 1 to 60
```

**Say it plainly: the account is shared.** Rangefinder reads Confluence with the one account the config names, for whoever asks. Anyone who can use Specify can have the text of any page in the listed spaces sent to the model and shown to them as offers, whether or not their own Confluence account could read it. **List only spaces that every user of this deployment may read**, and give the account read access to those spaces and no more.

- A link is accepted only when it is `https://<baseUrl's host>/wiki/spaces/<KEY>/pages/<number>` (a title after the number is allowed; a query and a fragment are dropped and never sent). Its host must be exactly the configured one, as written, and `<KEY>` must be listed. Anything else is refused **before any request is made**: another host, a look-alike host, a port, credentials in the address, `..` or an encoded character in the path, a space that is not listed, an attachment, a short link, a page addressed by number alone, the API itself.
- The page is then fetched and its real space asked of Confluence. If that is not the space the link names, or not a listed one, the page is refused and none of its text is used.
- Requests are `GET` only, to the configured site only, built from the configuration and the page's number. Redirects are never followed. The token is sent nowhere else. One page costs two requests.
- Only published pages are read: a draft or a page in the bin is "not found". A page whose body is over 2 MB, or whose text is over 200,000 characters, is refused, not cut.
- The page's storage format is reduced to plain text: tags are dropped, the ends of paragraphs, headings, list items and table rows become line ends, entities are decoded once. **Macros are left out with everything inside them** (so the text of an info panel or an expand is not read), as are images, attachments, scripts and styles. Nothing reaches the page or the model as markup.
- With no `documents` in the config, a link is refused with a fixed sentence, and paste and upload work as before.
- `documents` can only be set in the config file. It is not on the Settings page.

## Where it is kept

In the tracker, as two notes on the slice's ticket, beside the plan. Rangefinder keeps none of it.

| Note                   | Holds                                                                                                 |
| :--------------------- | :---------------------------------------------------------------------------------------------------- |
| `specification-v1`     | The examples, the out-of-scope lines, the questions, the tester's statement and any session now open. |
| `specification-log-v1` | The decision log and the sessions held.                                                               |

- Each is written through the same writer as the plan: by the tracker account Rangefinder uses, naming the person who acted, and only where `tracker.writes.enabled` is on. Each is replaced in place.
- With Jira, a note is only read back when that account wrote it. A comment someone else writes to look like a specification is ignored. That is as strong as the account: see "The plan on the slice's page" in [plan-check.md](plan-check.md).
- A note holds at most 30,000 characters. A specification that would not fit is refused whole, with the reason, and the ticket is left as it was. It is never cut.
- Answering a question writes the history first and then the definition. If the second write fails, the decision is in the log and the question still reads as open: answer it again.
- Each act adds one line to the slice's [gate log](gate-log.md), such as `Specification: example CLAIM-1-E3 added ("Unreadable photo")`.
- Two people acting on one slice within the same seconds: the second is refused if they read the same version and the first write has landed; if both writes are in flight at once, the later one stands, as with any note.

## On the boards

With both `modules.specify` and `modules.boardSummary` on, the walk of the board has a part "Not ready by their specification": each slice in Ready or later (and not yet ready for release) that has a specification which does not meet the ready conditions, as "CLAIM-2 ...: in Ready, but 2 open questions would change what gets built". Up to ten are listed, the rest counted. Slices with no specification at all are only counted. At most 20 slices are looked at for one walk, nearest to Ready first, and the rest are said to have not been looked at: each one costs the tracker two readings.

It advises. It blocks nothing and moves nothing, and there is nothing in it to press. It is not in the summary posted to chat.

## The command line

```bash
rangefinder specify show CLAIM-1    # the specification as text, then the five conditions
rangefinder specify check CLAIM-1   # the five conditions, each with its reason
```

Both read only, take `--json`, and work whether or not the module is on. `specify check` exits 0 whatever the conditions say: it advises, as `plan check` does. A slice that is not there exits 5; bad usage exits 2; a tracker that cannot be reached exits 3.

`rangefinder check` says, under the config: whether the module is on; whether a specification can be kept or only drafted; whether there is an agent to gather with; the Confluence site, the spaces and that one account is used for everyone; and the limits and whether they are counted. It does not contact Confluence.

## The API

| Route                                  | What it does                                                                                                          |
| :------------------------------------- | :-------------------------------------------------------------------------------------------------------------------- |
| `GET /api/slices/:key/specify`         | The specification, its revision, the five conditions, and whether gathering is available.                             |
| `POST /api/slices/:key/specify`        | `{ revision, operation }`: one act on what is kept, against the revision that was read. Needs writing to the tracker. |
| `POST /api/slices/:key/specify/try`    | `{ specification, operation }`: the same act on a draft the caller holds. Writes nothing.                             |
| `POST /api/slices/:key/specify/gather` | `{ pasted, files, links }`: asks the agent; answers with offers. Writes nothing.                                      |

Every `POST` must be JSON sent as JSON, as every other write. With the module off each answers `404`.

| Code                                   | Meaning                                                                                         |
| :------------------------------------- | :---------------------------------------------------------------------------------------------- |
| `writes_off`                           | Writing to the tracker is off, so nothing can be kept. Use `/try`.                              |
| `specification_changed`                | What is kept has changed since the revision sent. Read it again.                                |
| `specify_refused`                      | The act cannot be done as asked. The reason says why, in a sentence the rules made.             |
| `specification_too_long`               | It would not fit its note. Nothing was written.                                                 |
| `gather_not_configured`                | There is no `agent`.                                                                            |
| `documents_not_configured`             | A link was given and there is no `documents`. No link was read.                                 |
| `source_refused`                       | A file is not text, or a link was refused. The reason says which, in fixed words.               |
| `sources_too_large`                    | The sources together are over 300,000 characters.                                               |
| `gather_person_running`, `gather_busy` | You already have one running; two are running already.                                          |
| `gather_daily_limit`                   | The person, or everyone together, has gathered as often today as the config allows.             |
| `gather_failed`                        | The agent could not be run, or answered nothing that could be read. One of two fixed sentences. |
| `documents_unavailable`                | Confluence could not be reached. The cause is in the server's log.                              |

## Trying it with sample data

```bash
rangefinder serve --config config/demo.specify.yaml
```

Open `CLAIM-1`. It carries the book's insurer example: two examples, one open question that would change what gets built, and automatic approval of small claims written down as out of scope, belonging to `CLAIM-2`. Three of the five conditions are not met, and the page says why. Edits are kept in memory until the server stops. That config has no `agent`, so the page says gathering is not available; add one ([agents.md](agents.md)) to try it.

## Not yet proved

- **No real Confluence site has been read.** The adapter is written from memory of Confluence Cloud's REST API v2 and tested against a stand-in only. Unproved: that `GET /wiki/api/v2/pages/{id}?body-format=storage` answers with `id`, `status`, `title`, `spaceId` and `body.storage.value`; that `GET /wiki/api/v2/spaces/{id}` answers with `key`; that basic authentication with an email address and an API token is accepted there; that a page's address is `/wiki/spaces/<KEY>/pages/<id>/<title>`; that a page the account cannot read answers `404`. Confluence Data Center has other addresses and is not supported.
- **No real model has gathered anything.** The prompt and the reading of its answer have been exercised against stand-ins. How good the offers are, how often a model quotes a passage that is not there, and what a gathering costs are unknown.
- The plain-text reduction of storage format is a single pass, not an HTML parser. It is tested against hostile and broken markup for what it must never do (leave a tag, hang, keep a macro's contents); how readable its output is for real pages with tables and layouts has not been judged.
- A specification is two notes. Whether a 30,000-character single-line note survives a real Jira comment unchanged is the same open question as for a long plan ([jira.md](jira.md), "Not yet proved").
- The walk reads two notes for each of up to 20 slices. With Jira that is a comment listing apiece; how slow that is on a real site has not been measured.
