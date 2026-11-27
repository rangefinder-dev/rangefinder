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

- every request that may change something in Jira (a move, a reorder, a change of priority) that got as far as the person's credential being used, whether Jira then made it or refused it. A move or a reordering of a slice shown from several stories is **one** act here, however many tickets it changes. **Asking for the list** of what such a move would change, or being asked which way a story should go, changes nothing and cannot: it is **not** an act, and is not counted here (what it asks of Jira is counted against the bound on requests, below);
- every Connect and every Test the connection.

A request refused before that (not connected, a key that is not one, a body that is not what a move takes) is not counted. Looking up the priorities a defect may be given is a read, and is counted apart, against five times the bound: opening a few lists does not use up a person's moves. Past either bound the person is told to wait a minute, and nothing is asked of Jira.

**A bound on requests to Jira, as well.** One move of a slice shown from several stories asks Jira several things for every story, so counting acts alone would let such a slice be used to ask a great deal of Jira. What a person's moves and reorderings ask of Jira is therefore counted in requests too, over the same sixty seconds: at most ten times `perMinute`, and never fewer than 120 (600 a minute by default). Every request made as the person counts one. A reading of the stories made for the person's move, to know which of them a slice is, counts the search requests it took (one for each page of stories), and nothing when a reading already held served. Before the first write of a move, everything its writes and its readings will need is counted in one go, and whatever of that is then not used is given back: the bound can refuse a move, with nothing changed, but it never stops one half way. Past it the person is told to wait a minute. `rangefinder check` prints the figure.

**A bound on fresh readings of the stories, for everyone together.** A move or a reordering of a story whose title names a platform reads the stories afresh from Jira, with the account in `tracker.auth` (see "A slice shown from several stories"). That reading is the one the boards share, so it is bounded for the deployment as a whole and not per person: a tenth of `perMinute` a minute, and never fewer than 6 (6 by default). Requests that arrive while one is being made share the single reading that follows it; there is never one reading per request. Past the bound nothing is read and the person is told "The stories have been read afresh from Jira too often in the last minute: nothing was changed, try again shortly." The boards' own readings are not counted and are never held up by it.

**Notes share that bound, and the lock.** With `tracker.writes.enabled` as well, writing a note on such a slice asks which stories it is in the same way, and counts against the same bound when it has to read afresh (it uses the boards' reading when that is a few seconds old; creating the tasks of a plan always reads afresh). It also holds the slice's stories for the length of the write with the same lock a move holds, so a move of a slice whose note is being written is refused with "This slice is being moved by another request just now", and the other way about. Nothing else about a move is changed by it. See "Notes on a slice shown from several stories" in [jira.md](jira.md).

**What a very low `perMinute` means for such slices.** The list and the move each read the stories once, so six fresh readings a minute is about three moves of such slices a minute for the whole team, or six reorderings. With `perMinute` under 60 that floor of six still holds; to allow more, raise `perMinute` (120 gives 12 readings a minute). The bound on requests has a floor too (120), which is what one move of a twelve-story slice can need (a list of twelve stories asks about 25 things, and the move about 60): with a very low `perMinute` a person can still make one such move a minute, and not much more. And since connecting, testing a connection and every move share `perMinute`, a value of 1 or 2 allows almost nothing: it is meant as a brake, not as a setting to run on.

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
| Upstream | slice               | backlog, proposed, being shaped, committed, ready | Proposed, Being shaped, Committed                                            |
| Upstream | slice               | released, closed                                  | Released, Closed                                                             |
| Release  | slice               | ready for release, in release testing, released   | Ready for release, In release testing, Released                              |
| Release  | defect              | ready for release, in release testing             | Ready for release, In release testing                                        |

So a sub-task moves only between the Team board's stages; a defect moves there and between the Release board's two columns that hold defects (it has no Released column); only a slice is moved on the Upstream board. Anything else is refused whatever the workflow would allow.

The Upstream board has one column for all of delivery, which names no stage, so nothing is moved into or out of delivery from it: starting work is the team's act, on the Team board, and release is the Release board's. An issue in a status Rangefinder has no stage for cannot be moved from here at all.

**Limits and tasks or defects.** When a task or a defect is moved on the Team board into a column that would then be past its limit, the page says so first ("This takes In build to 4 of 3.") and offers "Move anyway" and "Cancel". The limit is the team's agreement; breaking it is the person's decision, made knowingly. **A slice is asked once, by the server**: the page asks nothing first, the limit is a gate, and the one confirmation shows the gate with the box for the comment. See "Gates" below.

### A slice shown from several stories

With `tracker.platformStories`, several Jira stories (one per platform, with the same title but for the platform) are shown as one slice, each story a task of it. Such a slice **moves its stories together**. A story no other shares a title with is a slice of one, and moves as any story does. Sub-tasks and defects are moved as usual.

**Which stories.** The stories of the slice are what the tracker's grouping says they are when the request is handled, never what a page sends. The order of things is: the story named is read as the person (so somebody who cannot see it is told so and nothing more is done); then, if its title names a platform, the stories are read afresh with the account in `tracker.auth`, in a reading that began after the request arrived; then every story of the slice is read as the person. When that fresh reading cannot be had, or was cut short at its limit so that a slice might lack stories, nothing is changed ("Which stories make up this slice could not be read"), and the boards keep the reading they had: what the boards share is replaced only by a reading that worked.

**Membership is as Jira's search has it.** The reading is a search, and Jira's search can trail its own data by a few seconds. A story retitled into or out of a slice, or created, in the last seconds may not yet be where the search puts it. The list to confirm shows exactly the tickets found; if it is not what you expect, wait a moment and ask again.

**A story whose title names no platform needs no fresh reading.** Stories are put together by one rule only: the configured title prefixes. A title that starts with none of them is in no slice of several stories, whatever any reading says, and the title used is the story's own, just read as the person. So such a story is moved without reading the stories afresh. It is still asked whether the boards show it at all (`tracker.scope`), of the reading the boards already share (made, as a board would make it, only if there is none).

**A story is not moved on its own.** The stories of such a slice are shown as its task cards. Those cards have no Move control and cannot be dragged, and a request for one is refused: "move the slice, and its stories move with it." To move one platform's story alone, do it in Jira.

**Never against the direction of the move, and one stuck story does not stop the rest.** A slice stands where the least advanced of its stories does, so its stories can be at different stages. The direction of a move is the slice's own: where it is shown, against the stage chosen.

- **Forward:** only the stories behind the stage move. A story already at it, or beyond it, is left as it is.
- **Backward:** only the stories ahead of the stage move. A story at or behind it is left.
- A story that would move, but stands where no board moves a slice from to that stage (one already released, say), is passed over: it is not moved, and it does not stop the others.
- Left and passed-over stories are listed in the list to confirm and in the outcome, with why ("already in In testing: left as it is", "Released: not moved from this board"), and are part of what is confirmed.
- If no story would move, the page says "Every ticket of this slice is already there or is left as it is", lists each, and nothing is written.
- The move itself has to be one a board has, from where the slice stands to the stage chosen; otherwise it is refused as for one issue.

**The list to confirm, always.** Choosing a column for such a slice changes nothing at first. The page shows a small list of every ticket and what the move means for it: its key, its platform, its own title and its status in Jira (as text), the stage it goes from and to, and the labels it gains and loses. A change backwards is said in words ("back to In build: a move backwards"). The keyboard starts on Cancel, Escape cancels, and a key still held down from choosing the column confirms nothing. Only "Move N tickets" makes the move, and what is then sent is the exact keys that were listed, with a value the server gave that stands for that list. The keys are only ever compared: if the stories the tracker now finds are not exactly those, or what the move means for any of them is no longer what was listed (somebody moved one in the meantime, or its labels changed), nothing is changed and the new list is shown, saying it is no longer what you were shown.

**No ticket is changed unless every story that is to move can.** Before the list is shown, and again before anything is written, Rangefinder makes a dry pass, as you: it reads **every** story, and for each one that is to move, the transitions Jira's workflow offers you for it, by the same rules as for one issue (exactly one transition to the stage, no screen, no required field, not a blocked status, ids not names). If a story cannot be read (you cannot see it, or its status has no stage), or one that is to move cannot make the move (no transition, a screen), **nothing is changed for any of them**, and the page lists each ticket with its reason. Where a story's workflow offers several transitions, the page asks which; it asks once for all the stories that are offered the same ones, not once per ticket.

**One move of a slice at a time.** From before the dry pass to the last write, the slice and every one of its stories are held by the request that is moving them. A second request for the same slice, for one that shares a story with it, or to reorder it or against it, is refused at once ("This slice is being moved by another request just now") and writes nothing; it does not wait. This is kept in the server's memory, which is enough for the one server process a deployment runs.

**Then one at a time, each read again first, and a failure stops it.** The stories are changed one after another, in the order of their keys. Just before each one's change it is read again, as you: if somebody has moved it to the stage in the meantime it counts as done and is not sent again; if it is otherwise no longer what the list was made from, the move stops there ("This ticket was changed in Jira while the move was being made"). At the first story Jira refuses, Rangefinder stops. It does **not** undo the ones already moved: the workflow may have no transition back, and making one would be a second change nobody asked for. The page then says which of these happened:

- **All moved.** The board is read again.
- **None moved**, with each ticket's reason. Nothing was changed. (Also when the very first change is refused.)
- **Partly moved** ("Only part of the move was made"), with each ticket under a heading: **Moved**; **Not moved**, with why (a ticket whose status changed and whose label then did not is here, with what was done to it); **May or may not have been moved**, for a ticket whose change Jira did not answer, which is counted and listed on its own and never as not moved; and **Not attempted**. The board is read again, and shows the slice where its least advanced story now is.

**When Jira is too busy.** If Jira answers a change with "too many requests" (429), that change was not made: the ticket is listed as not moved, with "try again shortly", and the move stops there.

**To finish a move that was partly made**, read the board again to see where each story is, then make the move again: the stories already at the stage are left alone, and only the others are moved (after the list is confirmed again). Or finish it, or put it back, in Jira.

**A move Jira accepted is never reported as refused** here either: if every change was made and one of the stories cannot then be read back, the page says the move was made and which tickets were moved.

**At most 12 stories.** A slice is shown from at most 50 stories; one request changes at most 12 of them. A slice shown from more than twelve stories is not moved or reordered from Rangefinder: its card says so, it has no Move control, and a request for it is refused before any of its other stories is asked for. Make the change in Jira. One request can therefore never write to more than twelve tickets.

**A stage said by a label** is set story by story, as for one issue; the list to confirm is where the labels are shown, so no second question is asked about them.

**Limits.** What a move would do to a column's limit is counted as the limit counts: where limits count slices, a slice of several stories is one more; where they count tasks, its stories are the tasks, so the stories not yet in the column are what is added. Never both. A card lists only so many of its tasks; where a story is among those left out, the page says "at least".

**The sample data.** `tracker.groupedSlice: true` with `tracker.kind: memory` (as `config/demo.moves.yaml` has it) adds one sample slice shown from three stories, to try this on.

**What the card says.** The server says with every card whether it would move it, and the page offers a move exactly there: a slice's card moves (with its stories); a story's task card does not; a slice of more than twelve stories does not.

### Reordering by rank

On the Upstream board with **Order: Rank**, a slice that has a rank and is not yet released can be reordered among the slices it is listed with: drag it onto another slice of the same column to put it just before that one, or use **Up**, **Down** and **Top** (named "Move up", "Move down" and "Move to top" for a screen reader). Top puts it before the highest-ranked slice in flight of that column on the whole board.

Rangefinder first reads both issues as you, exactly as it does for a move: each must be there for your account to see, be the issue that was asked for and not one that has since moved to another project, and be a story that the boards show as a slice. An epic, a defect or a sub-task is not reordered and cannot be the one to go before or after. Then it calls Jira Software's rank API with the issue, the issue to go before or after, and the rank field's id.

**A slice shown from several stories is reordered as one block.** All its stories are put in the new place together, in one call to the rank API (`issues`: every story, in the order they now have among themselves). Which stories those are is read afresh from the tracker's grouping, as for a move (and with the same exception for titles that name no platform), and every one of them is read as you first, with the same checks; one you cannot see refuses it with nothing changed. A story that is one of a slice is not reordered on its own and cannot be the one to go before or after. The twelve-story cap holds for both slices, and both are held for the length of the request, as for a move. There is no list to confirm for a reordering: it changes one field, in one call, and can be put back the same way.

**Before and after a slice whose stories are spread out.** The stories of one slice need not be next to each other in Jira's order. "Before" such a slice is before the best ranked of its stories, and "after" is after the **worst ranked** of them, so the block lands wholly on the right side of all of them. After a slice whose stories are far apart is therefore after its last story, which can be a long way below where the slice is shown (it is shown by its best ranked unreleased story).

**When Jira reorders only some.** If Jira answers that it did not reorder every story (a 207), its answer is read for which: the page names the stories that were reordered and those that were not. If the answer does not account for every story exactly, the page says that it is not known which were reordered, or whether any was; it never says "some" without knowing. Either way the board is read again; reorder again to finish.

**Where such a slice is then shown.** Its place on the board is still what the tracker works out from its stories: the best rank among its stories that are not released (among them all, only when all are released). After a reordering that Jira made in full, every one of its stories is in the new place together, so that best rank is there too.

### A defect's priority

A defect's card has a small **Priority** button. Opening it asks Jira for the priorities you may give that issue (its edit metadata, read as you) and lists exactly those, by the site's own names, with the one it has marked. Choosing one sets it, by its id. The control is offered for issues of `tracker.defects.issueType` only.

**What is sent before a priority is refused.** Asking for a priority that is not allowed writes nothing, but it is not free of requests: Rangefinder reads the issue as you (to see that it is a defect) and reads its edit metadata as you (to see what you may set), and only then refuses. A key that is not of the project, or a body that is not what the route takes, is refused before anything is sent at all.

## Gates

The owner's decision, in the owner's words: **"Enforce via adding a comment but never prevent anything actually happening."**

A gate is a named rule that is looked at when a person asks to move a slice (or a slice shown from several stories) through Rangefinder. A move that breaks a gate needs the person to add a comment saying why. With the comment, the move goes ahead. That is all a gate does:

- **Rangefinder never prevents a move because of a gate.** There is no refusal for breaking a gate, and there is no setting, in the config file or on the Settings page, that turns a gate into a refusal. A gate in the code has two parts only: whether it is there for a stage, and why a slice breaks it. Tests hold both.
- **The comment is not judged.** It must hold at least one character that can be seen: a comment that is empty, or made only of white space or of characters that draw nothing (the Hangul fillers, the Braille blank, variation selectors, the combining grapheme joiner and the like), does not count. Anything else does. Its length is bounded (1,000 characters; a longer one is answered 400 with that said plainly, as is a gate id that is not one) and nothing else about it is looked at.
- **The refusals that are not gates stay as they were**: not signed in, no Jira connection, a list that is no longer the one shown, the bounds on how often, and Jira itself refusing.
- **With `tracker.moves` left out there are no moves, so there are no gates**, and nothing here applies.
- **Tasks and defects are not gated.** A gate is a rule about moving a slice. A task or a defect moved into a full column is still told of the limit first, as before.

### The gates there are

| Id                 | Name             | When it is there                                                                                                                                                                                                                                                          | When a move breaks it                                                                                                                                                                                                                                                                                                                                                                                          |
| :----------------- | :--------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ready-conditions` | Ready conditions | Only with `modules.specify` on. With it off the gate does not exist and nothing is said.                                                                                                                                                                                  | The slice is moved into Ready and it does not meet the ready conditions ([specify.md](specify.md)): its specification's six, "the specification says why" among them, and the two that say it is shaped, "has a design" and "has a solution design" ([shape.md](shape.md)); or it has no specification, or the specification could not be read. Never for a spike or enabling work, which is not held to them. |
| `column-limit`     | Column limit     | For each column that has a limit in force (`board.limits`), set or suggested. With no limits set at all, the book's suggested limits are the ones this gate uses: Ready 6, In build 4, In testing 3. Setting a column's limit to `null` removes the gate for that column. | The slice is moved into a column that is at or over its limit, or the move itself brings more than fit. Counted exactly as the Team board counts: tasks or slices (`board.countBy`), and each defect once.                                                                                                                                                                                                     |

Each gate says why in one sentence made from what was read: "Ready already holds 6 of 6 slices. That is the suggested limit.", "In build already holds 4 of 4 tasks. That is the limit the team set.", "This slice has no specification, so none of its ready conditions is met."

**Whose limit.** The count is the Team board's count for the team that owns the slice. A slice with no owning team is held against the board of `defaultTeam` (every team, when that is `null`).

**After an upgrade.** The ready conditions gained a sixth, "the specification says why", and then a seventh and an eighth, "has a design" and "has a solution design". A slice already in Ready whose specification has no why on any line, or whose shape has neither the links nor a line saying why none is needed, is from then on a slice sitting past this gate: see "Upgrading".

**A spike or enabling work moved into Ready** is not asked the ready conditions and is not asked for a comment. Its gate log gets one line saying so and why ("Ready conditions not asked on the move to Ready: this is a spike, and a spike is not held to them."), written with the person's own Jira connection like every line of a move; if it cannot be written the move stands and the person is told. The line is not a gate comment and is counted as none. The walk of the board says how many items in Ready are exempt that way ("2 items in Ready are a spike or enabling work: the ready conditions were not asked of them."). With `modules.specify` off there are no ready conditions to be exempt from, and neither is said.

**The two that come with Shape join this gate by themselves.** The gate reads the ready conditions, whatever they are: there is no setting for which of them it asks about.

**Spikes and enabling work.** The ready-conditions gate never asks about one: a spike has no examples. The column-limit gate asks about one as it does about any slice, since it fills a column like any work.

**What is not a gate.** The limit on slices shaped and not started (`board.shapedLimit`, two unless set) advises only, in this version: no move is asked for a comment because of it. It is pointed out on the Upstream board and in the walk ([shape.md](shape.md)). A gate may follow.

**The registry.** The gates are a small list in `packages/server/src/gates.ts`. Others are meant to follow (into In build when right-sizing fails or the team already has two active slices; to Released without a release decision; to Closed without a Learn decision). Only the two above exist today.

### The flow

1. The request to move is looked at on the server, against a reading of the tracker made for it at that moment.
2. If it breaks one or more gates and carries no comment, **nothing is moved**. The answer is 409 `comment_needed` and names each gate with its reason. The page shows them with a box for the comment.
3. The person writes why and confirms. The same request is sent again with `comment` and `gates` (the ids of the gates it answers).
4. The server looks at the gates again. If the gates now broken are the ones answered, or fewer, the move goes ahead. If a gate is broken that the request did not answer, it asks again and shows it. What was written is kept in the box.

**One confirmation, not two.** Where the move would ask something else first (the list to confirm for a slice shown from several stories, or the labels it changes), that question and the gates come in one answer: `confirm_group` or `confirm_labels`, with `gates` beside the list or the labels. The page shows one dialog with the list, the gates and the comment box, and one button sends the lot. Dragging a card and using its Move button go the same way.

**When the gates cannot be checked.** If the reading for the gates fails, the move is not refused. Each gate that is there for that stage asks for the comment and says that it "could not be checked just now". With the comment, the move goes ahead as far as Jira lets it.

**How often, and how fresh.** Looking at gates reads the tracker with the account in `tracker.auth`: the slice, the Team board's count, and the slice's specification. Nothing the tracker holds for the boards is dropped for it: only the notes it keeps for a moment are, so a specification changed just now is read as it is, and the board's count is what the tracker holds, which is never more than a few seconds old. (In the test double an ask costs 7 requests where stories are not shown together, as before, and 7 where they are, down from 8; and the next reading of the boards is no longer made to start again.)

**No bound of the gates' own ever refuses a move.** A move is counted against the ordinary bound on moves (`perMinute`) when it is attempted, and only then: a request that ends in being asked for a comment, or asked again because another gate is broken, uses up none of a person's moves. The readings made for gates are bounded at five times `perMinute` in a minute for each person. Past that nothing is read and nothing is refused: the gates there are for the stage say "could not be checked just now" and ask for the comment, and a request whose comment answers them goes ahead. A gate is never skipped for a slice, and a task or a defect is never asked for a gate comment. So past the bound it must still be known what the issue is: where the last reading made for gates found it out, or the request carries what only a slice's move does (the gates it answers, or the stories it confirms), nothing is read; otherwise that one issue is read, once, for its type and parent only (one request, never a board). **Only "is a slice" is remembered, for 30 seconds and no longer; "not a slice" is never remembered.** A task can be made a story in Jira at any moment, so an issue not known to be a slice gets that one small read each time, and a gate is never skipped on the strength of an old answer. What is remembered is never used across a change of type that a reading has seen: a reading that finds the issue is no slice takes away what was remembered at once. A slice is asked for the comment; a task or a defect is moved with nothing asked. When even that one read fails the issue is taken for a slice and asked.

**A comment where no gate was broken.** If the request carries a comment and no gate turns out to be broken when the move is made, the move is made, the comment is not written, and the answer says so: "No gate was broken when the move was made, so your comment was not recorded."

### What is written, and where

Beside the move, once it is made:

- **A comment on the ticket, as the person**, with their own Jira credential (for a slice shown from several stories: on the slice's own ticket, its lead story, once). It says the move, each gate broken with its reason, and the person's words. On a shared server the account in `tracker.auth` is never used for it.
- **A line for each gate in the slice's gate log** ([gate-log.md](gate-log.md)), **as the person too**: the gate's id, the move, the reason, the comment, who and when. It is written with the person's own Jira connection, as a note of their own on the ticket that the gate log is read together with. It does not need `tracker.writes.enabled`: it is the person's act, covered by `tracker.moves`. The comment is cut to what one line of the log holds; the comment on the ticket has all of it.

**A gate comment is a person's own Jira comment.** Anyone who can comment on the ticket can write one, under their own Jira name, and that is the intended level of trust: it is their comment. It cannot claim to be anybody else's, and it cannot pass for any other kind of record. From such a note Rangefinder takes only the lines that are gate comments (`Gate comment [gate-id] ...`) and ignores every other line; who made it is the comment's author as Jira reports it, never a name in its text ("author not known" where Jira gives none); and when is the time Jira says the comment was made, never a time in its text. Everything else that goes by the gate log (which tasks a plan made, for one) reads only the log Rangefinder keeps itself.

**Every write of a gated move is the person's own**: the move, the comment and the gate-log line. The account in `tracker.auth` writes nothing for it. If the person's connection cannot write the gate-log line, the answer says so ("...its line in the gate log could not be written with your Jira connection (Jira answered 403).") and the shared account is not used in its place. With `tracker.moves.useConfiguredAccount` (one person, their own machine) the configured account is that person, as it is for the move.

**The order: the move, then the comment, then the gate log.** That order loses least.

- A move that fails has left nothing behind. No comment on the ticket claims a move that was not made.
- If the move is made and the comment cannot be written, the move stands. The page says so plainly ("The move was made, but your comment could not be written on CLAIM-2 (Jira answered 403). Add it to the ticket in Jira.") and the gate-log line, which carries the same words, is still attempted, with the person's connection.
- The other order would let a failed comment hold up a move, which a gate must never do, or would leave a statement on the ticket that is not true.
- Nothing is tried twice, and a move is never made again by Rangefinder itself.
- Where only part of a slice's stories moved, the comment and the gate-log line say "only part of it was made".

### A move made in Jira itself

Rangefinder does not see a move made directly in Jira when it is made, and does nothing about it then. **Walk the board points it out afterwards**, under "Past a gate with no comment recorded": a slice sitting in Ready without its ready conditions, or in a column over its limit, whose gate log has no comment for that gate. It advises, and blocks and moves nothing ([board.md](board.md)).

**A gate comment added afterwards answers the walk.** Someone who moved a slice directly in Jira, or anyone else who can comment on the ticket, can add a gate comment after the move, in Jira, and the walk then stops pointing the slice out. That is intended: it is the same level of trust as any gate comment, which is a person's own Jira comment under their own name. The walk asks that somebody has said why, and never who or how soon.

**Which comment answers.** A recorded comment answers the walk only if it is for the same gate and the same stage, and was recorded at or after the slice last entered that stage, by the tracker's own history of moves. So a comment for In build does not answer for In testing, and a comment made before the slice went back and came in again does not answer for the second visit. Both times are the tracker's own (when Jira says the comment was made, and when its history says the slice came in), so no allowance is made for clocks that differ. Where the tracker has no history for the slice, the gate and the stage are all that can be matched, and an earlier visit cannot be told apart.

**Which slices a full column names.** A column over its limit names the slices that came into it when it was already full, latest first, and not the ones that were there before: of everything in the column in the order it arrived, those past the limit. Where limits count tasks, whose arrival no history has, it is the slices that came in last, as many as the column is over by. Where the tracker keeps no record of when a slice entered a stage, no slice is named: the walk says the column is over its limit and that which slice went past the gate is not known.

**A gate that becomes broken while a move is being made.** The gates are looked at, and then the move is made; in between, somebody else may fill the column. The move is then made with no comment, since none was asked for. Rangefinder leaves it: the walk points that slice out, as it does a move made in Jira.

### Trying it

`rangefinder serve --config config/demo.gates.yaml` has the sample data with moves and Specify on, In build at its limit, and a slice with no specification. Move CLAIM-2 into In build, or (with "Show backlog") CLAIM-20 into Ready: each asks why, and goes ahead with a comment.

## What Jira needs

- **Transitions between the mapped statuses.** A column can be moved to only if the workflow has a transition from the issue's status to a status mapped to that column's stage, that the person is allowed to make, with no screen and no required field. [jira-setup.md](jira-setup.md), "For moving work", lists them. `rangefinder check` does not test this: Jira is asked as the person when they try.
- **Jira Software, for rank.** Rank is Jira Software's, kept by its boards, and is changed through its agile API.
- **Permissions on each person's own account.** A personal API token carries no scopes of its own: it can do whatever its account can. To move: Browse projects and Transition issues. To add the comment that goes with a move that broke a gate: Add comments. To set a stage's label or a priority: Edit issues. To reorder: Schedule issues. A person without one of these is told that Jira did not allow it.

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
| `nothing_to_move`      | Every ticket of this slice is already there or is left as it is: nothing was changed. (With each ticket.)                                                                                                     |
| `slice_busy`           | This slice is being moved by another request just now: wait for it to finish, then look again.                                                                                                                |
| `grouping_busy`        | The stories have been read afresh from Jira too often in the last minute: nothing was changed, try again shortly.                                                                                             |
| `jira_busy`            | Jira is taking too many requests just now and did not make this change: try again shortly.                                                                                                                    |
| `changed_meanwhile`    | This ticket was changed in Jira while the move was being made, so it was left as it now is.                                                                                                                   |
| `comment_needed`       | This move breaks a gate. Say why in a comment, and the move goes ahead. (With each gate and its reason. Not a refusal: with the comment the move is made.)                                                    |
| `grouping_unavailable` | Which stories make up this slice could not be read from Jira just now, so nothing was changed.                                                                                                                |

While a move is being made the card says so, and stays where it is. A second choice or drop for the same card does nothing until the first has been answered. If it is refused the card has not moved, the phrase is beside it, and the keyboard is on the card's own button. When it is made the card says "done, reading the board again" until the board has been read; if no new reading has arrived after ten seconds it says so and asks for Refresh, so a card never stays on "done".

A move that was made and could not be read back is not a refusal and is not shown as one: "The move was made, but Rangefinder could not read the issue back from Jira.", followed by what was written.

Testing or removing a connection has phrases of its own; the one worth knowing is "Your connection could not be read. Connect again.", for a kept row that does not open.

## The API

For the record; the boards and the Settings page are the only clients. Every write must be JSON sent as `application/json`, a `DELETE` included, which a form on another site cannot do; with local identity every route answers only to loopback host names; and all of them are behind the same sign-in as everything else.

On the routes that write as a person (everything below but the two `GET`s), a request that says it was made by a page of another site is refused with 403 `cross_site` before anything is done: one whose `Sec-Fetch-Site` header is `cross-site`, or whose `Origin` header names an origin that is not this deployment's. This deployment's origin is the host the request was addressed to, which is what the proxy in front passes on, or `server.publicUrl` where the config gives it. A request that carries neither header (an older browser, a command line) is held to the JSON rule alone.

| Route                             | Who                         | What                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| :-------------------------------- | :-------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/connection`             | anyone signed in            | The asker's own connection: whether moves are on, connected or not, the Jira display name. For an admin, a count.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `PUT /api/connection`             | anyone signed in            | `{"token": "...", "email": "..."}` (email optional). Checked with Jira, then kept for the asker.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `POST /api/connection/test`       | anyone signed in            | `{}`. Asks Jira whether the asker's kept token is still taken.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `DELETE /api/connection`          | anyone signed in            | Removes the asker's own connection.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `POST /api/issues/:key/move`      | anyone signed in, connected | `{"toStage": "in-build"}`, with `"transitionId"` when choosing and `"confirmLabels": true` once the labels were shown. Answers `{"now": ..., "written": "..."}`: what Jira now says (`null` when it could not be read back) and what was written; or 409 with the choices, or with the labels. Where the move breaks a gate: 409 `comment_needed` with `gates` (each with `id`, `name`, `reason`), then the same request with `"comment": "why"` and `"gates": [the ids]`; a move that was made may answer `"beside": [...]`, what could not be written beside it. For a slice shown from several stories: 409 `confirm_group` with `members` (each ticket) and `plan` (and `gates`, where it breaks one); then the same request with `"confirmMembers": [the keys listed]` and `"confirmPlan": the plan`, and `"transitions": {"KEY": "id"}` where stories have several ways. Answers with `members` as well. |
| `POST /api/issues/:key/rank`      | anyone signed in, connected | `{"before": "CLAIM-2"}` or `{"after": "CLAIM-2"}`, exactly one. A slice shown from several stories is put there as one block.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `GET /api/issues/:key/priorities` | anyone signed in, connected | The priorities Jira allows the asker to give that defect.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /api/issues/:key/priority`  | anyone signed in, connected | `{"priority": "High"}`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

A refusal carries `changed`: true when something was, or may have been, written in Jira before it was said. `GET /api/issues/:key/priorities` is counted against the bound on reads, not the bound on moves.

An issue key is checked by its shape and against `tracker.projectKey` before the person's credential is read or anything is sent: the issue's own, and every key a body names (`before`, `after`, the keys of `confirmMembers` and of `transitions`). The keys of `confirmMembers` are only compared with what the tracker finds; a key of `transitions` that is not one of the slice's stories refuses the request. Neither can add a ticket to a move, and each of the two may name at most twelve keys. Where stories are not shown together (`tracker.platformStories` absent), `confirmMembers`, `confirmPlan` and `transitions` are not fields of the route at all, and a body with one is refused (400). The person's token is only ever sent to `tracker.baseUrl`: every address is made from that origin and a checked key, redirects are refused, every request has a timeout, and no address found in anything Jira sends is ever asked for. With `tracker.moves` absent, or the board module off, the `/api/issues` routes and the writing `/api/connection` routes answer 404.

## What is not recorded by Rangefinder

A move writes no note of Rangefinder's own on the ticket. The only way Rangefinder writes notes today is with the shared account of `tracker.auth`, and a move must never use that; writing a comment as the person would mean asking more of their account than the move itself. Jira's own history of the issue records who changed the status, the label, the rank or the priority, and when, under the person's own name: that is the record.

## Upgrading

The first start of a version with this feature moves the store to schema version 4 (a table for people's own connections), whether or not `tracker.moves` is set. An older version of Rangefinder refuses a store written by a newer one, and there is no way back down: **back up the store's file before upgrading** ([settings.md](settings.md), "Backup and restore"), and to roll back, restore that backup with the older version. Connections made since the backup are lost with it; people connect again.

Notes on tickets changed in one way in the version that made the decision logs add-only: a decision in a specification that replaces another carries `replaces`, and a release decision that has been replaced carries `replaced`. A Rangefinder older than that change cannot read a note that holds either: it says the note cannot be read, shows nothing from it and never writes over it. Notes with no replaced decision read as before. So do not run an older version against tickets a newer one has written to.

**Slices already in Ready when "write down why" arrives.** There is a sixth ready condition from this version on: the specification says why ([specify.md](specify.md)). A slice that met the five conditions and already sits in Ready does not meet the sixth until one example or out-of-scope line of its specification says why. Until then the walk of the board lists it under "Past a gate with no comment recorded" (for the `ready-conditions` gate) and under "Not ready by their specification", and a move of such a slice into Ready through Rangefinder asks for a comment. Nothing is blocked and nothing is moved back. One why on one line, or a gate comment, settles it.

Two more kinds of note came with "write down why". A specification in which any example or out-of-scope line says why is kept as **version 2**; one with no why is still version 1, exactly as before. A Rangefinder older than that change reads version 1 notes as it always did, and says of a version 2 note that a newer version kept it: it shows nothing from it and never writes over it. A specification kept in two comments has two versions, one for each: the comment with the decision log and the sessions holds no why and is always version 1, so an older Rangefinder is never left with a definition it can read beside a log it cannot.

What an older Rangefinder does with a version 2 specification, said plainly, since it cannot be changed from this side. With one comment of a kind on a ticket (`tracker.platformStories` off) it says a newer version kept the specification, shows nothing and refuses every act on it. With `tracker.platformStories` on, the older version does not tell a newer version from damage among a slice's notes: it names the comment as one it cannot read, never writes over it, shows the description's examples, and offers to start a specification beside it. A specification started that way is a second one; if it grew past one comment, its log would be written over the log comment of the first. So do not run an older version against tickets on which a why has been written.

And a slice may hold a `position-why` note, which an older version does not know and does not read.

**Slices already in Ready when Shape arrives.** From this version on there are eight ready conditions: a slice is ready when it is shaped and specified ([shape.md](shape.md)). A slice that met the six and already sits in Ready does not meet "has a design" and "has a solution design" until its shape links each, or says in a line why none is needed. Until then **the walk of the board lists it** under "Not ready by their specification" and under "Past a gate with no comment recorded" (for the `ready-conditions` gate), **and it is asked for a comment**: a move into Ready through Rangefinder asks for one, and a gate comment recorded for that slice in Ready answers the walk. Nothing is blocked, and nothing has to be done before upgrading. To clear the list without comments, open each such slice and link its design and solution design, or say why it needs none: two short acts for each.

Three more kinds of note come with Shape, none of which an older version knows or reads: `shape` on a slice, `feature-shape` on a feature's own ticket (in Jira, the epic), and with `tracker.platformStories` the `shape` note is one of the kinds a slice's stories may hold. An older version leaves them as they are. This is the first version that writes a note on a ticket that is not a slice: the account in `tracker.auth` needs to be able to comment on epics.

A position why now keeps its earlier ones in the readable part of its note as well as in the line Rangefinder reads. Nothing reads the readable part back, and an older version reads such a note as before.

## Later: signing in with Atlassian instead of pasting a token

The moves ask a `PersonCredential` for the authorisation of each request and know nothing of what is behind it. An OAuth (3LO) connection can be added as another kind of credential without the moves changing: [moves-oauth.md](moves-oauth.md) is the design note. It is not built.

## Not yet proved

- None of this has been run against a real Jira site. The requests and the shapes of Jira's answers are written from memory of Jira Cloud's REST API v3 and Jira Software's agile API 1.0: the transitions list with `expand=transitions.fields`, `hasScreen` and each field's `required`; making a transition with `{"transition": {"id": ...}}`; editing labels with `{"update": {"labels": [{"add": ...}, {"remove": ...}]}}`; the edit metadata's `fields.priority.allowedValues`; setting a priority by id; `PUT /rest/agile/1.0/issue/rank` with `rankBeforeIssue`, `rankAfterIssue` and `rankCustomFieldId`; and `emailAddress` in the answer of `/rest/api/3/myself`.
- The two reads made with the configured account for the site's own names and ids are from memory too: `GET /rest/api/3/project/{key}/statuses` giving each issue type with its `id`, `name` and `statuses[{id, name}]`, and `GET /rest/api/3/priority` giving `[{id, name}]`. That a status, an issue type and a priority carry the same `id` whoever asks, and that a transition's `to.id` is that status id, is assumed.
- That Jira answers 204 to each of those writes, 401 to a revoked token and 403 to a permission it withholds, is assumed. That it answers 400 to a transition a condition or a validator refuses is assumed; a 400 for any other reason is said in the same words.
- That API tokens with scopes are refused at a site's own address is from Atlassian's description of them, not from trying one.
- `Sec-Fetch-Site` and `Origin` are sent by current browsers. Behind a proxy that rewrites the `Host` header to something other than the address people use, set `server.publicUrl`, or the app's own requests that carry an `Origin` will be refused.
- Whether a site's privacy settings hide a person's own `emailAddress` from `/myself` when asked with that person's token is not known. If they do, connecting is refused with "Jira did not say which email address that account has", and `allowOtherAccountEmail` is the way round it.
- For slices shown from several stories: that `PUT /rest/agile/1.0/issue/rank` takes several keys in `issues` and puts them, as one block and in that order, before or after the one named, is from memory of the agile API. **The order of the block with `rankAfterIssue` in particular is unproven**: if Jira places each after the anchor in turn, the block would come out reversed among itself (still wholly after the anchor). Try it once on a test project and compare.
- That the rank route answers 207 with `{"entries": [{"issueKey": ..., "status": ...}]}`, one entry for each issue asked for and a 2xx status for those it reordered, is from memory. Anything else is said as "not known which, or whether any".
- That Jira answers 429 to a write it did not make (and never to one it made) is assumed.
- That a fresh reading of the stories for each such move is acceptable to Jira is assumed; it is bounded as described under "What `perMinute` counts".
- A reading of the stories that was cut short at its limit (more than ten thousand stories in scope) refuses every move of a story whose title names a platform, and of any story it does not hold, since a slice might lack stories. That path has no test of its own.
- The hold on a slice while it is moved is in the memory of one server process. Two processes serving one deployment would not see each other's.
- Drag and drop has been exercised by tests that send the browser's drag events and by headless Chrome; it has not been tried on a touch screen. The Move button does not depend on it.
