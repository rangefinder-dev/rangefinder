# Connecting Jira

Rangefinder reads one Jira Cloud project as features, slices and tasks. It never moves a ticket. It writes to Jira only if you switch that on, and then only a note on a slice and the tasks of an approved plan: see "Writing to Jira" below.

## What you need

1. The site address, such as `https://your-site.atlassian.net`, and the project key.
2. An Atlassian account that can browse the project, and an API token for it. A dedicated read-only account is best.
3. The names of the Jira statuses your workflow uses.
4. The id of the field that holds the owning team, if you want to filter by team.

## Config

Copy `config/example.jira.yaml` and change it. It lives outside this repository, with your other settings.

| Setting                                          | Meaning                                                                                                                |
| :----------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------- |
| `tracker.baseUrl`                                | The site address. Must be https, with no path.                                                                         |
| `tracker.projectKey`                             | The project to read.                                                                                                   |
| `tracker.auth.emailEnv`, `tracker.auth.tokenEnv` | The **names** of the environment variables holding the account's email and API token. The values never go in the file. |
| `tracker.issueTypes`                             | Which issue types are a feature, a slice and a task. Default: Epic, Story, Sub-task.                                   |
| `tracker.statusMap`                              | Each Jira status name and the stage it means. Letter case is ignored.                                                  |
| `tracker.owningTeamField`                        | The field id of the team field, such as `customfield_10001`. Leave it out for no team filter.                          |
| `tracker.repoLabelPrefix`                        | A task's repo is read from a label such as `repo:org/name`.                                                            |
| `tracker.maxSlices`                              | The most slices listed. Default 500.                                                                                   |
| `tracker.writes.enabled`                         | Whether Rangefinder may write to the project at all. Default `false`. See "Writing to Jira".                           |
| `defaultTeam` (top level)                        | The team shown until a person chooses another. Exact match against the team field.                                     |

The stages are the book's: `backlog`, `ready`, `in-build`, `in-review`, `handover`, `in-testing`, `ready-for-release`, `released`. Map "ready for release" to `ready-for-release`, not to `released`: it is done for the team, and the wait for a release should not count against them.

## Check it

```bash
export RANGEFINDER_JIRA_EMAIL=...        # the names your config gives
export RANGEFINDER_JIRA_TOKEN=...
node packages/cli/dist/bin.js slices --config /path/to/your-config.yaml
```

This lists the slices in flight. What Rangefinder had to hide or cut is printed as a warning, and shown in the web app as "This view is incomplete":

- **A status that is not in `statusMap`.** Slices and tasks in it are hidden and counted, never guessed into a stage. Add the status to the map.
- **More slices than `maxSlices`,** or more than 5,000 tasks for the slices shown. The list is cut and says so.

Not reported today: examples that are missing a part, and a slice opened by its address while in an unmapped status (it shows as not found).

List only statuses that exist on your site in `statusMap`. The example file maps both "Released" and "Done"; remove whichever your workflow lacks.

If Jira cannot be reached, the command says why (for example `Jira answered 401`, or Jira's own explanation of a rejected query) and exits with code 3. The web app only says the tracker could not be reached; the reason is in the server's log.

## How things are read

- **Slice intent and examples** come from the story's description. The words before the first example are the intent. Each example is a `Given`, a `When` and a `Then`, one per line; `And` and `But` lines join the line above. Any other line ends the example, so notes after it are not part of it. An example missing one of the three parts is not counted.
- **Only the configured project** is read. A key from another project is treated as not found.
- **A slice's feature** is its parent, when the parent is of the feature issue type.
- **A task's slice** is its parent.
- **Times** are kept in UTC.

## Writing to Jira

Off by default. With `tracker.writes.enabled` left out or `false`, no write code is built at all: asking for the writer fails with an error naming `tracker.writes.enabled`.

Set `"writes": { "enabled": true }` under `tracker` to allow two things, each only when a person asks for it, one at a time:

1. **A note on a slice.** The result of a plan check is left as one comment on the story. Asking again replaces the body of that comment instead of adding another. The comment ends with a line such as `rangefinder:plan-check`; that line is how it is found again, so leave it in place. A note is at most 30,000 characters; a longer one is refused, not cut.
2. **The tasks of an approved plan.** Each is created under the story as an issue of the task type, with the label `rf-task-<id>` carrying the plan's task id, and `repo:<repo>` (your `tracker.repoLabelPrefix`) when the plan names a repo. A task already there for an id is reported and left exactly as it is, so asking twice creates nothing twice. At most 50 tasks at a time. A summary is one line of at most 255 characters.

What it cannot do, because there is no code for it: move a ticket, set or change a status, assign anyone, edit a description or a summary, or delete anything. A new task starts in whatever status your workflow gives a new issue.

Everything written is plain text. A name with an `@`, a web address or markup in a plan arrives in Jira as those characters: nobody is notified and no link is made.

The account now needs more than read access: permission to add comments, to edit its own comments, and to create issues of the task type in the project. It needs no permission to transition, assign or delete, and is best not given them. `tracker.repoLabelPrefix` must not contain a space when writes are on, since a Jira label cannot hold one.

Things to know:

- **Do not remove the `rf-task-` labels.** They are the only record of which task was made for which plan task. Without one, the next run creates that task again.
- **Only Rangefinder's own note is ever replaced.** A comment counts as the note when its last line is the marker line and it was written by the account Rangefinder uses. Someone else's comment is never touched, whatever it contains.
- **Only the configured project,** and only issues of the slice type, are written to. Anything else is treated as not found and Jira is not asked.
- **If Jira fails part of the way through creating tasks,** the ones made stay, and the next run creates only the rest.
- A story with more than 5,000 comments cannot be given a note: Rangefinder stops looking and says so, so that it never adds a second one by mistake.

The requests it makes, and no others: ask which account it is; read the story's type and its list of sub-tasks; read a sub-task's labels; list, add and edit comments on the story; search; create an issue.

## Not yet proved

The adapter is tested against a stand-in for Jira's API built from Jira's documented shapes. It has not yet been run against a real Jira site. The write requests (comments and creating issues) are written from memory of Jira Cloud's v3 API and are likewise unverified: try them first on a test project. Jira's search can lag a few seconds behind a write, so before creating tasks Rangefinder also reads the story's own list of sub-tasks, which does not lag; that this list is immediately up to date on your site is an assumption to check. Whether your task type can be created under a story with `parent` depends on your project's issue type scheme. Known unknowns for reading: whether your site rejects a query naming a status or issue type it does not have, and the exact shape of your team field. The first run of the check above against the trial project is that test; expect to adjust the status map, and tell us if the team field's shape is not understood.
