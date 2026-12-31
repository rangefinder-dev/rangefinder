# Connecting Jira Server or Data Center

Rangefinder can read your work from Jira Server or Jira Data Center (the Jira you run yourself), as an alternative to [Jira Cloud](jira.md). It reads issues, their links and their comments. Where you switch writing on, it writes only a note on a story and the sub-tasks of an approved plan, each as the person who asked. There is no code in it that moves an issue, changes its status, assigns anyone, edits a description or deletes anything.

> **Not proved against a real Jira Server.** Every REST address and answer shape in this adapter was written from memory of the Jira Server and Data Center REST API (version 2). It was tested only against a stand-in written by the same hand, so the two can agree with each other and both be wrong. Run `rangefinder check` against your own Jira first ([Setup check](#the-setup-check)), and expect to find a shape that differs. See [What is not verified](#what-is-not-verified).

## How it differs from Jira Cloud

If you know the [Jira Cloud](jira.md) adapter, these are the differences. Each is why this is a separate kind (`jira-server`) and not a setting of `jira`.

| Jira Cloud (`kind: jira`)                                 | Jira Server or Data Center (`kind: jira-server`)                                                                                           |
| :-------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------- |
| Email and API token, as basic authentication              | A **personal access token** (Jira 8.14 and later), sent as `Authorization: Bearer <token>`. No email                                       |
| REST API version 3 (`/rest/api/3/...`)                    | REST API **version 2** (`/rest/api/2/...`)                                                                                                 |
| Search is `POST /rest/api/3/search/jql`, paged by a token | Search is `POST /rest/api/2/search`, paged by `startAt` and `total`                                                                        |
| Descriptions and comments are Atlassian Document Format   | Descriptions and comments are **wiki markup text**                                                                                         |
| A person is an `accountId`                                | A person is a `name` (and a `key`): the token's own account is `GET /rest/api/2/myself`, and a note is ours if its author's `name` matches |
| A story's epic is its `parent`                            | A story's epic is the **"Epic Link" field**, a custom field with an id of the site's own (`epicLinkField`)                                 |
| The site is `https://x.atlassian.net`                     | Any address you host, possibly under a **context path** (`https://your-company.example/jira`)                                              |
| Versions, sprints, moves and authoring                    | **Not supported**: no releases list, no moves, no authoring, no defects or incidents. See below                                            |

## What you need

1. **A personal access token** of an account that can browse the project (Profile, Personal Access Tokens). Give the **name** of the environment variable that holds it in `tokenEnv`. It is sent as a bearer token to the address in `baseUrl` and nowhere else.
   - To read: "Browse Projects". Add "Add Comments" and "Create Issues" only where `writes.enabled` is on.
   - A dedicated account is best: notes are written as that account and say on whose behalf.
   - Jira Server older than 8.14 has no personal access tokens, so it cannot be used.
2. **The site's address**, with its context path if it has one.
3. **The project key.**
4. **The ids of the fields of your site** that you want read (all optional): the Epic Link field, the field that holds the owning team, and the Rank field. They are custom fields with ids such as `customfield_10014`, different on every site (Administration, Issues, Custom fields; or `GET /rest/api/2/field`).

The secret itself never goes in a config file, and the Settings page asks only for the **name** of a secret.

## Config

```yaml
tracker:
  kind: jira-server
  baseUrl: https://jira.your-company.example
  projectKey: CLAIM
  tokenEnv: RANGEFINDER_JIRA_SERVER_TOKEN
  statusMap:
    Open: proposed
    In Progress: in-build
    Resolved: in-testing
    Done: released
  # epicLinkField: customfield_10014
  # owningTeamField: customfield_10200
  # rankField: customfield_10019
  # writes:
  #   enabled: true
```

A complete file is [config/example.jira-server.yaml](../config/example.jira-server.yaml). Jira Server can be used with the Setup check, the boards, the roadmap and reports, and plans. It cannot be used with moves and authoring (a person's own move of a ticket, or a slice written from the app): those are Jira Cloud only, and the settings are refused for Jira Server.

| Setting                                | Meaning                                                                                                                                                              |
| :------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseUrl`                              | The site's address: `https`, no credentials, no query, and a context path of plain names if there is one.                                                            |
| `projectKey`                           | The project's key, such as `CLAIM`.                                                                                                                                  |
| `tokenEnv`                             | The **name** of the environment variable holding the personal access token. A secret pasted here is refused.                                                         |
| `statusMap`                            | Which stage each Jira **status** is (letter case ignored). A status that is not listed hides the work and is reported, never guessed. Left out, Jira's own statuses. |
| `issueTypes`                           | The issue types: `feature` (default `Epic`), `slice` (default `Story`), `task` (default `Sub-task`).                                                                 |
| `epicLinkField`                        | The id of the Epic Link field. Left out, no slice has a feature.                                                                                                     |
| `owningTeamField`                      | The id of the field that holds the owning team (text or a select). Left out, no slice has a team.                                                                    |
| `rankField`                            | The id of the Rank field. Left out, slices have no rank.                                                                                                             |
| `blocksLinkType`                       | The name of the link type whose inward side blocks. Default `Blocks`.                                                                                                |
| `repoLabelPrefix`                      | A task's repository is a label that starts with this. Default `repo:`.                                                                                               |
| `writes.enabled`                       | Off until asked for. On, a note may be left on a story and the sub-tasks of an approved plan created.                                                                |
| `maxSlices`, `maxReleased`, `maxTasks` | How much one listing reads; past it the list is cut and says so. Defaults 1,000, 500, 2,000.                                                                         |
| `timeoutMs`                            | How long one request may take. Default 15,000.                                                                                                                       |

**The mapping.** `tracker.mapping` (the book's layout, with the slice as an epic and its tasks as its children) is a setting of Jira Cloud only: [design/jira-mapping.md](design/jira-mapping.md). Here a task is a sub-task of its story by `parent`, and a story's epic is its Epic Link, so the names above keep their defaults. Putting the tasks under an epic by Epic Link is not read.

## Choosing Jira Server on the Settings page (several organisations on one server)

In a deployment that serves many organisations ([multi-tenancy.md](multi-tenancy.md)), a tenant's admin chooses Jira Server under Settings, Connections, the work section, "Backend" (**Jira Server or Data Center**). The page asks for the address, the project key and the name of the secret that holds the personal access token. The address goes through the platform's deny list like every address a tenant types, and the tenant's requests to it go through the tenant's guarded `fetch`. The statuses start as Jira's defaults; the status map is then edited on the Settings page like Jira Cloud's (there is no "read statuses from Jira" button for Jira Server yet). The field ids are set in the file only.

## How work is read

| In the port                  | In Jira Server                                                                                                                                                  |
| :--------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a feature                    | an issue of the `feature` type (an epic); a slice names it in the Epic Link field                                                                               |
| a slice                      | an issue of the `slice` type, in the project                                                                                                                    |
| a task                       | a sub-task of the slice (`parent`), of the `task` type                                                                                                          |
| the key                      | the issue key, such as `CLAIM-12`; only the project's own keys are read                                                                                         |
| the stage                    | the status, through `statusMap`                                                                                                                                 |
| the owning team              | the field named in `owningTeamField` (a text value, or the `value` of a select)                                                                                 |
| what is in the way           | issues that **block** this one (a link of the `blocksLinkType`, on its inward side) that are not done; one in a status that is not mapped is open               |
| the intent and the examples  | the description (wiki markup, read as plain lines), as intent followed by Given / When / Then lines, as for Jira Cloud                                          |
| when it was last changed     | the `updated` field                                                                                                                                             |
| the rank                     | the field named in `rankField`, where it holds a LexoRank value such as `0\|hzzzzz:`; none otherwise                                                            |
| a task's repository and risk | the labels `repo:<name>` and `risk-low`, `risk-medium` or `risk-high`                                                                                           |
| a note on a story            | a comment of the token's own account whose whole body is a `{noformat}` block with `rangefinder:<marker>` on its last line; anyone else's is never read as ours |
| the address of a slice       | built from the configured address: `<baseUrl>/browse/<key>`, never taken from an answer                                                                         |

Work is found with a JQL query for the slices not yet released, and with a second for those released lately, each read a page at a time (`startAt`, `total`). An issue of another project or another type is never a slice. Text from Jira is untrusted: titles are one line of plain text, descriptions have their macros and heading marks dropped, and nothing read is kept as markup.

### Release and deployment

Jira Server's versions are not read in this version. A slice is deployed (in production, dark) or released (out to users) by reaching the status you map to `deployed` or `released` in `statusMap`. Recently released work is read the same way: slices in a status mapped to `released` or `closed` that were updated within the days asked for. The Release board's version list is empty for Jira Server, and which work is dark is not read from Jira Server at all in this version: use the flags, as the [release page](release.md) says.

### Where Jira Server has no equivalent here, and what is shown instead

Nothing is made up. Where Jira does not say, the answer says it does not know, or leaves it out.

- **No moves and no authoring.** Moving a ticket as a person, and writing a slice from the app, are Jira Cloud only. The settings are refused for Jira Server.
- **No releases list, defects, incidents or toil.** The Release and Team boards show none for Jira Server.
- **No stories shown together.** `platformStories` is Jira Cloud only.
- **No "read statuses from the project".** Add the statuses of a custom workflow to `statusMap`.
- **No automation lines** in the Setup check: Jira's rules are not read.

## Writing

Off until `writes.enabled` is set. Then:

- A **note** is one comment on the story, replaced in place by the same account (a marker on its last line says which), never one by anyone else. The comment is plain text held in a `{noformat}` block, so nothing in it is a mention, a link, a macro or a heading. The one thing such a block cannot hold is its own end: the text `{noformat}` inside a note is written as `{ noformat}` (with a space), in the note and in task descriptions. A comment that is not exactly such a block is never read as ours.
- **Sub-tasks** of an approved plan are created under the story, titled and described as plain text, labelled `rf-task-<ref>` (a capital letter in a ref is written `~` and the small letter, so `T1` and `t1` stay two tasks), `repo:<name>` and the risk tier. They start in whatever status Jira gives a new sub-task. A second run finds them by their label and creates nothing twice.
- **Signed notes**, where `tracker.noteSigning` names a key and an admin has turned it on: the note carries one more line above its marker, `rangefinder-sig: v1 <key id> <signature>`, inside the `{noformat}` block, and the slice's page says whether it is still as Rangefinder wrote it. A comment of ours that was edited in Jira's editor, which leaves the `{noformat}` shape, reads as edited. Advice only: see [signed-notes.md](signed-notes.md).
- **Nothing else.** An issue is never moved, assigned, edited or deleted, and a write is made only when a person asks for it, as that person ("on behalf of ..." is in the text). The create call sends exactly: project, issue type, parent, summary, description and labels.

## The Setup check

`rangefinder check` (and Settings, Setup check) names Jira Server, the project and the address, says which variable holds the token, lists the slices (and says which statuses hid work), says whether the Epic Link field is set, tries to read comments, and says whether writes are on. It only reads. It explains, in words, a refused token (`401`), an account that may not browse the project (`403`), a query Jira rejected (`400`), an address or project that is not found (`404`; Jira says the same of a project that does not exist and one the token cannot see), a redirect (never followed), a timeout and an address that cannot be reached.

## What is not verified

All of it was written from memory and tested against a stand-in: nothing here has been run against a real Jira Server or Data Center. In particular these are the likeliest to differ, and the first run of `rangefinder check` and a look at a real board are the way to find out:

- That a personal access token as `Authorization: Bearer` is accepted on `/rest/api/2/...` (Jira 8.14 and later), and what a refused token looks like (`401`, or a sign-in page).
- The search: `POST /rest/api/2/search` with `jql`, `startAt`, `maxResults` and `fields`, that its answer has `total`, and the page size Jira allows (the adapter reads whatever number of issues come back).
- The JQL used: `project = ...`, `issuetype = ...`, `status IN (...)`, `status NOT IN (...)`, `updated >= "-Nd"`, and in particular **`parent = KEY` and `parent IN (...)` for sub-tasks**, which not every Server version supports (older ones use `parent` only through a saved filter or `issuekey in subtasksOf(...)` from a plugin).
- The **Epic Link** field: that it is a custom field whose value on a story is the epic's key, and that your site's id is the one you set.
- The **Rank** field: that its value is a LexoRank string such as `0|hzzzzz:` and that its field id is the one you set; a rank in any other shape is read as none.
- The owning team field: the shapes of its value (a text, or an object with `value`).
- The blocking link: that its type is named `Blocks`, and that the issue that blocks is the link's `inwardIssue`.
- Status categories: that a linked issue's `status.statusCategory.key` is `done` when it is finished.
- `GET /rest/api/2/myself`: that it gives the account's `name`, and that a comment's `author.name` is the same.
- Comments: that a body is the wiki text as written and keeps its blank lines, that paging uses `startAt`, `maxResults` and `total`, that `POST` creates and `PUT .../comment/<id>` replaces a comment (and what it answers: some versions answer `204` with no body, which is read as success).
- Creating a sub-task: `POST /rest/api/2/issue` with project, issue type, `parent`, summary, description and labels, and that a new sub-task starts in the workflow's first status.
- That labels keep their letter case when read back, and that a label with a `~` in it is accepted.
- Jira's limits and its answer to a request that is too frequent (only `Retry-After` is read).
- A site served under a context path, and any Jira Server older than 8.14 (not supported).

Until one of these has been seen to work, treat the corresponding feature as unproved.
