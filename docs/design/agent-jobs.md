# Agent jobs: start a run, leave, collect it later

Companion to [design.md](design.md) and [roadmap.md](roadmap.md). Nothing here has been run against a real model, agent, Jira or Confluence: every test uses a stand-in. The real agent presets stay untried, as [agents.md](../agents.md) says.

## Why

Three things Rangefinder could not do shared one need: start a run of a model or an agent, go away, and collect what it found afterwards.

1. The plan check's **model pass** could only be run from the command line (`rangefinder plan check`).
2. **Starting a draft and collecting it later** was not built. A browser, or a proxy in between, may drop a response it has waited about five minutes for, and the draft is then lost.
3. **A document compared with the code on a schedule**, with a proposed correction, needs a run started by a timer, with nobody there to wait.

## What a job is

A job is one run of a model or an agent, kept as a row in the store (`agent_jobs`, one store per organisation on a shared server, so one organisation never sees another's). The store is needed: there is no in-memory fallback, because a job that cannot survive a page reload is no use to the person who left.

| Kind                    | What it does                                                                                                                                                      | Started from                               |
| :---------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------- |
| `plan-model-pass`       | The plan check's model pass on the plan kept on a slice. Only the model's own findings are kept.                                                                  | The slice's page, `POST /api/jobs`         |
| `plan-draft`            | The same draft as "Draft a plan", kept as text to read later.                                                                                                     | The slice's page, `POST /api/jobs`         |
| `solution-design-draft` | A first draft of a solution design from the slice, its feature and the labels and addresses of its decision records. Kept as text in the job and written nowhere. | The slice's page, `POST /api/jobs`         |
| `document-check`        | Compares one configured document with the code and proposes exact changes.                                                                                        | The schedule, or an admin on the Jobs page |

A job's states are `queued`, `running`, `done`, `failed` and `cancelled`. A finished job never moves again.

### What a record holds

- The kind and the subject (a slice key, or the document's name from the file), the state, when it was made, started and finished.
- Who asked: the person's name as it was then, and a hash of their id for counting. A job the schedule started says so.
- One fixed sentence saying why it failed or was cancelled. Never an error message from a model or an agent: the fuller cause goes to the server's log.
- The result: what the job found, as JSON, up to 1,000,000 characters.
- Which server process owns it (below).

**Nothing secret is stored.** No prompt, no token, no key, no environment variable's value. A secret is named by the environment variable only. What a model or agent returns is stored as data and shown as text: it is never read as an instruction to Rangefinder, and a planted marker in a document or a plan is refused like any other answer that does not carry the marker issued for that run.

A draft is the one result that holds text a person wrote or an agent produced about their code (up to 200,000 characters). It is kept until retention ends, then removed with the rest of the record.

## Running

- **Bounded concurrency.** `agentJobs.maxConcurrent` (default 2, at most 4, tier 2) jobs run at once; the rest wait their turn, in the order they were asked for.
- **Bounded backlog.** `agentJobs.maxActive` (default 10, tier 1): a job asked for while that many wait or run is refused, not queued.
- **Budgets per organisation.** Every job that calls a model calls it through the same wrapper as every other call (`deps.agent`), so a platform organisation's model-call budget (`limits.ts`) is spent by jobs exactly as by anything else. Beside it, `agentJobs.limits` counts the jobs one person (`perPersonPerDay`, default 20) and everyone together (`perDay`, default 100) may start in a UTC day, in the store's `usage` table. A scheduled job counts against everyone, not against a person. A job cancelled while it waits does not give its count back: a simplification.
- **One at a time per subject.** A second job of the same kind on the same slice or document is refused while one waits or runs, so a double press starts one run.
- **Timeout.** `agentJobs.timeoutSeconds` (default 1800, tier 1) stops a run that goes on too long and marks it failed.
- **Pause.** `agentJobs.paused` (tier 2) refuses every new job, the schedule's included. What is running is let finish.
- **Preflight.** Before a job is queued, the server checks what it checks for the same thing run in the foreground: the slice exists, a plan is kept, a model or agent is configured, drafting is available. A job that could not run is refused at once with the reason, not queued to fail.

### Cancel

The page's and the command line's **Cancel** do the same. A waiting job is cancelled at once. A running job is stopped: the server aborts the run through an `AbortSignal` that the model and agent adapters pass on (`AgentRequest.signal`: the API adapter aborts its request, the command adapter stops its process). Whatever it found is thrown away. A cancel asked for from the command line (a different process from the server) is written to the record, and the server looks for it every two seconds.

### Retention

Finished jobs, and what they found, are kept for `agentJobs.retentionDays` (default 14, tier 2). The server removes older ones when it starts and each time a job is started, and keeps at most 500 finished records in all.

### Restart

A job is owned by the server process that started it. When a server starts, every job that is `queued` or `running` and belongs to another process is marked `failed` with a fixed sentence saying the server stopped or restarted and the job was **not run again**. A job is never retried silently: a person starts it again if it is still wanted.

This assumes one server process per store. With several processes over one store (clustering), a starting process would wrongly fail another's running job; that needs a heartbeat on each running job. The table is in the Postgres store too (the same columns), but nothing has run jobs from two processes over one Postgres schema: that is not built, and it is the first thing to do before running several processes ([clustering.md](clustering.md)).

## Who may do what

- Any signed-in person may start `plan-model-pass` and `plan-draft` on a slice, and see and cancel their own jobs. Starting is refused where the same thing is refused in the foreground (no plan, drafting not available, a person's own limit).
- An **admin** sees every job (`/jobs`), may cancel any, and may start a `document-check` by hand. With local identity every person is an admin.
- A local draft starts an agent on the machine that runs Rangefinder, so `plan-draft` jobs answer to loopback host names only, as the draft route does. A server that clones repos itself (`plan.serverDraft`) has no such limit.
- Where the tracker's writes are off, jobs still run: none of the three kinds writes except the scheduled document check's optional note, and that one also needs the tracker's writes on.

## The scheduled document check

```yaml
schedule:
  documentCheck: { at: "06:30", days: [mon, tue, wed, thu, fri], timeZone: Australia/Melbourne }
agentJobs:
  documentCheck:
    postProposals: false # tier 2: leave the proposal as a note
    documents:
      - name: Upload design
        link: https://wiki.example.com/pages/12345
        repos: [web, api] # names from plan.draft.checkouts
        ticket: CLAIM-12 # optional: where a proposal may be posted
```

At each due time the schedule starts one `document-check` job for each document. A job:

1. Reads the document through the documents backend (`documents`), so the link must be one that backend may read, in a space it allows. Rangefinder fetches a link from nowhere else.
2. Gives a read-only agent the document's text, fenced as data, and the checkouts of the repos it names (`plan.draft.checkouts`), and asks it to say, with a reason that names a file, which sentences no longer match the code and what each should say.
3. Reads the answer only if it carries the marker issued for the run. Each proposed change must name text that appears **once** in the document, may not overlap another, and there are at most 10. A change that cannot be held against the document is dropped and counted.
4. Draws the diff itself, from the document and the changes. The model's own picture of a change is never shown.

The result is `matches` (nothing proposed) or `proposals`. It is shown on the Jobs page, to admins, with the diff.

**It is a suggestion and edits nothing.** Rangefinder never writes to a document. A person reads the diff and applies it. Where `agentJobs.documentCheck.postProposals` is on (tier 2, off by default), the **scheduled** run also leaves the same text as one note on the document's `ticket`, replacing its own earlier note for that document, only where `tracker.writes` allows. A check an admin starts by hand is never posted.

> One departure from the rule that Rangefinder writes only as a signed-in person's explicit act: the scheduled note is written by a fixed system actor named "Rangefinder (scheduled document check)", through the same service credential the other notes use, because no person is present at the due time. It is opt-in by an admin, says in its own words that it is a suggestion, and changes no ticket field. A deployment that does not want it leaves `postProposals` off, and the result is still on the Jobs page.

The check works only where `plan.draft.checkouts` and an agent that can read repos (`explore`) are configured: a command agent on the machine that has the checkouts. The server-clone and `api` agents cannot yet read repos this way.

## Where it appears

- **The slice's page**, under the plan: **Run the model pass** (where a plan is kept), **Start a draft and see it later**, how many more runs this person may start today, and the slice's jobs with **Cancel** and **Show what it found**. A finished draft is shown in a read-only box with a copy button; it is not put in the plan box for you.
- **Jobs** in the menu, for an admin: every job, **Check a document now**, **Cancel**.
- **The command line**: `rangefinder jobs list`, `rangefinder jobs show <id>`, `rangefinder jobs cancel <id>` (an id may be shortened to its first four or more characters; `--json` for a list). It reads the store directly; cancel works while the server runs.

## Settings

| Setting                                                                                                | Tier | Meaning                                                                           |
| :----------------------------------------------------------------------------------------------------- | :--- | :-------------------------------------------------------------------------------- |
| `agentJobs.maxConcurrent`                                                                              | 2    | Jobs that run at once (1 to 4).                                                   |
| `agentJobs.retentionDays`                                                                              | 2    | Days finished jobs are kept (1 to 90).                                            |
| `agentJobs.paused`                                                                                     | 2    | Refuse new jobs.                                                                  |
| `agentJobs.documentCheck.postProposals`                                                                | 2    | Let the scheduled check leave its proposal as a note.                             |
| `agentJobs.maxActive`, `timeoutSeconds`, `limits`, `documentCheck.documents`, `schedule.documentCheck` | 1    | The bounds on cost, and where documents and code are read from, stay in the file. |

## Not built

- A heartbeat, so that several server processes can share one store.
- Retrying a failed job. It is deliberate that none is retried.
- A document check on the server-clone or `api` agents.
- Checking a document by hand from its own page; an admin names it on the Jobs page.
- Putting a finished draft into the plan box from the Jobs list (a person copies it).
- Proof against a real agent, a real model, Confluence or Jira. The note's shape on Jira is written from memory of its API and is unverified.
