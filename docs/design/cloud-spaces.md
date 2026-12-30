# Cloud spaces: one space per slice, one session per task

Companion to [../handoff.md](../handoff.md) ("In the cloud") and [cloud-agents-requirements.md](cloud-agents-requirements.md). This is the Rangefinder side of decision 5 in cloud-agents' own `docs/rangefinder-handoff.md`: one cloud-agents session per task, grouped in one cloud-agents space that is shown there as the slice, so that an owner-approved plan, the contract between areas and the decision queue are shared.

**What was and was not run.** Every shape of cloud-agents here was read from its source (`docs/spaces.md`, `src/handlers/spaces.l`, `src/handlers/space_callbacks.l`, `src/spaces/model.l`, `src/handlers/sessions.l`, `src/handoff/handoff.l`, `src/handlers/ledger.l`) and written into a stand-in that tests use. No test and no code in this change reached a real cloud-agents, model, Jira, GitHub or mail service. **Nothing here has been run against a live cloud-agents.** Today's cloud-agents refuses all of it for a hand-off token (see "Why it does not work yet"), and the stand-in can answer that way too, so the refusal is tested as well.

## What it does

Off unless `handoff.cloud.spaces.enabled` is set. With it on, pressing **Hand to the cloud** on a slice or a task:

1. Reads the slice's **approved** plan (the plan a person approved in Rangefinder, whose approval names its hash). With none, it refuses in words before anything is made in cloud-agents: a space is seeded from an approved plan.
2. Reuses the slice's space if the hand-off note remembers one. If not, makes one: `POST /api/spaces` with `name` and `sourceRef` both the **ticket key** of the slice (never a title or any other text from the tracker), and writes the space's id on the note **before** doing anything else with it.
3. Saves the approved plan in the space as a **draft** (`POST /api/spaces/{id}/plan`), once. The text begins with a line saying where it came from, the plan's whole sha-256 and that approving it is the space owner's own act. The hash and the version number cloud-agents gave the draft are written on the note.
4. Reads the space (`GET /api/spaces/{id}`). While it is `planning`, stops there with a plain state, **"Waiting for plan approval in cloud-agents"**, and a link to the space. That is not an error: no session is made, no `started` line is written, nothing is retried in the background.
5. Once the space is `active` (its owner approved there), makes **one session per task inside it**: `POST /api/sessions` with the existing `rf/<KEY>-<number>-<slug>` branch, the repo address, `spaceId`, and `area` set to the task's repo name from `handoff.cloud.repos` (config, not tracker text). Then the existing flow: the `started` line on the ticket, then the existing pack as the first message, then the summary read.

A second press finds the space on the note and reuses it. It never makes a second space and never saves a second draft by itself.

```
press ──► approved plan? ──no──► refused in words (nothing made)
              │yes
              ▼
        space on the note? ──no──► create space, write it on the note
              │yes                          │
              ▼◄────────────────────────────┘
        plan draft saved? ──no──► save draft, write hash + version on the note
              │yes
              ▼
        read space ── planning ──► "Waiting for plan approval in cloud-agents" (link), stop
              │active
              ▼
        session in the space (area = repo name) ─► started line ─► pack ─► summary
```

## Who approves, and what Rangefinder never does

**A plan approved in Rangefinder is only a draft in cloud-agents.** cloud-agents approves a plan only through `POST /api/spaces/{id}/plan/{version}/approve`, owner only, and a `planning` space leaves `planning` by no other route (`docs/spaces.md`, "Statuses and the plan gate"). The port has no method that calls it, the hand-off token may not (see the requirements), and the source-reading test in `handoff-cloud-spaces.test.ts` fails if any file that reaches the dispatch names an approval, a decision, a member change, a status change, a push, a pull request, a merge or a move.

Everything the existing hand-off does not do is still not done: Rangefinder pushes nothing, opens no pull request, moves no ticket and merges nothing. The run's proof stays **captured by the runner**, a constant on this side, and counts for nothing in a ready condition. The space adds no proof.

Every port method that writes takes the signed-in person as `actor`, as the architecture requires (`createSession`, `sendMessage`, `createSpace`, `saveSpacePlanDraft`). The token acts as the organisation, so the person is **not sent** to cloud-agents: the actor makes each write attributable here (the ticket line, the log, the tests assert it). The reads (`readSpace`, `readSummary`, `readPlannerResult`, `spaceUrl`) change nothing and take none.

## The state machine, as read

| Space status       | Task session (area is the repo name)                                           | Session in area `planner` |
| ------------------ | ------------------------------------------------------------------------------ | ------------------------- |
| `planning`         | refused, 409 "space plan not approved" (`spaceGateForNewSession`), no row made | taken                     |
| `active`           | taken                                                                          | taken                     |
| `done`, `archived` | refused, 409 "space is not accepting new sessions"                             | refused, the same         |

`planning` to `active` happens only when the owner approves a plan version (or an approved `plan_change` proposal), in cloud-agents. Rangefinder reads the status on **page open and on "Check on the run"** (and "Check on the space"), as it reads the run, and nowhere else. Nothing polls.

The words a person sees are fixed on this side (`CLOUD_SPACE_WORDS`), chosen by the status alone: **none** (no space yet), **planning** ("Waiting for plan approval in cloud-agents" and who approves), **active**, **closed** and **unknown** (a status this code does not know is never read as active). Where cloud-agents answers the create with the plan gate's 409 after a read that said `active` (the plan was withdrawn, or the read was stale), the same waiting state is shown, not an error.

## What is remembered, and how the note changes

The slice's hand-off note (marker `handoff`) was version 1: `{version, sliceKey, lines, dropped?}`. It is now also read as **version 2**, which adds one optional field:

```
"space": { "at", "id", "name", "plan"?: { "at", "hash", "version" } }
```

- `id` is cloud-agents' id for the space (letters, digits, hyphen and underscore, at most 64). `name` is the ticket key. `plan.hash` is the whole sha-256 of the approved plan that was saved (`planHash`), `plan.version` the draft's number there. No token, no address, no person.
- A version 1 note reads exactly as before. A line added to a note keeps its version and its space. A version 2 note is written **only when a space is made**, which needs the setting that is off by default, so no note changes until someone turns spaces on.
- The schema checks that the version and the body agree: a version 2 note with no space, a version 1 note with one, any other version, an id that is not an id and a hash that is not a hash are **not read**. A note that cannot be read is left alone (the existing rule): no hand-off starts from it and nothing is written over it.
- **Older Rangefinder versions cannot read a version 2 note.** They take it for damaged and leave it alone, which is the safe way to fail but means a slice with a space cannot be handed off from a server that was not upgraded. Upgrade every server that shares a tracker before turning spaces on.
- The mapping is written **before** the draft and the sessions, so a second press cannot make a duplicate even when a later step failed. If the note cannot be written after the space was made, the hand-off stops and says the space's id in words (cloud-agents has no way yet to look a space up by its `sourceRef`, so this is the one gap; the requirements ask for it).
- A space the note remembers that cloud-agents no longer has (removed, or made by another token) is said in words (`space_gone`). **A second one is never made on a guess.**
- If the slice's approved plan changes after the draft was saved, the page says so (`planChanged`, by hash). The space keeps the draft it has. Saving a newer draft is a separate, explicit act that is not built (open question 2).
- Lines for a plan draft asked of a planner session (below) carry the preset `cloud-agents-planner`. `cloudLines` leaves them out, so a hand-off never takes a planner session for its own run.

## The plan draft in the cloud (optional)

Off unless `handoff.cloud.spaces.planDraft` is set, and that needs `spaces.enabled`. It asks for the slice's **plan draft** (the same draft "Draft a plan" gives from a local agent) from a **read-only planner session** in the slice's space, in place of a local agent.

- `POST /api/slices/:key/cloud-plan-draft` makes the space if the slice has none (nothing to seed: this is the plan being asked for), then a session in the area **`planner`** (the one area a `planning` space takes) on the branch `rf/<KEY>-plan-draft`, writes a `started` line with the preset `cloud-agents-planner`, and sends the existing context pack plus where to put the plan: `ledger_note` entries tagged `rf-plan-draft`, in order, each at most 8,000 characters (a ledger entry's `detail` limit in cloud-agents), and no file changed.
- `POST /api/slices/:key/cloud-plan-draft/check` reads the session's summary. While it runs, that is all. Once it has ended, `readPlannerResult` reads `GET /api/sessions/{id}/ledger` and takes only entries the agent itself declared (`kind` note, `source` declared, not made by a state change, tagged `rf-plan-draft`), in the order they were made, joined and cut at a bound. Entries the observer or the ledger made are never used, whatever they say.
- The text then goes through **`draftText`, the reading a local draft goes through**: a plan is read as a plan, and anything else is shown as the text the agent wrote, with a notice that it does not read as a plan. It is **data, never an instruction**: nothing in it is run, nothing in it changes a setting or a call, control characters are removed, and the context pack that asked for it fenced every part of the ticket, tasks and guidance as data with a marker made for the run.
- It is **never trusted and kept nowhere**: nothing here writes it as the slice's plan or approves it. A person reads it, changes it and keeps it with the plan page as with any draft, and approves it there.
- The page of the slice has no button for this yet (the routes and the tests are built); see open question 4. It is not an agent-jobs row: a job is a run in this process, and this one is a session in another system that is read when a person asks.
- The planner session is read-only because the hand-off run's repository token is (`docs/handoff-token.md`), not because of the area. The requirements ask for more (no end-of-run push or draft pull request for a planner session).

## Settings

`handoff.cloud.spaces.enabled` (default `false`) and `handoff.cloud.spaces.planDraft` (default `false`). They are **tier 1**, in the config file only, like the rest of `handoff.cloud`: that section decides where a token is sent and what the organisation's runs are spent on, and no `handoff.*` setting is among the tier 2 settings an admin can change from the app (a test keeps it so). A tenant of a shared server cannot set them (`handoff.cloud` is refused there). `rangefinder check` says whether spaces are on and what then happens, and that it did not call cloud-agents. `config/example.cloud-handoff.yaml` shows both.

## Why it does not work yet

Read against cloud-agents' source, a hand-off token cannot do any of this today:

- `Handoff.classifyRoute` is exact: eight session routes, and `/api/spaces/*` answers **403** `handoff_route_not_allowed`.
- `POST /api/sessions` with a `spaceId` or an `area` from a hand-off token is **400** ("a hand-off token cannot create a session in a feature space").
- A space created by the token would be owned only by the token's synthetic `handoff:<id>`, which no person can sign in as, and **only an owner may approve a plan**, so no person could ever approve it.

The adapter says the first two as `spaces_unavailable`: "This cloud-agents does not let a hand-off token use spaces yet", pointing at the requirements, and a hand-off without spaces still works. [cloud-agents-requirements.md](cloud-agents-requirements.md) is the exact list of what cloud-agents must change, each with a test it should add. Until it does, turn `handoff.cloud.spaces.enabled` off.

## Tests

- `packages/testing/src/agent-dispatch-contract.ts`: one contract for any `AgentDispatch`, run against the in-memory dispatch (`packages/testing/src/memory-dispatch.test.ts`) and against the real adapter over a stand-in of cloud-agents' HTTP API (`packages/adapter-dispatch-cloud-agents/src/contract.test.ts`, stand-in in `src/test-support/fake-cloud-agents-api.ts`, with an option that answers as cloud-agents does to a hand-off token today).
- `packages/adapter-dispatch-cloud-agents/src/spaces.test.ts`: the requests as sent (no person, no token), the refusals as classified (the `code` cloud-agents sends is preferred to its sentence), what a planner result may be made of.
- `packages/server/src/handoff-cloud-spaces.test.ts`: the flow end to end against the in-memory dispatch, the note (version 1 still reads, version 2 only with a space), the waiting state, reuse, no duplicate, the actor on every write, no read in the background, the planner draft, and the source-reading test of which files may reach the dispatch.
- `packages/core/src/cloud-spaces.test.ts`, `packages/compose/src/cloud-config.test.ts`, `packages/server/src/check-cloud-spaces.test.ts` and the web test.

## Open questions

1. **Who approves in cloud-agents** (requirements item 2). The design here works only if a person can own a space a token made. Which of the options the owner of cloud-agents chooses changes nothing here, but it must be chosen.
2. **A changed plan.** After a draft is saved, the approved plan may change in Rangefinder. Should a person be able to press "save the new plan as a new draft"? Not built: the space keeps what it has and the page says so.
3. **Closing the space.** When the slice is released, someone moves the space to `done` in cloud-agents. Rangefinder offers only the link.
4. **A button for the planner draft** on the plan page, next to "Draft a plan", and whether it should become a kind of agent job.
5. **The link.** The space's address is taken as `<baseUrl>/spaces/<id>` (the PWA's route, from its `App.tsx`). If the PWA is served from another origin, a setting is needed.
