---

title: Hand to agent
summary: Prepare a slice or a task for your own agent, on your own machine, in a git worktree. It never pushes, opens a pull request or moves anything.
---

Hand to agent prepares the work of a slice, or of one task in an approved plan, and hands it to your own agent. It does this on your own machine only, in a git worktree of your own checkout, on a branch of its own.

It makes three things:

1. **The pack.** The slice's context pack, the task from the approved plan, whether the slice is ready, the repository and the branch (`rf/<ticket>-<slug>`). Everything from the tracker is in a data block, never an instruction.
2. **A worktree**, from the tip of your local default branch. Nothing is fetched, and the page says which commit that is. Your working tree, index and branch are untouched.
3. **Optionally, the agent**, started in a private directory with only the environment variables you named, a time limit, and bounded output.

What follows the agent's work is a short list of commands for you to copy and run with your own tools: `git push`, `gh pr create`. {{name}} runs none of them.

## Locks

- It is off unless `handoff.enabled` is set, and it needs writes enabled because the hand-off is kept as a note on the ticket.
- It is refused on a shared server. The server will not start with it unless sign-in is local, the host is loopback and demo is off. The routes also check the `Host` header.
- Discarding a worktree is an act of its own, never automatic, and it warns that unpushed commits are lost.

## Optional: cloud agents

The same pack can go to a cloud-agents service, which runs it, pushes the branch and opens a draft pull request. The run's proof is shown as "captured by the runner" and counts for nothing in the ready conditions. A person still reviews.

## No screenshot here

Hand to agent needs your own checkout and your own agent on your own machine, so it is not shown in a sample. The text of the page is in [the docs](doc:handoff).
