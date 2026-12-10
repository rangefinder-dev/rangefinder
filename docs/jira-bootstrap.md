# Preparing a Jira project: the bootstrap script

Rangefinder never changes how Jira is set up. It is a lens: it reads statuses, fields and link types, and the people who run the Jira project decide what they are ([jira-setup.md](jira-setup.md)). This page is about a **separate, one-off script** that helps those people do the part of that setup which Jira's public API allows, and says plainly what it cannot do. It lives in `packages/jira-bootstrap` as a package of its own. It imports nothing from the app, it is never deployed, and the app does not run it.

It is for a team starting from a fresh Jira project, and for the owner who wants to run Rangefinder on Rangefinder's own work ([below](#dogfooding-rangefinder-with-rangefinder)).

## What it does

A dry run, unless you give `--apply`. A dry run reads the site and prints exactly what it would create and what it cannot. Every step says one of:

- `would create: ...` (a dry run);
- `created: ...`, followed by `read back: ...`, which is what Jira said when the script asked again;
- `already there: ...`: looked up by name first, and never duplicated or changed;
- `not possible by the API, do this by hand: ...`, with the exact words for the screen to use;
- `tried: HTTP 403 ...` where Jira refused: the run then goes on to the next step.

Running it again is safe: whatever is already there is left alone.

| Step                   | What it reads, and what it may create                                                                                                                                                                                                                                                                                                   |
| :--------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Account and project | Who the token is, and whether the project is team-managed or company-managed, with what that means for the rest.                                                                                                                                                                                                                        |
| 2. Issue types         | Epic, Story (the slice), Sub-task, Bug and a "Release" type. On a company-managed project it can create "Release" on the site; adding it to the project's scheme is by hand. On a team-managed project every missing type is by hand.                                                                                                   |
| 3. Owning team         | A single-select field "Owning team" with the teams you give with `--team NAME` (repeat for each). Company-managed only; on a team-managed project it is by hand, and the next run finds it by name and reads its id.                                                                                                                    |
| 4. Needed by           | A date field "Needed by", for the release issue. The same rules.                                                                                                                                                                                                                                                                        |
| 5. Statuses            | Reads the project's statuses and matches them to Rangefinder's stages by name (ignoring letter case, with a short list of common names, each marked "check that it means this"). It lists the stages with no status. It changes no workflow and cannot tell how transitions are set.                                                    |
| 6. Link types          | "Blocks" (is blocked by) and "Release contains" (contains / is part of), made if missing.                                                                                                                                                                                                                                               |
| 7. Versions            | Each `--version NAME` as a project version, if absent. Never marked released.                                                                                                                                                                                                                                                           |
| 8. Sample issues       | With `--sample-issues`: one epic, two stories, a sub-task under one story and a bug, titled "Sample: ...", labelled `rangefinder-sample`, only if no issue has that label. Other issues are never touched.                                                                                                                              |
| 9. Config              | A `tracker:` fragment for Rangefinder's config: the site, the project, the usual `RANGEFINDER_JIRA_EMAIL` and `RANGEFINDER_JIRA_TOKEN` variable names, the issue types, the owning-team field id, the status map for the stages that matched, the release settings, and a comment line for each thing left by hand. It holds no secret. |

## What it cannot do on a team-managed project

A team-managed ("next-gen") project keeps its own issue types, fields and statuses, and Jira's public API does not let a script add them. So on one, steps 2, 3, 4 and 5 give you the words to use in **Project settings** (Issue types, and Board columns for statuses), and the script reads what you made on the next run. Link types and versions are made through the API as before.

On a company-managed project the script can create a field or an issue type on the site, but it changes no scheme, screen, workflow or board, so putting them on the project is by hand, and the report says so.

It never marks a version released, never edits anything that is already there, and never uses `PUT` or `DELETE`. It asks only the site given in `--site`, and does not follow a redirect.

## Running it

1. Make an API token as a **site admin**: Atlassian account, Security, API tokens. Use a token made for this, not your everyday one, and **revoke it when you are done**. Creating fields and link types needs Jira administration rights; a non-admin token will get refusals, and the script reports them step by step.
2. Put the email and token in the environment, not on the command line:

   ```bash
   export JIRA_BOOTSTRAP_EMAIL=you@example.com
   export JIRA_BOOTSTRAP_TOKEN=...
   ```

   Other names are chosen with `--email-env` and `--token-env`. The values are used for the request headers and appear nowhere: not in the output, the errors, or the config it writes.

3. Run a dry run first, then apply:

   ```bash
   pnpm build
   node packages/jira-bootstrap/dist/bin.js --site https://NAME.atlassian.net --project KEY \
     --team "Platform" --team "Claims" --version v0.1
   # read it, then:
   node packages/jira-bootstrap/dist/bin.js --site https://NAME.atlassian.net --project KEY \
     --team "Platform" --team "Claims" --version v0.1 --apply --config-out config/local/jira.yaml
   ```

   (The package's own command is `rangefinder-jira-bootstrap`.) `--config-out` refuses to overwrite a file.

| Option                       | Meaning                                                     |
| :--------------------------- | :---------------------------------------------------------- |
| `--site URL`                 | `https://NAME.atlassian.net`: https, no path. Required.     |
| `--project KEY`              | The project key. Never fixed in the script. Required.       |
| `--apply`                    | Make the changes. Without it nothing is written.            |
| `--team NAME`                | An owning team; repeat.                                     |
| `--version NAME`             | A version to create; repeat.                                |
| `--sample-issues`            | Create the sample issues, once.                             |
| `--config-out PATH`          | Write the config fragment to a new file. Default: print it. |
| `--email-env`, `--token-env` | Names of the variables to read.                             |

Reads are bounded: at most 20 pages of any list, a timeout on every request, and on a rate limit (HTTP 429) it waits for `Retry-After` once and then reports.

The Jira calls are written from memory of Atlassian's REST API and have only been run against a stand-in, not a real site. Where the script is not sure of a shape it says only that it tried and what HTTP status came back, and never claims a success it did not read back. The first real run is a test of the script too: read the dry run before you apply.

## Dogfooding Rangefinder with Rangefinder

To run Rangefinder against your own Jira site to build Rangefinder itself, in this order:

1. **Run the bootstrap** (dry run, then `--apply`) as above, for a project on your site. The report says what it made and what is left.
2. **Add the statuses by hand** in Project settings, Board columns (team-managed), for the stages the report lists as missing and that your work needs, at least: backlog, planning, in-build, in-testing, proved, released. Run the script again: the new statuses are matched and the config fragment gains them. Do the same for any field or issue type it said to add by hand, then run again to have its id.
3. **Put the printed config in `config/local/`**, which is git-ignored (`.gitignore` has `config/local/`), so that a real site address never reaches the repository. Make it a full config around the `tracker:` fragment, starting from [config/example.jira.yaml](../config/example.jira.yaml); to let Rangefinder keep its notes on tickets also set `tracker.writes.enabled: true`.
4. **Set the three variables** the config names: `RANGEFINDER_JIRA_EMAIL`, `RANGEFINDER_JIRA_TOKEN` (for a day-to-day account, not the admin token), and `RANGEFINDER_CONFIG`, the path of the config file.
5. **Run `rangefinder check`** and read what it reports: the stages nothing is mapped to, the fields it could not find, anything the project still lacks ([jira-setup.md](jira-setup.md), "Checking"). Then `rangefinder serve`.

Revoke the admin token after step 2. Rangefinder does not need it, and never asks for it.
