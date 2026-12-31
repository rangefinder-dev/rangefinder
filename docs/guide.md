# How to use Rangefinder

This guide follows one slice from the board to a reviewed pull request, then covers the daily ritual. It assumes someone has already set Rangefinder up; if that is you, start with [Set it up](#set-it-up).

Rangefinder points things out. It never approves a pull request, never merges one or moves a ticket by itself, and it blocks nothing unless a team chooses to require its optional commit status ([pr-actions.md](pr-actions.md)). Where your deployment allows it, a signed-in person can merge a pull request from its review page as themselves, and: where your deployment allows it, you can move your own work from the boards, as yourself ([moves.md](moves.md)): slices and, on the Upstream board, features, by dragging a card onto a column (an empty one too) or with its Move button. The card is drawn in its new place at once and put back if the move is refused. Where it writes at all, it leaves a comment or creates the tasks of a plan you approved, and only when you ask it to.

## What Rangefinder does and does not do to your work

Short answers, so that "never" is not read as wider than it is. Where it says built, a person does it, as themselves, and Rangefinder records it.

| What                                      | Status                     | In plain words                                                                                                                                                                                                                                                                                                                                                 |
| :---------------------------------------- | :------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Move a ticket                             | Built, on conditions       | With `tracker.moves` switched on, a signed-in person moves their own work from the boards (slices, and features on the Upstream board), with their own Jira account. Jira Cloud only: refused for Jira Server and Azure Boards. Never by a schedule, a model or a rule: [moves.md](moves.md)                                                                   |
| Gate comment                              | Built, advisory            | A move that breaks a rule asks for a comment and then goes ahead. The comment is recorded on the ticket and in the gate log. It never prevents anything: [moves.md](moves.md), "Gates"                                                                                                                                                                         |
| Approve a plan, record a release decision | Built, recorded            | A person approves a plan; the approval is recorded with the plan's hash and the tasks are then created as that person. A release owner records a release decision as a note on the slice: [plan-check.md](plan-check.md), [release.md](release.md)                                                                                                             |
| Merge a pull request                      | Built, on conditions       | With `prActions.merges` switched on (off by default) and your own GitHub account connected, you can merge from the review page, once, after a confirmation of what will merge, as yourself. Never by a schedule, a model, an agent or a rule; GitHub only; GitHub's own branch protection still applies, and nothing is forced: [pr-actions.md](pr-actions.md) |
| Approve a pull request                    | Not built, and will not be | Nothing approves a pull request or requests changes, with any credential. The review publishes comments only: [review.md](review.md)                                                                                                                                                                                                                           |
| Block a merge or a deployment             | Built, opt-in              | Gates advise and never prevent. The one exception is off by default (`prActions.statusCheck`): the review's result is left as a commit status, `rangefinder/review`, that a team may require in its own branch protection. Rangefinder requires nothing, and nothing else is blocked, a deployment included: [pr-actions.md](pr-actions.md)                    |

## The words

| Word        | Meaning                                                           | In Jira, by default |
| :---------- | :---------------------------------------------------------------- | :------------------ |
| **Feature** | Something a user can do, as named on the roadmap                  | Epic                |
| **Slice**   | One version of a feature that could be released on its own        | Story               |
| **Task**    | A technical piece of a slice; the unit of deployment              | Sub-task            |
| **Example** | A Given / When / Then on the slice that says what "working" means | In the description  |
| **Driver**  | The one person who owns a slice through build                     |                     |

## What is where

| You want to                                                                        | In the web app                                                                                                   | On the command line                                                                     |
| :--------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------- |
| See the slices in flight                                                           | **Slices** (the home page)                                                                                       | `rangefinder slices`                                                                    |
| Read one slice, its tasks and pull requests                                        | Click a slice                                                                                                    |                                                                                         |
| See what is committed to, in what order, and what each team has claimed            | **Upstream**                                                                                                     |                                                                                         |
| Look across the board, column by column                                            | **Team board**                                                                                                   |                                                                                         |
| See what is proved or nearly so                                                    | **Release**                                                                                                      |                                                                                         |
| See what one deployment (a fix version) holds, and whether it can go               | `/deployment`                                                                                                    |                                                                                         |
| See a release (a named business decision), its flag and its decision               | `/release-records`                                                                                               |                                                                                         |
| Walk the board at stand-up                                                         | **Team board**, then **Walk the board**                                                                          | `rangefinder board`                                                                     |
| Post the morning summary to chat                                                   |                                                                                                                  | `rangefinder board --send`                                                              |
| Get what to hand your agent for a plan                                             |                                                                                                                  | `rangefinder context <slice>`                                                           |
| Have your agent draft a plan from the repos                                        | **Draft a plan** in the slice's Plan section                                                                     | `rangefinder plan draft <slice>`                                                        |
| Start a draft or the model pass, leave, and collect it later                       | **Run the model pass** and **Start a draft and see it later** in the slice's Plan section; **Jobs** for an admin | `rangefinder jobs list`, `show <id>`, `cancel <id>`                                     |
| Check the plan that came back (F is the agent's reply, saved to a file)            |                                                                                                                  | `rangefinder plan check <slice> --file F`                                               |
| Create the plan's tasks, recording your approval                                   |                                                                                                                  | `rangefinder plan tasks <slice> --file F --apply`                                       |
| Review a pull request                                                              | **Review** beside a pull request on its slice                                                                    | `rangefinder review owner/name#123`                                                     |
| Leave that review on the pull request                                              |                                                                                                                  | add `--publish`                                                                         |
| Find tickets that may not need to be open                                          |                                                                                                                  | `rangefinder audit` ([audit.md](audit.md))                                              |
| See which released slices are due for a review, and what each was expected to show | **Slices** and the home page (your own reviews due)                                                              | `rangefinder learn due` ([learn.md](learn.md))                                          |
| See where the days in progress went, by slice, feature and kind of work            | **Reporting**, under Flow                                                                                        | `rangefinder capitalisation` ([reporting.md](reporting.md))                             |
| Hand a task to a cloud agent, and read how the run stands (off by default)         | **Hand to the cloud** on a slice or task                                                                         | `rangefinder hand-off <key> --cloud`, then `--cloud --check` ([handoff.md](handoff.md)) |
| Send one fixed test email, where email is set up (single-tenant)                   |                                                                                                                  | `rangefinder email test --to ADDRESS` ([email.md](email.md))                            |
| Platform admin: tenants, their limits and what they have used                      | **Limits and use**, on a tenant's page, and the **Usage** page, of the platform admin host                       | `rangefinder tenants list`, `tenants usage` ([multi-tenancy.md](multi-tenancy.md))      |
| See and end your own sign-in sessions                                              | **My sessions**                                                                                                  |                                                                                         |
| See and end anyone's sessions, deactivate a person (admin)                         | **Sessions and access** ([sign-in.md](sign-in.md))                                                               |                                                                                         |
| Make a read-only access token for a script or dashboard (admin)                    | **Access tokens**                                                                                                | `rangefinder tokens create`, `tokens list`, `tokens revoke` ([api.md](api.md))          |
| Let an identity provider add and remove people (admin)                             | **SCIM** ([scim.md](scim.md))                                                                                    |                                                                                         |
| Read, check, download or send on the audit log (admin)                             | **Audit log**                                                                                                    | `rangefinder audit-log verify`, `audit-log export` ([audit-log.md](audit-log.md))       |
| Send one test metric to the collector                                              |                                                                                                                  | `rangefinder telemetry test`, `telemetry status` ([telemetry.md](telemetry.md))         |

Every command takes `--config <file>` (or reads `RANGEFINDER_CONFIG`) and `--json` where it prints a report. With no config, every command except `serve` uses the sample data, so you can try each one safely.

In the examples below `rangefinder` stands for however you run it:

```bash
node packages/cli/dist/bin.js <command>                               # from a checkout
docker run --rm ghcr.io/rangefinder-dev/rangefinder:main <command>    # from the image
```

## One slice, start to finish

### 1. Find the slice

Open the web app and choose your team from the **Team** menu in the header (or "All teams"); the choice is remembered. **Slices** lists everything not yet released, with how many of each slice's tasks are done for the team. If the page says "This view is incomplete", read why: usually a tracker status nobody has mapped to a stage, which hides the work in it. Fix the mapping; Rangefinder will not guess.

The **Theme** menu beside it switches the app between light and dark. "System", the default, follows your device; a choice of "Light" or "Dark" is remembered in your browser and changes nothing for anyone else.

The row of controls above the list is yours alone: what you choose is remembered in your browser and changes nothing for anyone else.

- **Group by** Feature (the default), Stage or None. Each group is a section you can close and open by its heading, which gives the group's name and how many slices are in it; **Expand all** and **Collapse all** do the lot. Inside a group the slices run in stage order, then by key. Which groups you closed is remembered.
- **Hide stale** leaves out slices that have not started (backlog, proposed, selected, sliced or committed) and have not been updated in the number of days you give (30 unless you change it; 1 to 365). A slice in build or later is never hidden, and neither is one whose last update is unknown. The page says how many are hidden ("12 stale slices hidden") and **Show them** brings them back.
- **Filter** keeps the slices whose key, title or feature title contains what you type, whatever the letter case.

A slice whose page says "Shown as one slice by Rangefinder from 2 stories" is held in the tracker as one story per platform; Rangefinder shows those stories as its tasks and changes nothing in the tracker: see "Stories that are really tasks" in [jira.md](jira.md).

If the filters leave nothing, the page says "No slices match" and offers **Clear filters**. If the list is cluttered for everyone, not only for you, ask whoever runs Rangefinder to narrow what is listed at the source: see "Which tickets are listed" in [jira.md](jira.md).

Click a slice to see its intent, its examples, its tasks and the pull requests that mention it.

The slice's page links out to where each thing is kept: the slice's key, its feature, each task's key and each blocker's key open that ticket in the tracker, in a new tab, and each pull request opens in source control. Rangefinder shows what the tracker says; the tracker is still where you change it. With the sample data there is no tracker to open, so the keys are plain text. The intent keeps the shape its author gave it in the ticket: headings, bulleted and numbered lists (nested ones too), code, quotes, rules and line breaks. Bold, italics, colours, images and attachments are dropped, and a table becomes one line per row. A long intent shows its first dozen lines or so with a **Show all of the intent** button.

Web addresses in free text are shown as links: in the intent (not inside code), the examples, titles and blockers, a plan's approach, tasks and open questions, a review's findings and the notes on decisions, the gate log, the board and any notice. Only `https://` addresses are linked; `http://`, a bare `www.` and anything else stay as plain words. The link's text is always the address itself (a long one is shortened in the middle, and the whole of it shows when you hover), so what you see is where it goes: a label its author chose is never shown in place of the address. A link in a Jira description that had a label reads as `the label (https://the.address)`. Each opens in a new tab. At most 50 addresses in one piece of text become links, and an address cut off where a long intent is clipped is not a link until the whole intent is shown.

A slice with no examples is not ready to plan. Write them in the tracker first: one `Given`, one `When`, one `Then` per example, each on its own line in the description.

### 2. Get a plan from your agent

```bash
rangefinder context CLAIM-1 --guidance ../claims-service --guidance ../ios-app > context.md
```

`--guidance` names a checked-out repo the slice touches; its `.rangefinder/*.md` files (architecture rules, "simplest approach" notes, whatever the team keeps there) go into the pack. Give `context.md` to your own agent session and save the reply.

### 3. Check the plan

```bash
rangefinder plan check CLAIM-1 --file reply.md --guidance ../claims-service --guidance ../ios-app
```

The report lists what to challenge, most serious first, and who must review each task:

- an example no task serves, or a task that serves no example (possibly something nobody asked for);
- something new (a dependency, a screen, an endpoint) tied to no example;
- a plan written against examples that have since been reworded;
- no flag named, or a task that cannot merge dark;
- open questions for the product owner;
- each task's risk tier (low, medium or high) and its reason, a low tier on a task that changes stored data or touches authentication, payments or permissions, and a task that changes stored data without saying how it is rolled back. At approval you name a reviewer for each medium and high task.

If an agent is configured it is also asked whether there is a plainly simpler approach, and whether the plan writes something the repo already has. Its answer is advice, clearly marked as coming from a model.

Then you decide. Send the plan back to your agent, or accept it.

If your team has switched on writing to the tracker, two more steps put this where everyone looks:

```bash
rangefinder plan check CLAIM-1 --file reply.md --record     # the report becomes a note on the slice
rangefinder plan tasks CLAIM-1 --file reply.md --apply      # creates the plan's tasks; records that you approved it
```

Without `--apply`, `plan tasks` only shows what it would create. Details: [plan-check.md](plan-check.md).

The same can be done in the web app. Open the slice, paste the agent's reply under "Plan", and the page shows what the rules say of it. "Approve this plan" asks you to confirm, then creates the tasks and records your approval. A plan approved with the command shows on the page too, and the other way round.

### 4. Build

Your agent builds; one pull request per task, merged dark. Put the task's key in the pull request's title or branch name (`CLAIM-12 Submit claim endpoint`, `claim-12-submit`). That is how the slice page finds it.

### 5. Review each pull request

```bash
rangefinder review insurer/claims-service#42
```

This prints a review and writes nothing. It contains:

- **The pre-scan**, by rule: which files are public contracts, which are production flows, which tests changed, guards that were removed, shortcuts left in, tests that assert nothing.
- **Example coverage:** which of the slice's examples a changed test names. Name the example in the test (`CLAIM-1-E1 a member can submit one item`) to link them.
- **Findings from the model**, when an agent is configured, ranked by risk, each tied to lines of the diff.

Rangefinder works out the slice from the keys the pull request mentions. If it cannot, say so: `--slice CLAIM-1`. Add `--file plan.md` to compare what was built with what was planned.

To put the review where the reviewers are:

```bash
rangefinder review insurer/claims-service#42 --publish
```

That leaves one summary comment (replaced, not repeated, on later runs) and one inline comment per finding. It is always a comment, never an approval or a request for changes. The named reviewers then read the risky parts, not every line. In the web app, the **Review** link beside the pull request on its slice's page opens the findings, where each reviewer decides on each one: must fix, keep as a comment, or dismiss with a reason. Those decisions are kept on the pull request itself. Details: [review.md](review.md). To run it on every pull request automatically, see [the example workflow](examples/review-workflow.yml).

### 6. See the slice come together

The slice's page lists every pull request that mentions the slice or one of its tasks, across all the repos its tasks name, with each one's state. A slice spread over a backend and two apps is one list, not three.

## Every morning: walk the board

Open **Team board** and press **Walk the board**, or have the summary posted to the team's chat before stand-up (`rangefinder board --send`, on a schedule).

It reads the board the way the ritual should, from the right:

1. **The headline:** the one most useful thing to do first today.
2. **Start nothing new**, when a column is at or over its limit, and why.
3. **Columns** against their limits, nearest to done first.
4. **Nearly done:** finish these before starting anything.
5. **Not updated in three days:** find out what is holding each one up.

It names work, never people. Details and settings: [board.md](board.md).

## When something looks wrong

| You see                                              | It means                                                                                                          |
| :--------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------- |
| "This view is incomplete"                            | Work is hidden: an unmapped status, or more slices than the limit. The message says which.                        |
| "The tracker could not be reached"                   | The tracker is down or the credentials are wrong. The server's log has the reason.                                |
| "Source control could not be reached" on a slice     | Only the pull requests section is affected; the rest of the slice is from the tracker.                            |
| A repo "is not a repo Rangefinder is set up to read" | Add it to `sourceControl.repos` in the config.                                                                    |
| A slice shows as not found                           | It belongs to another project, or sits in an unmapped status.                                                     |
| "Model pass: skipped" or "failed"                    | No agent is configured, or it did not answer. The rules still ran; the report stands on its own.                  |
| The command exits with a number                      | 1 config, 2 usage, 3 an outside system could not be reached, 4 could not start, 5 something you gave it was wrong |

## A short command name

The command is `rangefinder`, and also `rf`. To have both on your path from a checkout:

```
pnpm install && pnpm build
cd packages/cli && npm link
```

Set `RANGEFINDER_CONFIG` in your shell profile to save typing `--config` each time. Keep a real config outside the repository, or in `config/local/`, which git ignores: it names your site, project and repos.

## Checking your setup

One command says whether each thing you connected is working:

```bash
export RANGEFINDER_JIRA_EMAIL=...        # the names your config gives
export RANGEFINDER_JIRA_TOKEN=...
export RANGEFINDER_GITHUB_TOKEN=...
node packages/cli/dist/bin.js check --config /path/to/your-config.yaml
```

It prints a section each for the config, the tracker, source control, the agent, the notifier, identity and the settings and store, and, where the config turns them on, for documents (Confluence), the flag service, deployments, alerts and measures, email, proof and release, reporting and the systems map; the adoption advice comes last. Each is `ok`, `problem` or `not configured`, and each problem comes with what to do about it.

- **Config:** the file it loaded, which modules are on, and settings that hide something (a module switched off, a plan module with tracker writes off).
- **Tracker:** how many slices and features it read, everything the tracker had to hide or cut, and whether the account can read comments.
- **Source control:** which account the token acts as, and for each repository in `sourceControl.repos` (the first 20) whether it can be read and how many open pull requests were seen.
- **Permissions, per feature:** where the service can say what the credential may do, the Tracker and Source control sections add one line each: "Permissions: Read issues: ...", "Comment on merge requests: the token can read ("read_api") but cannot comment" and so on. A denial of something your settings use is a problem naming the permission to grant. A denial of something they do not use is only told. Where the service does not say (a fine-grained GitHub token), the line says "not known" and what to grant if it fails. These are read-only questions.
- **Documents (Confluence):** present only where `documents` is set. It asks which of `documents.allowedSpaces` the account can see, and reads no page.
- **Agent, notifier, identity:** what is configured. Nothing is posted: the notifier says "not tested: checking would post a message". The agent is not run unless you add `--agent`, which sends it one small prompt and says whether it answered and in how long, or why not ([agents.md](agents.md)). It is off by default because it costs a little money and time.
- **Adoption** (last, advice only): whether the setup carries what the practices lean on, each line starting "In place", "Not yet" or "Not known", and "To fix:" under each that is not in place. It is never a problem and never changes the exit code. It looks at: the status mapped to Proved (the last stage the team owns) being in Jira's done category; the share of slices with no owning-team value (a count of tickets, never of people); a dark marker being configured (`release.darkLabel`, with the release module on); a build signal (source control with an adapter that can read the main line build; whether the host reports checks on it is not known to the check); and a limit of the team's own for each team column. A tester for each team is checked only where a tracker states one, and none does yet, so it is never shown (not detectable). The share with no owning team is not known when a default team is set, because only that team's slices are read.
- **`--symptoms`**: `rangefinder check --symptoms` prints the walk's list of symptoms seen in your data, and nothing else of the check ([board.md](board.md), "Symptoms seen in your data").

**Without a terminal.** An admin can see the same answers in the app: **Setup check**, linked from the Settings page and from the menu under your name, for admins only ([settings.md](settings.md), "The Setup check page"). Each integration is tried on its own, with its own **Check now**, and the symptoms are listed at the end. It never tries the agent, because that costs money: use `--agent` for that.

It only reads. It writes nothing to the tracker, leaves no comment, and never prints a token, an email address or a webhook address; the names of environment variables are shown so you know which one to fix. One integration failing does not stop the others being tried.

**When something differs from what you expected,** `rangefinder diagnostics --config /path/to/your-config.yaml` prints a bundle to send: versions, the shape of the config, what the check said, with every secret, address and email address taken out ([first-contact.md](first-contact.md), "When it does not match"). The Setup check page has the same as **Download diagnostics**, with the last few errors of each backend as well. The first time you connect real services, [first-contact.md](first-contact.md) is the order to do it in.

**Reading it at a glance.** Each heading says how its section stands: `ok`, `ok, with 2 warnings`, `problem` or `not configured`. Each line under it starts with a mark:

| Mark | Colour | Means                                                                     |
| ---- | ------ | ------------------------------------------------------------------------- |
| `✓`  | green  | tried, and sound                                                          |
| `!`  | amber  | a warning: it works, and something about it will bite later               |
| `✗`  | red    | a problem, with `To fix:` on the line under it                            |
| `-`  | dim    | information: a note, something switched off, not tested or not configured |

```text
Tracker: problem
  ✓ The tracker is Jira, project CLAIM.
  - Defects are not read: set tracker.defects to show them in rows of their own on the Team board.
  ✗ Problem: Listing the slices failed: the tracker refused the credentials (...).
    To fix: Check the email in JIRA_EMAIL and the API token in JIRA_TOKEN: both must be set, ...

Summary: 4 sections passed, 1 with warnings, 1 with problems, 1 not configured.
  ✗ Tracker: Listing the slices failed: the tracker refused the credentials (...).
    To fix: Check the email in JIRA_EMAIL and the API token in JIRA_TOKEN: both must be set, ...
  ! Agent: Warning: Drafting: the checkout for insurer/ios-app is missing. ...
1 section needs attention: Tracker.
```

The summary at the end counts the sections and lists every problem again with the first line of its fix, then every warning, so there is no need to scroll back. A warning does not change the exit code.

**Colour** is only ever an addition: the marks and words say the same without it, so the plain text can be searched and compared. It is on when the output goes to a terminal and off when it is piped or sent to a file. `NO_COLOR` set to anything turns it off, as does `TERM=dumb`; `FORCE_COLOR` set to anything but `0` turns it on, and to `0` turns it off. `--color` and `--no-color` win over all of those. Names that come from outside (a status, a repository, a path) are printed without any control characters they hold, so nothing read from a tracker can colour the report or move the cursor.

The exit code is 0 when no section is a problem and 1 otherwise. `--json` prints the report as one object: the same sections, lines and problems, with none of the marks, colour or summary, whatever the flags and the terminal say.

## Set it up

1. **Try it** with sample data: `docker compose up --build`, then open http://127.0.0.1:4400.
2. **Write a config file** outside this repository. Start from `config/example.jira.yaml`. Every setting is in [configuration.md](configuration.md).
3. **Connect the tracker:** [jira.md](jira.md), [jira-server.md](jira-server.md) for Jira Server or Data Center, or [azure-boards.md](azure-boards.md) for Azure Boards. Run `rangefinder slices` until the list looks like your board.
4. **Connect source control:** [github.md](github.md), [gitlab.md](gitlab.md) for GitLab, [bitbucket.md](bitbucket.md) for Bitbucket Cloud, or [azure-repos.md](azure-repos.md) for Azure Repos. Run `rangefinder check` to see that each connection works.
5. **Choose the modules** your team wants. Each works without the others:
   - walk the board: [board.md](board.md)
   - plan check: [plan-check.md](plan-check.md)
   - review: [review.md](review.md)
   - proof and release: [release.md](release.md). Try it with sample data first: `--config config/demo.release.yaml`
   - flow measures and the five-part report: [reporting.md](reporting.md). Try it with sample data first: `--config config/demo.reporting.yaml`
   - health signals, the condition before release and what changed recently: [operate.md](operate.md). Try it with sample data first: `--config config/demo.operate.yaml`
6. **Deploy it** for the team: [getting-started.md](getting-started.md), [deploy.md](deploy.md) and [sign-in.md](sign-in.md). Then finish on the Settings page: [setup-walkthrough.md](setup-walkthrough.md).

What each slice's page keeps of the plans, reviews and decisions that went through Rangefinder: [gate-log.md](gate-log.md).

How the code is laid out, and how to add an adapter for another system: [architecture.md](architecture.md).
