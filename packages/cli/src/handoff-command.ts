import { ConfigError, type Deps } from '@rangefinder-dev/compose';
import { brief, type HandoffView, withoutHiddenCharacters } from '@rangefinder-dev/core';
import { DraftGate, discardHandoff, HandoffRequestError, startHandoff } from '@rangefinder-dev/server';
import { InputError, type Lines, personAtKeyboard } from './plan-commands.js';

export interface HandoffCommandOptions {
  /** The ticket to hand off: a slice's key, or, with `slice`, a task's. */
  key: string;
  slice?: string | undefined;
  paste: boolean;
  discard: boolean;
  /** "Start another anyway". */
  another: boolean;
  /** Discard without asking: needed where there is no terminal to ask on. */
  yes?: boolean | undefined;
  /** Asks the person at a terminal; absent where there is none. */
  confirm?: ((question: string) => Promise<boolean>) | undefined;
  /** The comment the hand-off gate asks for. */
  comment?: string | undefined;
}

const NEXT = 'Next, with your own tools (Rangefinder runs none of these):';

function summary(view: HandoffView): string[] {
  const result = view.result;
  if (result === null) return ['There is no hand-off of this ticket now.'];
  return [
    `Hand-off of ${brief(view.key, 60)} (${view.kind}): ${result.mode === 'paste' ? 'pack written, no agent started' : `agent ${brief(result.preset, 40)}`}.`,
    `State: ${result.state}${result.failed ? `. ${brief(result.failed, 200)}` : ''}`,
    `Branch: ${brief(result.branch, 80)}`,
    ...(result.worktree ? [`Worktree: ${brief(result.worktree, 400)}`] : []),
    ...(result.packFile ? [`Pack file: ${brief(result.packFile, 400)}`] : []),
    ...(result.baseCommit
      ? [
          `Cut from commit: ${brief(result.baseCommit, 40)} (the default branch as it is on this machine; nothing was fetched)`,
        ]
      : []),
    `Commits on the branch: ${result.commitCount}`,
    ...result.commits.map((commit) => `  ${brief(commit.sha, 20)} ${brief(commit.subject, 160)}`),
    ...(result.diffStat === '' ? [] : ['Changed:', ...result.diffStat.split('\n').map((row) => `  ${row}`)]),
    ...(result.uncommittedCount > 0
      ? [
          `Not committed (${result.uncommittedCount}):`,
          ...result.uncommitted.map((row) => `  ${brief(row, 200)}`),
        ]
      : []),
    ...(result.said
      ? ['The agent said:', ...result.said.split('\n').map((row) => `  ${brief(row, 300)}`)]
      : []),
    NEXT,
    ...result.commands.map((command) => `  ${command}`),
  ];
}

/**
 * Hands the work to the person's own agent, in a worktree, or writes the pack for them to give to
 * it (`--paste`), or removes what a hand-off made (`--discard`). At the terminal of whoever runs
 * it: the same acts as the buttons on the slice's page, and the same lines on the ticket.
 */
export async function handoffCommand(deps: Deps, options: HandoffCommandOptions): Promise<Lines> {
  if (deps.config.handoff?.enabled !== true) {
    throw new InputError(
      'Hand to agent is not switched on here: set handoff.enabled in the config file. docs/handoff.md says how.',
    );
  }
  const actor = personAtKeyboard(deps);
  if (actor === null) {
    throw new ConfigError(
      'A hand-off is made by a person, and no person is at this keyboard: set identity.kind to local, on your own machine.',
    );
  }
  const sliceKey = options.slice ?? options.key;
  const task = options.slice === undefined ? undefined : options.key;
  const run = { gate: new DraftGate() };
  try {
    if (options.discard) {
      const lost = `Discarding removes the worktree and deletes the branch of ${brief(sliceKey, 60)}${task === undefined ? '' : ` (task ${brief(task, 60)})`} with git branch -D: commits on it that are not pushed are lost.`;
      if (options.yes !== true) {
        if (options.confirm === undefined) {
          throw new InputError(`${lost} Run it again with --yes if you mean it.`);
        }
        if (!(await options.confirm(`${lost} Discard? [y/N] `))) {
          return { out: ['Nothing was discarded.'], err: [] };
        }
      }
      const view = await discardHandoff(deps, sliceKey, task, actor, run);
      return {
        out: [
          'Discarded: the worktree and the branch were removed, and the ticket says so.',
          ...summary(view).slice(0, 0),
        ],
        err: [],
      };
    }
    const view = await startHandoff(
      deps,
      sliceKey,
      {
        ...(task === undefined ? {} : { task }),
        ...(options.paste ? { mode: 'paste' as const } : {}),
        ...(options.comment === undefined ? {} : { comment: options.comment }),
        ...(options.another ? { startAnother: true } : {}),
      },
      actor,
      run,
    );
    const err = view.notes.map((note) => withoutHiddenCharacters(`Note: ${brief(note, 600)}`));
    if (view.result?.mode === 'paste') {
      return {
        out: [withoutHiddenCharacters(view.result.pack ?? '')],
        err: [
          ...summary(view).filter((row) => !row.startsWith('Commits') && !row.startsWith('State')),
          'No agent was started: give the pack to your own, in the worktree.',
          'Rangefinder did not push, open a pull request or move a ticket.',
          ...err,
        ],
      };
    }
    return {
      out: summary(view).map(withoutHiddenCharacters),
      err: ['Rangefinder did not push, open a pull request or move a ticket.', ...err],
    };
  } catch (error) {
    if (!(error instanceof HandoffRequestError)) throw error;
    if (error.code === 'slice_not_found' || error.code === 'task_not_found') {
      throw new InputError(
        `${brief(options.key, 60)} was not found. If it is a task, give its slice too: rangefinder hand-off <task> --slice <slice>.`,
      );
    }
    if (error.code === 'comment_needed') {
      throw new InputError(`${error.reason ?? error.code} Run it again with --comment "why".`);
    }
    if (error.code === 'start_another_needed') {
      throw new InputError(`${error.reason ?? error.code} Run it again with --another.`);
    }
    throw new InputError(error.reason ?? error.code);
  }
}
