# Moving work from the boards

Rangefinder points things out; people decide and move their own work. For a long time that meant it never moved a ticket at all. With `tracker.moves` switched on, a signed-in person can move work from the boards: one issue at a time (or, where several stories are shown as one slice, that slice's stories together), as themselves, with their own Jira account. Jira stays the source of truth, and Jira's own permissions and workflow decide what a person may do.

With `tracker.moves` left out of the config file, nothing here applies. What is then unchanged, and what is not:

- Rangefinder moves no ticket, and no board shows any control, line or hint about moving.
- The routes that move (`/api/issues/...`) and the routes that write a connection answer 404, as any address that does not exist does.
- `tracker.stageLabels` can be changed on the Settings page, as before.
- **Two things are new all the same.** The Settings page has one line saying that moving work is not switched on. And `GET /api/connection` answers `{"enabled": false, ...}` for anyone signed in, where before it was a 404: the page asks it to know there is nothing to offer. It says nothing about anybody.
- The store moves to schema version 4 the first time the new version starts, whether or not moves are on: see "Upgrading".

## The rules

These hold whatever else is configured. Each has tests.

1. **Rangefinder never moves anything by itself.** No schedule, no model's answer and no rule ever calls a move. A move happens only inside a request a signed-in person made, for the one issue that request names; for a slice shown from several stories, its stories as the tracker finds them at that moment, and never any ticket the request lists. The scheduled summary, the audit, the plan check, the review and the drafting of plans contain no code that can move anything.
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

| Setting                                | Meaning                                                                                                                                                                                                              |
| :------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tracker.moves.enabled`                | `true` lets signed-in people move work, each as themselves. Left out or `false`, nothing can be moved.                                                                                                               |
| `tracker.moves.allowOtherAccountEmail` | `false` (the default): a person may connect only the Jira account that has the email address they signed in with. `true`: any account whose token they hold.                                                         |
| `tracker.moves.useConfiguredAccount`   | `true`, with `identity.kind: local` only: the one local person moves with the account the config already names. A config error with any other identity. Must be `true` for the sample data (`tracker.kind: memory`). |
| `tracker.moves.perMinute`              | The most moves one person may make in a minute. 60 by default, 1 to 600. See "What `perMinute` counts".                                                                                                              |

With `enabled: true` and neither a `store` nor `useConfiguredAccount`, the config is refused at start-up: there would be nowhere to keep anyone's connection.

`rangefinder check` says, under "Settings and store", whether moves are on, how people connect, how many have, and the bound on how often. It never prints a token.

### What `perMinute` counts

One count for each person, over the last sixty seconds, held in the server's memory (a restart starts it again):

- every move, reorder and change of priority that got as far as the person's credential being used, whether Jira then made it or refused it. A move or a reordering of a slice shown from several stories is **one** act here, however many tickets it changes; asking for the list of what it would change is one act too;
- every Connect and every Test the connection.

A request refused before that (not connected, a key that is not one, a body that is not what a move takes) is not counted. Looking up the priorities a defect may be given is a read, and is counted apart, against five times the bound: opening a few lists does not use up a person's moves. Past either bound the person is told to wait a minute, and nothing is asked of Jira.

**A bound on requests to Jira, as well.** One move of a slice shown from several stories asks Jira several things for every story, so counting acts alone would let such a slice be used to ask a great deal of Jira. What a person's moves and reorderings ask of Jira is therefore counted in requests too, over the same sixty seconds: at most ten times `perMinute`, and never fewer than 120 (600 a minute by default). Every request made as the person counts one; reading the stories afresh to know which of them a slice is counts ten, whatever it took. Before the first write of a move, everything its writes and its reading back will need is counted in one go: the bound can refuse a move, with nothing changed, but it never stops one half way. Past it the person is told to wait a minute. `rangefinder check` prints the figure.

### While moves are on, `tracker.stageLabels` is the file's alone

`tracker.stageLabels` is normally a setting an admin can change on the Settings page. With moves on, those labels are what a move writes to Jira, as whoever makes the move. An admin who could change them could make other people's moves put a label of the admin's choosing on issues, with the other person's name in Jira's history. So while `tracker.moves.enabled` is true:

- the Settings page shows the setting as set in the config file while moves are on, with the labels the file has, and offers nothing to change;
- a change sent to it is refused (409, "does not apply here");
- a value kept for it in the store, from before moves were switched on, is not used: the page and `rangefinder check` list it as a stored value that does not apply, and it can be removed there. It is ignored for reading as well as for moving, so the boards and a move always go by the same labels.

No other setting the app can change steers what a move writes: the limits, the released window and the upstream limit only change what is shown and advised; `tracker.defects.urgentPriorities` only decides which row a defect is drawn in; the three settings of drafting on the server have nothing to do with the tracker. A move also says exactly which labels it will change before it changes them (below).

## Connecting your Jira account

Everyone who is signed in has a section on the Settings page called **Your Jira connection**.

1. Make an API token in your Atlassian account: Account settings, Security, API tokens.
2. Paste it into "Your Atlassian API token" and press Connect.
3. Rangefinder asks Jira who the token belongs to. The connection is saved only if Jira answers, and the account's email address is the one you signed in with (letter case in ASCII is ignored; nothing else is, so an address that merely looks like yours is somebody else's). An account that hides its address from Jira's API cannot be matched and is refused. Where the file sets `allowOtherAccountEmail: true`, the form also asks for the account's address when it differs, and no match is asked for.
4. The page then says "Connected as" and the name Jira gave, and offers **Test the connection** and **Disconnect**.

**What is kept.** The token is sealed with the store's key in a row of your own. The row is found by a hash of your identity id; the id itself and the purpose (`person-tracker`) are bound into the sealing, so a row copied under another person, given another purpose, or planted among the vault's secrets does not open. It is not one of the vault's secrets: no admin route lists it, no setting can name it, and the purpose check that guards a model's key and a git token refuses it.

**When it is unsealed.** In the server's memory, for the length of one request of your own, and at no other time:

- each time a page of yours asks `GET /api/connection`, which every board does once when it opens and the Settings page does: the row is opened to read the Jira display name kept beside the token, and the token is not used;
- each time you press Test the connection, make a move, reorder, change a priority, or open a defect's list of priorities: the token is then sent to Jira, and only to Jira.

Nothing unseals it on a schedule or for anybody else's request.

**Which tokens work.** A classic Atlassian API token, the kind used with your email address against your site's own address (`https://your-site.atlassian.net`). **API tokens with scopes are not supported yet**: those only work through `api.atlassian.com`, which Rangefinder does not call, so Jira refuses them at your site's address and connecting says the token was not accepted. Use a token without scopes for now.

**Accounts that hide their email address.** If your Atlassian profile keeps your email address from Jira's API, Rangefinder cannot match the account with your sign-in and refuses to connect it. The only way round is for whoever runs the deployment to set `tracker.moves.allowOtherAccountEmail: true`, which stops asking for a match for everyone.

**Whose it is.** The row belongs to the identity id your sign-in gives (behind a proxy, the `sub` claim of its assertion, or whichever claim `identity.claims.id` names). If your identity provider were ever to give you a different id, you would simply not be connected under the new one, and would connect again.

**What an admin can see.** How many people are connected, and in the history that you connected or disconnected and when. Never the token, never which Jira account, and there is no route by which an admin can use, test or remove your connection.

**When Jira stops taking it.** If Jira answers a move, or a test, by refusing the credential (the token was revoked or has run out), the connection is marked as needing to be connected again. The section says so, the boards say so in one line, and a move says "Jira no longer accepts your connection. Connect your Jira account again on the Settings page." without asking Jira again. Paste a new token to connect again.

**A revoked token can look like a missing issue.** Jira does not always answer a dead token with a refusal: for an issue that is not public it may say the issue does not exist, exactly as it does for an issue your account cannot see. A move then says "Jira has no such issue, or your account cannot see it." If that is said of issues you know are there, press **Test the connection**: that asks Jira who you are, which a dead token cannot answer, and settles it.

**A row that cannot be read.** If what is kept for you does not open (the store's file was restored from elsewhere, or altered), the section says your connection could not be read, Test the connection says the same, and nothing is sent to Jira with it. Disconnect removes it; then connect again.

**Disconnecting** deletes the row. Revoke the token in your Atlassian account as well if you no longer want it to exist.

### On your own machine

With `identity.kind: local` there is one person and the machine is theirs.

- Pasting a token works exactly as above, when a `store` is configured. The local person's sign-in address is whatever the config says, so connecting an account with another address needs `allowOtherAccountEmail: true`.
- `tracker.moves.useConfiguredAccount: true` lets that one person move with the account the config names for the tracker, with nothing to connect and no store. With any identity but `local` this is refused when the config is read, and again when the adapters are built: on a shared server every signed-in person would otherwise move work as the one shared account.
- With the sample data (`tracker.kind: memory`, as `config/demo.moves.yaml` has it) a move changes the sample data in memory. Nothing leaves the machine, and a restart puts it back.

**Loopback, and demo.** With local identity everyone who reaches the server is the one local person, so every route, these included, answers only to a loopback host name (`127.0.0.1`, `localhost`, `[::1]`), and the server refuses to start on any other address. `demo: true` switches that off: a demo answers to anyone who can reach it, as that one person. That is why a demo may only have the sample data (the server refuses to start a demo with a real tracker), and why moves in a demo can only ever change sample data in memory. `useConfiguredAccount` with a real tracker is therefore only ever reachable from your own machine: the config refuses it with any identity but local, and local identity refuses any address but loopback.

## What each move does in Jira

Every move is for one issue of the configured project: a story (a slice), a sub-task (a task) or a defect. An epic, or any other type, is not moved from here. Everything below is done as you.

**Ids, not names.** What your Jira sends you is in your Jira's language: a German profile is sent "In Arbeit" for a status the config calls "In Dev". So nothing read as you is ever matched by its name. The site's own names for its statuses, issue types and priorities are read with the account in `tracker.auth` (two requests, kept for five minutes), which is the account the config's names were written against; a move then goes by ids alone: the id of the issue's status and type, the id of the status a transition leads to, the id of a priority. A status, type or priority whose id that list does not have is not one a move can use.

**Where `tracker.scope` applies.** A story that the scope leaves off the boards is not moved or reordered, as far as that can be told from the story itself: `tracker.scope.label` and `tracker.scope.features` are checked against the labels and the parent of the issue just read. A scope clause of JQL (`tracker.scope.jql`) and a scope by sprints (`tracker.scope.sprints`) cannot be asked of one issue without a search of their own and are **not** applied to moves: a story outside them has no card to move from, but a request written by hand for its key would be made if Jira allows it. Tasks and defects are not narrowed by the scope, as the boards do not narrow defects by it.

### Moving to another column

A card can be dragged to another column, and every card has a small **Move** button that does the same from the keyboard. The button opens a list of the columns the card can go to; nothing is moved until an item of that list is chosen, with Enter, Space or a click. The arrow keys, Home and End move within the list, Escape closes it and gives the keyboard back to the button, and a letter typed anywhere chooses nothing. The button is quiet: it is shown when the card is pointed at or holds the keyboard, is always reached with Tab, and is always shown on a touch screen.

1. Rangefinder reads the issue, and the transitions Jira's workflow offers you from its current status.
2. It keeps the transitions whose target status is mapped to the stage of the column you chose, under `tracker.statusMap` (the same mapping every board is read with). A status in `tracker.blockedStatuses` is never a target.
3. **Exactly one:** it is made. **Several:** the page shows a small chooser with each transition's name and the status it leads to, and makes the one you pick. **None:** nothing is done, and the page says so with a link to the issue.
4. A transition that asks for a screen or a required field is never attempted: what a screen would ask is not Rangefinder's to answer. Nor is one that Jira lists without saying whether it has a screen and which fields it takes: not saying is not taken to mean neither. Where another transition to the same stage needs nothing, that one is used; where none does, the page says the move must be made in Jira.
5. If Jira answers the transition itself with a refusal of the request (a 400), that is the workflow saying no, by a condition or a validator of the transition: the page says so, with a link to the issue, and nothing was changed.
6. The issue is read again, and the board is read again.

**Once Jira has accepted a change, it is never reported as refused.** If the issue cannot then be read back (Jira stopped answering, or your account can no longer see the issue where it now is), the page says the move was made, says what was written ("The status was changed to ..."), and reads the board again. The server drops what it held of the tracker's earlier readings after every change Jira accepted, and whenever Jira did not answer a change at all, since it is then not known whether it was made. The page reads the board again on every outcome but a refusal made before anything was written.

**A stage said by a label** (`tracker.stageLabels`, for a story only): the move is a status transition if one is needed, then the stage's label is added and the labels of the other stages are taken off. **Before anything is written, the page says exactly which labels the move will change** ("adds label rf-committed, removes label rf-proposed") and waits to be told to go ahead; a request that does not say the labels were confirmed is answered with them and changes nothing. If a status is mapped to the stage itself, a transition to that status is the move, and any stage labels that would say otherwise are taken off. Labels are touched only where they have a say (a story that has not started, or is released): anywhere else they are left exactly as they are. If the label step fails after the status has changed, the page says exactly what was done and what was not; making the move again does only what is left.

**Only between two columns of one board, for that kind of issue.** A move must be one that some one board has columns for, for a card of that kind:

| Board    | Which cards         | From                                              | To                                                                           |
| :------- | :------------------ | :------------------------------------------------ | :--------------------------------------------------------------------------- |
| Team     | slice, task, defect | backlog and every stage up to ready for release   | Backlog, Ready, In build, In review, Handover, In testing, Ready for release |
| Upstream | slice               | backlog, proposed, being sliced, committed, ready | Proposed, Being sliced, Committed                                            |
| Upstream | slice               | released, closed                                  | Released, Closed                                                             |
| Release  | slice               | ready for release, in release testing, released   | Ready for release, In release testing, Released                              |
| Release  | defect              | ready for release, in release testing             | Ready for release, In release testing                                        |

So a sub-task moves only between the Team board's stages; a defect moves there and between the Release board's two columns that hold defects (it has no Released column); only a slice is moved on the Upstream board. Anything else is refused whatever the workflow would allow.

The Upstream board has one column for all of delivery, which names no stage, so nothing is moved into or out of delivery from it: starting work is the team's act, on the Team board, and release is the Release board's. An issue in a status Rangefinder has no stage for cannot be moved from here at all.

**Limits advise, they do not block.** When a move on the Team board would take a column past its limit, the page says so first ("This takes In build to 4 of 3.") and offers "Move anyway" and "Cancel". The limit is the team's agreement; breaking it is the person's decision, made knowingly.

### A slice shown from several stories

With `tracker.platformStories`, several Jira stories (one per platform, with the same title but for the platform) are shown as one slice, each story a task of it. Such a slice **moves all its stories together**. A story no other shares a title with is a slice of one, and moves as any story does. Sub-tasks and defects are moved as usual.

**Which stories.** The stories of the slice are exactly what the tracker's grouping says they are at the moment of the request. Rangefinder drops what it held of its last reading of the stories and reads them again, with the account in `tracker.auth`, before anything else. The request names the slice (the key it is shown under) and nothing more: no list of tickets sent by a page is ever moved. When that reading cannot be had, or was cut short so that a slice might lack stories, nothing is changed ("Which stories make up this slice could not be read").

**A story is not moved on its own.** The stories of such a slice are shown as its task cards. Those cards have no Move control, and a request for one is refused: "move the slice, and its stories move with it." To move one platform's story alone, do it in Jira.

**The list to confirm, always.** Choosing a column for such a slice changes nothing at first. The page shows a small list of every ticket that will change and how: its key, its platform, the stage it goes from and to, and the labels it gains and loses. A story already at the stage is listed as left alone. Only "Move N tickets" makes the move, and what is then sent is the exact keys that were listed, with a value the server gave that stands for that list. The keys are only ever compared: if the stories the tracker now finds are not exactly those, or what would change for any of them is no longer what was listed (somebody moved one in the meantime, or its labels changed), nothing is changed and the new list is shown, saying it is no longer what you were shown.

**No ticket is changed unless every one can make the move.** Before the list is shown, and again before anything is written, Rangefinder makes a dry pass over **every** story, as you: it reads the story and the transitions Jira's workflow offers you for it, by the same rules as for one issue (exactly one transition to the stage, no screen, no required field, not a blocked status, ids not names). If any one of them cannot make the move (no transition, a screen, a story you cannot see, a status with no stage, a stage no board moves a slice to from where that story is) **nothing is changed for any of them**, and the page lists each ticket with its reason. Where a story's workflow offers several transitions, the page asks which; it asks once for all the stories that are offered the same ones, not once per ticket.

**All its stories go to the stage, wherever each one is.** A slice stands where the least advanced of its stories does, so its stories can be at different stages. Moving the slice moves every one of them to the stage chosen, from wherever it is: one that is ahead is moved back. The list to confirm shows each from and to, so this is seen before it is done. If one of them is somewhere that move cannot be made from, none is moved.

**Then one at a time, and a failure stops it.** The stories are changed one after another, in the order of their keys. At the first one Jira refuses, Rangefinder stops. It does **not** undo the ones already moved: the workflow may have no transition back, and making one would be a second change nobody asked for. The page then says which of three things happened:

- **All moved.** The board is read again.
- **None moved**, with each ticket's reason. Nothing was changed. (Also when the very first change is refused.)
- **Partly moved** ("Only part of the move was made"), with three lists: the tickets that were **moved**, the one that was **not moved** and why, and those **not attempted**. A ticket whose status changed and whose label then did not is listed as not moved, with what was done to it. A ticket Jira did not answer for is listed as not known. The board is read again, and shows the slice where its least advanced story now is, with the stories that moved ahead of it as tasks.

**To finish a move that was partly made**, make it again: the stories already at the stage are left alone, and only the others are moved (after the list is confirmed again). Or finish it, or put it back, in Jira.

**A move Jira accepted is never reported as refused** here either: if every change was made and one of the stories cannot then be read back, the page says the move was made and which tickets were moved.

**At most 12 stories.** A slice shown from more than twelve stories (the most a slice is shown from, 50, or 12, whichever is smaller) is not moved or reordered from Rangefinder: its card says so, it has no Move control, and a request for it is refused before any of its stories is asked for. Make the change in Jira. One request can therefore never write to more than twelve tickets.

**A stage said by a label** is set story by story, as for one issue; the list to confirm is where the labels are shown, so no second question is asked about them.

**Limits.** What a move would do to a column's limit is counted as the limit counts: where limits count slices, a slice of several stories is one more; where they count tasks, its stories are the tasks, so the stories not yet in the column are what is added. Never both.

**The sample data.** `tracker.groupedSlice: true` with `tracker.kind: memory` (as `config/demo.moves.yaml` has it) adds one sample slice shown from three stories, to try this on.

**What the card says.** The server says with every card whether it would move it, and the page offers a move exactly there: a slice's card moves (with its stories); a story's task card does not; a slice of more than twelve stories does not.

### Reordering by rank

On the Upstream board with **Order: Rank**, a slice that has a rank and is not yet released can be reordered among the slices it is listed with: drag it onto another slice of the same column to put it just before that one, or use **Up**, **Down** and **Top** (named "Move up", "Move down" and "Move to top" for a screen reader). Top puts it before the highest-ranked slice in flight of that column on the whole board.

Rangefinder first reads both issues as you, exactly as it does for a move: each must be there for your account to see, be the issue that was asked for and not one that has since moved to another project, and be a story that the boards show as a slice. An epic, a defect or a sub-task is not reordered and cannot be the one to go before or after. Then it calls Jira Software's rank API with the issue, the issue to go before or after, and the rank field's id.

**A slice shown from several stories is reordered as one block.** All its stories are put in the new place together, in one call to the rank API (`issues`: every story, in the order they now have among themselves). Which stories those are is read afresh from the tracker's grouping, as for a move, and every one of them is read as you first, with the same checks; one you cannot see refuses it with nothing changed. When the slice to go before or after is itself shown from several stories, "before" is before the best ranked of its stories and "after" is after the worst ranked, so the block lands wholly on the right side of all of them. A story that is one of a slice is not reordered on its own and cannot be the one to go before or after. The twelve-story cap holds for both slices. There is no list to confirm for a reordering: it changes one field, in one call, and can be put back the same way. If Jira answers that it reordered only some of the stories, the page says that part of it was made, and reads the board again; reorder again to finish.

**Where such a slice is then shown.** Its place on the board is still what the tracker works out from its stories: the best rank among its stories that are not released (among them all, when all are released). After a reordering every one of its stories is in the new place, so the slice is too. It is offered only when rank can be relied on: the rank field is known and Jira is not rebalancing its ranks. In key order, or when the tracker gave no rank, the controls are not shown and one line says why.

### A defect's priority

A defect's card has a small **Priority** button. Opening it asks Jira for the priorities you may give that issue (its edit metadata, read as you) and lists exactly those, by the site's own names, with the one it has marked. Choosing one sets it, by its id. The control is offered for issues of `tracker.defects.issueType` only.

**What is sent before a priority is refused.** Asking for a priority that is not allowed writes nothing, but it is not free of requests: Rangefinder reads the issue as you (to see that it is a defect) and reads its edit metadata as you (to see what you may set), and only then refuses. A key that is not of the project, or a body that is not what the route takes, is refused before anything is sent at all.

## What Jira needs

- **Transitions between the mapped statuses.** A column can be moved to only if the workflow has a transition from the issue's status to a status mapped to that column's stage, that the person is allowed to make, with no screen and no required field. [jira-setup.md](jira-setup.md), "For moving work", lists them. `rangefinder check` does not test this: Jira is asked as the person when they try.
- **Jira Software, for rank.** Rank is Jira Software's, kept by its boards, and is changed through its agile API.
- **Permissions on each person's own account.** A personal API token carries no scopes of its own: it can do whatever its account can. To move: Browse projects and Transition issues. To set a stage's label or a priority: Edit issues. To reorder: Schedule issues. A person without one of these is told that Jira did not allow it.

The account in `tracker.auth` needs nothing more than before. On a shared server it can stay read-only.

## What the page says when a move is not made

Jira's own error text never reaches the browser. Each refusal is one of these fixed phrases; some are followed by a few words of Rangefinder's own, such as "(Jira answered 403)", and some by a link to the issue.

| Code                   | The phrase                                                                                                                                                                                                    |
| :--------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `not_connected`        | Connect your Jira account first, on the Settings page.                                                                                                                                                        |
| `reconnect_needed`     | Jira no longer accepts your connection. Connect your Jira account again on the Settings page.                                                                                                                 |
| `bad_issue_key`        | That is not an issue of this tracker's project.                                                                                                                                                               |
| `not_movable`          | Rangefinder does not move this kind of issue: make the change in Jira.                                                                                                                                        |
| `unmapped_stage`       | The issue is in a status Rangefinder has no stage for, so it cannot be moved from here.                                                                                                                       |
| `stage_not_on_board`   | That is not a move between two columns of a board.                                                                                                                                                            |
| `no_such_move`         | Jira's workflow offers no such move for you from here.                                                                                                                                                        |
| `move_in_jira`         | This move needs fields or a screen that only Jira shows: make it in Jira.                                                                                                                                     |
| `workflow_refused`     | Jira's workflow refused this move (a condition or a validator of the transition): make it in Jira.                                                                                                            |
| `choose_transition`    | Jira offers more than one way to make this move: choose one.                                                                                                                                                  |
| `confirm_labels`       | This move changes labels on the issue in Jira: confirm it. (With the labels it adds and removes.)                                                                                                             |
| `move_partial`         | Only part of the move was made. (Followed by what was done, what was not, and what to do; for a slice of several stories, by how many were moved, were not, and were not attempted, with each ticket listed.) |
| `rank_unavailable`     | Rank is not available just now, so nothing was reordered.                                                                                                                                                     |
| `not_a_defect`         | A priority can be set here for defects only.                                                                                                                                                                  |
| `priority_not_allowed` | That is not a priority Jira allows for this issue.                                                                                                                                                            |
| `not_allowed_by_jira`  | Jira did not allow it: your account does not have the permission there.                                                                                                                                       |
| `issue_not_found`      | Jira has no such issue, or your account cannot see it.                                                                                                                                                        |
| `jira_conflict`        | Jira refused the change as the issue now stands. Reload and try again.                                                                                                                                        |
| `jira_unavailable`     | Jira could not be reached or did not answer. Reload to see what Jira now says.                                                                                                                                |
| `too_many_requests`    | Too many changes in a short time: wait a minute and try again.                                                                                                                                                |
| `move_the_slice`       | This story is one of the stories shown together as a slice: move the slice, and its stories move with it.                                                                                                     |
| `confirm_group`        | This slice is several tickets in Jira, and they move together: confirm what will change. (With each ticket.)                                                                                                  |
| `group_refused`        | Not every ticket of this slice can make this move, so none was changed. (With each ticket's reason.)                                                                                                          |
| `group_too_large`      | This slice is shown from more stories than Rangefinder changes in one go: make the change in Jira.                                                                                                            |
| `grouping_unavailable` | Which stories make up this slice could not be read from Jira just now, so nothing was changed.                                                                                                                |

While a move is being made the card says so, and stays where it is. A second choice or drop for the same card does nothing until the first has been answered. If it is refused the card has not moved, the phrase is beside it, and the keyboard is on the card's own button. When it is made the card says "done, reading the board again" until the board has been read; if no new reading has arrived after ten seconds it says so and asks for Refresh, so a card never stays on "done".

A move that was made and could not be read back is not a refusal and is not shown as one: "The move was made, but Rangefinder could not read the issue back from Jira.", followed by what was written.

Testing or removing a connection has phrases of its own; the one worth knowing is "Your connection could not be read. Connect again.", for a kept row that does not open.

## The API

For the record; the boards and the Settings page are the only clients. Every write must be JSON sent as `application/json`, a `DELETE` included, which a form on another site cannot do; with local identity every route answers only to loopback host names; and all of them are behind the same sign-in as everything else.

On the routes that write as a person (everything below but the two `GET`s), a request that says it was made by a page of another site is refused with 403 `cross_site` before anything is done: one whose `Sec-Fetch-Site` header is `cross-site`, or whose `Origin` header names an origin that is not this deployment's. This deployment's origin is the host the request was addressed to, which is what the proxy in front passes on, or `server.publicUrl` where the config gives it. A request that carries neither header (an older browser, a command line) is held to the JSON rule alone.

| Route                             | Who                         | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| :-------------------------------- | :-------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/connection`             | anyone signed in            | The asker's own connection: whether moves are on, connected or not, the Jira display name. For an admin, a count.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `PUT /api/connection`             | anyone signed in            | `{"token": "...", "email": "..."}` (email optional). Checked with Jira, then kept for the asker.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `POST /api/connection/test`       | anyone signed in            | `{}`. Asks Jira whether the asker's kept token is still taken.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `DELETE /api/connection`          | anyone signed in            | Removes the asker's own connection.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `POST /api/issues/:key/move`      | anyone signed in, connected | `{"toStage": "in-build"}`, with `"transitionId"` when choosing and `"confirmLabels": true` once the labels were shown. Answers `{"now": ..., "written": "..."}`: what Jira now says (`null` when it could not be read back) and what was written; or 409 with the choices, or with the labels. For a slice shown from several stories: 409 `confirm_group` with `members` (each ticket) and `plan`; then the same request with `"confirmMembers": [the keys listed]` and `"confirmPlan": the plan`, and `"transitions": {"KEY": "id"}` where stories have several ways. Answers with `members` as well. |
| `POST /api/issues/:key/rank`      | anyone signed in, connected | `{"before": "CLAIM-2"}` or `{"after": "CLAIM-2"}`, exactly one. A slice shown from several stories is put there as one block.                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /api/issues/:key/priorities` | anyone signed in, connected | The priorities Jira allows the asker to give that defect.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST /api/issues/:key/priority`  | anyone signed in, connected | `{"priority": "High"}`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

A refusal carries `changed`: true when something was, or may have been, written in Jira before it was said. `GET /api/issues/:key/priorities` is counted against the bound on reads, not the bound on moves.

An issue key is checked by its shape and against `tracker.projectKey` before the person's credential is read or anything is sent: the issue's own, and every key a body names (`before`, `after`, the keys of `confirmMembers` and of `transitions`). The keys of `confirmMembers` are only compared with what the tracker finds; a key of `transitions` that is not one of the slice's stories refuses the request. Neither can add a ticket to a move, and a body can name at most twelve. The person's token is only ever sent to `tracker.baseUrl`: every address is made from that origin and a checked key, redirects are refused, every request has a timeout, and no address found in anything Jira sends is ever asked for. With `tracker.moves` absent, or the board module off, the `/api/issues` routes and the writing `/api/connection` routes answer 404.

## What is not recorded by Rangefinder

A move writes no note of Rangefinder's own on the ticket. The only way Rangefinder writes notes today is with the shared account of `tracker.auth`, and a move must never use that; writing a comment as the person would mean asking more of their account than the move itself. Jira's own history of the issue records who changed the status, the label, the rank or the priority, and when, under the person's own name: that is the record.

## Upgrading

The first start of a version with this feature moves the store to schema version 4 (a table for people's own connections), whether or not `tracker.moves` is set. An older version of Rangefinder refuses a store written by a newer one, and there is no way back down: **back up the store's file before upgrading** ([settings.md](settings.md), "Backup and restore"), and to roll back, restore that backup with the older version. Connections made since the backup are lost with it; people connect again.

## Later: signing in with Atlassian instead of pasting a token

The moves ask a `PersonCredential` for the authorisation of each request and know nothing of what is behind it. An OAuth (3LO) connection can be added as another kind of credential without the moves changing: [moves-oauth.md](moves-oauth.md) is the design note. It is not built.

## Not yet proved

- None of this has been run against a real Jira site. The requests and the shapes of Jira's answers are written from memory of Jira Cloud's REST API v3 and Jira Software's agile API 1.0: the transitions list with `expand=transitions.fields`, `hasScreen` and each field's `required`; making a transition with `{"transition": {"id": ...}}`; editing labels with `{"update": {"labels": [{"add": ...}, {"remove": ...}]}}`; the edit metadata's `fields.priority.allowedValues`; setting a priority by id; `PUT /rest/agile/1.0/issue/rank` with `rankBeforeIssue`, `rankAfterIssue` and `rankCustomFieldId`; and `emailAddress` in the answer of `/rest/api/3/myself`.
- The two reads made with the configured account for the site's own names and ids are from memory too: `GET /rest/api/3/project/{key}/statuses` giving each issue type with its `id`, `name` and `statuses[{id, name}]`, and `GET /rest/api/3/priority` giving `[{id, name}]`. That a status, an issue type and a priority carry the same `id` whoever asks, and that a transition's `to.id` is that status id, is assumed.
- That Jira answers 204 to each of those writes, 401 to a revoked token and 403 to a permission it withholds, is assumed. That it answers 400 to a transition a condition or a validator refuses is assumed; a 400 for any other reason is said in the same words.
- That API tokens with scopes are refused at a site's own address is from Atlassian's description of them, not from trying one.
- `Sec-Fetch-Site` and `Origin` are sent by current browsers. Behind a proxy that rewrites the `Host` header to something other than the address people use, set `server.publicUrl`, or the app's own requests that carry an `Origin` will be refused.
- Whether a site's privacy settings hide a person's own `emailAddress` from `/myself` when asked with that person's token is not known. If they do, connecting is refused with "Jira did not say which email address that account has", and `allowOtherAccountEmail` is the way round it.
- For slices shown from several stories: that `PUT /rest/agile/1.0/issue/rank` takes several keys in `issues` and puts them, in that order, before or after the one named, and answers 207 when it reordered only some, is from memory of the agile API. What a 207 says about which ones is not read. That a reading of up to ten thousand stories can be made for every such request without Jira minding is assumed; it is counted as ten requests against the person's bound whatever it took.
- A reading of the stories that was cut short at its limit (more than ten thousand stories in scope) refuses every move of a story whose title names a platform, since its slice might lack stories. That path has no test of its own.
- Drag and drop has been exercised by tests that send the browser's drag events and by headless Chrome; it has not been tried on a touch screen. The Move button does not depend on it.
