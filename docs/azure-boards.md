# Connecting Azure Boards

Rangefinder can read your work from Azure Boards, as an alternative to [Jira](jira.md). It reads work items, their links and their comments. Where you switch writing on, it writes only a note on a slice and the tasks of an approved plan, each as the person who asked. There is no code in it that moves a work item, changes its state, assigns anyone, edits a description or deletes anything.

> **Not proved against a real Azure DevOps.** Every Azure DevOps API address and answer shape in this adapter was written from memory of the Azure DevOps REST API (version 7.1). It was tested only against a stand-in written by the same hand, so the two can agree with each other and both be wrong. Run `rangefinder check` against your own organisation first ([Setup check](#the-setup-check)), and expect to find a shape that differs. See [What is not verified](#what-is-not-verified).

## What you need

1. **A personal access token** whose account can see the project. Give the **name** of the environment variable that holds it in `tokenEnv`. It is sent as HTTP basic authentication with an empty user name (`Authorization: Basic base64(":" + token)`), to the address in `baseUrl` and nowhere else.
   - Scope: "Work Items (Read)" is enough to read. Add "Work Items (Read & write)" only where `writes.enabled` is on. Without it every read works and a write is refused with `403`.
   - A dedicated account is best: notes are written as that account and say on whose behalf.
2. **The organisation's address**: `https://dev.azure.com/<organisation>`, `https://<organisation>.visualstudio.com`, or for Azure DevOps Server its collection, such as `https://your-server/tfs/YourCollection`.
3. **The project**, by the name in its address.

The secret itself never goes in a config file, and the Settings page asks only for the **name** of a secret.

## Config

```yaml
tracker:
  kind: azure-boards
  baseUrl: https://dev.azure.com/your-organisation
  project: Claims
  tokenEnv: RANGEFINDER_AZURE_DEVOPS_TOKEN
  statusMap:
    New: proposed
    Active: in-build
    Resolved: in-testing
    Done: released
  # areaPath: Claims\Team A
  # iterationPath: Claims\Release 1
  # writes:
  #   enabled: true
```

A complete file is [config/example.azure-boards.yaml](../config/example.azure-boards.yaml). Azure Boards can be used with the Setup check, the boards, the roadmap and reports, and plans. It cannot be used with moves and authoring (a person's own move of a ticket, or a slice written from the app): those are Jira only, and the settings are refused for Azure Boards.

| Setting                                | Meaning                                                                                                                                                                             |
| :------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseUrl`                              | The organisation (or collection) address: `https`, no credentials, no query.                                                                                                        |
| `project`                              | The project whose work is read.                                                                                                                                                     |
| `tokenEnv`                             | The **name** of the environment variable holding the personal access token. A secret pasted here is refused. There is no user name setting: Azure DevOps wants none.                |
| `apiVersion`                           | The REST API version asked for. Default `7.1`.                                                                                                                                      |
| `keyPrefix`                            | How a work item is named: `AB-123` for number 123. Default `AB`. The number is Azure's; the prefix is only a spelling, and the same one is read back.                               |
| `statusMap`                            | Which stage each Azure Boards **state** is. A state that is not listed hides the work and is reported, never guessed. Left out, the states of the Agile, Scrum and Basic processes. |
| `types`                                | The work item types: `feature` (default `Feature`), `slice` (default `User Story`), `task` (default `Task`).                                                                        |
| `areaPath`                             | Only work under this area path is read. Left out, the whole project.                                                                                                                |
| `iterationPath`                        | Only work under this iteration path is read. Left out, every iteration.                                                                                                             |
| `writes.enabled`                       | Off until asked for. On, a note may be left on a slice and the tasks of an approved plan created.                                                                                   |
| `maxSlices`, `maxReleased`, `maxTasks` | How much one listing reads; past it the list is cut and says so. Defaults 1,000, 500, 2,000.                                                                                        |
| `timeoutMs`                            | How long one request may take. Default 15,000.                                                                                                                                      |

**There is no mapping to choose.** Azure Boards nests work items by parent and child as Epic, Feature, User Story, Task, so a task belongs to a story natively, and the defaults above are the book's layout in Azure's words. The Jira difficulty and `tracker.mapping` are in [design/jira-mapping.md](design/jira-mapping.md).

## Choosing Azure Boards on the Settings page (several organisations on one server)

In a deployment that serves many organisations ([multi-tenancy.md](multi-tenancy.md)), a tenant's admin chooses Azure Boards under Settings, Connections, the work section, "Backend" (**Azure Boards**). The page asks for the organisation address, the project, the name of the secret that holds the personal access token, and optionally the letters in front of a work item number. The address goes through the platform's deny list like every address a tenant types, and the tenant's requests to it go through the tenant's guarded `fetch`. The states start as the defaults above; the status map is then edited on the Settings page like Jira's (there is no "read the states from the project" button yet).

## How work is read

| In the port                  | In Azure Boards                                                                                                                                        |
| :--------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------- |
| a feature                    | a work item of the `feature` type; a slice is its child                                                                                                |
| a slice                      | a work item of the `slice` type, in the project, not removed                                                                                           |
| a task                       | a child work item of the slice of the `task` type                                                                                                      |
| the key                      | `<keyPrefix>-<work item number>`                                                                                                                       |
| the stage                    | the state, through `statusMap`                                                                                                                         |
| the owning team              | the **area path** under the project (`Project\Team\Sub` is the team `Team/Sub`; the project's own area is no team)                                     |
| what is in the way           | the work item's **predecessors** (links of the Predecessor type) that are not done; one in a state that is not mapped is taken to be open              |
| the intent and the examples  | the description (HTML, read as plain lines), as intent followed by Given / When / Then lines, as for Jira                                              |
| when it was last changed     | `System.ChangedDate`                                                                                                                                   |
| the rank                     | `Microsoft.VSTS.Common.StackRank`, kept as a token that sorts the same way; none where the item has none                                               |
| a task's repository and risk | the tags `repo:<name>` and `risk-low`, `risk-medium` or `risk-high`                                                                                    |
| a note on a slice            | a comment of the token's own account whose last line is `rangefinder:<marker>`, written as plain lines; a comment of anyone else is never read as ours |
| the address of a slice       | built from the configured address: `<organisation>/<project>/_workitems/edit/<number>`, never taken from an answer                                     |

Work is found with a query (WIQL) for the slices not yet released, and with a second for those released lately, then read in batches of 200 with their links. A work item of another project or another type, and one in the state "Removed", is never a slice. Text from Azure DevOps is untrusted: titles are one line of plain text, descriptions have their tags dropped, and nothing read is kept as markup.

### Area, iteration, release and deployment

- **Area path is the team.** It is the nearest thing Azure Boards has to Jira's owning team, and a slice's team is read from it. `areaPath` narrows what is read to one team's area.
- **Iteration path is a scope, not a version.** `iterationPath` narrows what is read to one iteration (and those under it), as `tracker.scope` does for Jira. Azure Boards has **no release object** and no fix version, so this adapter has no list of releases and no release tickets: the Release board's version list is empty for Azure Boards.
- **A release or a deployment is a state.** A slice is deployed (in production, dark) or released (out to users) by reaching the state you map to `deployed` or `released` in `statusMap`. Recently released work is read the same way: slices in a state mapped to `released` or `closed` that changed within the days asked for. Which work is dark is not read from Azure Boards at all in this version: use the flags, as the [release page](release.md) says.

### Where Azure Boards has no equivalent, and what is shown instead

Nothing is made up. Where Azure Boards does not say, the answer says it does not know, or leaves it out.

- **No rank order across a project is guaranteed.** Stack rank is read where an item has one; items with none have no rank, and a plan or board that sorts by rank puts them last. No "rank unavailable" problem is raised.
- **No defects, incidents or toil.** This adapter reads features, slices and tasks. The Release and Team boards show no defects for Azure Boards.
- **No stories shown together.** `platformStories` is Jira only.
- **No "read the states from the project".** The default state map covers the three processes Azure Boards ships; a custom process needs its states added.
- **No automation lines** in the Setup check: Azure Boards rules are not read.

## Writing

Off until `writes.enabled` is set. Then:

- A **note** is one comment on the slice, replaced in place by the same account (a marker on its last line says which), never one by anyone else.
- **Tasks** of an approved plan are created as child work items of the slice, in the slice's area and iteration, titled and described as plain text, tagged `rf-task-<ref>` (a capital letter in a ref is written `~` and the small letter, since Azure DevOps tags ignore letter case), `repo:<name>` and the risk tier. They start in whatever state Azure Boards gives a new task. A second run finds them by their tag and creates nothing twice.
- **Signed notes**, where `tracker.noteSigning` names a key and an admin has turned it on: the note carries one more line above its marker, `rangefinder-sig: v1 <key id> <signature>`, and the slice's page says whether it is still as Rangefinder wrote it. A comment of ours that was edited in Azure DevOps's editor, which rewrites its markup, reads as edited. Advice only: see [signed-notes.md](signed-notes.md).
- **Nothing else.** A work item is never moved, assigned, edited or deleted, and a write is made only when a person asks for it, as that person ("on behalf of ..." is in the text).

## The Setup check

`rangefinder check` (and Settings, Setup check) names Azure Boards, the project and the address, says which variable holds the token, lists the slices (and says which states hid work), tries to read comments, and says whether writes are on. It only reads. It explains, in words, a refused token (`401`, or a sign-in page), a missing scope or a project the account cannot see (`403`), a query Azure DevOps rejected (`400`), a project or organisation that is not found (`404`; Azure DevOps says the same of one that does not exist and one the token cannot see), a redirect (never followed), a timeout and an address that cannot be reached.

## What is not verified

All of it was written from memory and tested against a stand-in: nothing here has been run against a real Azure DevOps. In particular these are the likeliest to differ, and the first run of `rangefinder check` and a look at a real board are the way to find out:

- That a personal access token as basic authentication with an empty user name is accepted, and that the header `X-TFS-FedAuthRedirect: Suppress` turns a sign-in redirect into a plain `401`.
- The `api-version` values, including the preview ones the comments (`7.1-preview.4`) and the connection data (`7.1-preview.1`) need, and that they exist at every version you set.
- The query: `POST .../_apis/wit/wiql` with `$top`, the fields and operators used (`=`, `<>`, `IN`, `NOT IN`, `UNDER`, `>= @Today - N`), and that its answer lists numbers only.
- The batch read: `POST .../_apis/wit/workitemsbatch` with `ids` and `$expand: relations`, that it accepts 200 at a time and, asked with `fields`, refuses `$expand`, and that `errorPolicy: Omit` leaves out a number that is not there.
- The link types: `System.LinkTypes.Hierarchy-Forward` and `-Reverse` for child and parent, and `System.LinkTypes.Dependency-Reverse` for a predecessor.
- The field names (`System.State`, `System.AreaPath`, `System.IterationPath`, `System.ChangedDate`, `System.Tags`, `Microsoft.VSTS.Common.StackRank`) and that the description is HTML.
- Comments: that a comment's `createdBy.id` is the same id that `GET _apis/connectionData` gives for the token, that `text` is HTML and keeps the `<div>` lines as written, that paging uses `continuationToken`, and that `PATCH` replaces a comment's text.
- Creating a task: `POST .../_apis/wit/workitems/$Task` as a JSON patch with `add` operations, the parent link as a relation with the work item's address, and that a new task starts in the process's first state.
- That tags keep their letter case when read back, and that a `;` ends a tag.
- Azure DevOps's limits and its answer to a request that is too frequent (only `Retry-After` is read).
- Azure DevOps Server, and every `apiVersion` other than 7.1.

Until one of these has been seen to work, treat the corresponding feature as unproved.
