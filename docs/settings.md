# Settings, admins, the store and the vault

Rangefinder is configured by one file, read when it starts ([configuration.md](configuration.md)). On a shared server that means a redeploy for every change, and secrets can only be environment variables. This page describes the part that can be changed while it runs: a few settings, by admins, from the **Settings** page; and secrets kept in a vault.

For a guided tour of the Settings page, in the order you would use it, see [setup-walkthrough.md](setup-walkthrough.md).

Nothing here is on unless the config file turns it on. With no `store` in the file, Rangefinder behaves exactly as it did before there was one.

## Three tiers

Every setting is in exactly one of three tiers. The split is the design: it is what stops the app from being used to widen its own reach.

| Tier                             | What is in it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Changed how                                           |
| :------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------- |
| 1. The file and the environment  | `identity`, `server.*`, `demo`, the tracker connection, `tracker.writes.enabled` and `tracker.moves`, `plan.draft`, `plan.serverDraft`'s directory, allowed hosts, allowed repos and bounds, the source control connection, `agent`, `notifier`, `modules`, `documents` (where pages may be read from, and the spaces allowed), `specify.limits`, every name of a secret's environment variable, `admins`, `store`. Everything not in tier 2.                                                                                                                                                                                              | Edit the config file and restart. Never from the app. |
| 2. Settings the app can override | A fixed list: `board.limits`, `board.releasedWithinDays`, `board.selectedLimit`, `board.upstreamLimit` (still read; the Upstream board counts nothing against it, see [board.md](board.md)), `board.shapedLimit`, `tracker.defects.urgentPriorities`, `tracker.stageLabels`, `tracker.statusMap`, `tracker.owningTeamField`, `tracker.flaggedField`, `tracker.sliceOwnerField`, `tracker.teamIds`, `sourceControl.repos`, `operate.mainLine`, `onboarding.dismissed` (whether the first-run checklist has been put away), and for drafting on the server `plan.serverDraft.model`, `plan.serverDraft.repos`, `plan.serverDraft.gitSecret`. | By an admin, on the Settings page. No restart.        |
| 3. Secrets                       | Named values in the vault.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | By an admin, on the Settings page. Write-only.        |

**On a shared server, tier 1 is changed from the app by a tenant's own admins, for their own tenant.** A tenant of a multi-tenant deployment has no file and no environment to edit, so for a tenant kept in the platform store the parts of tier 1 that are connections, admins, sign-in and modules are edited under Settings, Connections, and take effect on the tenant's next request ([multi-tenancy.md](multi-tenancy.md#a-tenants-own-settings)). It is a separate door from the tier 2 route described here: it saves the tenant's whole record through the platform's one writer, after the same checks as a file, and keeps the last five versions for one-step revert. Everything below about why tier 1 stays in the file is the rule for **one config file**, and is unchanged. A tenant's admins still cannot reach what the platform decides (id, hosts, status, limits, store, key) or what reaches the server machine (drafting in checkouts, hand-off, command agents, local sign-in).

**Why tier 1 stays in the file.** Each of those settings decides who a person is, who may do what, where data comes from or is sent to, or whether Rangefinder may write. If the app could change them, anyone who got an admin's session could point it at another tracker, switch writes on, or add themselves as an admin. The file is changed by whoever can deploy; that is a different, smaller group, and it stays that way. There is no code path from the Settings page to a tier 1 setting: the key in the address of a change is looked up in the registry and nowhere else, and the body is one value checked by that key's own schema.

**Tier 2: the file gives the default, the store overrides it.** Each setting on the page says where its value came from: "From the config file", or "Changed in the app by Ada on 2026-11-20". A work-in-progress limit that nobody set is not called the file's: the page says "Planning and In testing: suggested by the book, in use because no limit is set for them. The rest: from the config file." `rangefinder settings export` leaves those columns out of `board.limits`, so a file that takes the export in still has them as suggestions. `tracker.stageLabels` may be sent with the stage written `being-shaped` or `being-sliced`; it is kept as `being-sliced`, and what is wrong with a value is said in the spelling that was sent. **Return to the config file's value** removes the override. A change takes effect on the next request; nothing is restarted. `board.limits` is saved whole from the app: every column is sent, so what is stored and shown in the history is exactly what the admin saw (the file may still leave columns out and take the defaults). The value is checked by the same schema the config file uses, when it is saved and again every time it is read: a stored value that no longer fits (after an upgrade that narrows a setting, say) is left out, the file's value is used, and the page and `rangefinder check` both say so.

Several of these only apply to a Jira tracker, and `tracker.defects.urgentPriorities` only where the file sets `tracker.defects`: whether defects are read at all is the file's to say. A setting that does not apply says why and cannot be set.

**`tracker.stageLabels` is tier 1 while moves are on.** Where the file sets `tracker.moves.enabled: true` ([moves.md](moves.md)), those labels are what a person's move writes to Jira. An admin's session must not be able to choose what other people's moves write, so the setting is then the file's alone: the page shows it as set in the config file while moves are on, with the file's labels; a change is refused; and a value already in the store is not used, for reading or for moving, and is listed as a stored value that does not apply until it is removed. Switch moves off and it is a tier 2 setting again.

**`tracker.statusMap` is tier 2, and it also decides what a move writes.** A move writes the Jira status the map gives for the stage it moves to, so an admin who changes the map changes where a person's move lands, even with `tracker.moves` on. This is a choice made for convenience (the map can be read from Jira and kept in the app, with no redeploy); `tracker.stageLabels`, which a move also writes, stays the file's alone while moves are on. The Settings page has a row for each Jira status and a **Suggest from Jira** button: it reads the project's workflow and fills the rows from the status names, placing a status only where its name is a stage's name ("In Build", "to-do", "Selected"), and naming the ones it could not place. It saves nothing; an admin checks the rows and saves. The route behind it, `GET /api/settings/suggest/status-map`, is admin-only and reads Jira with the configured account.

**The three field ids are tier 2 too, with a suggestion.** `tracker.owningTeamField`, `tracker.flaggedField` and `tracker.sliceOwnerField` are Jira field ids. Each has a **Suggest from Jira** button that reads the site's list of fields and fills the box only where exactly one field is called what Rangefinder reads: "Team" or "Owning team", "Flagged", and a text field called "Slice owner" or "Owner". Where several fit it names them and fills nothing; where none fits it says so. Nothing is saved until an admin saves. The owning team field decides where a claim writes a team, so, like the status map, it can be changed by an admin's session. The route is `GET /api/settings/suggest/fields`, admin-only. The rank field is not a setting: it is found on its own ([jira.md](jira.md), "Rank").

**The GitHub repo list is tier 2, bounded by the file.** `sourceControl.repos` is the allowlist of repos Rangefinder may read and comment on. An admin can change it on the Settings page, but only to repos of owners the file's own `sourceControl.repos` already lists, so an admin session cannot point Rangefinder at a new organisation (a value outside is refused when saved and left out when read, as for the drafting settings). A change takes effect on the next request: source control is rebuilt with the new list, and nothing else is. **Suggest from GitHub** lists the repos the credential can see (an app's installation for each owner, or a token's own repos), of those owners, without archived or disabled ones, and adds them to the box without removing any. The route is `GET /api/settings/suggest/repos`, admin-only, read-only, and it reads at most ten pages of 100. It was written from memory of GitHub's REST API and has not been checked against a live site.

**The member list is tier 2, for tenants that sign in through the platform.** `members.emails` and `members.domains` list the people (by address) and the whole domains who may sign in to a tenant made by self-service sign-up ([multi-tenancy.md](multi-tenancy.md)), besides its `admins`, who are always let in. They are read on every request, so removing an address ends that person's session at once. They can be read and saved only where the tenant's `identity.kind` is `platform`: elsewhere the Settings page says why not. A member is not an admin: they get no setting but their own connection.

**The first-run checklist is one tier 2 flag.** `onboarding.dismissed` is true once an admin has put the first-run checklist away ([setup-walkthrough.md](setup-walkthrough.md)). It is kept in the deployment's own store, like any tier 2 setting, so each tenant has its own. It is saved with the same route as every setting (`PUT /api/settings/onboarding.dismissed`, body `{ "value": true }`), and the Settings page leaves it out of its list because the checklist page has the button. It changes nothing but whether the checklist is offered.

**Stories that are really tasks.** `tracker.platformStories` stays in the config file (its repos are only ever set there). The Settings page can read the project's 300 most recently updated stories and show the titles that repeat under two or more bracketed prefixes ("[iOS] Sign in", "[And] Sign in"), with the prefixes in use, so you can see the grouping before you write it into the file. It changes nothing (`GET /api/settings/suggest/platform-stories`, admin-only, Jira only). The Jira search is from memory and not checked against a live site.

**Checking the settings against Jira and GitHub.** **Check now** on the Settings page sets the values the app is running with against what the sites hold: each status in `tracker.statusMap` against Jira's workflow statuses (and any status with no stage here), each configured field id against the site's fields, each `sourceControl.repos` entry against the repos the credential can see, and each `operate.mainLine` branch against the listed repos' default branches. It lists where they disagree and changes nothing (`GET /api/settings/drift`, admin-only). A part whose site cannot be read is left out and said so. From memory of the APIs, not checked against a live site.

**Finding sign-in details.** Signing in with `identity.kind: oidc` already reads the provider's endpoints from its `.well-known` address, so only the issuer, client id and secrets are entered. For sign-in by a proxy, the Settings page can fill in the rest: give a Cloudflare Access team name and it derives the issuer (`https://<team>.cloudflareaccess.com`), the keys address (`/cdn-cgi/access/certs`) and the header (`cf-access-jwt-assertion`) with no request at all; give any other issuer and the server reads `<issuer>/.well-known/openid-configuration` once and shows the keys address and the algorithms it can allow. The audience is never guessed: it is entered from the proxy. Because the server fetches an address an admin typed, the lookup refuses anything but a plain https public name (no port, login, IP address, `localhost`, internal-looking name, or name that resolves to a private address, in any way an address can be written: a name ending in a dot, an IPv6 address that carries an IPv4 one, and the shared, documentation and benchmarking ranges are all refused), never follows a redirect, reads at most 64 KB (the limit is held as the answer arrives, so a longer one is cut off, not read in full), refuses a description that names another issuer, and refuses a keys address (`jwks_uri`) whose host is not a public name by the same test (an address, `localhost` or an internal-looking name), saying so instead of showing it. It changes nothing (`GET /api/settings/suggest/identity?team=` or `?issuer=`, admin-only). A name that changes its address between the check and the request is not defended against.

**Who could be an admin.** `admins` stays a setting of the config file only, so that the app cannot add to its own admins. The Settings page can look up who Jira and GitHub say run the place, to help you fill the list in: Jira's `site-admins` group (by email where Jira shows it, otherwise by name) and the owners of each GitHub organisation the file lists a repo of (by login, since GitHub does not give an address). It shows them and changes nothing (`GET /api/settings/suggest/admins`, admin-only). Who reviews code is not a setting: reviewers come from the repo's own CODEOWNERS file. Both reads are from memory of the APIs and not checked against a live site.

**WIP limits can be filled from the Jira board.** **Suggest from the Jira board** on the limits form reads the board's column configuration (the board named by `tracker.scope.sprints.board`, else the project's first board) and, for each Team board column that exactly one board column comes to by the status map, proposes that column's maximum. It fills the boxes without saving, and leaves any other box as it was; a column that comes to no stage, or two columns that come to one, are named in a note. The route is `GET /api/settings/suggest/board-limits` (optionally `?board=<id>`), admin-only, read-only. From memory of Jira Software's agile API, not checked against a live site.

**The main line is tier 2 too.** `operate.mainLine` names the branches whose merges count as the main line and whose latest commit gives the red or green build. **Suggest from GitHub** replaces the box with the default branch of each repo the file lists (`GET /api/settings/suggest/main-line`, admin-only, read-only). Each name must be a plain branch name (letters, digits and `. _ / @ + -`, no `..`); anything else is refused when saved. The build is still read from all the check runs and statuses of the latest commit; no one workflow is named. From memory of GitHub's REST API and not checked against a live site.

**Which slices have no repo link.** The Settings page can check which slices in delivery have no repo: neither a task naming one (the `repo:` label) nor Jira's development information showing one for the slice or its tasks. It asks about at most 30 slices, newest first, and says when it cut the list. The route is `GET /api/settings/unlinked-slices`, admin-only, read-only. The same development information also adds repos to a slice's pull-request list: a repo Jira's GitHub integration shows for the slice's tickets is searched for pull requests that name them, as long as it is one Rangefinder is set up to read (a repo that is not is named in a note). This reads Jira's own `/rest/dev-status/latest/issue/detail` for pull requests and repositories, takes only GitHub urls from the reply, and was written from memory of that endpoint; it has not been checked against a live site.

**Team ids are tier 2 too, with a suggestion.** `tracker.teamIds` maps a team's name to the id Jira's own Team field wants on a claim. **Suggest from Jira** reads the owning team field on the 200 most recently updated tickets of the project that have one, and fills a row for each team whose value carried an id. A team whose value carried none (a plain text field has no ids) is named and left out, and is then written by name. Nothing is saved until an admin saves. Because an admin's session can change which team a claim writes, it has the same standing as the status map. The route is `GET /api/settings/suggest/team-ids`, admin-only, read-only. It was written from memory of how Jira returns a Team value (an object with an id and a name) and has not been checked against a live site. Teams are not read from project components or GitHub organisation teams.

**Check against Jira and GitHub.** A read-only check of the settings in use against what Jira and GitHub say now, route `GET /api/settings/drift`, admin-only. It changes nothing. The Settings page walkthrough is in [setup-walkthrough.md](setup-walkthrough.md).

Adding a setting to tier 2 is one entry in `packages/compose/src/settings.ts` and a test.

**Tier 3: write-only.** A secret can be set, replaced and deleted. Its value is never sent back: not by any API route, not in a log line or an error, not by `rangefinder check` or `rangefinder settings export`, and not in the history, which records that a secret was set, by whom and when, and has no column a value could go in. The page says so plainly, because it means a lost value cannot be recovered here: set it again.

One feature reads secrets from the vault: drafting plans on the server ([plan-check.md](plan-check.md)), for the model's key and the token repos are cloned with. It reads them from the vault only, by the name a setting gives, at the moment it uses them, and only when the secret was saved for that purpose.

**A secret has a purpose**, said when it is saved, from a fixed list: a model's key (`model-key`), a token for cloning repos (`git-token`), or something else (`other`). A setting that names a secret takes one purpose and no other, checked when the setting is saved and again each time the secret is used, so a secret kept for one thing can never be named as another and sent somewhere it was not meant to go. The purpose is listed beside the name, recorded in the history, and sealed in with the value: it changes only by saving the secret again, and a row relabelled by hand in the store's file no longer opens. Secrets saved before purposes existed are `other` after the upgrade (store schema version 3) and still open; to use one as a model's key or a git token, save it again as that. The secrets the config names (`tracker.auth.tokenEnv` and the rest) are still environment variables.

**Three of the tier 2 settings point outward, and the file bounds them.** `plan.serverDraft.model` says which model API is asked; `plan.serverDraft.repos` lists repos to clone; `plan.serverDraft.gitSecret` names the secret holding the token. An admin's session must not be enough to send the deployment's secrets or its repos somewhere new, so what these may point at is tier 1: `plan.serverDraft.allowedModelHosts`, `allowedGitHosts` and `allowedRepos` in the file. A value is checked against those when it is saved, whenever it is read from the store, and each time it is used; one that points outside is left out and reported, exactly as a value of the wrong shape is. The three apply only where the file sets `plan.serverDraft`; elsewhere each says it does not apply and cannot be set. Each has a form of its own on the page, and a secret is only ever chosen there by name.

The Settings page is long, so it starts with a row of links to each section ("Settings sections"); choosing one scrolls to it and puts the keyboard on its heading. When a lookup (who could be an admin, sign-in details, slices with no repo link) finds something, the keyboard moves to the result.

## Turning it on

```yaml
admins:
  - ada@your-domain.example
  - bob@your-domain.example
store:
  path: /data/rangefinder-store.db
  keyEnv: RANGEFINDER_STORE_KEY
```

1. Make a key, once: `rangefinder store new-key`. It prints 32 random bytes in base64.
2. Put it in the environment variable `store.keyEnv` names, as you would any other secret. **Keep a copy somewhere safe**, such as your password manager.
3. Make sure the directory of `store.path` exists and Rangefinder can write to it. The file is made on first start, readable by its owner alone (mode `0600`), and set to that again every time the server opens it. Deleted values are overwritten in the file (`secure_delete`), not merely unlinked.
4. Restart. `rangefinder check` then has a "Settings and store" section.

### `admins`

Who may change settings and secrets, by the email address they sign in with. Up to 200 addresses. Letter case is ignored (`Ada@Example.com` is `ada@example.com`); nothing else is: the comparison is exact, with no trimming and no Unicode folding, so an address that merely looks like an admin's is somebody else's.

- Empty or left out: nobody can change anything from the app, whatever else is configured (unless `roles.adminGroups` names a group: [roles.md](roles.md)).
- With `identity.kind: local` the one local person is always an admin: the machine is theirs.
- The addresses are those your identity proxy vouches for ([sign-in.md](sign-in.md)). An admin list is only as good as the sign-in in front of it.
- **The address must be verified.** Behind a proxy, a listed person is an admin only when the proxy's assertion says `email_verified: true`. A token that says `false` is not signed in at all; one that does not say signs in as before and is never an admin. This is `identity.adminsNeedVerifiedEmail`, on by default and set only in the file. An identity provider that does not send the claim needs it switched off, deliberately (`adminsNeedVerifiedEmail: false`), or nobody is an admin; do that only where the proxy lets in nobody whose address it has not checked itself.

Everyone who is signed in can read the Settings page: the values in use are no secret. Only admins see the forms, the vault and the history, and the server checks again on every change.

### `store`

| Setting        | Meaning                                                                                                                                  |
| :------------- | :--------------------------------------------------------------------------------------------------------------------------------------- |
| `store.path`   | An absolute path to the store's file. Made when it is not there; its directory must already exist.                                       |
| `store.keyEnv` | The **name** of the environment variable holding the master key. A key pasted here in place of the name is refused without being echoed. |

The store is one SQLite file (Node's built-in `node:sqlite`; there is no database to run). It holds the overridden settings, the vault and the history. It uses SQLite's ordinary rollback journal, not WAL: writes are a handful a day, and one file is simpler to back up and to keep private than three.

`store` cannot be set together with `demo: true`. Demo mode answers to anyone on the network as the one local person, and that person is an admin; so in demo there is no store, the Settings page shows the file's values, and nothing can be changed.

## The vault

Each secret is sealed with AES-256-GCM under the master key, with a fresh random nonce every time it is set. The secret's name is bound into the sealing, so a row copied under another name does not open. A row that has been changed, or a store opened with another key, fails whole: no part of a value is ever returned.

- A name is upper-case letters, digits and underscores, starting with a letter, at most 100 characters: `MODEL_API_KEY`. **A name is not private.** It is listed to every admin, kept in the history for good, and printed by `rangefinder check`, so never put a secret in it. The narrow shape is partly so that a value pasted into the wrong box is refused. (The names of environment variables in the config file are not affected: those may be any case.)
- A value is text of 1 to 8192 bytes. At most 200 secrets.
- The name and the purpose are both bound into the sealing: a row moved under another name, or given another purpose, by hand does not open.
- Only the value is sealed. Names, who set them and when are stored in the clear, as are the settings and the history.

## Each person's own connection

Where the config file switches moves on (`tracker.moves`, [moves.md](moves.md)), every signed-in person, admin or not, has a section of the Settings page called **Your Jira connection**, where they paste an API token of their own. It is kept in the store, and it is not a secret of the vault:

- It is in a table of its own (store schema version 4: the store moves to it on the first start after upgrading, an older Rangefinder then refuses the file, and rolling back means restoring a backup made before), one row per person, found by a hash of the person's identity id. The id itself and the purpose (`person-tracker`) are bound into the sealing: a row moved under another person, relabelled, or copied among the vault's secrets does not open, and a vault secret copied into a person's row does not either.
- **Nothing an admin can do reaches it.** `GET /api/secrets` does not list it, no setting can name it (`person-tracker` is not a purpose a secret can be saved or asked for with, so the purpose check that guards a model's key and a git token refuses it), and no route reads, tests, uses or removes another person's row. An admin sees one thing: how many people are connected.
- A person can write, test and delete their own, and only their own: the row is found from who is signed in, and nothing in a request can name anyone else.
- It is unsealed only inside that person's own request: when a page of theirs asks for their connection (to show the Jira display name kept with it), and when they test it, move, reorder, or look up or set a priority. Never on a schedule, and never for anyone else.
- The history records that a person connected, connected again or disconnected, with who and when. It has nowhere a value could go, and it does not hold the person's identity id.
- It is backed up and restored with the store, and lost with the key, like the vault's secrets: after a lost key each person connects again.

## The history

Every change to a setting or a secret is a row: when, who (name and email), what, and for a setting the value before and after. A person connecting or disconnecting their own Jira account is a row too, with no value. It cannot be rewritten: the database itself refuses to change a row, or to delete any of the newest 5,000. Those 5,000 are what is kept: when a change is recorded, rows older than that are removed in the same step, so the file does not grow without end. Admins see the newest 100 on the Settings page under **Changes**. Two changes sent at the same moment are both recorded, each with the value it really replaced.

## Backup and restore

**The file and the key restore it. Losing the key loses the secrets.**

- Back up `store.path` as you would any small file; copy it while Rangefinder is stopped, or with `sqlite3 <path> ".backup <copy>"` while it runs.
- Keep the key somewhere else. A backup of the file without the key restores the settings and the history but none of the secrets: there is no way to recover them, by design.
- To restore: put the file back at `store.path`, set the same key, start.
- To see the settings in use as text, to keep or to move into the config file: `rangefinder settings export` prints them as YAML under the same keys the file uses. It needs no key and prints no secret.

## When the store cannot be used

**At start-up, Rangefinder refuses to start** if a store is configured and cannot be used, and says why in one line:

| What it says                                             | What happened                                                                                                                                            | What to do                                                                                              |
| :------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------ |
| the variable is not set / does not hold a key            | The key is missing, or is not 32 bytes of base64.                                                                                                        | Set the key the store was made with. The value is never echoed.                                         |
| the key is not the one this store was made with          | A different key from the one in use when the store was made.                                                                                             | Set the right key. If it is lost: move the file aside, start with a new key, and set the secrets again. |
| not a database, or is damaged                            | The file is corrupt, cut short, or is some other kind of file.                                                                                           | Restore a backup, or move it aside to start empty.                                                      |
| a database that Rangefinder did not make                 | `store.path` points at another program's SQLite file. Not written to.                                                                                    | Point `store.path` at a file of its own.                                                                |
| written by a newer version of Rangefinder                | The store's schema is later than this version knows. Not changed.                                                                                        | Run the newer version, or restore a backup made by this one.                                            |
| cannot be made                                           | The directory does not exist or cannot be written.                                                                                                       | Create it, or fix its owner.                                                                            |
| cannot be written to                                     | The file opens but a write is refused: a read-only volume, or a file or directory the app's user cannot write. Found at start-up, not at the first Save. | Mount the volume read-write, or fix the owner.                                                          |
| permission was refused                                   | The file or its directory cannot be opened by the user Rangefinder runs as.                                                                              | Fix the owner and mode.                                                                                 |
| is a symbolic link                                       | `store.path` is a link, dangling or not. The store is only opened at a path that is the file itself.                                                     | Give the real path.                                                                                     |
| is missing tables / a schema version that makes no sense | A Rangefinder store that has been altered or half-restored. Not changed.                                                                                 | Restore a backup, or move it aside to start empty.                                                      |

It refuses, and does not fall back to the file's values, on purpose. Starting without the store would quietly drop every change an admin had made and every secret a feature depends on, while looking healthy; an operator who configured a store is better served by a clear stop. Nothing in the file is changed by a refusal.

The command-line tools that read the tracker (`slices`, `board`, `audit` and the rest) read the store too, read-only and without the key, so they use the same values the server does. They stop for the same reasons, except that a store not yet made is simply no store. `rangefinder check` never stops for the store: it reports it and checks everything else.

**While running**, if the store stops answering (the disk goes away, say), the server keeps serving with the config file's values, says so once in its log and on the Settings page, and refuses changes with a 503 until the store answers again. After a failed read the store is left alone for five seconds before it is asked again.

**A store locked by another program** (a backup tool holding the file, say) is different: the file is whole, so the values last read stay in use. A read waits at most a quarter of a second for the lock, once every five seconds and not on every request; a change waits up to three seconds and then answers 503. The file's values are always safe to serve: they are what the deployment was configured with, and every tier 2 setting only changes what is shown.

**One stored value that no longer fits** never stops anything: it is left out, the file's value is used, and it is listed on the Settings page and by `rangefinder check` until an admin saves the setting again or removes it with the button beside it. That button also clears a value kept for something that is no longer a setting at all, after an upgrade; clearing is recorded in the history like any change.

## Release and deployment settings

The file's alone, none changed from the app: `release.deploymentMeaning` (`deployment` or `release`), `release.deploymentMarker`, `tracker.releases` (`issueType`, `linkType`, `neededByField`, `neededByLabelPrefix`, `ownerField`, `ownerLabelPrefix`) and `tracker.deployment` (`field`, `label`). Every setting that read before still reads. See [release.md](release.md) and [jira-setup.md](jira-setup.md).

## Exporting the settings

`rangefinder settings export`, and "Download the settings in use as YAML" at the top of the Settings page, give the settings that can be changed in the app as they are in use now, as YAML that can be pasted under the same keys in the config file. Each one changed in the app has a comment saying who changed it and on what day. A value the store holds that no longer fits is left out and named in a comment, and the file's value is exported. Only settings are in it: no secret, no key, and no name of an environment variable beyond what a setting itself names. Anyone signed in may download it, as anyone may read the settings.

### Why `store new-key` stays at the command line

`rangefinder store new-key` has no button, on purpose. The key opens every secret in the store, and the store cannot be opened without it, so a key made in a page would pass through the server's memory, the browser and its history on its way to the person, and would be made by the very program the key protects. At the command line it is made on the machine of the person who will keep it, printed once, and never held by the app. Make it there, put it in the environment variable `store.keyEnv` names, and keep a copy in a password manager.

## The API

For the record; the Settings page is the only client.

| Route                                            | Who              | What                                                                                                     |
| :----------------------------------------------- | :--------------- | :------------------------------------------------------------------------------------------------------- |
| `GET /api/settings`                              | anyone signed in | Each setting: value in use, the file's value, where it came from, who and when, and a hint for its form. |
| `PUT /api/settings/:key` with `{"value": ...}`   | admins           | Override a setting. `DELETE` returns it to the file's value.                                             |
| `GET /api/secrets`                               | admins           | Names, who and when. Never a value.                                                                      |
| `PUT /api/secrets/:name` with `{"value": "..."}` | admins           | Set or replace; `"purpose"` is `model-key`, `git-token` or `other` (the default). `DELETE` removes.      |
| `GET /api/settings/export`                       | anyone signed in | The settings in use as YAML, the same text as `rangefinder settings export`, as a file to download.      |
| `GET /api/audit`                                 | admins           | The history, newest first; `?limit=` up to 500.                                                          |
| `GET`, `PUT`, `DELETE /api/connection`           | anyone signed in | The asker's own Jira connection, where moves are on: see [moves.md](moves.md). Never anyone else's.      |
| `POST /api/plan/server-draft/test-model`         | admins           | Whether the saved model answers one small request. The body is `{}`; the answer is a fixed sentence.     |
| `POST /api/plan/server-draft/test-repos`         | admins           | Whether each repo listed by hand can be cloned or fetched. The body is `{}`; fixed sentences.            |

| `GET /api/check/sections` | admins | The sections of the setup check this config has, in order. See "The Setup check page" below. |
| `GET /api/check/section/:name` | admins | One section tried now, as `rangefinder check` would say it. 404 `unknown_section` for one the config lacks. |
| `GET /api/check` | admins | Every section at once. The page does not use it: it asks for each section on its own. |
| `GET /api/check/symptoms` | admins | What `rangefinder check --symptoms` prints. `symptoms` is `null` when the board is switched off. |

A person who is not an admin gets 403. With no store, a change gets 409 `no_store`. A change must be sent as `application/json`, a `DELETE` included, which a form on another site cannot do: the same protection every other writing route has. A key that is not in the registry is 404, whatever the body says; the one exception is `DELETE` for a name that still has a stored row, which clears it. A refusal never repeats a field name or a value that was sent.

## The Setup check page

Admins have **Setup check** at `/check`, linked from the Settings page and from the menu under their name. `GET /api/me` says `admin: true` for an admin (and says nothing of it for anyone else), which is how the menu knows; each `/api/check` request is still checked on the server. It is `rangefinder check` for someone with no terminal: a card for each section (config, tracker, source control, agent, notifier, identity, settings and store, and the optional ones the config turns on), each saying "Working", "Needs attention" or "Not set up", with every problem and its **Fix** text under it, and the symptoms from `rangefinder check --symptoms` at the end.

- **Each section is tried on its own.** The page asks for each one separately and shows each as its answer arrives, so a slow tracker does not hold up the rest. **Check now** on a card tries just that one again; **Check everything again** at the top tries them all.
- **It only reads**, exactly as the command does: nothing is written to Jira, GitHub or a notifier. The command and the page run the same code (it lives in the server package, and the command calls it).
- **The agent is not tried from the page.** `rangefinder check --agent` sends the agent a prompt, which costs money, so the page leaves it out and says so. Use the command for that.
- **Secrets never appear.** The adapters keep them out of their own words, and every answer has each secret the config names taken out again before it is sent.
- **Admins only.** Everyone else gets 403 from each route and a plain sentence from the page. The config file lists the admins, as for settings.
- The page says "the config file" where the command prints the file's path: the server does not send its own file paths to the browser.

## Not yet proved

- The store has only been run by its tests, on Node 22 on Linux. The image runs Node 26; `node:sqlite` is part of Node itself in both. On Node versions that still call it experimental, Node prints one warning line the first time a store is opened. Rangefinder does not hide it, and a deployment with no store never loads the module.
- The Coolify volume and the image's `/data` directory ([deploy-coolify.md](deploy-coolify.md)) have not been run on a real Coolify.

## Slice limit and the slice board

- `board.sliceLimit`: the most slices a team may have from Planning to In testing at once (a slice at Proved gives its slot back). One number for every team, or a map from team name to number. Left out, the book's two is used and every page says it is a suggestion. `null` is no limit. It advises and asks for a comment at the claim; it never prevents.
- `board.claimedLimit` is read as a team's own slice limit. `board.activeSlicesLimit` is retired and still read as the number for every team; `rangefinder check` says so.
- `board.countBy` is `slice` by default: the slice board has seven columns (Committed, Shaping, Specifying, Planning, In build, In testing, Proved), with slices and defects as the cards. The older view of tasks is `board.countBy: task`, kept as a setting; nothing else about it changed.
- The limits suggested when none is set are Planning 2 and In testing 2, with the slice limit 2 and the shaping limit 1. Shaping and Specifying are covered by the shaping limit, In build by the slice limit. A limit a team set before (Planning 6, In build 4, In testing 3, say) is honoured and is not called a suggestion.
- A claim writes the owning team and the slice owner in Jira: see `tracker.owningTeamField` and `tracker.sliceOwnerField` in [jira.md](jira.md).
