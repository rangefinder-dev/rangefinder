# Connecting Jira

Rangefinder reads one Jira Cloud project as features, slices and tasks. It never moves a ticket. It writes to Jira only if you switch that on, and then only a note on a slice and the tasks of an approved plan: see "Writing to Jira" below.

## What you need

1. The site address, such as `https://your-site.atlassian.net`, and the project key.
2. An Atlassian account that can browse the project, and an API token for it. A dedicated account is best: read-only if Rangefinder only reads, able to comment and create sub-tasks if writes are switched on.
3. The names of the Jira statuses your workflow uses.
4. The id of the field that holds the owning team, if you want to filter by team.

## Config

Copy `config/example.jira.yaml` and change it. It lives outside this repository, with your other settings.

| Setting                                           | Meaning                                                                                                                              |
| :------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------- |
| `tracker.baseUrl`                                 | The site address. Must be https, with no path.                                                                                       |
| `tracker.projectKey`                              | The project to read.                                                                                                                 |
| `tracker.auth.emailEnv`, `tracker.auth.tokenEnv`  | The **names** of the environment variables holding the account's email and API token. The values never go in the file.               |
| `tracker.issueTypes`                              | Which issue types are a feature, a slice and a task. Default: Epic, Story, Sub-task.                                                 |
| `tracker.statusMap`                               | Each Jira status name and the stage it means. Letter case is ignored.                                                                |
| `tracker.ignoreStatuses`                          | Statuses whose tickets are left out altogether, such as a bin. Optional. See "Statuses that are not stages".                         |
| `tracker.blockedStatuses`, `tracker.blockedStage` | Statuses that mean "blocked", and the stage their tickets are shown in (default `in-build`). Optional. Same section.                 |
| `tracker.owningTeamField`                         | The field id of the team field, such as `customfield_10001`. Leave it out for no team filter.                                        |
| `tracker.blockedByLinkName`                       | The name of the link that means "blocked", as shown on the blocked issue. Default `is blocked by`. See "Blockers".                   |
| `tracker.flaggedField`                            | The field id of Jira's "Flagged" field, such as `customfield_10021`. Leave it out to ignore flags.                                   |
| `tracker.repoLabelPrefix`                         | A task's repo is read from a label such as `repo:org/name`.                                                                          |
| `tracker.maxSlices`                               | The most slices listed. Default 500.                                                                                                 |
| `tracker.scope`                                   | Which slices are listed at all: a JQL clause, a label, a list of features. Optional. See "Which tickets are listed".                 |
| `tracker.platformStories`                         | For a project with one story per platform for the same work: shows them as one slice. Optional. See "Stories that are really tasks". |
| `tracker.writes.enabled`                          | Whether Rangefinder may write to the project at all. Default `false`. See "Writing to Jira".                                         |
| `defaultTeam` (top level)                         | The team shown until a person chooses another. Exact match against the team field.                                                   |

The stages are the book's: `backlog`, `ready`, `in-build`, `in-review`, `handover`, `in-testing`, `ready-for-release`, `released`. Map "ready for release" to `ready-for-release`, not to `released`: it is done for the team, and the wait for a release should not count against them.

## Statuses that are not stages

Most workflows have a status or two that is not a place in the flow. Mapping one to a stage would be a guess, and leaving it out of the config hides its tickets and reports them. Two optional settings say what such a status is instead:

```yaml
tracker:
  # Tickets in these statuses are left out altogether:
  ignoreStatuses: [Bin, "Won't do"]
  # Tickets in these are shown as blocked:
  blockedStatuses: [Blocked, On hold]
  # ...in this stage (the default):
  blockedStage: in-build
```

- **`tracker.ignoreStatuses`** is for a bin: "Bin", "Won't do", "Duplicate". Slices and tasks in one of these statuses are not listed, not counted and not reported as unmapped. They are excluded in the query itself (`status NOT IN (...)`, next to the released statuses), so a bin with thousands of tickets costs nothing. One slice opened by its key while in an ignored status shows as not found, exactly as one in an unmapped status does: the config says the status is no stage, so there is no stage to show it in. Its tasks are still listed if asked for by that key, less any that are themselves in an ignored status.
- **`tracker.blockedStatuses`** is for a "Blocked" or "On hold" column. A slice or task in one is shown with the blocker `In the "<status>" status`, listed first, alongside any blocking links and the flag (see "Blockers"). **Jira does not say where a ticket was when it was moved to a blocked status, so Rangefinder cannot know its real stage.** Every such ticket is shown in the one stage named by `tracker.blockedStage`, `in-build` unless you say otherwise. If your team blocks work mostly in testing, say `in-testing`; whichever you choose, some blocked tickets will stand in a column they were never in. `blockedStage` may be any stage but `released`.

Names are compared ignoring letter case, as in `statusMap`. Up to 100 names in each list. A status may be in only one of `statusMap`, `ignoreStatuses` and `blockedStatuses`: the config is refused at start-up, naming both settings, if one is in two.

List only statuses your site has. Jira may reject a query that names a status it does not know, and then nothing can be listed (`Jira answered 400`, with Jira's explanation).

## Which tickets are listed

A long-lived project fills up with tickets from old sprints and backlogs nobody manages. `tracker.scope` narrows the list of slices to the ones that matter now. Every part is optional; the parts you set must all hold (they are combined with AND). Leave `scope` out and every slice not yet released is listed, as before.

| Setting                  | Meaning                                                                                                                               |
| :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------ |
| `tracker.scope.jql`      | One more JQL condition, in your own words. Rangefinder adds it to its query as `AND (your clause)`. One line, up to 1,000 characters. |
| `tracker.scope.label`    | Only slices carrying this label. One label, with no spaces (a Jira label cannot hold one).                                            |
| `tracker.scope.features` | Only slices whose parent is one of these features (Epics), by issue key. Between 1 and 200 keys.                                      |

```yaml
tracker:
  scope:
    # Work in a sprint that is open, or touched in the last 30 days:
    jql: sprint in openSprints() OR updated >= -30d
    # ...and carrying the label the team puts on work it is managing:
    label: in-flight
    # ...and belonging to one of these features:
    features: [CLAIM-100, CLAIM-140]
```

Other clauses that are often useful: `fixVersion in unreleasedVersions()`, `created >= -180d`, `"Team[Team]" = 42` (the exact names depend on your site; try the clause in Jira's own search first).

What to know:

- **The clause is yours, not a user's.** It is read from the config file only. Rangefinder still refuses a clause that could escape its parentheses: one with `ORDER BY` (Rangefinder adds its own ordering), with a parenthesis or a quote that is not closed, or spread over more than one line. The config is refused at start-up, naming `tracker.scope.jql`.
- **If Jira rejects the clause** (a function it does not know, a field name that is wrong), the list cannot be read at all. `rangefinder slices` and the server's log say `Jira answered 400`, with Jira's explanation, and name `tracker.scope.jql` as the likely cause. Run `rangefinder slices` after changing the clause.
- **The scope applies to the list of slices,** and so to everything built on it: the Slices page, the board, the teams menu, the board summary. It does **not** apply to one slice opened by its key: a link to a ticket outside the scope still opens, with its tasks. Tasks are never filtered by the scope. (With `tracker.platformStories`, the sibling stories of a slice opened by its key are looked for inside the scope: see "Stories that are really tasks".)
- **It is applied before `maxSlices`.** A scope that fits your team is the better cure for "Only the 500 most recently updated slices are shown" than a higher limit.
- The web app has its own, per-person controls for what is left (hide stale slices, filter, group): see the [guide](guide.md). The scope is for what nobody on the team should have to look at.

## Stories that are really tasks

Some projects hold one story per platform for the same piece of work, told apart by a prefix on the title: `[And] - Verification status polling` and `[iOS] Verification status polling`. In Rangefinder's terms those are two tasks of one slice, not two slices, and read as they stand every one of them is a slice with "No tasks yet". `tracker.platformStories` shows them as what they are, **in Rangefinder only**. Nothing in Jira is changed: no ticket is moved, linked, renamed or re-typed. Remove the setting and every story is a slice again.

```yaml
tracker:
  platformStories:
    platforms:
      ios:
        prefixes: ["[iOS]", "(iOS)", "iOS -"]
        repo: your-org/ios-app # optional
      android:
        prefixes: ["[And]", "(And)", "AND -", "And -"]
        repo: your-org/android-app
```

Between 1 and 10 platforms, each with 1 to 10 prefixes of up to 30 characters. A platform's name is a short plain word; it is only used in what Rangefinder reports. A prefix may be listed under one platform only. `repo` is `owner/name`.

**Which stories match.** A story (the slice issue type) whose title starts with one of the prefixes, ignoring letter case and any spaces before it. The longest prefix wins. Any spaces, hyphens, dashes and colons after the prefix are dropped, and what is left is the title proper. Stories whose titles proper are the same, ignoring letter case and the amount of white space, are one slice. A title with nothing after its prefix does not match. Characters are compared as written, so `［iOS］` in full-width brackets is not `[iOS]`. End each prefix with its punctuation (`iOS -`, not `iOS`): a prefix is not required to end at a word, so a bare `iOS` would also match "iOSification".

**What is shown.**

- **The slice's key** is that of the story with the lowest issue number, the lead. Its **title** is the lead's title without the prefix, and its link opens the lead. Its **intent and examples** are read from the lead's description, so that is where to write them.
- **Its tasks** are each of the stories, under the story's own key and full title, at the stage its status maps to, plus the real sub-tasks of any of them. A story's repo is its platform's `repo` unless the story carries a repo label of its own; a sub-task without a repo label gets the `repo` of the platform its parent story belongs to.
- **Its stage** is the least advanced among its stories: the work is not done until every platform is. A story in a blocked status counts at `blockedStage` and is shown as blocked, as any ticket is; a story in an ignored status is left out, and so is one in a status that is not mapped, which is reported as a hidden task.
- **Its feature** is the Epic most of its stories sit under; on a tie, the lead's. **Its owning team** is the lead's, and that is the team it is listed for. **Last updated** is the latest among its stories. **Blockers** are those of all its stories together, at most 20.
- **A matching story with no sibling** is shown the same way: a slice with one task, so that its repo is known. A story that matches no prefix is a slice exactly as before.
- The slice's page says "Shown as one slice by Rangefinder from 2 stories (CLAIM-12, CLAIM-13). In the tracker they are separate stories."
- **Opening any of the stories by its key** opens the slice, under the lead's key.

**What it reports.** Each is shown with the problems on the list, the board and the slice's own page:

- Stories of one slice under different Epics, or one with none: "CLAIM-12 and CLAIM-13 are one slice here but sit under different features (CLAIM-101, CLAIM-102). It is shown under CLAIM-101."
- Stories of one slice with different owning teams.
- Two stories for the same platform with the same title. Both are shown as tasks.
- More than 50 stories with the same title. The 50 with the lowest numbers are shown.
- A story's siblings could not be searched for (see below). The story is shown on its own until the search works again.

**It reads more tickets.** With the setting off, Jira leaves released stories out of the list. With it on they have to be read, because a slice is in flight until every one of its stories is released, and that cannot be seen without them: the stories are read, grouped, and then the slices whose stories are all released are dropped. On a project with years of history that is a great many tickets, and no more than the first 10,000 stories in key order are read. Bound it with `tracker.scope.jql`, for example `updated >= -180d`. `maxSlices` still means slices: it is applied after grouping.

Opening one slice costs one more request than before, a text search for its sibling stories by the words of the title. Jira answers such a search loosely, so only stories whose whole title matches are kept. The search keeps to `tracker.scope`, so a slice is made of the same stories on its page as in the list; the story that was asked for is always shown, in scope or not. Listing the tasks of more than five slices at once, as the board does, reads the list of stories once more instead of searching once per slice.

**Writes go to the lead.** A note on the slice is a comment on the lead story, and the tasks of an approved plan are created as sub-tasks of the lead story, exactly as for any slice key. If the lead changes (a story with a lower number appears, or the lead moves to an ignored status), notes left on the old lead stay where they are and are no longer found.

## Check it

```bash
export RANGEFINDER_JIRA_EMAIL=...        # the names your config gives
export RANGEFINDER_JIRA_TOKEN=...
node packages/cli/dist/bin.js slices --config /path/to/your-config.yaml
```

To see in one go whether Jira and everything else you connected is working, run `check` in place of `slices`: see "Checking your setup" in [guide.md](guide.md#checking-your-setup).

`slices` lists the slices in flight. What Rangefinder had to hide or cut is printed as a warning, and shown in the web app as "This view is incomplete":

- **A status that is not in `statusMap`.** Slices and tasks in it are hidden and counted, never guessed into a stage. Add the status to the map, or, if it is not a stage at all, to `ignoreStatuses` or `blockedStatuses` (see "Statuses that are not stages"). `check` reports all of them as one problem, with the lines to paste into `statusMap`, one per status, and the stages to choose from; with `--json` the tracker section also carries them as `unmappedStatuses`, each with its `name` and how many `slices` and `tasks` it hides.
- **More slices than `maxSlices`,** or more than 5,000 tasks for the slices shown. The list is cut and says so.

Not reported today: examples that are missing a part, and a slice opened by its address while in an unmapped or ignored status (it shows as not found).

List only statuses that exist on your site in `statusMap`. The example file maps both "Released" and "Done"; remove whichever your workflow lacks.

If Jira cannot be reached, the command says why (for example `Jira answered 401`, or Jira's own explanation of a rejected query) and exits with code 3. The web app only says the tracker could not be reached; the reason is in the server's log.

## How things are read

- **Slice intent and examples** come from the story's description. The words before the first example are the intent. Each example is a `Given`, a `When` and a `Then`, one per line; `And` and `But` lines join the line above. Any other line ends the example, so notes after it are not part of it. An example missing one of the three parts is not counted.
- **The intent keeps its structure, as plain text.** Headings, bulleted and numbered lists with their nesting, code blocks, quotes, rules and line breaks inside a paragraph are kept, up to where the first whole example begins. A table becomes one line per row, the cells joined by `|`. Panels and expands give what is inside them. Mentions, emoji, status lozenges and dates become their text. Dropped: bold, italics and every other mark, images, attachments and media. A list nested inside one of the other kind reads as part of the outer list, and a task list reads as bullets. At most 200 blocks, 200 items in a list and about 60,000 characters are kept; anything cut ends in an ellipsis. The examples are still read from the plain words, exactly as before.
- **Addresses in the description are shown as links, https only, and the link text is always the address.** A link with a label is read as `the label (https://the.address)`, so the address is never hidden behind words its author chose; a link whose text is already its address is written once. A smart link (an inline, block or embed card) gives its address. Only an absolute `https://` address with no user name in it is kept: for anything else (`http://`, a relative address, a script) the label stays and the address is dropped, and a smart link to a plain `http://` address is kept as words, never as a link; one to anything else says nothing. The host must be written in plain letters, digits, dots and hyphens: an address whose host uses look-alike characters is left as words, so what you read is always where a link goes. This applies to the intent as shown on the slice's page. The examples (Given, When, Then) and the plain `intent` text are still read from the words alone, so a labelled link inside an example shows its label only, and no example's hash changes.
- **Links out** are `<tracker.baseUrl>/browse/<KEY>` for a slice, its feature, each task and each blocker that names a ticket (one in another project too; a flag has no ticket and no link). The address is built from the configured site and the key only, never from anything written in the issue.
- **Only the configured project** is read. A key from another project is treated as not found.
- **A slice's feature** is its parent, when the parent is of the feature issue type.
- **A task's slice** is its parent.
- **Times** are kept in UTC.

## Blockers

A slice or a task is shown as blocked by what Jira itself says is in its way. Three sources, all read from the issue, with no extra request:

- **Its status.** With the status listed in `tracker.blockedStatuses`, the issue is shown as blocked by `In the "<status>" status`. See "Statuses that are not stages" for the stage it is then shown in.
- **Links.** Each issue linked to it under the name in `tracker.blockedByLinkName`, as long as that issue is not done (its status category is anything but "done"). The blocker is shown by its key and summary. One in another project is shown the same way; it is never fetched, so the account needs no access to that project beyond what Jira already puts in the link.
- **The flag.** With `tracker.flaggedField` set, an issue with anything in that field is shown as blocked by "Flagged in Jira". The flag carries no reason, so none is shown.

The link name is compared ignoring letter case and surrounding spaces. It is the **inward** name of the link type: the words Jira shows on the blocked issue. "is blocked by" is Jira's default for the "Blocks" link type, but link type names vary by site and can be renamed or translated, so check yours under Jira's issue linking settings. Only one name is read.

At most 20 blockers are kept for an issue, a blocked status first, then the links, then the flag, and only its first 200 links are looked through. A link in a shape that is not understood is passed over without an error. A linked issue whose status cannot be read is kept as a blocker: an unreadable status is not evidence that it is done.

Rangefinder only shows these. It never adds, removes or resolves a link or a flag.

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

**Reading a note back.** Rangefinder also reads its own notes, to show a slice's plan and who approved which version. This is part of reading, so it works with writes switched off, and it makes two kinds of request, both GET: which account it is (asked once) and the story's comments. The same rule decides which comment is the note: written by Rangefinder's account, with the marker line last; where there are several, the oldest. Anyone else's comment is ignored even if it ends with that line. What comes back is the note's words without the last two lines Rangefinder added (who it was recorded for, and the marker); if someone has edited the comment by hand it is read as it now stands, and cut at 30,000 characters. A story with more than 5,000 comments cannot be read for a note: Rangefinder says it could not look, and does not report that there is none. That Jira hands back a comment's blank lines and the spaces at the ends of its lines exactly as they were sent is an assumption, like the comment shapes themselves, not yet checked against a real site.

The requests it makes, and no others: ask which account it is; read the story's type and its list of sub-tasks; read a sub-task's labels; list, add and edit comments on the story; search; create an issue.

## Not yet proved

The adapter is tested against a stand-in for Jira's API built from Jira's documented shapes. It has not yet been run against a real Jira site. The write requests (comments and creating issues) are written from memory of Jira Cloud's v3 API and are likewise unverified: try them first on a test project. Jira's search can lag a few seconds behind a write, so before creating tasks Rangefinder also reads the story's own list of sub-tasks, which does not lag; that this list is immediately up to date on your site is an assumption to check. Whether your task type can be created under a story with `parent` depends on your project's issue type scheme. The blocker shapes are from memory of Jira Cloud and unverified against a real site: that `issuelinks` entries carry `type.inward` and an `inwardIssue` with `fields.summary` and `fields.status.statusCategory.key`, that the blocking issue is the `inwardIssue` on the blocked one, that search returns `issuelinks` when asked for the field, and that the Flagged field is empty (null or an empty list) when the flag is off. If a blocked issue shows no blocker, compare one issue's raw `issuelinks` with this and tell us. Known unknowns for reading: whether your site rejects a query naming a status or issue type it does not have (this now matters for `ignoreStatuses` as it already did for the released statuses), and the exact shape of your team field. The first run of the check above against the trial project is that test; expect to adjust the status map, and tell us if the team field's shape is not understood.
