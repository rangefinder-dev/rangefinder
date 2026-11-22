# Connecting Jira

Rangefinder reads one Jira Cloud project as features, slices and tasks. It never writes to Jira and never moves a ticket.

## What you need

1. The site address, such as `https://your-site.atlassian.net`, and the project key.
2. An Atlassian account that can browse the project, and an API token for it. A dedicated read-only account is best.
3. The names of the Jira statuses your workflow uses.
4. The id of the field that holds the owning team, if you want to filter by team.

## Config

Copy `config/example.jira.json` and change it. It lives outside this repository, with your other settings.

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
| `owningTeam`                                     | When set, only that team's slices are shown. Exact match.                                                              |

The stages are the book's: `backlog`, `ready`, `in-build`, `in-review`, `handover`, `in-testing`, `ready-for-release`, `released`. Map "ready for release" to `ready-for-release`, not to `released`: it is done for the team, and the wait for a release should not count against them.

## Check it

```bash
export RANGEFINDER_JIRA_EMAIL=...        # the names your config gives
export RANGEFINDER_JIRA_TOKEN=...
node packages/cli/dist/bin.js slices --config /path/to/your-config.json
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

## Not yet proved

The adapter is tested against a stand-in for Jira's API built from Jira's documented shapes. It has not yet been run against a real Jira site. Known unknowns: whether your site rejects a query naming a status or issue type it does not have, and the exact shape of your team field. The first run of the check above against the trial project is that test; expect to adjust the status map, and tell us if the team field's shape is not understood.
