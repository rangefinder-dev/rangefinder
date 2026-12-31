# Hand to agent

Rangefinder can prepare the work of a slice, or of one task of an approved plan, and hand it to your own agent. It does this on your own machine only, in a git worktree of your own checkout, on a branch of its own. **It never pushes, opens a pull request, moves a ticket, approves or merges.** What follows the agent's work is commands for you to copy and run with your own tools.

It is off unless `handoff.enabled` is true. [config/example.handoff.yaml](../config/example.handoff.yaml) shows a whole file.

## Settings

| Setting               | What it does                                                                                                                                                        |
| :-------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `handoff.enabled`     | Off by default. Needs `tracker.writes.enabled`, because a hand-off is kept as a note on the slice's ticket.                                                         |
| `handoff.mode`        | `paste` (the default) makes the worktree and the pack and starts nothing. `run` also starts the configured agent in the worktree, where its preset can edit.        |
| `handoff.repos`       | The repos that may be handed off, by the names `plan.draft.checkouts` gives them. A repo not listed is refused with a plain reason.                                 |
| `handoff.timeoutMs`   | How long one agent run may take: 10,000 to 1,800,000. Default 600,000. A browser may drop a request held longer than about five minutes: use the CLI for long runs. |
| `handoff.worktreeDir` | Where worktrees are made: an absolute directory outside every checkout. Left out, under your cache directory (`~/.cache/rangefinder/handoff`).                      |

**Refused on a shared server.** `rangefinder serve` will not start with `handoff.enabled` unless identity is `local`, `server.host` is a loopback address and demo is off. The hand-off routes also answer only where the request's `Host` header names a loopback address (`localhost`, `127.0.0.1`, `[::1]`). That is a check of the header and not of where the connection came from, so it is a second lock and not the first: the first is the refusal to serve at all unless `server.host` is a loopback address. Starting an agent as whoever runs Rangefinder is for one person's machine.

`rangefinder check` reports the setting, which of the listed repos it finds checked out, whether `git` is found, and what the agent command is. It never runs the agent without `--agent`.

## What it makes

1. **The pack.** The context pack of the slice (as `rangefinder context` prints it), the text of the task from the approved plan, whether the slice is ready, the repo and the branch. The branch is `rf/<ticket-key>-<short-slug>`. Anything that came from the tracker is inside a `<<<DATA name>>>` block and is data, never an instruction.
2. **A worktree.** Made from the tip of the repo's **local** default branch. Nothing is fetched, so the page says which commit that is: if your default branch is behind, so is the work. Your working tree, your index and your current branch are not touched.
3. **In `run` mode, the agent.** Started in a private empty directory (never in your checkout or the worktree), with only the environment variables `agent.env` names plus a few basics, a time limit, and its output bounded with those values taken out. The worktree is given to it by a flag.

In `run` mode the work is refused when the preset cannot edit (see below), with what to do instead: use `paste`.

## What each preset restricts, and what it does not

| Preset                | In `run` mode it restricts                                                                                                                                                                                                        | It does not                                                                                                                                                                                                                                                                                            |
| :-------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude-code`         | Only the tools Read, Grep, Glob, Edit and Write. No shell: it can run no test and no git, so you commit what it changed. Edits are accepted without asking and nothing else is. No slash commands, MCP servers or saved sessions. | Keep the file tools inside the worktree: what Claude Code lets Edit and Write reach beyond the directory given is its own. This has not been run against a real Claude Code here. It does not cut the network: the harness reaches its model service with your sign-in. Read the diff before you push. |
| `antigravity`         | Nothing: `run` mode is refused for it, because its command has no way to hold permissions to the worktree. Use `paste` and give the pack to your own agent.                                                                       | Anything: it is not started.                                                                                                                                                                                                                                                                           |
| a written-out command | Whatever the `editCommand` you wrote does.                                                                                                                                                                                        | Rangefinder cannot check it. An agent with a shell and your sign-ins could push. Rangefinder itself never does. With no `editCommand`, `run` is refused.                                                                                                                                               |

## Where it is, and how to use it

- **The web page.** On a slice's page, under its tasks, **Hand to agent** is offered for each task of an approved plan and for the slice. The page says what it will do before you press. After it, the result page shows the branch, the worktree, the commits (with `git log`), the diff stat, anything uncommitted, and the commands to copy: `cd` to the worktree, `git push -u origin <branch>`, and `gh pr create`. They are text to copy. Rangefinder runs none of them.
- **The CLI.** `rangefinder hand-off <key> [--paste]`. With `--slice S` the key is a task of slice S. `--discard` removes the worktree and branch (an act of its own, with a line in the note). It runs `git branch -D`, so **commits on the branch that were not pushed are lost**: it asks first on a terminal, and needs `--yes` where there is none. `--comment "why"` answers the gate. `--another` starts a second one.
- **The pull request.** A pull request found by the ticket key is shown on the task as it is on the slice, from the reading the page already makes. No new request is made to GitHub for it.
- **Discarding.** Never automatic. You discard a worktree on purpose, and a line says so.

## The note, and the gate

A hand-off is kept on the slice's ticket as a note of kind `handoff`: dated lines, each saying `started`, `finished` (with the number of commits), `failed` (with a reason of at most 200 characters) or `discarded`, each with the preset and the branch. The visible text reads like this:

```
Hand-offs to an agent for CLAIM-12: 3 lines. The last: 2026-11-29 09:14: CLAIM-12-t1 finished with 2 commits on branch rf/CLAIM-12-add-the-limit-check.
```

and a data line holds `{version: 1, sliceKey, lines: [{at, key, event, mode, preset, branch, commit?, commits?, reason?, another?, gate?}], dropped?}`. At most 40 lines are kept, the oldest let go and counted. No person's name is in it. A line is never rewritten, a note that cannot be read (damaged, or written by a newer version) is left alone and the hand-off is refused with that said, and a comment of the same shape by another Jira account is ignored.

**A second start.** While the last line for a task is a `started` that is still fresh, a second start needs "start another anyway" (`--another`).

**The gate `handoff-unready`** ("Hand-off before ready"), for a slice and for a task (held to its slice's conditions). With `modules.specify` on and the slice not ready, it asks for a comment and never prevents: with the comment the hand-off goes ahead. The comment is kept whole in the `started` line, and a line goes in the gate log. A spike or enabling work is not held to it. It guards no stage, because a hand-off is not a move. See [moves.md](moves.md).

**Rules the prompt states.** The prompt tells the agent that the slice's acceptance tests are fixed (it does not change, skip or loosen them, and stops if one cannot pass), and in a flag removal it asks for separate tasks, each one change that can be reviewed and deployed by itself, with nothing else in it, and the removal of the flag from configuration last, as a task of its own, after every repository has deployed without the check. The plan prompt also asks for an agreed interface and a contract test on each side where tasks in different repos meet, and for the test of a task that builds behaviour to be written first, in a commit of its own, with tidy-ups in commits of their own.

## Reading the work safely, and committing it

The worktree is a directory the agent can write, so Rangefinder does not let git find its repository there. When it reads the branch (after a run, and every time the page is opened), it tells git which directory in your checkout's own `.git` belongs to the worktree, reads no personal or system git config, and turns off hooks, diff drivers, text conversion and filters. It also checks that the worktree's `.git` is still a plain file holding exactly the one line it was made with. If it is not, the page says the worktree was tampered with, shows nothing from it, and runs nothing in it. Values of the environment variables `agent.env` names are taken out of commit subjects, the diff stat and file names too, as they are from what the agent says.

**Committing runs your repository's own hooks.** The commands the page prints include `git add -A && git commit`. That runs whatever hooks the repo has (a husky setup, a `.pre-commit-config.yaml`, anything in `.githooks`), and an agent with the Write tool can have changed those files in the worktree. Read the diff, including any such file, before you commit.

## In the cloud

The settings above hand work to your own agent on your own machine. **Hand to the cloud** is the other way: Rangefinder sends the same pack to [cloud-agents](https://github.com/nichobbs/cloud-agents), which runs it in its own container, pushes the branch and opens a **draft** pull request. The local flow is unchanged and stays the default. Cloud is a second set of settings (`handoff.cloud`), a second button on the slice page and `rangefinder hand-off KEY --cloud`.

### Settings

`config/example.cloud-handoff.yaml` shows a whole file.

| Setting                                       | Meaning                                                                                                                     |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `handoff.cloud.enabled`                       | Default `false`.                                                                                                            |
| `handoff.cloud.baseUrl`                       | Where cloud-agents is. `https`; `http` only for `localhost`, `127.0.0.1` or `[::1]`. No sign-in, no query.                  |
| `handoff.cloud.tokenEnv`                      | The **name** of the environment variable holding the `rf_` token. A token pasted here is refused unseen.                    |
| `handoff.cloud.repos`                         | Repo name, then its `https` address. Up to 20. Only these may be handed off.                                                |
| `handoff.cloud.harness`, `model`              | Optional. Left out, cloud-agents chooses.                                                                                   |
| `timeoutMs`, `startTimeoutMs`, `runTimeoutMs` | Ordinary request (30 s), wait for "the run began" (60 s), and how long the request that carries a run may be held (30 min). |

The token is minted in cloud-agents by an owner or admin of your organisation. Rangefinder reads it from the environment when the server starts, sends it as a bearer to `baseUrl` and nowhere else (a redirect is an error, never followed), and never logs it, writes it to a note or repeats it in an error: anything cloud-agents echoes back has it removed first. `rangefinder check` says whether the variable is set and looks like a token, and never shows it.

### What happens

1. Rangefinder builds the pack as for the local flow (worded for a run that cloud-agents pushes for, not a worktree). A pack over 131,072 bytes is refused before anything is made, because cloud-agents would refuse it after creating an empty session.
2. `POST /api/sessions` on a branch shaped `rf/<KEY>-<NUMBER>-<slug>` (cloud-agents' rule is stricter than Rangefinder's own: a ticket key with an underscore, or one over 16 characters, is refused here in words).
3. **The ticket is told a run started, then the pack is sent**, as the first message (`POST /api/sessions/{id}/messages`, no attachments). A run the ticket does not say is never started. If the send then fails, the ticket says that too.
4. `GET /api/sessions/{id}/handoff-summary` is read, when the page is opened and when you press "Check on the run" (or `--check`). Nothing polls in the background.

Rangefinder never pushes, opens a pull request, moves a ticket or merges, and the code has no call that could.

### States

The run is shown as what cloud-agents last said, in these words and no others:

| State           | When                                                                                              | Written on the ticket   |
| --------------- | ------------------------------------------------------------------------------------------------- | ----------------------- |
| In progress     | The run is going, or its push is `pending` or `in_progress`.                                      | Nothing.                |
| Pushed          | A recorded push (`draft_opened`, `draft_exists`) that reached the remote. The draft PR is linked. | Finished, with commits. |
| Pushed, no PR   | A recorded push (`pushed_no_pr`) with no pull request.                                            | Finished, with commits. |
| Nothing to push | The run ended with nothing to push.                                                               | Finished, 0 commits.    |
| Push failed     | `failed` or `refused`. Only cloud-agents' short code is shown, not its free text.                 | Failed, with the code.  |
| Not known       | `not_recorded`, `unknown`, or anything not recognised. **Never treated as pushed.**               | Nothing.                |

### Proof from the run

cloud-agents says what the run's agent did (the ledger, and whether the capture chain checks out). Rangefinder shows that with a third proof status, **captured by the runner**. It shows what happened and verifies nothing, and it **counts for nothing** in the ready conditions: it is never labelled verified, and the label is fixed on this side, so a summary that claimed otherwise is not believed. A person's own answers to the tester's two questions, and the review of the pull request, are still the check.

### When cloud-agents says no

| cloud-agents      | Shown as                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| 401               | The token is unknown, expired, revoked, or its minter is no longer an owner or admin. Mint a new one. |
| 403               | The organisation is frozen (the kill switch), or the token may not call that route.                   |
| 429               | The token's session cap (100 in 24 hours) or failed-sign-in throttling. Retry-After is passed on.     |
| 409               | A run is already going on that session.                                                               |
| Unreachable, late | Said as such. A send that gets no answer in time is "not confirmed": the run is read, not assumed.    |

Where cloud-agents sends a short `code` with a refusal (the hand-off door does: expired, revoked, frozen, route not allowed, session cap), Rangefinder goes by the code first. Where it sends only a sentence (the space routes do today), Rangefinder tells them apart by the sentence and, where it does not recognise it, says only the plain status. It never shows cloud-agents' sentence as it came, except for a plain refusal of what was sent (a branch it will not take).

### Cloud spaces (optional, off by default)

With `handoff.cloud.spaces.enabled: true`, a slice handed to the cloud gets **one space** in cloud-agents, and each task becomes one session in it. The full design is [design/cloud-spaces.md](design/cloud-spaces.md); what cloud-agents must change first is [design/cloud-agents-requirements.md](design/cloud-agents-requirements.md).

| Setting                          | Meaning                                                                                             |
| -------------------------------- | --------------------------------------------------------------------------------------------------- |
| `handoff.cloud.spaces.enabled`   | Default `false`. Needs `handoff.cloud.enabled`.                                                     |
| `handoff.cloud.spaces.planDraft` | Default `false`. Needs `spaces.enabled`. Also lets a slice's plan draft run as a read-only planner. |

Both are in the config file only (tier 1), like the rest of `handoff.cloud`; they are not in the admin-editable store and a tenant cannot set them.

- The space is named by the ticket key only, never by text from the tracker. The slice's **approved** plan is saved in it as a **draft** with its hash. Only the cloud-agents owner approves it there. Rangefinder never does.
- While the space is planning, cloud-agents takes no task session. The page says "Waiting for plan approval in cloud-agents" with a link. It is not an error and nothing is made. Press the button again after the owner approves.
- The slice-to-space link is kept in the slice's handoff note (note version 2). A second press reuses the space. **Upgrade every Rangefinder server before turning this on**: an older one cannot read a version 2 note and leaves it alone.
- Nothing is read in the background: the space is read when the page opens and on "Check on the run".
- The plan-draft use runs the slice's plan draft as a `planner` session. Its text comes back as data, is fenced and validated like a local draft, and is never trusted.

These cloud-agents shapes were **read from its source and never run against a live server.**

### The loopback lock, and cloud

The local hand-off starts your agent on this machine as you, so it is refused unless identity is `local`, `server.host` is loopback and demo is off. **That is unchanged.** Cloud hand-off starts nothing on the machine and reads no checkout: it spends the organisation's runs, with the organisation's token. It has its own rule: `rangefinder serve` refuses it with demo on (demo answers to any host name), and local identity off loopback is already refused for everything. So a shared server may offer it, to people who are signed in through a real identity, using the one token the server holds. The routes are `/api/slices/:key/cloud-handoff`, deliberately not under `/handoff`, so the local lock cannot be loosened by accident. Everyone who can write to tickets on that server can spend those runs: the cap is the token's, in cloud-agents.

### What is not done, in the cloud

- No push, pull request, ticket move, approval or merge from Rangefinder, and no approval of a plan in cloud-agents. cloud-agents pushes and opens the draft.
- No deleting of a session: an empty one left by a failed start is cloud-agents' to keep.
- No live exercise yet: a cloud run needs organisation-level model credentials in cloud-agents, which are still being designed.

## What is not done

- No push, pull request, ticket move, approval or merge: not by Rangefinder, not as an option.
- No fetch: the worktree is cut from your local default branch.
- Nothing is checked about what the agent's edits do. The review of the pull request is the check.
