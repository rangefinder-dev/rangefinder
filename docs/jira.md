# Connecting Jira

Rangefinder reads one Jira Cloud project as features, slices and tasks. With the account in this config it never moves a ticket; signed-in people can move their own work with their own accounts only if `tracker.moves` is switched on ([moves.md](moves.md)). It writes to Jira only if you switch that on, and then only a note on a slice and the tasks of an approved plan: see "Writing to Jira" below.

For what the Jira project itself needs (statuses, fields, sprints), written for whoever administers it, see [jira-setup.md](jira-setup.md).

## What you need

1. The site address, such as `https://your-site.atlassian.net`, and the project key.
2. An Atlassian account that can browse the project, and an API token for it. A dedicated account is best: read-only if Rangefinder only reads, able to comment and create sub-tasks if writes are switched on.
3. The names of the Jira statuses your workflow uses.
4. The id of the field that holds the owning team, if you want to filter by team.

## Config

Copy `config/example.jira.yaml` and change it. It lives outside this repository, with your other settings.

| Setting                                           | Meaning                                                                                                                                                                                                                                                                                                  |
| :------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tracker.baseUrl`                                 | The site address. Must be https, with no path.                                                                                                                                                                                                                                                           |
| `tracker.projectKey`                              | The project to read.                                                                                                                                                                                                                                                                                     |
| `tracker.auth.emailEnv`, `tracker.auth.tokenEnv`  | The **names** of the environment variables holding the account's email and API token. The values never go in the file.                                                                                                                                                                                   |
| `tracker.mapping`                                 | `slice-epic` (the book's: Initiative, Epic, Task) or `feature-epic` (Epic, Story, Sub-task) or `feature-link` (Epic, Story, Task, tied by the link `tracker.taskLink`, default "Relates"). Absent, it reads as `feature-epic`, and the check says so. See [jira-setup.md](jira-setup.md), "Issue types". |
| `tracker.issueTypes`                              | Which issue types are a feature, a slice and a task, each of which wins over the mapping's name. `feature: null` says there is no level above a slice. Default: the mapping's.                                                                                                                           |
| `tracker.statusMap`                               | Each Jira status name and the stage it means. Letter case is ignored.                                                                                                                                                                                                                                    |
| `tracker.ignoreStatuses`                          | Statuses whose tickets are left out altogether, such as a bin. Optional. See "Statuses that are not stages".                                                                                                                                                                                             |
| `tracker.blockedStatuses`, `tracker.blockedStage` | Statuses that mean "blocked", and the stage their tickets are shown in (default `in-build`). Optional. Same section.                                                                                                                                                                                     |
| `tracker.stageLabels`                             | A label that says an upstream stage (proposed, selected, sliced, committed, closed) where the workflow has no status for it. Optional. See "Stages said by a label".                                                                                                                                     |
| `tracker.sliceOwnerField`                         | A text field a claim writes the slice owner to, such as `customfield_10002`. Leave it out and the owner is said in a comment made as the person who claimed.                                                                                                                                             |
| `tracker.teamIds`                                 | For Jira's own Team field, which lists no values: each team's id by the name Rangefinder uses, such as `Claims: 6c1f...`. A claim writes the id. An admin can fill this from the Settings page ([settings.md](settings.md)). Without an entry the name is written, which suits a text field.             |
| `tracker.owningTeamField`                         | The field id of the team field, such as `customfield_10001`. A claim also writes it (first to set wins, never written over). Leave it out for no team filter, and no claim.                                                                                                                              |
| `tracker.blockedByLinkName`                       | The name of the link that means "blocked", as shown on the blocked issue. Default `is blocked by`. See "Blockers".                                                                                                                                                                                       |
| `tracker.flaggedField`                            | The field id of Jira's "Flagged" field, such as `customfield_10021`. Leave it out to ignore flags.                                                                                                                                                                                                       |
| `tracker.rankField`                               | The field id of Jira Software's rank field, such as `customfield_10019`. Leave it out and it is looked for. See "Rank".                                                                                                                                                                                  |
| `tracker.repoLabelPrefix`                         | A task's repo is read from a label such as `repo:org/name`.                                                                                                                                                                                                                                              |
| `tracker.maxSlices`                               | The most slices in flight listed. Default 500. Recently released slices have a cap of their own: see "Recently released slices".                                                                                                                                                                         |
| `tracker.scope`                                   | Which slices are listed at all: a JQL clause, a label, a list of features, a board's sprints. Optional. See "Which tickets are listed".                                                                                                                                                                  |
| `tracker.platformStories`                         | For a project with one story per platform for the same work: shows them as one slice. Optional. See "Stories that are really tasks".                                                                                                                                                                     |
| `tracker.writes.enabled`                          | Whether Rangefinder may write to the project at all. Default `false`. See "Writing to Jira".                                                                                                                                                                                                             |
| `defaultTeam` (top level)                         | The team shown until a person chooses another. Exact match against the team field.                                                                                                                                                                                                                       |

The stages are the book's: `backlog`, `proposed`, `selected`, `sliced`, `committed`, `shaping`, `specifying`, `planning`, `in-build`, `in-testing`, `proved`, `deployed`, `released`, `closed` for a slice, and for a task or a defect also `in-review` and `handover`. The old ids still read: `ready` is `planning`, `ready-for-release` and `in-release-testing` are `proved`; for a slice `in-review` is `in-build` and `handover` is `in-testing`. See [jira-setup.md](jira-setup.md). `proposed`, `selected`, `sliced`, `committed` and `closed` are the upstream board's own and are optional: a status is mapped to one like any other stage, and a workflow with no such status maps nothing to it, or says it with a label (see "Stages said by a label"). `backlog` means "not ready, and Jira says no more than that". Work at any stage before `shaping` has not started: it is never called stuck or stale and no limit counts it. `closed` is released work that has since been reviewed: wherever this page says "released", closed work is treated the same way. Map "ready for release" to `proved`, not to `released`: it is done for the team, and the wait for a release should not count against them. `in-release-testing` is for a status that means the release owner is testing the slice for release (a "Release Testing", "UAT" or "Staging" column): the slice is still done for the team, it is never called stuck or stale there, and the column has no limit. A workflow with no such status simply maps nothing to it.

The stage the book calls Selected is written `selected`. It was `being-shaped` and, before that, `being-sliced`: a config file that still says either, in `statusMap`, `blockedStage` or `stageLabels`, is read as before, and there is no need to change it. Give one spelling in `stageLabels`, not two. Rangefinder still holds the stage under its first name, so `being-sliced` is what a stored setting, a stored history and the app's own API carry. `sliced` is new: where Jira has no status or label for it, a sliced slice reads as Selected, and `rangefinder check` says so.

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
- **`tracker.blockedStatuses`** is for a "Blocked" or "On hold" column. A slice or task in one is shown with the blocker `In the "<status>" status`, listed first, alongside any blocking links and the flag (see "Blockers"). **Jira does not say where a ticket was when it was moved to a blocked status, so Rangefinder cannot know its real stage.** Every such ticket is shown in the one stage named by `tracker.blockedStage`, `in-build` unless you say otherwise. If your team blocks work mostly in testing, say `in-testing`; whichever you choose, some blocked tickets will stand in a column they were never in. `blockedStage` may be any stage but `released` and `closed`.

Names are compared ignoring letter case, as in `statusMap`. Up to 100 names in each list. A status may be in only one of `statusMap`, `ignoreStatuses` and `blockedStatuses`: the config is refused at start-up, naming both settings, if one is in two.

List only statuses your site has. Jira may reject a query that names a status it does not know, and then nothing can be listed (`Jira answered 400`, with Jira's explanation).

## Stages said by a label

The book's upstream board has five stages most Jira workflows have no status for: proposed, selected, sliced, committed and closed. The state lives in Jira, never in Rangefinder, and the best place for it is a status (see "The upstream board's stages" in [jira-setup.md](jira-setup.md)). Where the workflow cannot be changed, a label can say it instead:

```yaml
tracker:
  statusMap:
    Backlog: backlog
    To Do: ready
    Released: released
  stageLabels:
    proposed: rf-proposed
    selected: rf-selecting
    sliced: rf-sliced
    committed: rf-committed
    closed: rf-closed
```

Each of the five is optional; any other name is refused, so a label can never say "ready" or "in build". A label name is one Jira label: 1 to 255 characters with no spaces, and one label cannot be given for two stages. Labels are compared ignoring letter case.

**A label refines the stage the status gives. It does two things and no others:**

- **Before ready.** A ticket whose status maps to `backlog`, `proposed`, `selected`, `sliced` or `committed` takes the furthest-along of those stages named by its status or by its labels. With the config above, a story in "Backlog" carrying `rf-committed` is committed; carrying both `rf-proposed` and `rf-selecting` it is selected; carrying neither it stays backlog.
- **Released to closed.** A ticket whose status maps to `released` and that carries the `closed` label is closed.

**What a label cannot do:**

- It never moves a ticket that is at `ready` or beyond. A story in "In Dev" that still carries `rf-committed` is in build: nobody has to remove the label when work starts. The one exception is released to closed.
- It never moves anything backwards. A story in a status mapped to `committed` that carries `rf-proposed` is committed.
- The `closed` label does nothing on a ticket that is not in a released status.
- It applies to slices only (and, with `tracker.platformStories`, to each platform's story before the stories are put together, so the slice stands at the least advanced of them). A real sub-task's stage is its status and nothing else; a platform story listed as a task carries the stage the story was given, label included.

Jira is asked for nothing more because of this setting. A slice's labels are already read with it, so no query, order or cut changes; the one difference is that with `tracker.platformStories` the reading of the stories asks for the `labels` field too, since that reading is where a story's stage is decided. A label name is never put into a query: it is compared with what Jira returned.

A closed slice is not work in flight. It is listed where released work is listed (see "Recently released slices"), for as long as Jira says it was updated within the window; adding the label is itself an update, so a slice closed today is in the Closed column today.

`rangefinder check` counts a stage a label can say as reached, and lists the optional stages that neither a status nor a label says.

## Which tickets are listed

A long-lived project fills up with tickets from old sprints and backlogs nobody manages. `tracker.scope` narrows the list of slices to the ones that matter now. Every part is optional; the parts you set must all hold (they are combined with AND). Leave `scope` out and every slice not yet released is listed, as before.

| Setting                  | Meaning                                                                                                                               |
| :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------ |
| `tracker.scope.jql`      | One more JQL condition, in your own words. Rangefinder adds it to its query as `AND (your clause)`. One line, up to 1,000 characters. |
| `tracker.scope.label`    | Only slices carrying this label. One label, with no spaces (a Jira label cannot hold one).                                            |
| `tracker.scope.features` | Only slices whose parent is one of these features (Epics), by issue key. Between 1 and 200 keys.                                      |
| `tracker.scope.sprints`  | Only slices in a board's active and future sprints and the few that closed last. See "Scope by sprints" below.                        |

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
- **The scope applies to the list of slices,** and so to everything built on it: the Slices page, the board, the teams menu, the board summary. It does **not** apply to one slice opened by its key: a link to a ticket outside the scope still opens, with its tasks. Tasks are never filtered by the scope. (With `tracker.platformStories`, a story outside the scope is never put together with others, and the scope decides which story a slice is known by: see "Stories that are really tasks".)
- **It is applied before `maxSlices`.** A scope that fits your team is the better cure for "Only the 500 most recently updated slices are shown" than a higher limit.
- The web app has its own, per-person controls for what is left (hide stale slices, filter, group): see the [guide](guide.md). The scope is for what nobody on the team should have to look at.

### Scope by sprints

A team with years of stale tickets usually wants to see the work in the current sprint, the sprints coming up, and the last few that closed. JQL can say "open sprints" (`sprint in openSprints()`) and cannot say "the last two closed sprints", so with `tracker.scope.sprints` Rangefinder asks the board for its sprints, works out which are in scope, and names them in its query by id.

```yaml
tracker:
  scope:
    sprints:
      board: 12 # the number in the board's address in Jira, after /boards/
      closed: 2 # how many of the most recently closed sprints to keep; 0 to 10, default 2
      # Optional: work to show whatever its sprint. One line, same rules as scope.jql.
      orJql: status changed after -30d
```

| Setting                        | Meaning                                                                                                              |
| :----------------------------- | :------------------------------------------------------------------------------------------------------------------- |
| `tracker.scope.sprints.board`  | The board's id, a positive whole number: open the board in Jira and read the number after `/boards/` in its address. |
| `tracker.scope.sprints.closed` | How many of the most recently closed sprints stay in scope. 0 to 10, default 2. With 0, closed sprints are not read. |
| `tracker.scope.sprints.orJql`  | Optional. One more JQL condition for work that is in scope whatever its sprint. One line, up to 1,000 characters.    |

- **Which sprints.** Every active sprint of the board, every future sprint, and the `closed` closed sprints that ended last. A closed sprint is dated by when it was completed, or by its planned end if Jira gives no completion time (a planned end still to come counts as now: the sprint is closed, whatever its plan said); a date given as a number is read as milliseconds; a sprint with no date counts as the oldest; sprints with the same time are told apart by id, the higher being the later. The query then carries `sprint in (41, 42, 43)`: ids only, never a sprint's name.
- **Sprints from other boards.** A board also lists sprints made on other boards when they hold some of its work, and Jira says which board each was made on (`originBoardId`). Active and future ones stay in scope: the work in them is this board's. The last `closed` closed sprints are chosen among the board's own only, so another team's cadence cannot push this team's sprints out; a closed sprint that does not say where it was made is then not counted as this board's. If no sprint the board lists says where it was made, all closed sprints are chosen among. `check` marks the ones from elsewhere: "Sprint 9" (active, from board 31).
- **Sprints left out that might belong are reported.** If the last closed sprints leave out one that has no date at all, the list says how many: it was taken for the oldest and may not be. A sprint in a state that is not active, future or closed is left out and counted the same way.
- **`orJql` widens the sprints and nothing else.** The query carries `(sprint in (41, 42, 43) OR (status changed after -30d))`: work in those sprints, or anything whose status changed in the last 30 days. It is held to the same rules as `tracker.scope.jql` (one line, no `ORDER BY`, parentheses and quotes closed), and a config that breaks them is refused at start-up, naming `tracker.scope.sprints.orJql`. If Jira rejects the query, the list fails with Jira's explanation, naming the clause as the likely cause.
- **It combines with the other parts by AND,** as they combine with each other: with a label too, a slice must carry the label and be in one of the sprints (or match `orJql`).
- **It applies wherever the scope applies:** the list of work in flight, recently released slices, and the reading of the stories for `tracker.platformStories`. As with the rest of the scope, tasks are never filtered, and a slice outside the sprints can still be opened by its key: its slice page, its review and its plan all work from a link or a typed key. It is only absent from the lists.
- **The audit sees only what is in scope.** [`rangefinder audit`](audit.md) reads the same list, so stale tickets outside the sprints are not reported by it. That is usually the wish (the stale tickets are why the setting is on), but it is not a clean bill for the project: to audit everything, run it with a config that has no `tracker.scope.sprints`.
- **A ticket outside these sprints is not shown, even if somebody is working on it.** That is the point of the setting, and the cure is in Jira: put the ticket in the sprint. If the team works on things outside sprints as a matter of course, say which with `orJql`.
- **No sprint to go by lists nothing.** A board with no active sprint, no future sprint and no closed sprint among those asked for gives an empty list and says why: "No slices are listed: board 12 (tracker.scope.sprints.board) has no active, future or recent closed sprint, and only work in those sprints is in scope." Rangefinder never falls back to showing everything. With `orJql` set, that clause alone is then the scope, and nothing is reported.
- **The answer is held for five minutes.** The board is asked once and the answer serves every list for five minutes, so a sprint started or closed in Jira can take that long to show. A failed reading is not held: the next list asks again. One list is always made from one answer: if the five minutes run out between two of its queries, the later ones and the problems reported still go by the answer it started with.
- **A sprint deleted within those five minutes** is still named in the query, and Jira refuses a query that names a sprint it does not have. When a query that named sprints is refused, Rangefinder drops the held answer, reads the board again and sends the query once more, and the list is made without the deleted sprint. If Jira refuses that too, the list fails and the cause names `tracker.scope.sprints` among the likely causes, beside `tracker.scope.jql` and `orJql` when they are set: "The likely cause is the clause in tracker.scope.sprints.orJql, or a sprint named from tracker.scope.sprints that Jira no longer has: Jira answered 400: ...".
- **If the board cannot be read, nothing is listed.** The list fails, as it does for a scope clause Jira rejects, with a cause that names the setting: "The sprints of board 12 (tracker.scope.sprints.board) could not be read: Jira answered 404, so no board with that id was found. The id is the number in the board's address in Jira, after /boards/". A 403 says the account is not allowed to see the board; a timeout or a refused connection says so. Work is never shown unscoped because the sprints could not be read. `check` reports it with what to do.
- **At most 1,000 sprints are read of each kind** (20 requests of 50). If the board has more active and future sprints than that, those read are used and the list says the rest are missing. If it has more closed sprints than that, which of them closed last cannot be known from a part, so no closed sprint is in scope and the list says so; active and future sprints are not affected. Rangefinder does not guess. Neither is cured by starting a sprint or raising `closed`, and `check` says so: name a board with fewer sprints, or cover the missing work with `orJql`.
- **With `tracker.platformStories`,** what is said there about rolling scopes holds here in full: a story finished in a sprint that has since dropped out of the last few closed ones is no longer read, while its sibling on another platform is still in flight. If it was the lead, the slice changes key, and the slice loses a story that was released. Keep finished siblings in scope for longer than a piece of work takes, with a higher `closed` or an `orJql` such as `updated >= -365d`.
- **What it costs.** Two requests to Jira's agile API every five minutes (one for active and future sprints, one for closed), more for a board with over 50 of either. Without `tracker.scope.sprints` the agile API is never called.
- **`rangefinder check`** names the board (with its name, when Jira gives it) and the sprints in scope with their state: `Sprints in scope: "Sprint 41" (closed), "Sprint 42" (active), "Sprint 43" (future).` Names are quoted, cut at 60 characters and stripped of anything that cannot be seen. At most 30 are named, fewer when the names are long (the line is kept under 1,600 characters), and the rest are counted: "and 12 more".

## Recently released slices

Every list in the app but the upstream and release boards' is of work in flight: every slice not yet released (closed work is released work, here and below: a status mapped to `closed`, or the closed label of "Stages said by a label"). The adapter can also list the slices released within `board.releasedWithinDays` days (default 14, from 1 to 90; see [board.md](board.md)), for those two boards, which show them in a Released column. A view that does not ask for them costs Jira exactly the requests it always did. `rangefinder check` does ask, once, with the configured days, and says "Read N slices released in the last N days", so the query below is tried before any board depends on it.

- **"Released within N days" means "in a released status, and updated within N days".** Jira does not record when a ticket was released in any way that can be read reliably across sites, so the time Jira last updated the ticket stands in for the release date. Usually the last thing that happens to a ticket is the move to its released status, and the two agree. But any edit counts: a comment or a label on a ticket released months ago brings it back onto those boards for N days. A released ticket with no update time is not listed.
- **They are read with a query of their own:** the project, the slice issue type, the statuses mapped to `released` or to `closed`, `updated >= "-Nd"`, and then `tracker.scope` exactly as for the list of work in flight. With no status mapped to either, nothing is asked. The list of work in flight leaves the same statuses out.
- **Jira's clock decides the window, and a day is allowed for it differing from this host's.** Jira answers `updated >= "-Nd"` by its own clock. The adapter checks each ticket's update time again by the clock of the machine Rangefinder runs on, so that an answer looser than the question cannot list old work, and in that check it allows one day more than N. A ticket Jira counts inside the window is therefore not dropped at the edge because the two clocks disagree by some hours; the price is that a ticket up to a day outside the window would be listed if Jira ever sent one. With `tracker.platformStories` there is no such query (see below): the window is then measured by this host's clock alone, with no allowance.
- **If that query fails, the work in flight is still listed.** The list then holds the slices in flight and a problem, shown like any other reason a view is incomplete: "Recently released slices are not shown: the query for released slices failed (cause). Work in flight was read and is shown." When Jira refuses the query (a 400) it says "Jira refused the query for released slices" with Jira's own words. It does not point at `tracker.scope.jql` or the status names: the list of work in flight has just been read with the same ones. `check` reports it as a problem with the cause. If the list of work in flight itself fails, the whole list fails, as it always did.
- **They have a cap of their own, 100,** and never use up `tracker.maxSlices`. When more were released in the window, the 100 most recently updated are kept and the view says so: "Only the 100 most recently updated released slices are shown". At most 1,000 released tickets are looked through for one list (ten requests, and an eleventh for a single ticket to learn whether there are more); for a team with few slices among many that can cut the list too, and it says so: "Only the 1000 released tickets with the highest issue numbers were looked through". Exactly 1,000 with nothing beyond them is not a cut and is not reported as one. When both happen, both are said. A narrower `tracker.scope`, or fewer days, is the cure.
- **Their tasks count towards the same cap as everyone else's.** A released slice's tasks are read like any slice's, in the same reading as the tasks of the work in flight, and the limit of 5,000 tasks is for all the slices shown together. A view that shows released work can therefore reach that limit sooner than the same view without it; it says so in the usual way ("Only the first 5000 tasks of these slices are counted").
- **With `tracker.platformStories`,** a group all of whose stories are released is a released slice, dated by the story updated last. This costs no further search, because the reading of the stories already holds the released ones; only the words of the slices shown are read, as for any slice, and the released ones' words are read apart from those of the work in flight, so that failing to read them costs only the released slices (the problem above). A group with a story in a status that is not mapped is never treated as released. When the reading of the stories stops at its limit of 10,000, the released slices among the stories that were read are still listed, and the one warning that the reading was cut covers them: older released work may be missing.
- **Its tasks** are read the same way as any slice's.

## Defects

The [Team board](board.md) has two rows above the slices, "Urgent defects" and "Other defects", and the Release board shows the defects that are proved or deployed in its first two columns. They are read only when the config says which issues are defects:

```yaml
tracker:
  defects:
    issueType: Bug # the default
    urgentPriorities: [Highest, High] # the default; 0 to 10 priority names
    deployment: { field: customfield_10050, label: pre-production } # optional; at least one of the two
```

`defects: {}` takes both defaults. Without `tracker.defects`, defects are not read, nothing more is asked of Jira, and the board is exactly as it was. An unknown setting inside it is refused.

- **`issueType`** is the name of the issue type your site raises defects as. One line of 1 to 100 characters, by the same rule as a priority name. It must not be the slice type or the task type (`tracker.issueTypes`): the config is refused if it is, because every such ticket would be read twice. It must be a type that stands on its own: if it turns out to be a sub-task type on your site, the board and `check` say so, and no defects are shown.
- **`urgentPriorities`** are the names of Jira's Priority values that mean "fix first". Names ignore letter case. A defect whose priority is one of them goes in the "Urgent defects" row; every other defect, and one with no priority, goes in "Other defects". An empty list means no defect is urgent. **`deployment`** names a custom field (filled in means set) or a label, or both: a defect with a deployment set is in the Urgent row whatever its priority, as the book's top row holds both. Left out, priority alone decides. Priority and the deployment are used for this and nothing else: the order of slices still comes from Rank.
- **The query** is one search: the project, that issue type, and every status except those mapped to `released` and those in `ignoreStatuses`, newest issue number first. Only the fields a defect card needs are asked for: summary, status, issue type, priority, updated, parent, issue links, and the team and flag fields when they are configured. One search for each reading of the Team board, one for each reading of the Release board, one for each morning summary (Walk the board, in the app, as the scheduled post and from `rangefinder board`), and one for `check`; no other view asks, and the Upstream board has no defects. The two boards and the summary read the defects beside the slices, not after them.
- **`tracker.scope` does not narrow defects.** Not `jql`, not `label`, not `features`, and not `sprints`: the board's sprints are never asked for on account of defects. A scope exists to leave out tickets that do not matter now, and a defect raised while a release is being tested, with no sprint, no label and no epic is exactly the ticket a scope leaves out. It is the one that must not vanish, so every defect of the project that is not released is read.
- **Statuses** mean what they mean for slices. The stage comes from `statusMap`. A defect in an `ignoreStatuses` status is left out. One in a `blockedStatuses` status is shown blocked, at `blockedStage`. One in a status that is not mapped is hidden and counted ("2 defects are hidden: the Jira status "Triage" is not mapped to a stage"), and `check` reports it with the other unmapped statuses.
- **Teams.** For one team, the defects are that team's (by `owningTeamField`) and every defect with no team: those need routing, and every team is shown them until someone gives them a team. With a team chosen, a defect with no team is shown and is not counted against that team's limits. Without `owningTeamField`, no defect can have a team: none is marked as needing routing, and all of them count.
- **Blockers** are read as a slice's are: the open issues it "is blocked by", a blocked status and the flag.
- **A defect's feature** is its parent, when the parent is of the feature issue type.
- **A defect raised as a sub-task of a story** is not read as a defect. If its type is your task type it is a task of that story, as it always was.
- **Past proved.** A defect in a status mapped to `deployed` is on the [Release board](board.md#release-release) and not on the Team board. It is counted, with how many are urgent, so the Team board can say how many are with the release owner, and it is listed in room of its own: at most 200 of them, urgent first and then the most recently updated, so it never takes the place of a defect the Team board shows. Past 200 the Release board says so, and `check` does ("Only 200 of the 203 defects deployed are listed on the Release board, the urgent ones first and then the most recently updated. The 3 not listed are still counted."); the Team board and the morning summary do not, since it is not their list. A defect in a status mapped to `released` (or `closed`) is on no board: the Release board has no Released column for defects.
- **The Team board's cap is 200.** When more defects than that are on the Team board, those proved are kept first, then the urgent ones and after them the most recently updated, and the Team board says what was cut in the numbers of that cut ("Only 200 of the 205 defects on the Team board are listed: the urgent ones first, then the most recently updated. The 5 not listed are still counted."; with urgent ones among those left out, "The 53 not listed, 53 of them urgent, are still counted.").
- **A defect at proved is on both boards, and is kept for both.** The Release board lists at most 200 defects at proved, urgent first and then the most recently updated, in room of its own; the same ones are the first of the Team board's 200, ahead of its cut. Without that, a project with more than 200 urgent defects in work would list a proved defect on neither board. More than 200 proved is a cut of both lists, and each board says its own. The adapter also returns how many defects there are at each stage, listed or not, and the column counts on the Team board and in the morning summary are made from that: every defect read is counted against its column's limit even when it is not listed.
- **The scan limit is 2,000.** At most 2,000 defects are looked through for one list, from the highest issue number down (twenty requests, and one more to learn whether there are more), which matters when one team's defects are few among many. Past that the list is partial and says so: what was found is kept, and the defects not looked through are neither shown nor counted. No setting raises the cap or the scan limit. Releasing or closing finished defects, or an `ignoreStatuses` status for abandoned ones, is the cure for both; `check` gives each its own words.
- **A slow search keeps what it found.** The whole search may take four times `tracker.timeoutMs`. When that runs out between two pages, the defects already read are kept, shown and counted, and the board says the list is partial. Only when nothing at all was read is it a failure.
- **If the query fails,** the Team board and the morning summary are still shown, without defects, and say at the top: "The defects could not be read, so none are shown. Run `rangefinder check` for the cause." Jira's own words never reach the page: they go to the server's log, and `check` reports them as a problem. When Jira refuses the query (a 400) the cause names `tracker.defects.issueType` as the likely reason, unless Jira named the status field.
- **`rangefinder check`** says, under the tracker, "Read N defects that are not released: N urgent." (for the default team when one is set), where urgent is of every defect read, those past proved among them, adding how many are past proved and, for each board whose list was cut, how many of its defects are listed ("4 of the 208 on the Team board are listed.", "2 of the 5 on the Release board are listed."). A cut of the Release board's list has a fix of its own, not the Team board's; or "Defects are not read: set tracker.defects ..." when the setting is absent. With `--json` the same numbers are fields of the tracker section: `defects: { onBoard, urgent, listed, pastBoard, onReleaseBoard, releaseListed }`.

## Spikes and enabling work

Two kinds of work the boards recognise beside a slice ([shape.md](shape.md)): a spike, a time-boxed question; and enabling work, which delivers no user outcome and makes later slices possible. They are recognised the way a defect is, by what the config file says, and only then:

```yaml
tracker:
  workKinds:
    spike:
      issueType: Spike
    enabling:
      label: enabling
```

- **By issue type.** Issues of that type are read as the stories are: in the same lists, under the same `tracker.scope`, with the same statuses, team field and rank. With one set, the searches that named the slice type name both (`issuetype IN ("Story", "Spike")`); with none set every search is exactly what it was. Such an issue can be opened as a slice's page, moved like a slice, and can hold notes. The type must not be the slice, task, feature or defect type: to mark stories, use a label.
- **By label.** A story carrying the label is that kind of work. Letter case is ignored. Nothing more is asked of Jira: labels are already read.
- **Both may be given** for one kind, and either recognises it. The issue type is looked at first, then the labels, a spike before enabling work. One type or one label cannot be both kinds: the config is refused.
- **What follows from it** is in [shape.md](shape.md): a plain marker on the boards, counted against column limits like any work, not held to the ready conditions, counted apart in reporting, and not on the roadmap.
- **History, for reporting**: read with the stories' history, and carried as its own kind (`spike`, `enabling`) so that no measure of slices counts it.
- **Stories that are really tasks** (`tracker.platformStories`): a spike or enabling work is grouped by its title like any story. Give such work a title with no platform prefix.
- **Improvement work** is a third kind, set the same way (`tracker.workKinds.improvement`, by issue type or label). It is a slice in every way that matters (the ready conditions, limits and the history count it as one) and is only marked, so that the Upstream board and the walk can say when it has waited near the top of Committed ([board.md](board.md)). Its `kind` is not changed, so no gate, ready condition or roadmap treats it differently.

Not yet proved: that a search with `issuetype IN (...)` naming a type the site lacks is refused or ignored as a search naming one type is, and that an issue type of your own behaves as a story does for comments, transitions and rank. Run `check` after setting it and compare the Upstream board with a Jira filter of that type.

## Rank

The [Upstream board](board.md) is in the order of commitment, and that order is read from Jira: each slice carries its story's **rank**.

- **Rank is Jira Software's board ranking.** It is the order of the backlog and of the cards in a board's column, kept by Jira Software in a custom field on every issue (the "Rank" field, of the LexoRank type). **Dragging a card up or down a backlog or a board changes it**, for every board that ranks the same issues, and Rangefinder shows the new order the next time it reads. Rangefinder never writes it. A rank looks like `0|i0007b:`: a bucket (0, 1 or 2), a bar, the rank in lower-case base 36, a colon and sometimes a sub-rank after it. Within one bucket a smaller rank is a higher place, and Rangefinder only ever compares two of them as plain text.
- **How the field is found.** Its id differs on every site (`customfield_10019` on many). Once for each start of Rangefinder, when the first list of slices is read (not at start-up), the adapter asks Jira for its list of fields (`GET /rest/api/3/field`) and takes the one whose custom type is LexoRank (`com.pyxis.greenhopper.jira:gh-lexo-rank`). That is one request more, once, and none after. It has a timeout of its own, 5 seconds or `tracker.timeoutMs` when that is shorter, so a slow answer delays the first list by no more than that. **What Jira answers is held until Rangefinder is restarted**: the field, "no rank field" and "several rank fields" alike, so a rank field added to the site later is seen only after a restart (or name it in `tracker.rankField`). Only a look that failed is tried again, after a minute: Jira refused or did not answer, or answered with something that is not a list of fields.
- **`tracker.rankField`** names the field and skips the search: `rankField: customfield_10019`. It must be the id of a custom field (`customfield_` and a number). Set it when the search does not settle on a field (below), or to save the one request. To find the id, look for "Rank" in the answer of `GET /rest/api/3/field` on your site, or ask a Jira administrator.
- **What is asked.** The field is added to the searches that already read slices: the list of work in flight, the list of recently released slices, one slice by its key and, with `tracker.platformStories`, the one reading of the stories. No query, no ordering and no cut of a list changes: lists are still read in key order and cut by last update, as before.
- **With `tracker.platformStories`,** a slice shown from several stories takes the best rank among its stories **that are not released**, over every story read: the slice stands where the work still to do stands, and a released story keeps the rank it had when it went out, which would lift the slice above work it no longer outranks. Only a slice all of whose stories are released takes the best rank among them all. If none of the stories still to go out has a rank, the slice has none.
- **One field for the whole answer.** The field is taken once when a list (or one slice) is asked for and used for every search of that answer, so a list is never ranked in part under a line saying rank is not available.
- **Without a rank,** slices carry none, the Upstream board is in key order and says "In key order: the tracker gave no rank", and one line says why, among the reasons that board is incomplete: "The tracker's rank is not available: (why). Slices are shown without an order of priority." Nothing else changes, and a failed search for the field never fails a list. The reasons:
  - _Jira lists no rank field on this site_: the site has no Jira Software, or the account cannot see the field.
  - _Jira lists N rank fields (their ids) and does not say which one the boards use_: none is picked, because a guess would put slices in an order nobody chose. Name the right one in `tracker.rankField`.
  - _the list of fields could not be read (cause)_: Jira refused or failed that one request. The cause is "Jira answered (status)" or that Jira could not be reached; nothing Jira wrote in its answer is repeated. It is asked again after a minute, not at every list.
  - _Jira listed its fields in a shape this adapter does not understand_: the answer was not a list. Asked again after a minute, like a failure.
  - _none of the N slices read holds a rank in the field (id)_: the field is known and empty on every slice read, which is what a `tracker.rankField` naming some other field looks like.
  - _the field (id) does not hold ranks_: the slices have something in the field and none of it looks like a rank, so the field is some other field. `tracker.rankField` must name the field Jira Software ranks its boards in.
  - _Jira is rebalancing its ranks, so the board is in key order for now_: the ranks read for one list are in more than one bucket. Jira moves every issue to the next bucket when it rebalances, and until all have moved, a rank in one bucket says nothing about a rank in the other. Every slice of that list is then without a rank, rather than in an order that may be wrong. It passes on its own, and no setting changes it. This line does not say "Slices are shown without an order of priority": it says what order the board is in.
  - _the ranks in the field (id) are not all of one length_: the part before the colon is the same length on every issue as far as is known. Where it is not, comparing as text does not give Jira's order (`0|i1:` is before `0|i:` as text), so the list is left without ranks. This is not expected on a real site: tell us if you see it.
- **A value that is not a rank** is no rank for that slice alone, and the slice is placed after the ranked ones. Only the shape above is a rank: anything else in the field (a number, a word, capitals, a bucket other than 0 to 2, more than 255 characters) is not.
- **One slice opened by its key** carries the rank the list gave it. While the list read last had no ranks to give, or the slice's rank is in another bucket than that list's, the slice has no rank either.
- **`rangefinder check`** says which it is, under the tracker: "Rank: read from customfield_10019.", or "Rank: not available: (why)" with what to set, or that no setting changes it (rebalancing). It speaks of the list the check has just read. No rank is not reported as a failure: nothing is hidden by it.

## Stories that are really tasks

Some projects hold one story per platform for the same piece of work, told apart by a prefix on the title: `[And] - Verification status polling` and `[iOS] Verification status polling`. In Rangefinder's terms those are two tasks of one slice, not two slices, and read as they stand every one of them is a slice with "No tasks yet". `tracker.platformStories` shows them as what they are, **in Rangefinder only**. Nothing in Jira is changed: no ticket is moved, linked, renamed or re-typed. Remove the setting and every story is a slice again. (The setting itself changes nothing. Where `tracker.moves` is also on, a person who moves such a slice from a board moves all its stories together, as themselves: see [moves.md](moves.md), "A slice shown from several stories".)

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

Between 1 and 10 platforms, each with 1 to 10 prefixes of up to 30 characters. A platform's name is a short plain word; it is only used in what Rangefinder reports. A prefix may be listed under one platform only. `repo` is `owner/name`. `repos` lists the repos that are the platform's, for placing the tasks of an approved plan: see "Tasks by repo".

**It can be used with `tracker.writes.enabled: true`.** Notes are then kept on such a slice like on any other, and the tasks of an approved plan are created under the story of the platform that has each task's repo: see "Tasks by repo" and "Notes on a slice shown from several stories" below.

**Which stories match.** A story (the slice issue type) whose title starts with one of the prefixes. The longest prefix that fits wins. What is ignored when comparing:

- letter case, and any spaces or invisible characters (a zero-width space, a byte order mark) before the prefix;
- the amount of white space where the prefix has some, down to none before punctuation: `iOS -` also reads `iOS- X` and `iOS  - X`, but `Apple TV -` does not read `AppleTV - X`;
- which dash ends the prefix: a prefix that ends in a hyphen also reads an en dash, an em dash or a colon in its place (`iOS -` reads `iOS – X` and `iOS: X`).

Any spaces, hyphens, dashes and colons after the prefix are dropped, and what is left is the title proper. Stories whose titles proper are the same, ignoring letter case and the amount of white space, are one slice. A title with nothing after its prefix does not match. Characters are otherwise compared as written, so `［iOS］` in full-width brackets is not `[iOS]`.

A prefix that ends in a letter or a digit has to end where the word does: after it must come white space, a hyphen, a dash, a colon, `|`, `/` or `.` (all of which are then dropped). So `And` reads `And - Login` and `And: Login`, and does not read "Android login" or "Andrew to review". **It still reads every title that begins with that word**: with the prefix `And`, a story called "And then retry the upload" is taken for an Android story titled "then retry the upload". Prefer prefixes that end in their punctuation (`[And]`, `And -`), which no ordinary title begins with.

### Tasks by repo

**The rule: the tasks of a slice shown from several stories are owned by repo.** Each platform says which repos are its own, and a task of an approved plan is created under the story of the platform that has the task's repo: an iOS task under the iOS story. The setting is `repos`, under each platform, and it is set in the file only. With the book's sample insurer:

```yaml
tracker:
  platformStories:
    platforms:
      ios:
        prefixes: ["[iOS]"]
        repos: [insurer/ios-app]
      android:
        prefixes: ["[And]"]
        repos: [insurer/android-app]
      backend:
        prefixes: ["[BE]"]
        repos: ["insurer-services/*"] # every repo of one owner
```

- **A repo pattern** is `owner/name`, or `owner/*` for every repo of one owner: the same two forms `plan.serverDraft.allowedRepos` takes, without a host, since a task names its repo as `owner/name`. The star is only ever the whole last part. Letter case is ignored. Up to 50 patterns for a platform.
- **A platform is the one the grouping already knows**: the name the prefixes are listed under. There is no second list of platforms. A platform's `repo` (where its stories' code lives), when it is set, counts as one of its `repos`.
- **`rangefinder check` reports**, as warnings, a platform with no repos, a repo that two platforms claim (the same pattern, or one platform's star covering another's repo: a task for it is placed without asking only when the slice has a story for just one of the two), and a configured repo (one in `sourceControl.repos` or `plan.draft.checkouts`) that is no platform's. Each of them leaves a task for a person to place by hand; none stops anything else.

**What happens on approval.** With the sample slice "See a claim change status as it happens", shown from CLAIM-30 `[iOS]`, CLAIM-31 `[And]` and CLAIM-32 `[Web]`, and a plan with T1 in `insurer/ios-app`, T2 in `insurer/android-app` and T3 in `insurer/claims-service`:

1. **Before anything is created, the page says where each task goes.** "T1: under CLAIM-30 (ios). T2: under CLAIM-31 (android). T3: not placed, because no platform has the repo insurer/claims-service." A task is not placed when its repo is no platform's, when the slice has no story of the platform that has it, when the repo leads to more than one story (two platforms claim it, or the slice has two stories of that platform), or when it names no repo that can be told (a manual step).
2. **The person confirms once.** The placed tasks are created under their stories. For each unplaced task the person picks one of the slice's stories by hand, or leaves it uncreated, which is what happens when nothing is picked. Nothing is created without that confirmation, and it is made as the signed-in person. What is sent says which stories were picked by hand: a story sent for a task that the slice does not place, and that the person did not pick, is a placing the slice no longer gives (a second story of that platform has appeared, say), and the whole confirmation is refused with nothing created. It is never taken for a pick by hand.
3. **Approval is not blocked by unplaced tasks.** The plan is approved whether a task was left or not; a task left uncreated can be created in Jira by hand.
4. **Nothing is created twice.** A task is known by the plan's task id (the label `rf-task-T1`), looked for under every story of the slice, also when Jira's search has not caught up. Approving again, or after a failure, leaves a task that is there exactly where it is, also when another story is now picked for it. A task under a story that has since **left** the slice is not found that way, so Rangefinder keeps its own record of which task it created under which story (the gate log, and the approval note), and reads it whenever it offers to create tasks: see "When a story leaves the slice".
5. **A failure part of the way says what happened.** "Created: CLAIM-73 (T1) under CLAIM-30. Not created, because the tracker failed part of the way: T2, T3. The approval was not recorded. Approve again: a task already created is never created twice."
6. **It is written down.** The approval note lists each task with its story (`CLAIM-73 (T1) under CLAIM-30`, with `placed by hand` or `a second copy` where it was) and the tasks left uncreated with why. The slice's gate log says the same: which task went under which story and that story's platform as it was read at the moment of writing, which were placed by hand and by whom, which are a second copy and who asked for it, which were not created again, and which were left. When a gate-log line cannot be written, the answer says so.

**The writer checks for itself.** Immediately before creating, the writer reads the stories afresh, whatever was read a few seconds earlier for the page or the approval, and checks each task's story twice over: that it is still one of the slice's stories, and that it is still the story of the platform the task was placed for. If two stories swapped their prefixes in between, or a story left, the whole confirmation is refused and nothing is created. From the command line (`plan approve --apply`) no task is created for such a slice; the approval is recorded and the words say to confirm on the slice's page.

**After an approval that created no task** (from the command line, or one made before tasks were owned by repo), and whenever a task of an approved plan is not known to have been created (one the person left, say), the slice's page shows "Create tasks" beside "Approved by": the same list, the same choices and the same single confirmation, by the same rules. Nothing is approved again by it, and the approval note is left as it is.

**Reading.** The tasks under every story of the slice are the slice's tasks. Each is shown with its platform (the platform of the story it is, or is under) on the slice's page, on the Team board's task cards, and in the lane summary there ("5 tasks: 1 in backlog, 3 ready, 1 in review. By platform: 2 ios, 2 android, 1 web"). A plain story, and every story with the setting off, is read and written exactly as before: no task carries a platform.

**When a story leaves the slice** (it is retitled, or goes out of scope) its tasks go with it: they are under that story in Jira, and are no longer among the slice's tasks. The slice's page says so for every task Rangefinder created for the plan's task ids, whether or not the plan is approved, and so also when approval is offered again after a failure or for a revised plan with the same task ids: "A task already created for this plan is no longer in view here: T2 (CLAIM-74) is under CLAIM-31, which is no longer one of this slice's stories. It is still there in the tracker, under that story, and is not created again unless you ask for a second copy." In the list of where each task goes, that task reads "already created as CLAIM-74 under CLAIM-31, which is no longer part of this slice. It is not created again", with a box "Create a second copy of T2" that is not ticked. Unless the person ticks it, the task is not created; the server holds to that at the moment of writing too, so a request that names a story for such a task without asking for a second copy creates nothing. A second copy is logged as one, with who asked for it. **Rangefinder never moves a task from one story to another**, at any time, for any reason; if the task belongs elsewhere now, move it in Jira.

**When the record cannot be read.** What Rangefinder knows of a task under a story that has left comes from its gate log (written also when an approval did not finish) and its approval notes. If the gate log cannot be read when tasks are offered, the page says "Earlier tasks could not be checked", and each task is then created only when the person ticks it by name; an approval that does not name it creates nothing. **What is not covered:** a task whose gate-log line could not be written when it was created (the answer said so at the time), or whose line has since been dropped from a full log or edited away in Jira, under a story that has left: nothing here knows of it, and it could be created a second time.

**Two things the title cannot tell.**

- **A title used again is the same slice.** Stories are put together by title alone, whenever they were raised. A general title used over the years ("Bug fixes", "Release prep") makes one slice of every story that ever carried it, with the oldest as its lead. Where two of them are for the same platform it is reported (see "What it reports"); otherwise nothing tells it apart from one piece of work. Bound it with `tracker.scope`, or give such stories titles that say what they are.
- **Titles that are nearly the same are different slices.** "Sign-in: retry" and "Sign in retry" are not put together: guessing would join work that is not the same. Each such pair is reported, so that the titles can be made the same in Jira.

**What is shown.**

- **The slice's key** is that of the story with the lowest issue number among those read, the lead, whatever status it is in (other than an ignored one). Its **title** is the lead's title without the prefix, and its link opens the lead. Its **intent and examples** are read from the lead's description, so that is where to write them.
- **Its tasks** are each of the stories, under the story's own key and full title, at the stage its status maps to, plus the real sub-tasks of any of them. A story's repo is its platform's `repo` unless the story carries a repo label of its own; a sub-task without a repo label gets the `repo` of the platform its parent story belongs to.
- **Its stage** is the least advanced among its stories: the work is not done until every platform is. A story in a blocked status counts at `blockedStage` and is shown as blocked, as any ticket is. A story in an ignored status is left out altogether.
- **A story in a status that is not mapped** is still one of the slice's stories: it is named on the slice's page, it still leads if its number is the lowest, and the slice is never treated as done while it is there. It is not shown as a task, its sub-tasks are not read, and it is reported, both as a hidden task and by key. If every other story of the slice is released, the slice is shown at `proved`, one stage short, because whether the work is done is not known. If none of a slice's stories is in a mapped status there is no slice to show, exactly as for any story in an unmapped status.
- **Its feature** is the Epic most of its stories sit under; on a tie, the lead's. **Its owning team** is the lead's, but it is **listed for every team that owns one of its stories**, and each of those teams is offered in the teams menu. **Last updated** is the latest among its stories. **Blockers** are those of all its stories together, at most 20.
- **A matching story with no sibling** is shown the same way: a slice with one task, so that its repo is known. A story that matches no prefix is a slice exactly as before.
- The slice's page says "Shown as one slice by Rangefinder from 2 stories (CLAIM-12, CLAIM-13). In the tracker they are separate stories."
- **Opening any of the stories by its key** opens the slice, under the lead's key and made of the same stories as in the list.
- **At most 50 stories** are shown as one slice, the 50 with the lowest numbers. Stories past the 50th are not tasks and their sub-tasks are not read, though they still count towards the slice's stage and whether it is done.

**The lead can change.** The slice is known by its lead's key, and that key is the lowest issue number among the stories read. The lead changes when:

- the lead story moves to a status in `ignoreStatuses`;
- the lead story leaves `tracker.scope` (it loses the label, moves to another Epic, or stops satisfying the clause);
- the lead story's title is edited so that it no longer matches its siblings;
- a story with a lower number comes into the scope, or is given the same title;
- there are more stories than are read (see below) and the lead is among the oldest.

What that does to Rangefinder's own records about the slice is said under "Notes on a slice shown from several stories": a note counts for the slice by the title it records, not by where it is, so a change of lead does not change what counts; a story that has left is still read while a note or a pointer on a remaining story names it. An edit to the title of every story is the one change that stops the slice's notes counting, and the page then offers to take them up.

**A rolling scope does this by itself.** With `updated >= -180d`, or a scope of open sprints, a story that was finished first stops being read some time after nobody touches it, while its sibling is still in flight. If it was the lead, the slice changes key, and the slice loses a story that was released. Keep finished siblings in scope for longer than any piece of work takes: scope by something that does not move once a story is in (a label, a list of features, `created >= "2026-01-01"`), or add a long window to the rolling clause (`sprint in openSprints() OR updated >= -365d`).

**What it reports.** Each is shown with the problems on the list, the board and the slice's own page:

- Stories of one slice under different Epics, or one with none: "CLAIM-12 and CLAIM-13 are one slice here but sit under different features (CLAIM-101 and CLAIM-102). It is shown under CLAIM-101."
- Stories of one slice with different owning teams.
- Two stories for the same platform with the same title. Both are shown as tasks.
- A story of a slice in a status that is not mapped, by key and status.
- More than 50 stories with the same title.
- Two slices whose titles differ only in punctuation, in where the spaces are, or in how a character is written (a full-width letter): "CLAIM-12 and CLAIM-31 have nearly the same title and are shown separately." One of the two may already be released. Up to 10 pairs are named and the rest counted.
- More stories than are read, or stories that could not be read in time (see below).

**It reads more tickets.** With the setting off, Jira leaves released stories out of the list. With it on they have to be read, because a slice is in flight until every one of its stories is released, and that cannot be seen without them. So the stories in scope are read whole, released ones included, then put together, and then the slices whose stories are all released are dropped. `maxSlices` still means slices: it is applied after that.

- **One reading serves everything.** The list of slices, one slice's page, its tasks and the teams menu are all made from the same reading of the stories, so they cannot disagree about which stories are one slice. The reading is kept for 10 seconds: a board costs one reading, and a change in Jira can take that long to show.
- **The reading is light.** It asks only for each story's title, status, type, parent, team and time of last update. Descriptions, links and labels are then read by key, 100 stories at a time, and only for the stories that are shown.
- **At most 10,000 stories are read, the ones with the highest numbers.** If the project holds more in scope, the oldest are not read: older slices are missing, a slice may lack its oldest stories, and its lead may not be its true lead. This is reported on the list and with the tasks ("Only the 10000 stories with the highest issue numbers were read"). Bound the read with `tracker.scope`, minding what is said above about rolling scopes.
- **If Jira takes too long to list the stories** (more than four times `timeoutMs`), nothing is put together: every story is shown as a slice of its own, as with the setting off, and a problem says so. Jira is not asked again for 10 seconds.
- **If the stories cannot be listed at all**, the list fails as it does for any slice when Jira is down. One slice opened by its key is still shown, as the single story it is with the setting off, and its tasks say that the stories could not be listed.
- **A story outside `tracker.scope`** is never part of a slice shown from several stories. Opened by its key it is shown exactly as with the setting off: one story, under its own key and full title.
- Opening a slice costs more than the one request it cost: the story, then the reading of the stories unless one is being kept (a request for every 100 stories in scope), then one for the details of its stories by key. A story whose title names no platform costs one, as before.

## Check it

```bash
export RANGEFINDER_JIRA_EMAIL=...        # the names your config gives
export RANGEFINDER_JIRA_TOKEN=...
node packages/cli/dist/bin.js slices --config /path/to/your-config.yaml
```

To see in one go whether Jira and everything else you connected is working, run `check` in place of `slices`: see "Checking your setup" in [guide.md](guide.md#checking-your-setup).

`slices` lists the slices in flight. What Rangefinder had to hide or cut is printed as a warning, and shown in the web app as "This view is incomplete":

- **A status that is not in `statusMap`.** Slices, tasks and (with `tracker.defects`) defects in it are hidden and counted, never guessed into a stage. Add the status to the map, or, if it is not a stage at all, to `ignoreStatuses` or `blockedStatuses` (see "Statuses that are not stages"). `check` reports all of them as one problem, with the lines to paste into `statusMap`, one per status, and the stages to choose from; with `--json` the tracker section also carries them as `unmappedStatuses`, each with its `name` and how many `slices` and `tasks` it hides, and how many `defects` when it hides any.
- **More slices than `maxSlices`,** or more than 5,000 tasks for the slices shown, or, where recently released slices are asked for, more than 100 of them or more than 1,000 released tickets to look through. The list is cut and says so. The slices kept are the most recently updated, except for [`rangefinder audit`](audit.md), which asks for the least recently updated and opens its report with a warning that it is incomplete.
- **Recently released slices that could not be read,** where a view asked for them: the work in flight is shown without them, and the reason is given. `check` asks for them too, so it reports this, and a cut list of released slices, each with what to do. See "Recently released slices".

Not reported today: examples that are missing a part, and a slice opened by its address while in an unmapped or ignored status (it shows as not found).

List only statuses that exist on your site in `statusMap`. The example file maps both "Released" and "Done"; remove whichever your workflow lacks.

If Jira cannot be reached, the command says why (for example `Jira answered 401`, or Jira's own explanation of a rejected query) and exits with code 3. The web app only says the tracker could not be reached; the Setup check page says why and which setting to change, and the same reason is in the server's log. A first run against a real site is walked through in [first-contact.md](first-contact.md).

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

### Notes on a slice shown from several stories

With `tracker.writes.enabled` as well, everything Rangefinder keeps as a note works for such a slice: its plan, the result of a plan check, the approval, the gate log, the specification, evidence, the steps of its flag, release decisions, its shape ([shape.md](shape.md)) and the why of its position ([board.md](board.md), "Why this position"), each of which is one thing at a time like a plan: the counted one written last is the slice's, and one that cannot be read is named with its story and never written over.

**The rule: a slice is its title.** The stories of such a slice are put together by their title with the platform prefix taken off, in lower case, with every run of white space made one space and none left at the end: `[iOS] Status  Polling ` and `[And] status polling` both give `status polling`. That title key is what the slice _is_. Every note written for the slice records it, and **a note counts for a slice if and only if the title key it records is the slice's title key now**, character for character. Which stories the slice has, which of them it is shown under, where the note is and when it was written decide nothing about whether it counts. A story whose title names no platform is not put together with anything; it is known by its own ticket key (written `=CLAIM-20`), so its notes stay its own however its title is edited.

**What a note says.** With `tracker.platformStories` on, each note Rangefinder writes carries one more line, above the line that says who it was recorded for:

```
rangefinder-stories: {"title":"status polling","under":"CLAIM-12","members":["CLAIM-12","CLAIM-13"]}
```

`title` is the title key. `under` is the key the slice was shown under when the note was written and `members` every story of the slice known then; they say where the slice's other notes may be, and are told to people, and decide nothing else. An approval also carries `part`, the hash of the plan it approves. Leave the line in place. With the setting off no line is written, and one left on a note is taken off its words when it is read.

**A note that does not count** is one of Rangefinder's own notes, on one of the slice's stories, that records another title key. It feeds no examples, no approval, no proof, no flag and no decision. The slice's page says it is there, by story: "CLAIM-30 holds a plan and a specification made under the title 'export claims': not this slice's." It does not stand in the way of a write: a note is known by its kind **and** its title key, so the slice's own note of the same kind is written beside it on the same story, and the other is left exactly as it is. Nothing has to be deleted in Jira for a slice to be writable.

**A note with no such line** was written before notes said which slice they were for, or with the setting off. For a story whose title names no platform it is the story's own, as it always was. For a platform's story it counts while the story is alone in its slice, **kind by kind**: a note of a kind counts until the slice has a note of that kind under its title, and no other kind affects it. Recording a flag step, or anything else, does not make an approved plan from before disappear.

- **Lists** (the gate log, evidence, flag steps, decisions): the first write of the kind under the title is a new note beside the old one that carries everything the old one held, each entry as it was, and says so in its line; the old note stays exactly as it was and is not offered again. No line leaves the page at the moment of an ordinary write.
- **A plan and its approval go together.** An approval from before counts only while the plan from before does. Approving that plan writes an approval under the title, by the person who approved, and the plan is shown as approved by them. Keeping a **new** plan makes the old plan and its approval an offer (the new plan needs its own approval), and the answer to that very act says so: "The plan this slice had was written before notes said which slice they were for. It is no longer the one used, and neither is its approval: both are left as they are on CLAIM-12 ...". A specification edited for the first time under the title is written as a new note beside the old one, holding all of it, and the answer says so the same way.
- **When a sibling comes into scope** the story is no longer alone, and its notes from before stop counting: what the story was called when they were written cannot be known from them, and they may have been another piece of work. This is the one change of scope that changes what such a note is; the page says so at once ("CLAIM-13 holds a plan written before notes said which slice they were for (it predates the showing of stories as one slice): not counted for this slice, and left as it is") and offers to take them up, which settles it for good.

**Taking up is a copy, never a move.** Notes on a slice's stories that are not its own can be taken up for it by a person: those made under one other title, or those from before notes said their slice. The page offers it ("Take up the notes made under the title 'status poling'"), and before anything is sent shows what would be copied, by kind, story, who made it and when, and says that it is a copy. Then:

- Each note is written as a **new** note of this slice's, on the story it is shown under. The original stays where it is, exactly as it was: nothing a person does here removes, moves or rewrites a note that counts, or could count, for another slice.
- A copy keeps who made the original and when, and adds who took it up and on which day. Its time, for "the one written last", is the original's: taking up never makes an old plan newer than one the slice has made since.
- **An approval is never carried.** A plan taken up arrives unapproved, and the plan's section says "This plan was taken up by ... on ... from CLAIM-12, where it was approved by ... on ... . This copy is not approved: it needs its own approval."
- A plan or a specification is not copied when the slice already has one; both are shown, and a person chooses ("Use the plan on CLAIM-12 made under the title 'status poling'"). That is also a copy, still by whoever made the original; being the person's choice, it is then the one used, and the slice's earlier one stays where it is as the older of the two.
- A list (gate log, evidence, flag steps, decisions) is copied as a note beside the slice's own, and the two are read as one list from then on, each entry once.
- What has been copied is marked in the copy for good (`of`, in its line), so taking up twice adds nothing, and a taking up that failed part way is finished by doing it again. It is offered for as long as there is something to copy, whatever the slice has written since.
- **It is refused while any story in scope still carries the old title**, at offer time and again at the write: those notes are then the records of the slice of that title, not notes left behind. The page says which stories ("CLAIM-31 still carries that title: these are that slice's records, and nothing of them can be taken up here"). The same holds for choosing a plan made under another title.
- It is logged in this slice's gate log whatever happens, with how many were copied and how many were not and why ("... taken up as copies: 5 copied, 1 not copied (an approval is never carried)").

Choosing between two plans, or two specifications, that are both the slice's own writes the chosen one again where it is, still by whoever made it, so that it is the one written last.

**Pointers, and which tickets are read.** Whenever a note is written for a slice of several stories, each of its _other_ current stories is made to hold one small note of the kind `slice-pointer`, naming the title key and the stories known. It is not a record and holds none; it is written once for each story, and written again only when the stories it names have grown. Reading a slice's notes lists the comments of its current stories (at most 50), then of every story named by a note or a pointer found there that counts, and once more from those: at most five such stories, no further than two steps away. A story found that way is read whether or not it is in scope and whatever its status or title is now; its notes count by the title key they record, like any other. The page says: "CLAIM-12 is no longer shown as part of this slice; its notes are still read." A named story that is not there any more is said ("CLAIM-12 is named as part of this slice and could not be read: not found"). One the tracker refuses or fails on is said too, the page shows what could be read, and the slice's lists are not written until it can be read, since a list written without it would look whole and not be. When more stories are named than are read, the page says that some were not. No ticket is read because its title matches.

**Lists are unions.** The gate log, evidence (one note for each environment), the steps of the flag and release decisions are lists. What the slice holds is everything every counted note of the kind holds, each entry once, in the order of their times. A write puts the union, with the new entry, in the slice's own note on the story it is shown under, and leaves the other notes as they are. An entry of the gate log written for such a slice carries a short id (`[#3b4fb997]`, not shown on pages), so that the same entry read from two notes is one, and the same words in the same minute on two stories are two. At most 20 release decisions are kept in a slice's note; past that the oldest go, the release's page says how many have, and a decision on the pack in hand is not among those let go.

**A note that cannot be read** (typed over, or written by a newer version) is not written over, by any kind's writer, wherever it is, the story the slice is shown under included. Every note of a kind on a story is read, not only the oldest: the ones that read are used, and the one that does not is named with its story on the slice's page, the proof section, the plan and the specification. A write goes to the slice's own note beside it; with no note of its own yet, one is made beside the damaged one, and from then on that is the one read and replaced. If, for a list, what was written beside it still cannot be read back, the write is refused once, in plain words that name the story and say to repair or remove the note there. With `tracker.platformStories` off there is one note of a kind on a ticket, and a note that cannot be read refuses the write as it always did.

**A plan and a specification are one thing at a time.** The counted one written last is the slice's. A write replaces that note, where it is, when it is on a current story; with none, a new note is made on the story the slice is shown under. Where more than one story holds one and they differ, the page shows the newest, says the other is there (on which story, by whom, when), and a person can choose which is the slice's ("Use the plan on CLAIM-12"). An approval is a note of its own beside the plan it approves, known by that plan's hash, and is by whoever approved: approving one plan does not touch the approval of another, and choosing the older plan shows its own approval.

**A write says what it was made from.** Three things are sent with a write from a page, and each can refuse it with nothing written:

| What the write carries                                         | Refused when                                                                 | Said                                                                                                                                     |
| :------------------------------------------------------------- | :--------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------- |
| The slice's title key and stories, as the page showed them     | Either is different now (a story joined or left, the title was edited)       | `grouping_changed`: "The stories of this slice, or its title, changed after this page was read ..." with the slice as it is now          |
| For a plan: the hash and the story of the plan the page showed | The slice's plan is now another (someone kept a newer one, or chose another) | `plan_changed`: "The plan this was made from is no longer this slice's plan: another plan was kept, or chosen, since the page was read." |
| For a specification: its revision                              | It has been changed since                                                    | "The specification has changed since you opened it."                                                                                     |

A plan save for such a slice that does not say what it was made from is refused the same way when the slice holds a plan. The CLI and a build send no such thing; their writes are checked by the reading the writer itself makes.

**Before a write.** The story named is read (its type and title); then the stories are asked for, of the reading the boards hold when it was finished within the 10 seconds a board keeps it, and otherwise of a fresh one (bounded for moves and notes together: see [moves.md](moves.md)); then the notes of every story of the slice are read, to know which note may be replaced. Nothing is written when:

| What is found                                                                                 | Said                                                                          |
| :-------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------- |
| The key is a story of a slice shown under another key                                         | "... it is now shown under CLAIM-29." Refused before any lock is taken.       |
| The title just read does not put the story where the reading has it                           | "This slice is no longer what it was when this was asked for ..."             |
| The stories could not be read, or were read too often lately                                  | "Which stories make up this slice could not be read just now ..."             |
| More stories are in scope than are read (10,000)                                              | "... This will not pass by itself: narrow tracker.scope ..."                  |
| A platform's story that the reading does not hold                                             | "... it is not among the stories that are read ..."                           |
| A move holds one of the slice's stories                                                       | "This slice is being moved or written to by another request just now."        |
| The newest plan or specification is on a story that has left, and the lead holds an older one | "CLAIM-12 holds an older note of this kind, and the newest is on CLAIM-9 ..." |

From the reading of the notes to the end of the write the slice's stories are held by the same lock a move holds. Writes for one slice from this server go one after another. So do the lines of one slice's gate log, with the setting off as well: each is read and written only after the one before has finished, a line waits for its turn no longer than the gate log's short wait, and one whose turn did not come writes nothing and says so. The lock is in the server's memory; a build reporting evidence is another process and is ordered by reading back what it wrote ([release.md](release.md)).

**A gate-log line that could not be written.** The act it records stands. The answer carries a notice ("Recorded; its gate-log line could not be written: ..." with the reason: the slice was busy, the tracker took too long or refused, its turn did not come), the page the act was made on shows it (the slice's, the release's, a review's), the server logs it, and `rangefinder evidence report` prints it as a warning.

**Worked examples.** Each is a test against the stand-in for Jira (`packages/server/src/grouped-sequences.test.ts`). CLAIM-12 `[And] Status polling` and CLAIM-13 `[iOS] Status polling` are one slice, shown under CLAIM-12; its title key is `status polling`.

_The first review's three._

1. _The lead leaves scope and comes back._ The slice has a plan (approved), a specification, evidence, a flag step and a decision, all on CLAIM-12; CLAIM-13 holds a pointer. CLAIM-12 drops out of scope. The slice is now CLAIM-13 alone, with the same title key; its pointer names CLAIM-12, so CLAIM-12 is still read, everything is still shown, and the page says CLAIM-12 is no longer part of the slice and is still read. Work goes on under CLAIM-13. CLAIM-12 comes back: lists are the union of both stories; the plan shown is the newer one on CLAIM-13, and the page says an approved plan exists on CLAIM-12. A write of each kind then loses nothing.
2. _A story with records of its own is given a platform, and so joins the slice._ CLAIM-30 `Upload a photo` has a specification, an approved plan, evidence and a flag step, recorded under `=CLAIM-30`. It is retitled `[Web] Status polling`. None of its records is the slice's; the page says "CLAIM-30 holds ... made when CLAIM-30 was a slice of its own, with no platform in its title: not this slice's". Work on the slice is written beside them, also when the retitled story has the lowest number and so leads; its own notes are untouched.
3. _A specification that names a story the slice no longer has._ The specification was made under CLAIM-12 and its examples are `CLAIM-12-E1`. CLAIM-4 comes into scope and leads; the specification is edited where it is. Then CLAIM-12 leaves scope. Notes and pointers on the remaining stories name CLAIM-12, so it is still read: the specification is the slice's, still names CLAIM-12, its ids do not change, and the next edit makes a note on CLAIM-4 that carries all of it.

_The second review's five._

4. _C1: a story of another slice is retitled into this one._ CLAIM-30 and CLAIM-31 are the slice `upload a photo`, with records. CLAIM-30 is retitled `[Web] Status polling`. As a member or (were it CLAIM-3) as the lead, with CLAIM-12 in scope or out of it, it brings nothing: this slice shows exactly what it showed, the page says what CLAIM-30 holds and under which title, and `upload a photo` (now CLAIM-31 alone, whose pointer names CLAIM-30) still shows all of its own. Nothing of it can be taken up or chosen here while CLAIM-31 carries that title: the page says so, and a request to is refused.
5. _C2: a member is retitled away, records there, and is retitled back._ While CLAIM-13 is `[iOS] Export claims` it is a slice of its own under that title and what it records is that slice's. Retitled back, those notes are said and not counted; what it recorded under `status polling` before it left counts as it did.
6. _I1: the lead leaves, returns, and leaves a second time._ Every time, the slice shows the union of what both stories hold. Nothing depends on which story led when a note was written.
7. _I2: the lead leaves while another story joins._ CLAIM-12 leaves scope in the same moment that CLAIM-14 `[Web] Status polling` (or CLAIM-4, which then leads) enters it. CLAIM-13's pointer names CLAIM-12; everything is shown. The first write gives the new story a pointer of its own, so that CLAIM-13 may leave too.
8. _I3: records do not cross from one title to another._ Both stories are retitled `... Live status`: the slice under the new title has nothing, and work there is written beside the old notes; given the old title back, the slice shows exactly what it had. And when the stories of `upload a photo` are retitled to `status polling`, merging the two slices, each one's records stay apart: the merged slice shows the records made under `status polling` and the page names the others. Since no story carries `upload a photo` any more, the page offers to take those notes up, as copies; until a person does, nothing of them is this slice's.

_And two more._

9. _A title edited across all the stories._ The stories were titled `Status poling`; the typo is fixed on both. The title key changes, so no note counts, and the page says so and offers one act: "This slice's stories hold notes made under the title 'status poling' that have not been taken up. Taking them up copies them for this slice and leaves the originals where they are." A person presses "Take up the notes made under the title 'status poling'", sees what would be copied, and confirms. Each note is copied for the slice, by whoever made it and with its own time; the originals are byte for byte where they were; the approval is not carried, so the plan needs approving again, and the plan's section says who had approved the original. If the slice has written under the new title meanwhile, the offer is still there, and what is taken up joins what was written: lists are read as one, and a plan the slice made after the fix stays its plan. Rangefinder cannot tell a typo put right from two stories moved to another piece of work (example 8): that is why it is a person's act, and why it only ever copies.
10. _A lead that left before any pointer existed._ A slice last written to by an earlier version has notes on CLAIM-12 and nothing on CLAIM-13. CLAIM-12 leaves scope. The slice is CLAIM-13, which holds nothing that says where to look: what is on CLAIM-12 is not read. The page of a slice with no notes at all, or shown from one story that nothing ties to another, says "Nothing on this slice's stories names any other story. If it was shown under another story before, earlier records may be on a story that is no longer in view", for as long as that may be true (a write under CLAIM-13 does not end it), and `rangefinder evidence report` says the same. When CLAIM-12 returns its notes count again, and the next write leaves the pointer that was missing.
11. _A title used again._ CLAIM-12 `[And] Status polling` was released in March. In November someone creates CLAIM-13 `[iOS] Status polling` for new work. The two are one slice by their title, and CLAIM-12's records are read as the slice's. Rangefinder does not split them: it says "CLAIM-12 has the same title and was finished on 2026-02-28: its records are being read as this slice's. If this is new work, give it a different title." It says so when a story is released while another has not been started, or when a story's notes for the slice are older than the creation of the slice's newest story by more than `tracker.platformStories.reusedTitleDays` (60 unless set).

**What cannot be kept stable, said plainly.**

- **The slice's key.** It is the lowest number among the stories _read_, and changes in every case listed under "The lead can change". Rangefinder does not search for stories with the same title outside the scope.
- **Example 10.** Records on a story that left scope before any pointer was written are out of sight until it returns. This cannot arise for a slice that has been written to by this version while the story was in scope.
- **More than five stories that have left**, or a chain of departures longer than two steps: the stories beyond are not read, and the page says some were not.
- **Example ids without a specification.** Such a slice takes its examples, and their ids, from the description of the story it is shown under, so they change when that story does. The page and `rangefinder evidence report` say so, and evidence and a plan recorded under the old ids are kept and said to match no longer. With a specification the ids are the specification's, and the specification is found after the lead leaves, so they stay.
- **A title used again for new work** (example 11) puts the new stories with the old ones and reads the old records as the slice's. Nothing but time tells them apart, so it is said and not acted on: give new work a title of its own.
- **Stale pointers and originals.** A pointer written under a title the stories no longer have is left where it is, and so is every note that was taken up: the copy is the slice's, the original stays. They hold nothing that is read.

**Who can change what.** Two kinds of people, neither new:

- **Anyone who may edit a story's title in Jira** decides which slice it is a story of, and so which notes count: retitling every story of a slice stops its notes counting and raises the offer to take them up (which a signed-in person then has to accept, by name, and which only copies). That is the same power over a slice as before this setting, when the title decided which stories were shown as one.
- **Anyone who may edit Rangefinder's own comments** (a Jira administrator, or the account itself) can edit a note's `rangefinder-stories` line or a pointer, and so make a note count for a slice it was not made for, stop one counting, send the reading to another story, or mark a note as already taken up. That is the same trust as before: such a person could always edit a note's words, an approval among them. A comment by any other account is not read as a note, whatever it says.

**Switching the setting off, and on again.** With `tracker.platformStories` off every story is a slice by itself and holds one note of a kind. A note that records the title of a slice of platform stories is then **neither read nor written over**: a note written with the setting off goes beside it. So nothing is destroyed by switching it off; what was recorded for a slice of several stories is out of sight until it is switched on again, when it counts as before, and what was written meanwhile (with no line) is offered to be taken up. A note that records the story's own key (`=CLAIM-20`) is the story's note either way.

**The tasks of an approved plan** are created under the story of the platform that has each task's repo, once the person approving has seen where each goes and confirmed it: see "Tasks by repo". Without that confirmation (from the command line, or an approval that does not say where each task goes) no sub-task is created; the plan can still be kept, checked and approved, and the approval is recorded with the words "No task was created: this slice is shown from several stories, one for each platform, and a task is created for it only once a person has seen which story each task goes under and confirmed it, on the slice's page. The plan can still be kept, checked and approved here." A platform's story with no sibling is a slice of one and gets its tasks as any story does; for this the stories are read afresh, so a sibling made a moment ago is seen.

**What it costs.** Counted against the stand-in for Jira, for a slice of two stories:

- **A slice's page** asks for the slice, its plan, its proof, its specification and its gate log at once: 17 requests in all, of which **two** are listings of comments (one for each story) and one is the reading of the stories. A reading of a slice's notes is held for two seconds and shared by everything the page asks for; a write drops it. A story that has left and is still read costs one listing more.
- **The first write of a note** for the slice: 8 requests, two of them listings and two of them writes (the note, and the pointer on the other story). **Every later write**: 5 requests, two listings and one write; the pointer is there and is left alone.
- **One person recording one result on the page**: 23 requests, 14 of them listings and two of them writes (the evidence, and its line in the gate log): the page's own reading, the reading that says which note may be replaced, the write, the reading back, and the same again for the gate log, each over both stories.
- **The boards.** The Upstream and Release boards and the list of slices read no notes. (Ticking "Show why each is here" on the Upstream board is a request of its own, which reads the `position-why` note of at most 30 slices: [board.md](board.md). Ticking "Show tier and needed-by" reads the `slice-card` note of the same slices, and with both ticked one listing of each ticket's comments serves both: [slicing.md](slicing.md).) The roadmap reads those two notes of each slice in Now and Next from one listing, and the `rough-count` note of each feature in Later; a feature's page reads its `rough-count` and `fund` notes. A slice's page also asks why the slice is where it is, one request more than the 17 above; what it costs Jira beyond the readings already made has not been counted. The Team board, with the Specify module on, reads each slice's specification for its examples: one listing of comments for each story of each slice it shows (two slices of two stories and one story on its own: five listings), held for two seconds like any other reading of a slice's notes. With Specify off it reads none. **A release's page** asks once which slice each of its story tickets is, then reads each slice once (at most 30 slices, however many of their stories carry the release). A platform's story that carries the release and is not among the stories read costs one listing of its comments (at most 20 such stories), to find the slice whose notes name it. A pack is identified with each such slice put as its title, so a lead leaving scope does not make a decision recorded on it stale.
- At most 6 fresh readings of the stories are made in a minute for the whole deployment (a tenth of `tracker.moves.perMinute`, at least six); past that a write is refused, not made by an old reading.

`rangefinder check` says the rules in short when the setting is on.

## Writing to Jira

Off by default. With `tracker.writes.enabled` left out or `false`, no write code is built at all: asking for the writer fails with an error naming `tracker.writes.enabled`.

Set `"writes": { "enabled": true }` under `tracker` to allow two things, each only when a person asks for it, one at a time:

1. **A note on a slice.** The result of a plan check is left as one comment on the story. Asking again replaces the body of that comment instead of adding another. The comment ends with a line such as `rangefinder:plan-check`; that line is how it is found again, so leave it in place. A note is at most 30,000 characters; a longer one is refused, not cut.
2. **The tasks of an approved plan.** Each is created under the story as an issue of the task type, with the label `rf-task-<id>` carrying the plan's task id, and `repo:<repo>` (your `tracker.repoLabelPrefix`) when the plan names a repo. A task already there for an id is reported and left exactly as it is, so asking twice creates nothing twice. At most 50 tasks at a time. A summary is one line of at most 255 characters.

A task created from a plan also carries the label `risk-low`, `risk-medium` or `risk-high`: the tier the plan gave it ([plan-check.md](plan-check.md)). It is read back from a task's labels and shown on the Team board (high only) and in the slice's task list. A task with none of the three carries no tier; with two, the higher is shown. Nobody has to add the label by hand, and a team may: it is one of those three words and nothing else. Its description says the tier and its reason, the reviewer named at approval, whether it is dark and behind which flag, how it is verified, any change to stored data with its rollback, and any step made by hand at deployment. A task that already exists is never rewritten, so a task made before this version has neither.

**Signed notes.** With `tracker.noteSigning` set (the NAME of a secret holding a signing key; off until an admin turns it on under Settings), each note carries one more line above its marker, `rangefinder-sig: v1 <key id> <signature>`, and the slice's page says whether each note is still as Rangefinder wrote it. It changes nothing else about the note and is advice only. A person's own gate comment is not signed. See [signed-notes.md](signed-notes.md); the shapes are from memory like the rest of this section, and the one that matters is that Jira stores a note's text back as given.

What it cannot do, because the writer has no code for it: move a ticket, set or change a status, assign anyone, edit a description or a summary, or delete anything. (Moving work is a separate thing, done as each person with their own account and never with this one: [moves.md](moves.md).) A new task starts in whatever status your workflow gives a new issue.

Everything written is plain text. A name with an `@`, a web address or markup in a plan arrives in Jira as those characters: nobody is notified and no link is made.

The account now needs more than read access: permission to add comments, to edit its own comments, and to create issues of the task type in the project. It needs no permission to transition, assign or delete, and is best not given them. `tracker.repoLabelPrefix` must not contain a space when writes are on, since a Jira label cannot hold one.

Things to know:

- **Do not remove the `rf-task-` labels.** They are the only record of which task was made for which plan task. Without one, the next run creates that task again.
- **Only Rangefinder's own note is ever replaced.** A comment counts as the note when its last line is the marker line and it was written by the account Rangefinder uses. Someone else's comment is never touched, whatever it contains.
- **Only the configured project,** and only issues of the slice type, are written to. Anything else is treated as not found and Jira is not asked.
- **With `tracker.platformStories`,** every note carries a line recording its slice's title key and stories, a note counts only for the slice whose title key it records, the other stories of a slice each hold one pointer note, and a task of an approved plan is created under the story of its platform once a person has confirmed where each goes: see "Tasks by repo" and "Notes on a slice shown from several stories".
- **If Jira fails part of the way through creating tasks,** the ones made stay, and the next run creates only the rest.
- A story with more than 5,000 comments cannot be given a note: Rangefinder stops looking and says so, so that it never adds a second one by mistake.

**Reading a note back.** Rangefinder also reads its own notes, to show a slice's plan and who approved which version. This is part of reading, so it works with writes switched off, and it makes two kinds of request, both GET: which account it is (asked once) and the story's comments. The same rule decides which comment is the note: written by Rangefinder's account, with the marker line last; where there are several, the oldest. Anyone else's comment is ignored even if it ends with that line. What comes back is the note's words without the last two lines Rangefinder added (who it was recorded for, and the marker); if someone has edited the comment by hand it is read as it now stands, and cut at 30,000 characters. A story with more than 5,000 comments cannot be read for a note: Rangefinder says it could not look, and does not report that there is none. That Jira hands back a comment's blank lines and the spaces at the ends of its lines exactly as they were sent is an assumption, like the comment shapes themselves, not yet checked against a real site.

The requests it makes, and no others: ask which account it is; read the story's type and its list of sub-tasks (with `tracker.platformStories`, its title too); read a sub-task's labels; list, add and edit comments on the story; search; create an issue.

## Authoring

`tracker.authoring.enabled` (default **false**; absent means off) lets a signed-in person create a feature, and create, edit and delete slices, from Rangefinder. With it off there is no code path that can write a feature or a slice, and no page offers to.

```yaml
tracker:
  moves:
    enabled: true # authoring needs this: it uses the same per-person connection
  authoring:
    enabled: true
```

- **As the person, never a shared account.** Every write is made with the signed-in person's own Jira credential, the one they connected for moves (or, for one person on their own machine, `moves.useConfiguredAccount`). The account in `auth` is never used to write a feature or a slice. Jira therefore shows who made each one, and refuses what that person may not do. Authoring cannot be switched on without `tracker.moves.enabled`.
- **A feature** is an issue of `tracker.issueTypes.feature` in `projectKey`, with the title given.
- **A slice** is an issue of `tracker.issueTypes.slice` (Story by default) with the feature as its `parent`. Its description holds the one-line outcome. It also gets **the feature's Owning team** (the field `tracker.owningTeamField` names), copied as it stands, so the new slice does not drop off a board that shows one team's work. A feature with no Owning team gives the slice none; set it in Jira.
- **Titles** are trimmed. An empty or blank title, a title with a line break, and a title over 255 characters (Jira's limit) are refused before any request is made. The outcome must be one non-empty line.
- **Editing** changes only the summary and the description of an issue of a slice type. Nothing else is sent.
- **Deleting** needs the slice's key typed again (`confirmKey` must equal the key exactly), and Rangefinder reads the issue first: anything that is not a slice-type issue is refused, as is a slice that has sub-tasks (Rangefinder never asks Jira to delete them with it). A deleted issue is gone from Jira.
- **Refusals** are plain: Jira answering 403 is "your account may not do this", a 400 (a required field the project asks for beyond a title) is "needs more than a title: create it in Jira", a 401 asks the person to connect again. Each act is one write, so a refusal leaves nothing behind. What Jira wrote, and every credential, are never shown or logged.
- **The routes** (all signed-in only, JSON sent as JSON, refused from a page of another site, and **404 when authoring is off**; `GET /api/me` carries `authoring: true` only when it is on, so a page shows the forms only then). Each act is made with the person's own connection and counts against `tracker.moves.perMinute`, like a move:
  - `POST /api/features` `{ title, clientToken }` answers `{ key }`.
  - `POST /api/features/:key/slices` `{ title, outcome, clientToken }` answers `{ key }`.
  - `PATCH /api/slices/:key` `{ title?, outcome? }` (at least one) answers `{ key }`.
  - `DELETE /api/slices/:key` `{ confirmKey }` answers `{ key }`; `confirmKey` must equal the key in the address, or nothing is asked of Jira.
  - `POST /api/features/:key/slices/order` `{ key, before }` or `{ key, after }` answers `{ key }`: puts a slice just before or after another in the tracker's rank, as the person, counted like a move. Both slices must belong to the feature in the address, or it is refused (409, `not_in_feature`, in plain words) before the tracker is asked. A feature's page (`GET /api/features/:key/slicing`) also says the feature's `owningTeam` where the tracker has one, which the Add a slice form shows.
  - A refusal is a 4xx (409 when the person has no connection or must connect again, 429 past the bound) with `{ error, code, reason }`: `code` is one of the refusals above (or `not_connected`, `too_many_requests`, `jira_unavailable`) and `reason` is a sentence of our own for the person to read, never Jira's words. A title or outcome that cannot be used is refused (400) before any request is made, and does not use up one of the person's acts.
  - **A repeat is not a second issue.** Creating takes a `clientToken` the page makes once for each form it opens. The same token by the same person for the same act within 60 seconds is answered with the first answer and makes no second request to Jira, including two submits at the same moment. An act that was refused is forgotten, so it may be tried again with the same token. The memory is in the server's process: a restart forgets it.
- **Try it with no Jira:** `config/demo.authoring.yaml` is the demo with moves (on the one local person's account) and authoring on, over the sample data held in memory. Run `rangefinder serve --config config/demo.authoring.yaml`: the Upstream and Slices pages then have a "New feature" button, and a feature's page lists its slices in a table and has an "Add a slice" form. Nothing leaves the machine.
- **Not yet proved:** like every write here, the shapes are from memory of Jira Cloud's v3 API (`POST /rest/api/3/issue` with `parent` and the team field as `{ "id": ... }`, `PUT` of `summary` and an ADF `description`, `DELETE /rest/api/3/issue/{key}` refusing an issue with sub-tasks) and unverified against a real site. Try it first on a test project. A team field of another shape than an `id` option, or a project that requires other fields on create, will be refused as above.

## Incidents and toil items

Where `tracker.incidents` or `tracker.toil` is set ([configuration.md](configuration.md)) and `modules.operate` is on ([operate.md](operate.md)):

- **One incident or toil item is read by its key in one request** (its type, labels, status, team, and when it was made and last changed), and is one only by the same decision the lists go by. Its note is read from one listing of its comments: only a comment by the account in `tracker.auth` that ends with the marker.
- **Two kinds of note are written on these tickets and nowhere else**, with `tracker.writes.enabled`: `incident-left-behind` on an incident, `toil-occurrences` on a toil item. One comment for each, replaced in place as it grows, by the account in `tracker.auth` for the person named. Before each write the ticket is read (its type and labels): a ticket that is not an incident or a toil item is never written on this way. So that account needs to see and comment on those tickets.
- **Moving an incident** (with `tracker.moves`) is made as the person, like any move: a transition to a status of the stage asked for. An incident may be moved to any stage its workflow reaches; a story labelled as an incident is moved as an incident, never as a slice (no stage labels, no stories moved with it). A toil item is not moved from Rangefinder. The person's gate comment and gate note are their own comments on the incident.
- **Not yet proved:** that a comment added to a ticket changes its `updated` time, which is what puts a toil item that happened again among the 40 the Toil page reads; and that `created` is given for these tickets.

## Not yet proved

The adapter is tested against a stand-in for Jira's API built from Jira's documented shapes. Reading rank is from memory of Jira Cloud and unverified against a real site: that `GET /rest/api/3/field` answers with one list of every field, each with an `id` and a `schema.custom`; that the rank field's custom type is `com.pyxis.greenhopper.jira:gh-lexo-rank` and that a site has one such field; that a search asked for that field returns the rank as a plain string such as `0|i0007b:`; that a smaller string is a higher place across the whole project (LexoRank's leading bucket number changes while a site rebalances its ranks; a list with ranks in two buckets is shown in key order, but that every rank of a site not rebalancing is in one bucket and of one length is itself assumed); and that **a search naming a field the site lacks is ignored by Jira** and answered without it. If Jira refuses such a search instead, a wrong `tracker.rankField` would fail every list of slices, not only lose the order: the cause would then be among the check's tracker problems, and removing the setting is the way back. The practical test: run `check` and read its "Rank:" line; then open the Upstream board beside the Jira backlog and compare the order of the slices, including one `tracker.platformStories` slice that has a released story (it should stand where its unreleased stories stand in the backlog, not where the released one did). It has not yet been run against a real Jira site. The write requests (comments and creating issues) are written from memory of Jira Cloud's v3 API and are likewise unverified: try them first on a test project. Jira's search can lag a few seconds behind a write, so before creating tasks Rangefinder also reads the story's own list of sub-tasks, which does not lag; that this list is immediately up to date on your site is an assumption to check. Whether your task type can be created under a story with `parent` depends on your project's issue type scheme. The blocker shapes are from memory of Jira Cloud and unverified against a real site: that `issuelinks` entries carry `type.inward` and an `inwardIssue` with `fields.summary` and `fields.status.statusCategory.key`, that the blocking issue is the `inwardIssue` on the blocked one, that search returns `issuelinks` when asked for the field, and that the Flagged field is empty (null or an empty list) when the flag is off. If a blocked issue shows no blocker, compare one issue's raw `issuelinks` with this and tell us. For recently released slices: that `updated >= "-14d"` is accepted in a query and means fourteen days back from now, and that `status IN (...)` is rejected or not for a status the site lacks, are from memory of JQL and unverified. For defects: that the standard defect type is named "Bug" and that a query naming an issue type the site lacks is refused with a 400 (the check's fix assumes so); that the `priority` field comes back as an object with a `name`, and is null when unset; that Jira's default priority names are Highest, High, Medium, Low and Lowest on your site (older and customised sites differ, so check `urgentPriorities` against the names your site shows); that a search for an issue type that is a sub-task type returns those sub-tasks (so that the adapter can say the type is the wrong one); that `issuetype.subtask` is `true` on a sub-task type; and that a defect's parent epic comes back in `parent` with its issue type, as a story's does. None of this has been run against a real site: after setting `tracker.defects`, run `check`, read its "Read N defects" line, and compare the two rows on the Team board with a Jira filter of the same issue type. Known unknowns for reading: whether your site rejects a query naming a status or issue type it does not have (this now matters for `ignoreStatuses` as it already did for the released statuses), and the exact shape of your team field. The first run of the check above against the trial project is that test; expect to adjust the status map, and tell us if the team field's shape is not understood.

## History, for reporting

Only with `modules.reporting` on ([reporting.md](reporting.md)). The flow measures are worked out from the changelog of the project's stories, and of its defects where `tracker.defects` is set: when each entered each status, read through `tracker.statusMap` and `tracker.stageLabels` like everything else. Only the status and labels of a change are asked for, never who made it. The reading is bounded (at most 300 tickets for each of four searches, and their changes a hundred tickets at a time) and held for five minutes.

- A status is matched by its id where the change gives one, so a status renamed since is still mapped; `tracker.statusMap` may also list a former name.
- A ticket that stands in a status with no stage is left out and named. One with such a status in its past is kept from the first stage known after it. Neither is ever guessed.
- A status in `tracker.blockedStatuses` is not a stage in the history: the ticket keeps the stage it had, and the blocked time is recorded.
- Without `tracker.defects`, defects are not read, and everything about defects says "n/a: this tracker reads no defects", never 0.

What is asked of Jira, and what is assumed about its answers without having been checked against a real site, is in [reporting.md](reporting.md), "What is assumed about Jira".

## Features on the Upstream board

The Upstream board draws a feature (an epic) as a card in Proposed, Selected or Sliced. Its stage is the epic's status mapped through `tracker.statusMap`, refined by a label only where `tracker.stageLabels` is set. Features are read once, in the one list of open epics the board already asks for: the board's cost against the stand-in for Jira went from 5 requests to 7: one search for the open epics and one for the stories under them, however many features there are. Where `tracker.stageLabels` is set the `labels` field is added to that same list; nothing else is asked for.
