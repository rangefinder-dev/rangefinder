# Moving work from the boards

Rangefinder points things out; people decide and move their own work. For a long time that meant it never moved a ticket at all. With `tracker.moves` switched on, a signed-in person can move work from the boards: one issue at a time, as themselves, with their own Jira account. Jira stays the source of truth, and Jira's own permissions and workflow decide what a person may do.

With `tracker.moves` left out of the config file, nothing here applies: Rangefinder moves no ticket, the routes below are not there, and no page shows anything about moving beyond one line on Settings that says it is off.

## The rules

These hold whatever else is configured. Each has tests.

1. **Rangefinder never moves anything by itself.** No schedule, no model's answer and no rule ever calls a move. A move happens only inside a request a signed-in person made, for the one issue that request names. The scheduled summary, the audit, the plan check, the review and the drafting of plans contain no code that can move anything.
2. **A move is made with that person's own Jira credential.** On a shared server the credential in the config file (`tracker.auth`), which reads the boards for everyone, is never used for a move. Whoever asks is whose credential is used: nothing in a request can name another person.
3. **No move is possible unless** the config file says `tracker.moves.enabled: true`, a `store` is configured, and the person has connected their own account. (One person on their own machine may do without the last two: see "On your own machine".)
4. **State lives in Jira.** Rangefinder keeps no stage, rank or priority of its own. After a move it reads the issue from Jira again and shows what Jira says; a card never looks moved until Jira says it is.

## Turning it on

In the config file, and only there. No setting on the Settings page can switch moves on or widen them.

```yaml
tracker:
  kind: jira
  # ... the rest of the tracker ...
  moves:
    enabled: true
store:
  path: /data/rangefinder-store.db
  keyEnv: RANGEFINDER_STORE_KEY
```

| Setting                                | Meaning                                                                                                                                                                                                                  |
| :------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tracker.moves.enabled`                | `true` lets signed-in people move work, each as themselves. Left out or `false`, nothing can be moved.                                                                                                                   |
| `tracker.moves.allowOtherAccountEmail` | `false` (the default): a person may connect only the Jira account that has the email address they signed in with. `true`: any account whose token they hold.                                                             |
| `tracker.moves.useConfiguredAccount`   | `true`, with `identity.kind: local` only: the one local person moves with the account the config already names. A config error with any other identity. Must be `true` for the sample data (`tracker.kind: memory`).     |
| `tracker.moves.perMinute`              | The most moves, priority lookups and checks of a connection one person may make in a minute. 60 by default, 1 to 600. Past it, the person is told to wait a minute. It is there so that a stuck page cannot hammer Jira. |

With `enabled: true` and neither a `store` nor `useConfiguredAccount`, the config is refused at start-up: there would be nowhere to keep anyone's connection.

`rangefinder check` says, under "Settings and store", whether moves are on, how people connect, how many have, and the bound on how often. It never prints a token.

## Connecting your Jira account

Everyone who is signed in has a section on the Settings page called **Your Jira connection**.

1. Make an API token in your Atlassian account: Account settings, Security, API tokens.
2. Paste it into "Your Atlassian API token" and press Connect.
3. Rangefinder asks Jira who the token belongs to. The connection is saved only if Jira answers, and the account's email address is the one you signed in with (letter case in ASCII is ignored; nothing else is, so an address that merely looks like yours is somebody else's). An account that hides its address from Jira's API cannot be matched and is refused. Where the file sets `allowOtherAccountEmail: true`, the form also asks for the account's address when it differs, and no match is asked for.
4. The page then says "Connected as" and the name Jira gave, and offers **Test the connection** and **Disconnect**.

**What is kept.** The token is sealed with the store's key in a row of your own. The row is found by a hash of your identity id; the id itself and the purpose (`person-tracker`) are bound into the sealing, so a row copied under another person, given another purpose, or planted among the vault's secrets does not open. It is not one of the vault's secrets: no admin route lists it, no setting can name it, and the purpose check that guards a model's key and a git token refuses it. It is read only at the moment you make a move, test the connection or look at this section.

**Whose it is.** The row belongs to the identity id your sign-in gives (behind a proxy, the `sub` claim of its assertion, or whichever claim `identity.claims.id` names). If your identity provider were ever to give you a different id, you would simply not be connected under the new one, and would connect again.

**What an admin can see.** How many people are connected, and in the history that you connected or disconnected and when. Never the token, never which Jira account, and there is no route by which an admin can use, test or remove your connection.

**When Jira stops taking it.** If Jira answers a move, or a test, by refusing the credential (the token was revoked or has run out), the connection is marked as needing to be connected again. The section says so, the boards say so in one line, and a move says "Jira no longer accepts your connection. Connect your Jira account again on the Settings page." without asking Jira again. Paste a new token to connect again.

**Disconnecting** deletes the row. Revoke the token in your Atlassian account as well if you no longer want it to exist.

### On your own machine

With `identity.kind: local` there is one person and the machine is theirs.

- Pasting a token works exactly as above, when a `store` is configured. The local person's sign-in address is whatever the config says, so connecting an account with another address needs `allowOtherAccountEmail: true`.
- `tracker.moves.useConfiguredAccount: true` lets that one person move with the account the config names for the tracker, with nothing to connect and no store. With any identity but `local` this is refused when the config is read, and again when the adapters are built: on a shared server every signed-in person would otherwise move work as the one shared account.
- With the sample data (`tracker.kind: memory`, as `config/demo.moves.yaml` has it) a move changes the sample data in memory. Nothing leaves the machine, and a restart puts it back.

## What each move does in Jira

Every move is for one issue of the configured project: a story (a slice), a sub-task (a task) or a defect. An epic, or any other type, is not moved from here. Everything below is done as you.

### Moving to another column

A card can be dragged to another column, and every card has a **Move to...** control that does the same from the keyboard.

1. Rangefinder reads the issue, and the transitions Jira's workflow offers you from its current status.
2. It keeps the transitions whose target status is mapped to the stage of the column you chose, under `tracker.statusMap` (the same mapping every board is read with). A status in `tracker.blockedStatuses` is never a target.
3. **Exactly one:** it is made. **Several:** the page shows a small chooser with each transition's name and the status it leads to, and makes the one you pick. **None:** nothing is done, and the page says so with a link to the issue.
4. A transition that asks for a screen or a required field is never attempted: what a screen would ask is not Rangefinder's to answer. Where another transition to the same stage needs neither, that one is used; where none does, the page says the move must be made in Jira.
5. The issue is read again, and the board is read again.

**A stage said by a label** (`tracker.stageLabels`, for a story only): the move is a status transition if one is needed, then the stage's label is added and the labels of the other stages are taken off. If a status is mapped to the stage itself, a transition to that status is the move, and any stage labels that would say otherwise are taken off. Labels are touched only where they have a say (a story that has not started, or is released): anywhere else they are left exactly as they are. If the label step fails after the status has changed, the page says exactly what was done and what was not; making the move again does only what is left.

**Only between two columns of one board.** A move must be one that some one board has columns for:

| Board    | From                                              | To                                                                           |
| :------- | :------------------------------------------------ | :--------------------------------------------------------------------------- |
| Team     | backlog and every stage up to ready for release   | Backlog, Ready, In build, In review, Handover, In testing, Ready for release |
| Upstream | backlog, proposed, being sliced, committed, ready | Proposed, Being sliced, Committed                                            |
| Upstream | released, closed                                  | Released, Closed                                                             |
| Release  | ready for release, in release testing, released   | Ready for release, In release testing, Released                              |

The Upstream board has one column for all of delivery, which names no stage, so nothing is moved into or out of delivery from it: starting work is the team's act, on the Team board, and release is the Release board's. An issue in a status Rangefinder has no stage for cannot be moved from here at all.

**Limits advise, they do not block.** When a move on the Team board would take a column past its limit, the page says so first ("This takes In build to 4 of 3.") and offers "Move anyway" and "Cancel". The limit is the team's agreement; breaking it is the person's decision, made knowingly.

**Stories shown together as one slice** (`tracker.platformStories`) are not moved from the boards: which story such a card stands for can change. Their sub-tasks, and defects, are moved as usual.

### Reordering by rank

On the Upstream board with **Order: Rank**, a slice that has a rank and is not yet released can be reordered among the slices it is listed with: drag it onto another slice of the same column to put it just before that one, or use **Up**, **Down** and **Top** (named "Move up", "Move down" and "Move to top" for a screen reader). Top puts it before the highest-ranked slice in flight of that column on the whole board.

Rangefinder calls Jira Software's rank API with the issue, the issue to go before or after, and the rank field's id. It is offered only when rank can be relied on: the rank field is known and Jira is not rebalancing its ranks. In key order, or when the tracker gave no rank, the controls are not shown and one line says why.

### A defect's priority

A defect's card has a **Priority...** control. Opening it asks Jira for the priorities you may give that issue (its edit metadata, read as you) and lists exactly those. Choosing one sets it. Any other name is refused before anything is sent, and the control is offered for issues of `tracker.defects.issueType` only.

## What Jira needs

- **Transitions between the mapped statuses.** A column can be moved to only if the workflow has a transition from the issue's status to a status mapped to that column's stage, that the person is allowed to make, with no screen and no required field. [jira-setup.md](jira-setup.md), "For moving work", lists them. `rangefinder check` does not test this: Jira is asked as the person when they try.
- **Jira Software, for rank.** Rank is Jira Software's, kept by its boards, and is changed through its agile API.
- **Permissions on each person's own account.** A personal API token carries no scopes of its own: it can do whatever its account can. To move: Browse projects and Transition issues. To set a stage's label or a priority: Edit issues. To reorder: Schedule issues. A person without one of these is told that Jira did not allow it.

The account in `tracker.auth` needs nothing more than before. On a shared server it can stay read-only.

## What the page says when a move is not made

Jira's own error text never reaches the browser. Each refusal is one of these fixed phrases; some are followed by a few words of Rangefinder's own, such as "(Jira answered 403)", and some by a link to the issue.

| Code                   | The phrase                                                                                    |
| :--------------------- | :-------------------------------------------------------------------------------------------- |
| `not_connected`        | Connect your Jira account first, on the Settings page.                                        |
| `reconnect_needed`     | Jira no longer accepts your connection. Connect your Jira account again on the Settings page. |
| `bad_issue_key`        | That is not an issue of this tracker's project.                                               |
| `not_movable`          | Rangefinder does not move this kind of issue: make the change in Jira.                        |
| `unmapped_stage`       | The issue is in a status Rangefinder has no stage for, so it cannot be moved from here.       |
| `stage_not_on_board`   | That is not a move between two columns of a board.                                            |
| `no_such_move`         | Jira's workflow offers no such move for you from here.                                        |
| `move_in_jira`         | This move needs fields or a screen that only Jira shows: make it in Jira.                     |
| `choose_transition`    | Jira offers more than one way to make this move: choose one.                                  |
| `move_partial`         | Only part of the move was made. (Followed by what was done, what was not, and what to do.)    |
| `rank_unavailable`     | Rank is not available just now, so nothing was reordered.                                     |
| `not_a_defect`         | A priority can be set here for defects only.                                                  |
| `priority_not_allowed` | That is not a priority Jira allows for this issue.                                            |
| `not_allowed_by_jira`  | Jira did not allow it: your account does not have the permission there.                       |
| `issue_not_found`      | Jira has no such issue, or your account cannot see it.                                        |
| `jira_conflict`        | Jira refused the change as the issue now stands. Reload and try again.                        |
| `jira_unavailable`     | Jira could not be reached or did not answer. Reload to see what Jira now says.                |
| `too_many_requests`    | Too many changes in a short time: wait a minute and try again.                                |

While a move is being made the card says so, and stays where it is. If it is refused the card has not moved, the phrase is beside it, and the keyboard is on the card's own control.

## The API

For the record; the boards and the Settings page are the only clients. Every write must be JSON sent as `application/json`, a `DELETE` included, which a form on another site cannot do; with local identity every route answers only to loopback host names; and all of them are behind the same sign-in as everything else.

| Route                             | Who                         | What                                                                                                                 |
| :-------------------------------- | :-------------------------- | :------------------------------------------------------------------------------------------------------------------- |
| `GET /api/connection`             | anyone signed in            | The asker's own connection: whether moves are on, connected or not, the Jira display name. For an admin, a count.    |
| `PUT /api/connection`             | anyone signed in            | `{"token": "...", "email": "..."}` (email optional). Checked with Jira, then kept for the asker.                     |
| `POST /api/connection/test`       | anyone signed in            | `{}`. Asks Jira whether the asker's kept token is still taken.                                                       |
| `DELETE /api/connection`          | anyone signed in            | Removes the asker's own connection.                                                                                  |
| `POST /api/issues/:key/move`      | anyone signed in, connected | `{"toStage": "in-build"}`, and `"transitionId"` when choosing. Answers with what Jira now says, or 409 with choices. |
| `POST /api/issues/:key/rank`      | anyone signed in, connected | `{"before": "CLAIM-2"}` or `{"after": "CLAIM-2"}`, exactly one.                                                      |
| `GET /api/issues/:key/priorities` | anyone signed in, connected | The priorities Jira allows the asker to give that defect.                                                            |
| `POST /api/issues/:key/priority`  | anyone signed in, connected | `{"priority": "High"}`.                                                                                              |

An issue key is checked by its shape and against `tracker.projectKey` before the person's credential is read or anything is sent. The person's token is only ever sent to `tracker.baseUrl`: every address is made from that origin and a checked key, redirects are refused, every request has a timeout, and no address found in anything Jira sends is ever asked for. With `tracker.moves` absent, or the board module off, the `/api/issues` routes and the writing `/api/connection` routes answer 404.

## What is not recorded by Rangefinder

A move writes no note of Rangefinder's own on the ticket. The only way Rangefinder writes notes today is with the shared account of `tracker.auth`, and a move must never use that; writing a comment as the person would mean asking more of their account than the move itself. Jira's own history of the issue records who changed the status, the label, the rank or the priority, and when, under the person's own name: that is the record.

## Later: signing in with Atlassian instead of pasting a token

The moves ask a `PersonCredential` for the authorisation of each request and know nothing of what is behind it. An OAuth (3LO) connection can be added as another kind of credential without the moves changing: [moves-oauth.md](moves-oauth.md) is the design note. It is not built.

## Not yet proved

- None of this has been run against a real Jira site. The requests and the shapes of Jira's answers are written from memory of Jira Cloud's REST API v3 and Jira Software's agile API 1.0: the transitions list with `expand=transitions.fields`, `hasScreen` and each field's `required`; making a transition with `{"transition": {"id": ...}}`; editing labels with `{"update": {"labels": [{"add": ...}, {"remove": ...}]}}`; the edit metadata's `fields.priority.allowedValues`; setting a priority by id; `PUT /rest/agile/1.0/issue/rank` with `rankBeforeIssue`, `rankAfterIssue` and `rankCustomFieldId`; and `emailAddress` in the answer of `/rest/api/3/myself`.
- That Jira answers 204 to each of those writes, 401 to a revoked token and 403 to a permission it withholds, is assumed.
- Whether a site's privacy settings hide a person's own `emailAddress` from `/myself` when asked with that person's token is not known. If they do, connecting is refused with "Jira did not say which email address that account has", and `allowOtherAccountEmail` is the way round it.
- Drag and drop has been exercised by tests that send the browser's drag events and by headless Chrome; it has not been tried on a touch screen. The "Move to..." control does not depend on it.
