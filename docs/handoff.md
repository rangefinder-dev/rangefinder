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

**Rules the prompt states.** The prompt tells the agent that the slice's acceptance tests are fixed (it does not change, skip or loosen them, and stops if one cannot pass), and in a flag removal it asks for each repository's removal as a separate task in a pull request of its own, with nothing else in it, and the removal of the flag from configuration last, as a task of its own, after every repository has deployed without the check. The plan prompt also asks for an agreed interface and a contract test on each side where tasks in different repos meet, and for the test of a task that builds behaviour to be written first, in a commit of its own, with tidy-ups in commits of their own.

## Reading the work safely, and committing it

The worktree is a directory the agent can write, so Rangefinder does not let git find its repository there. When it reads the branch (after a run, and every time the page is opened), it tells git which directory in your checkout's own `.git` belongs to the worktree, reads no personal or system git config, and turns off hooks, diff drivers, text conversion and filters. It also checks that the worktree's `.git` is still a plain file holding exactly the one line it was made with. If it is not, the page says the worktree was tampered with, shows nothing from it, and runs nothing in it. Values of the environment variables `agent.env` names are taken out of commit subjects, the diff stat and file names too, as they are from what the agent says.

**Committing runs your repository's own hooks.** The commands the page prints include `git add -A && git commit`. That runs whatever hooks the repo has (a husky setup, a `.pre-commit-config.yaml`, anything in `.githooks`), and an agent with the Write tool can have changed those files in the worktree. Read the diff, including any such file, before you commit.

## What is not done

- No push, pull request, ticket move, approval or merge: not by Rangefinder, not as an option.
- No fetch: the worktree is cut from your local default branch.
- Nothing is checked about what the agent's edits do. The review of the pull request is the check.
