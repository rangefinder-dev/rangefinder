# Setting up with the Settings page

This is the one place that walks through every helper on the Settings page, in the order you would use them on a new deployment. It does not repeat each setting's meaning: for that see [settings.md](settings.md) (tiers, the store and the vault) and [configuration.md](configuration.md) (every key in the file).

## What you need first

- A running deployment that has a `store` and at least one admin ([getting-started.md](getting-started.md), steps 5 and 6). Without them the page shows the file's values and nothing can be changed.
- You signed in as an admin. Everyone signed in can read the page; only admins see the forms and the helpers below.
- A working tracker connection (and, for the GitHub helpers, a source control connection) in the config file. The helpers read through those credentials. Nothing is read from anywhere else.

## The first-run checklist

The first admin of a new deployment does not need this page to know where to start. Until an admin puts it away, the home page says "This Rangefinder is new" with a link, and the menu under the person's name has **First-run checklist** (`/first-run`). It is a list of nine steps, in the order below, each saying what it is for, whether it is done, whether it is set in the config file or here, and a link to the place that does it:

1. Connect Jira.
2. Connect GitHub.
3. Connect Confluence (optional).
4. Say which Jira status is which stage.
5. Stories that are really tasks (optional).
6. Have a second admin.
7. Sign-in.
8. Check the settings against Jira and GitHub (a check to run).
9. Run the Setup check (a check to run).

- **Done and not done are read from the settings now in use**, every time the page opens: Jira is done when the tracker is Jira, GitHub when source control is GitHub, Confluence when `documents` is set, the status map when it maps at least one status (a map saved from the app counts), the second admin when `admins` lists two or more (or sign-in is local), and sign-in when it is not local. Nothing is stored about the steps, so a change made in the file shows the next time the page is opened. The two checks have no setting to read, so they are marked "To run", not done. A step that needs Jira says "Not yet possible: Connect Jira first" until it is there.
- **Connections, admins and sign-in are in the config file**, so the checklist can only point at them and say who to ask: whoever runs the deployment, or on a shared server, the platform admin. (For a tenant kept in the platform store, they are done in the app instead: those steps say "Set here, by an admin" and link to Settings, Connections, see [multi-tenancy.md](multi-tenancy.md#a-tenants-own-settings).) The status map, the suggestions and the checks are on the Settings page and the Setup check page, and the links go there.
- **It writes one thing:** the button **Put this list away** saves the setting `onboarding.dismissed` in the deployment's own store, as any Settings change is saved and recorded in its history. **Offer the list again** removes it. The list is still on the Settings page ("New here?") when it is put away. Where there is no store, the list can be read but not put away, and nothing nags: it is offered unprompted only where it can be put away, and never in a demo.
- **It works the same in single-tenant mode.** A deployment run from one config file has the same page, and its own store holds the flag. With several tenants each has its own, so one tenant putting the list away does not hide it from another.
- Only an admin sees it: `GET /api/onboarding` is admin-only and read-only.

A tenant made by the platform admin with no settings of its own (see [multi-tenancy.md](multi-tenancy.md)) has no tracker and every module off. It starts, and its first admin sees this checklist with every connection step "Not done", not an error.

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

### 5. Repos: "Suggest from GitHub" (or GitLab, Bitbucket or Azure Repos)

On the repo list, **Suggest from GitHub** lists the repos the credential can see, for the owners already named in the file, leaving out archived and disabled ones. It adds to the box and removes nothing. It can never add a new owner: that is a change to the file. On GitLab the button is **Suggest from GitLab**: it lists the projects the token can see in the top-level groups already named (subgroups included), skipping archived ones, and never adds a new top-level group. On Bitbucket Cloud the button is **Suggest from Bitbucket**: it lists the repositories the credential can see in the workspaces already named, as `workspace/repository`, and never adds a new workspace. On Azure Repos the button is **Suggest from Azure Repos**: it lists the repositories the credential can see in the projects already named, as `project/repository`, and never adds a new project. A source control that cannot do this shows the button off, saying "Not available for this source control". Route: `GET /api/settings/suggest/repos`.

### 6. Main line: "Suggest from GitHub" (or GitLab, Bitbucket or Azure Repos)

On `operate.mainLine`, **Suggest from GitHub** (or **Suggest from GitLab**, **Suggest from Bitbucket** or **Suggest from Azure Repos**) replaces the box with each listed repo's default branch. Route: `GET /api/settings/suggest/main-line`.

### 7. Stories that are really tasks (optional)

`tracker.platformStories` is a file-only setting. The Settings page can read recent stories and show titles that repeat under two or more bracketed prefixes, so you can see the grouping before you write it into the file. Route: `GET /api/settings/suggest/platform-stories`.

### 8. "Find sign-in details"

For a proxy kind of sign-in, **Find sign-in details** takes a Cloudflare Access team name, or any issuer address, and shows the keys address, header and algorithms to put in `identity`. It never guesses the audience: that comes from your proxy. It changes nothing, because `identity` is tier 1. Route: `GET /api/settings/suggest/identity?team=` or `?issuer=`. See [sign-in.md](sign-in.md).

### 9. "Who could be an admin"

**Who could be an admin** lists who Jira and GitHub, GitLab or Bitbucket say run the place (Azure Repos says nothing here: who administers an organisation is on another API that is not read), to help you fill in `admins` (on GitLab: the owners and maintainers of each listed group, by username and name, because GitLab shows no email address there; ask each person which address they sign in with; on Bitbucket: the administrators of each listed workspace, by nickname and name, for the same reason). `admins` stays in the file on purpose, so you copy the addresses into it. Route: `GET /api/settings/suggest/admins`.

### 10. "Slices with no repo link" (the unlinked-slices check)

**Check the slices** asks about the slices in delivery (30 at most, newest first) and lists those with no repo link: no task naming a repo and no repo in Jira's development information. Use it after step 5: a repo missing from the list there is the usual reason. Route: `GET /api/settings/unlinked-slices`.

### 11. "Check against Jira and GitHub"

**Check against Jira and GitHub** (or GitLab, Bitbucket or Azure Repos) compares the settings in use against what Jira and the code host say now, and points out where they have drifted apart (a status that was renamed, a repo or project that was archived (not on Bitbucket, which has no archiving), renamed, moved or deleted, a main-line branch that is no repo's default, and so on). It reads and reports; it never changes a setting or anything in Jira or GitHub. Route: `GET /api/settings/drift`. Run it again after any change to a workflow or the repo list.

### 12. The Setup check page

Admins have **Setup check** in the menu under their name and linked from the Settings page. It is `rangefinder check` for someone with no terminal: a card for each part you connected (config, tracker, source control, agent, notifier, identity, settings and store, and where the config turns them on documents, the flag service, deployments, alerts and measures, email, proof and release, reporting and the systems map), each with its own **Check now**. It only reads. Step 11 compares your settings with what the sites hold; the Setup check tries each connection. Run both, and the Setup check again after any change. What it does and does not try is in [settings.md](settings.md#the-setup-check-page).

## After the walkthrough

1. Run `rangefinder check --config <file>` (or the command inside the container). Its "Settings and store" section says which values come from the file and which from the app.
2. `rangefinder settings export` prints what you set from the app as YAML. Copy anything you want kept in the repo that holds your config file.
3. Anything the helpers found for tier 1 (`admins`, `identity`, `platformStories`) goes in the file, then redeploy.

## Unverified

The Jira and GitHub reads behind these buttons were written from memory of their APIs and have not been checked against a live site. If a helper says it cannot read something, the connection or permission is the first thing to look at ([jira.md](jira.md), [github.md](github.md)).

> GitLab's half of these helpers was written from memory of its REST API (v4) and tested only against a stand-in: it is **unverified against a real GitLab**. See [gitlab.md](gitlab.md).

> Bitbucket Cloud's half is the same: written from memory of its REST API 2.0, tested only against a stand-in, and **unverified against a real Bitbucket**. See [bitbucket.md](bitbucket.md).

> Azure Repos' half is the same: written from memory of the Azure DevOps REST API (7.1), tested only against a stand-in, and **unverified against a real Azure DevOps**. See [azure-repos.md](azure-repos.md).
