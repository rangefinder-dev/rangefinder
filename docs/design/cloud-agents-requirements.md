# What cloud-agents must change for cloud spaces

A list for the owner of cloud-agents. Rangefinder's side is built ([cloud-spaces.md](cloud-spaces.md)); this is exactly what its other half needs, **derived from reading the cloud-agents source** (`docs/rangefinder-handoff.md`, `docs/handoff-token.md`, `docs/spaces.md`, `docs/vocabulary.md`, `docs/runner-credentials.md`, `src/handoff/handoff.l`, `src/handlers/handoff.l`, `src/handlers/spaces.l`, `src/handlers/space_callbacks.l`, `src/handlers/sessions.l`, `src/handlers/ledger.l`, `src/spaces/model.l`, `src/pgstore/spaces.l`, `src/pg/schema.l`, `src/docker_manager.l`). **Nothing here was run.** File and function names are as read; line numbers drift, so each item also says what to search for.

Rangefinder is a lens: it asks as an organisation (the `rf_` token), writes only a plan **draft**, and never approves, decides, adds a member, changes a status, pushes, opens a pull request, moves a ticket or merges. Every "must stay refused" below keeps that true on cloud-agents' side too, so the rule does not rest on Rangefinder alone.

Each item: where, how it behaves now, what is wanted, a test cloud-agents should add. Items 1 to 4 are blocking: without them no person can ever approve a plan, so a space never leaves `planning`.

---

## A. The token and its routes

### 1. The route allowlist refuses spaces

- **Where.** `CloudAgents.Handoff.classifyRoute` (`src/handoff/handoff.l`), `HandoffRoute` and `startsWork`; the refusal in `requestRefusal` (`src/handlers/handoff.l`); the table in `docs/handoff-token.md` "Routes it may call".
- **Now.** Exactly eight routes. Every `/api/spaces/*` request answers **403**, code `handoff_route_not_allowed`.
- **Wanted.** Add exactly these, matched by exact method and path, ids of 1 to 64 of `A-Za-z0-9_-` (a space id is a UUID and fits):

  | Route                                            | Why                                                                                      |
  | ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
  | `POST /api/spaces`                               | make the slice's space                                                                   |
  | `GET /api/spaces/{id}`                           | read its status                                                                          |
  | `POST /api/spaces/{id}/plan`                     | save a plan **draft**                                                                    |
  | `GET /api/spaces/{id}/plan-status` (new, item 9) | read the plan's state without every version's text                                       |
  | `GET /api/spaces/{id}/sessions`                  | list the sessions in the space (optional for Rangefinder, wanted by the owner's request) |
  | `GET /api/spaces?sourceRef={key}` (new, item 7)  | find a space again, so a lost note does not make a duplicate                             |
  | `POST /api/sessions` with `spaceId` and `area`   | already a route; only the refusal in item 3 changes                                      |

  **Must stay refused** (403 `handoff_route_not_allowed`, recorded as now): `POST /api/spaces/{id}/plan/{version}/approve`; `POST /api/spaces/{id}/proposals/{pid}/decide` and `.../withdraw`; `POST /api/spaces/{id}/members`, `DELETE .../members/{userId}`, `POST .../members/{userId}/role`; `POST /api/spaces/{id}/status`; `POST /api/spaces/{id}/sessions` (attach); `POST .../sessions/{sid}/pause` and `.../redirect`; `GET .../needs-you`, `GET .../proposals`, `GET .../contract` and the space transcript route (not needed; keep the surface small); `GET /api/spaces` without the `sourceRef` filter (a token must not list every space of the organisation).
  Add `POST /api/spaces` and `POST /api/spaces/{id}/plan` to `startsWork`, so a freeze (kill switch, the minter's user freeze) refuses them as it refuses a new session.
- **Test.** In `tests/handoff_tests.l`: a table of every route above classified as allowed, with its method; a table of each "must stay refused" route classified as `HtNone`; wrong method, trailing slash, extra segment, id with `..` or `.` all `HtNone`. In `tests/handoff_admission_tests.l`: `requestRefusal` answers 403 with code `handoff_route_not_allowed` for each refused route and 403 `frozen` for create-space and save-plan while the organisation is frozen, and lets the reads through while frozen.

### 2. Who owns a space a token made, and so who can approve

- **Where.** `PgStore.Spaces.createSpace` (`src/pgstore/spaces.l`): inserts `spaces.owner_user_id` and the first `space_members` row, role `owner`, both from `sc.userId`. `addMemberHandler` (`src/handlers/spaces.l`): role `owner` is refused ("only the creator is an owner in the MVP") and the added user must be an active member of the organisation. `approvePlanHandler`: `mayApprove(role)` is `role == "owner"`, from `memberRole(spaceId, sc)` on `sc.userId`. `listSpacesWithRole` and `memberRole` match on `space_members.user_id`.
- **Now.** For an `rf_` token `sc.userId` is the synthetic `handoff:<token id>` (`Handoff.userIdFor`). It becomes the only owner. No person can sign in as it, the token may not call `/members`, and a person cannot be added as owner. So **no person ever sees the space** (`GET /api/spaces` lists only the caller's memberships) **and no person can approve its plan**. The space is stuck in `planning`.
- **Wanted.** When a space is created by an `rf_` token, a real person who is an owner or admin of the organisation becomes an **owner** of it in the same transaction, so that they see it under "Slices" and can approve there. Recommended: the token's **minter** (`created_by`, `Handoff.minterUserId`) is added as owner at creation, and a token may also be minted with a list of organisation owners or admins to be added as owners too (`spaceOwners`, fixed at mint like `useOrganisationModelCredentials`, each checked to be an active owner or admin when the space is made). A token the operator minted has no minter: it must carry `spaceOwners`, or `POST /api/spaces` refuses with code `space_owner_missing` (409). No new route and no new field on `POST /api/spaces` is needed, so a token cannot choose owners per request. The synthetic id stays a **contributor** (so it can save drafts and create sessions) and never an owner, so the token can never approve even if a route were added by mistake.
  This needs an internal store path (not the `addMember` handler) that inserts several owners in one transaction; `addMember`'s "only the creator is an owner" rule can stay for the API.
- **Test.** Create a space with a token minted by organisation admin U: `GET /api/spaces` as U lists it with role `owner`; U's `POST .../plan/{v}/approve` is 200 and the space is `active`; the token's own approve (a refused route) is 403; the synthetic id's role is `contributor`. A token minted by the operator with no `spaceOwners`: `POST /api/spaces` is 409 `space_owner_missing` and writes nothing. A token with `spaceOwners` naming a suspended member or a plain member: refused at mint, 400. A minter demoted to member after the space exists: they remain a member of the space (decide and write this down) and the token is refused at the door as now (`minter_inactive`).

### 3. A session with `spaceId` and `area` is refused for the token

- **Where.** `createSession` (`src/handlers/sessions.l`), the block after `isSafeBranchName`: if `CloudAgents.Auth.currentHandoffTokenId()` is set and `req.spaceId` or `req.area` is not empty, **400** "a hand-off token cannot create a session in a feature space".
- **Now.** Refused, so no task session can be placed in a space.
- **Wanted.** Allow `spaceId` and `area` for a token, with every other rule unchanged: the branch must still match `rf/<KEY>-<number>-<slug>` (`Handoff.branchProblem`), then `spaceGateForNewSession` as now (membership, `mayContribute`, `planning` takes only `planner`, `done` and `archived` refuse). The token reaches that gate as a **contributor** (item 2), never as an owner.
- **Test.** Token creates a session with `spaceId` and area `web` in a `planning` space: 409. In an `active` space: 200, the session is attached with that area, its branch must still match the rf rule (a branch `main` is 400 as before), and `GET /api/sessions/{id}/handoff-summary` for it works. A token with a `spaceId` of another organisation's space: 404 (no oracle). A request without `spaceId` behaves exactly as before.

### 4. A token must keep working after it is replaced

- **Where.** Tokens expire (default 30 days, at most 90, `docs/handoff-token.md` "Limits") and at most 5 are live per organisation. Membership is by `space_members.user_id`; a new token has a new synthetic id.
- **Now.** A space made by token A lists A's synthetic id as its only member. After A expires, token B (a different `handoff:<id>`) is **not a member**: every space route answers 404 for it, `space_get_context` and the agent callbacks for A's sessions stay with A, and Rangefinder (which remembers the space on a ticket for months) can neither save a draft nor make a session in it. Rangefinder's rule that a space it cannot find is never replaced by a second one means the slice is stuck.
- **Wanted.** A token's access to a space is decided by its **organisation and its minters' membership**, not its own id. Two sound options; pick one and write it down: (a) a token may act on any space of its organisation whose owners include a person who minted a token of that organisation, with the synthetic principal still the contributor on the rows it makes; or (b) all hand-off tokens of an organisation share one synthetic principal for spaces (`handoff-org:<tenant>`), kept distinct from the per-token owner of sessions, so the session isolation of `docs/handoff-token.md` ("a second token sees 404 for those sessions") is not weakened. Sessions stay per token. The same rotation problem exists for `GET /api/sessions/{id}/handoff-summary` of an older token's sessions; say whether that is accepted.
- **Test.** Token A makes a space and a session; A is revoked; token B of the same organisation saves a plan draft and creates a session in the space (200); B reading A's session summary is 404 (unchanged) unless the owner decides otherwise; a token of another organisation is 404 on the space.

---

## B. Reading, results and visibility

### 5. The synthetic owner's sessions and the space members' read access

- **Where.** `getSessionInSpace` (`src/pgstore/sessions.l`), `spaceMessagesHandler`, `pauseSessionMarker`, `redirectSessionHandler` (`src/handlers/spaces.l`); `ownedContext` in `src/handlers/ledger.l`; `docs/spaces.md` "Transcript read, pause and redirect".
- **Now.** A session made by a token is owned by `handoff:<id>`. Space routes read it through the space link and the caller's membership, so a human space owner can read its transcript, pause and redirect it. The ordinary routes (`GET /api/sessions/{id}`, the ledger, events, the `/sessions` page) are owner-scoped, so the human owner **cannot open it from `/sessions`**; and `removeMember` "does not detach their sessions".
- **Wanted.** Confirm and document that the PWA's `SpaceDetail` and `SpaceSessionTranscript` work end to end for sessions owned by a synthetic user (the transcript, the session list, "needs you" for ledger entries of those sessions via `inboxForSpace`, pause and redirect). If any of them still resolves the session by owner, fix it to read through the space link. State that a person gets no more than the space gives: the token's sessions stay invisible to the other users of the organisation who are not space members.
- **Test.** A token creates a session in a space owned by person U: U reads its messages through `GET /api/spaces/{id}/sessions/{sid}/messages` (200), sees its pending ledger entries in `needs-you`, pauses it (owner only), and a user who is not a member gets 404 on each; U gets 404 on `GET /api/sessions/{sid}` (owner-scoped, as now) and that is written in `docs/spaces.md`.

### 6. Reading a planner session's text result in one bounded response

- **Where.** `getLedgerHandler` (`GET /api/sessions/{id}/ledger`, allowed to the token): returns the whole `LedgerSnapshot` (items, entries, feedback, summary); an entry's `detail` is capped at 8,000 characters (`src/ledger/observer.l` `validateText`) and the shape is large. The hand-off summary (`GET /api/sessions/{id}/handoff-summary`) is counts only, by design. `GET /api/sessions/{id}/messages` and `/events` are not on the allowlist.
- **Now.** The only text a token can read back is ledger notes. Rangefinder reads `entries` where `kind` is `note`, `source` is `declared`, `origin` is empty and `tags` holds `rf-plan-draft`, in `createdSeq` order. This works, but the plan can need several notes, the snapshot is unbounded, and the contract (a tag) is Rangefinder's invention.
- **Wanted.** A bounded result route for the token's own sessions, e.g. `GET /api/sessions/{id}/handoff-result`: `{ "sessionId", "run": {"status","running"}, "result": { "source": "agent", "text": "<the agent's final message, or the declared `rf-plan-draft` notes joined>", "truncated": false, "maxChars": 200000 }, "proof": {...constant, as the summary} }`. Hard cap on the body (64 KiB like the summary, or a stated larger bound for plans), `truncated` set when cut, the label `source: "agent"` so a consumer never mistakes it for cloud-agents' own words. It is read-only, owner-scoped (404 for another token), and not subject to the freeze. Add it to `classifyRoute` as `HtHandoffResult`.
- **Test.** Planner notes of 3 x 8,000 characters come back joined in order with `truncated: false`; 30 x 8,000 comes back cut at the cap with `truncated: true`; an observed or system entry with the tag is not in `text`; another token's session id is 404; the body is under its bound; no token or credential value is in it.

### 7. Duplicates: find a space again, and make "create" safe to repeat

- **Where.** `createSpaceHandler` and `PgStore.Spaces.createSpace`: a new UUID every time, `source_ref` has no unique constraint and no index.
- **Now.** Two `POST /api/spaces` with the same `sourceRef` make two spaces. If the caller loses the answer (a timeout) or cannot record it, it cannot find what it made.
- **Wanted.** `GET /api/spaces?sourceRef={key}` for a token: the spaces of its organisation with that `sourceRef` that it may use, newest first, at most 5, ids and statuses only. And an optional idempotent create: a token's `POST /api/spaces` whose `sourceRef` equals an existing, non-archived space of that organisation made by a token of the same minter returns 200 with that space and `created: false` instead of making another. (Rangefinder remembers the id on the ticket and only creates when it has none, so it needs the read more than the idempotence; either closes the gap.)
- **Test.** Two creates with the same `sourceRef` return the same id with `created` false the second time; a create with another `sourceRef` makes a new one; a space of another organisation with the same `sourceRef` is never returned; an archived space is not reused.

### 8. Plan drafts: what a token saves, and what the approver sees

- **Where.** `savePlanDraftHandler` (`POST /api/spaces/{id}/plan`, body at most 100,000 characters), `PgStore.Spaces.savePlanDraft` (every call adds a version), `approvePlanHandler`, `getPlanHandler` (`GET /api/spaces/{id}/plan`: `approved`, `latest` and **every version with its whole body**, newest 500).
- **Now.** Every save adds a version, so a retried save adds a duplicate. `GET .../plan` can be as large as 500 x 100,000 characters, which is too much for a status read. A version has no content hash, so Rangefinder cannot tell whether the version that was approved is the text it saved: the owner may save and approve another draft.
- **Wanted.** (a) A `bodySha256` (lower-case hex of the body's UTF-8 bytes) on every plan version in every response that names one. (b) A bounded `GET /api/spaces/{id}/plan-status` for the token: `{ "approved": {"version","bodySha256","approvedAt"}|null, "latest": {"version","status","bodySha256"}|null, "versions": <count> }`, no bodies. (c) `POST .../plan` with the same body as the newest draft returns that draft (200, `created: false`) and adds none. (d) `GET .../plan` unchanged for people.
- **Test.** Save the same text twice: one version. The status route is under 4 KiB for a space with 500 versions of 100,000 characters. `bodySha256` equals the SHA-256 of the saved text. After the owner approves a different draft, `plan-status.approved.bodySha256` differs from the hash Rangefinder holds, so Rangefinder can say so.

### 9. Machine-readable reasons on every refusal a token can meet in a space

- **Where.** `spaceGateForNewSession` and the other space handlers answer through `Web.conflict`, `Web.notFound`, `Web.forbidden`, `Web.badRequest` with a sentence only. The hand-off refusals already carry a `code` (`handoff_route_not_allowed`, `frozen`, `session_cap`, `handoff_token_expired`, `handoff_token_revoked`, `handoff_minter_inactive`) through `Auth.setErrorCode`.
- **Now.** Rangefinder tells a plan-gate 409 from a run-in-progress 409 by matching the sentence "space plan not approved", which is a guess at wording that can change.
- **Wanted.** A `code` in the body on each, in the same field the hand-off codes use: `space_plan_not_approved` (409), `space_not_accepting_sessions` (409), `space_not_found` (404), `space_role_forbidden` (403), `space_area_required` and `space_area_too_long` (400), `space_owner_missing` (409), `space_cap` and `space_plan_cap` (429), `handoff_spaces_not_enabled` (403, item 12), `session_in_space_branch` (400, a bad rf branch for a space session). Rangefinder matches on the code first and falls back to the sentence (it does so today for the codes that exist).
- **Test.** Each refusal above returns its code and status; the code is stable text, lower-case letters, digits and underscores, at most 60 characters; no refusal puts a token, a credential or a person's email in its body.

### 10. Rate caps per token for spaces

- **Where.** `sessionsPerDayCap` and `CloudAgents.Handoff.sessionCapReached` in `requestRefusal`: 100 sessions per token per 24 hours (`CLOUDAGENTS_HANDOFF_MAX_SESSIONS_PER_TOKEN_PER_DAY`). Nothing limits spaces or drafts.
- **Now.** A token could make unlimited spaces and unlimited plan drafts (each a row of up to 100,000 characters).
- **Wanted.** Three caps, each an environment setting with a safe default and a 429 with a `code`: spaces created per token per 24 hours (suggest 20, `space_cap`); plan drafts saved per space per 24 hours (suggest 20, `space_plan_cap`); sessions per space in total (suggest 50). Counted from rows, as the session cap is, so no new table is needed, and soft in the same way (say so). Each recorded as `auth_failure` `throttled` with mechanism `handoff_token`.
- **Test.** The 21st space of a token in 24 hours is 429 `space_cap` with a `Retry-After`; the 21st draft of a space is 429 `space_plan_cap`; caps are per token, not per organisation, and reads are never counted.

### 11. A planner session must be read-only in fact, and must not push

- **Where.** `queueHandoffPush` (`src/docker_manager.l`): queued after a successful run of any hand-off session (`Handoff.isHandoffUserId(userId)`), whatever its area; `HandoffPush.readOnlyPermissionsJson` already makes the agent's own repository token read-only for a hand-off run; `spaceGateForNewSession` takes area `planner` in a `planning` space and checks nothing else about it.
- **Now.** A planner session by a token has a read-only agent token (good), but when its run succeeds the push step still runs for `rf/<KEY>-plan-draft`: with no commit it records `nothing_to_push`, with a commit it would push the branch and open a draft pull request. A planner is meant to change nothing.
- **Wanted.** A session whose space area is `planner` does not queue the end-of-run push at all (the summary then reads `push.state` `not_recorded`, which Rangefinder already reads as "not known, not pushed"), and its summary says `area: "planner"` so a consumer can tell. Confirm in `docs/runner-credentials.md` that a planner session gets no write credential of any kind, no `request_secret`, and the ledger tools `ledger_note` and `ledger_check_feedback` (a token cannot set a profile, so state what a no-profile session is given: item 13).
- **Test.** A hand-off session in area `planner` whose run succeeds queues nothing in `handoff_push_queue`; one in any other area still does; the credential grants of a planner run list a read-only repository token and no `handoff_push` row; the run can call `ledger_note`.

### 12. Per-organisation switch for spaces by token

- **Where.** `docs/handoff-token.md` "Limits"; token mint under `/api/orgs/{id}/handoff-tokens`.
- **Now.** A token has one fixed capability set.
- **Wanted.** Spaces are an extra capability fixed at mint, off by default, in the same way as `useOrgModelCredentials`: `allowSpaces` on the mint request. A token minted without it keeps the exact eight-route allowlist, and `/api/spaces/*` answers 403 `handoff_spaces_not_enabled` (distinct from `handoff_route_not_allowed`, so Rangefinder can say "mint a token with spaces"). This also leaves every existing token unchanged on deploy.
- **Test.** An old token and a new token without the flag get 403 `handoff_spaces_not_enabled` on `POST /api/spaces`; one with it is allowed; the flag cannot be changed after mint; the listing shows it.

### 13. What a hand-off space session is given, written down

- **Where.** `docs/session-ledger.md`, `docs/spaces.md` "The agent tools" (the three space tools are granted to `all`-mode profiles; `selected`-mode profiles need them granted by hand), `docs/org-model-credentials.md`.
- **Now.** A hand-off token cannot set a session profile. Whether a no-profile session has `space_get_context`, `space_propose`, `space_check_decisions` and the ledger tools is stated nowhere I could find.
- **Wanted.** State it, and make it true: a session a token creates in a space has the space tools and the ledger tools. Also state which plan the agent reads from `space_get_context` (the **approved version in cloud-agents**, which may be an edit of the draft Rangefinder saved) and that the first message (Rangefinder's pack) is what the agent was asked, so a disagreement is for the agent to raise with `space_propose`, not for either side to settle silently.
- **Test.** A token session in an `active` space: `space_get_context` returns the approved plan and the session's area; `space_propose` of kind `question` is recorded with `raisedBySession` the session; the space owner (a person) sees it in `needs-you`.

### 14. The same `area` for several sessions

- **Where.** `space_sessions` is keyed `(tenant_id, session_id)` with `area text` (`src/pg/schema.l`); `attachSession`.
- **Now.** No uniqueness on area, as far as the schema says; `docs/spaces.md` says "one per area", which could be read as a rule.
- **Wanted.** Confirm in writing that several sessions may share an area in one space. Rangefinder sets the area to the **repo name**, and a slice with two tasks in one repo makes two sessions in the same area.
- **Test.** Two token sessions in one active space with the same area both succeed and both list.

---

## C. Before a live run

### 15. Prerequisites that are outside the code

A live run needs, all of which are cloud-agents' to provide and none of which Rangefinder can check:

- **Model credentials.** An organisation owner or admin stores the organisation's key (`PUT /api/orgs/{id}/model-credentials/{name}`) and mints the token with `useOrgModelCredentials: true` (`docs/rangefinder-handoff.md`). A run has no model key otherwise. Refusals to match on `code`: `no_model_credential`, `model_proxy_not_configured`, `model_harness_unsupported`, `model_harness_gated`, `throttled`.
- **A Docker host** for the runner and for the end-of-run push container (`docs/runner-credentials.md`, "Hand-off runs": "the Docker side is not verified without a Docker host and a real App"), and the docker proxy policy.
- **A GitHub App installation that covers the repository** (the organisation's own App or the platform App) so the agent's read-only token and the push token can be minted; without one the run has no repository credential and the push refuses (`no_app_token`).
- **The push is drained by an operator-polled route** (`POST /api/maintenance/drain-handoff-push`, `src/handlers/...`). Nothing runs it by itself, so a run's branch is not pushed until something calls it on a schedule. State the schedule that is expected.
- **A person who can sign in** to the PWA as an owner or admin of the organisation, to approve the plan at `/spaces/{id}` (the route in `frontend/src/App.tsx`). Without one, nothing leaves `planning`.
- **Reachability and address.** Rangefinder's `handoff.cloud.baseUrl` is the API's base; it also builds the space link as `<baseUrl>/spaces/<id>`. If the PWA is served elsewhere, say so and Rangefinder will add a setting.
- **Test.** `scripts/verify-spaces.sh` extended with a hand-off token: mint with `allowSpaces`, create a space, save a draft, see a task session refused 409, approve as the minter, create the session, read the summary, and confirm the approve route is refused for the token. Run against a scratch database, as that script does.

---

## Open questions for the owner of cloud-agents

1. **Item 2, who owns.** Minter plus a `spaceOwners` list fixed at mint (recommended), or an organisation-wide rule that any organisation owner or admin can see and approve any space a hand-off token made? The first is explicit and per token; the second needs no mint-time list but widens who can approve.
2. **Item 4, rotation.** Option (a) (access through the minters) or (b) (a shared synthetic principal per organisation)? And should an older token's sessions stay unreadable to a newer one?
3. **Item 2, after the minter leaves.** A minter who stops being an owner or admin: do they stay a member of the spaces made for them, and may the token still use those spaces (today the token is refused at the door, so it cannot)?
4. **Item 6, the result route.** One route that serves both the final message and the declared notes, or only the notes? How large a plan may it return?
5. **Item 12, mint.** Is `allowSpaces` at mint the right place, or should spaces be an organisation setting?
6. **Closing.** Should a space be closed (`done`) when its slice is released? Rangefinder will not do it. Is a person's click in the PWA enough, or is a link from Rangefinder to it wanted?
7. **The first message.** Rangefinder's pack is sent as the first message of every session as it is today. Should cloud-agents tell the agent anything extra for a space session (a standing line about `space_get_context`), or is that Rangefinder's to add to the pack?
8. **The approved plan's text.** The seeded draft is Markdown made from Rangefinder's plan. Is Markdown right for what the planner and executor agents read, or should the body be the plan's JSON?
9. **Space and tenant model.** A space is in one organisation's tenant, as is the token. A slice whose work spans two organisations is out of scope here; confirm.
