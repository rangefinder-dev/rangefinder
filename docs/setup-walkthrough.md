# Setting up with the Settings page

This is the one place that walks through every helper on the Settings page, in the order you would use them on a new deployment. It does not repeat each setting's meaning: for that see [settings.md](settings.md) (tiers, the store and the vault) and [configuration.md](configuration.md) (every key in the file).

## What you need first

- A running deployment that has a `store` and at least one admin ([getting-started.md](getting-started.md), steps 5 and 6). Without them the page shows the file's values and nothing can be changed.
- You signed in as an admin. Everyone signed in can read the page; only admins see the forms and the helpers below.
- A working tracker connection (and, for the GitHub helpers, a source control connection) in the config file. The helpers read through those credentials. Nothing is read from anywhere else.

## Two kinds of setting, and what that means here

| Where it lives               | Examples                                                                                                                                                                   | How you change it                                                  |
| :--------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------- |
| Tier 1: the config file      | `identity`, `admins`, `store`, `tracker.baseUrl`, `tracker.auth`, `tracker.moves`, secret names                                                                            | Edit the file and redeploy. The helpers below only suggest values. |
| Tier 2: editable by an admin | `tracker.statusMap`, `tracker.stageLabels`, the three Jira field ids, `tracker.teamIds`, `board.*` limits, `sourceControl.repos`, `operate.mainLine`, `plan.serverDraft.*` | The Settings page, no restart. The file gives the default.         |

Every "Suggest" button follows the same rules: it is admin-only, read-only, fills the form without saving, and says what it could not decide. You check the values and press Save yourself. For a tier 1 setting the helper shows what to write into the file.

## The walkthrough

Work top to bottom. Each step says what the button reads and what it never does.

### 1. Status map: "Suggest from Jira"

On the status map, **Suggest from Jira** reads the project's workflow and fills a row for each Jira status whose name is a stage's name. Statuses it cannot place are listed and left empty. Fill those by hand, then save. Route: `GET /api/settings/suggest/status-map`.

### 2. Field ids: "Suggest from Jira"

For `tracker.owningTeamField`, `tracker.flaggedField` and `tracker.sliceOwnerField`, each box has a **Suggest from Jira** button. It fills the box only where exactly one field has the name Rangefinder looks for; where several fit it names them and fills nothing. Route: `GET /api/settings/suggest/fields`.

### 3. Team ids: "Suggest from Jira"

Once the owning team field is set, **Suggest from Jira** on the team ids reads recently updated tickets and fills a row for each team whose value carried an id. A team with no id is named and left out (it is then written by name). Route: `GET /api/settings/suggest/team-ids`.

### 4. WIP limits: "Suggest from the Jira board"

On the limits form, **Suggest from the Jira board** reads the board's column maximums and proposes a limit for each Team board column that exactly one board column comes to by the status map. Do this after step 1, because it uses the map. Route: `GET /api/settings/suggest/board-limits`.

### 5. Repos: "Suggest from GitHub"

On the repo list, **Suggest from GitHub** lists the repos the credential can see, for the owners already named in the file, leaving out archived and disabled ones. It adds to the box and removes nothing. It can never add a new owner: that is a change to the file. Route: `GET /api/settings/suggest/repos`.

### 6. Main line: "Suggest from GitHub"

On `operate.mainLine`, **Suggest from GitHub** replaces the box with each listed repo's default branch. Route: `GET /api/settings/suggest/main-line`.

### 7. Stories that are really tasks (optional)

`tracker.platformStories` is a file-only setting. The Settings page can read recent stories and show titles that repeat under two or more bracketed prefixes, so you can see the grouping before you write it into the file. Route: `GET /api/settings/suggest/platform-stories`.

### 8. "Find sign-in details"

For a proxy kind of sign-in, **Find sign-in details** takes a Cloudflare Access team name, or any issuer address, and shows the keys address, header and algorithms to put in `identity`. It never guesses the audience: that comes from your proxy. It changes nothing, because `identity` is tier 1. Route: `GET /api/settings/suggest/identity?team=` or `?issuer=`. See [sign-in.md](sign-in.md).

### 9. "Who could be an admin"

**Who could be an admin** lists who Jira and GitHub say run the place, to help you fill in `admins`. `admins` stays in the file on purpose, so you copy the addresses into it. Route: `GET /api/settings/suggest/admins`.

### 10. "Slices with no repo link" (the unlinked-slices check)

**Check the slices** asks about the slices in delivery (30 at most, newest first) and lists those with no repo link: no task naming a repo and no repo in Jira's development information. Use it after step 5: a repo missing from the list there is the usual reason. Route: `GET /api/settings/unlinked-slices`.

### 11. "Check against Jira and GitHub"

**Check against Jira and GitHub** compares the settings in use against what Jira and GitHub say now, and points out where they have drifted apart (a status that was renamed, a repo that was archived, and so on). It reads and reports; it never changes a setting or anything in Jira or GitHub. Route: `GET /api/settings/drift`. Run it again after any change to a workflow or the repo list.

<!-- SETUP CHECK PAGE: another change is adding a "Setup check" page. Describe it here once it has landed (what it checks, where it is in the menu, how it relates to step 11). Do not fill this in from memory. -->

## After the walkthrough

1. Run `rangefinder check --config <file>` (or the command inside the container). Its "Settings and store" section says which values come from the file and which from the app.
2. `rangefinder settings export` prints what you set from the app as YAML. Copy anything you want kept in the repo that holds your config file.
3. Anything the helpers found for tier 1 (`admins`, `identity`, `platformStories`) goes in the file, then redeploy.

## Unverified

The Jira and GitHub reads behind these buttons were written from memory of their APIs and have not been checked against a live site. If a helper says it cannot read something, the connection or permission is the first thing to look at ([jira.md](jira.md), [github.md](github.md)).
