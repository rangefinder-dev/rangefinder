import type { Deps } from '@rangefinder-dev/compose';
import { brief, type CloudHandoffView, withoutHiddenCharacters } from '@rangefinder-dev/core';
import {
  checkCloudHandoff,
  DraftGate,
  HandoffRequestError,
  readCloudHandoffView,
  startCloudHandoff,
} from '@rangefinder-dev/server';
import { InputError, type Lines, personAtKeyboard } from './plan-commands.js';

export interface CloudHandoffCommandOptions {
  key: string;
  slice?: string | undefined;
  /** Read how the latest cloud run stands, and write its end on the ticket if it has one. Starts nothing. */
  check: boolean;
  another: boolean;
  comment?: string | undefined;
}

function summary(view: CloudHandoffView): string[] {
  const run = view.run;
  const out: string[] = [];
  if (view.problem !== null) out.push(`cloud-agents: ${brief(view.problem.words, 600)}`);
  if (view.space !== undefined && view.space !== null && view.space.state !== 'none') {
    out.push(`Space in cloud-agents: ${brief(view.space.words, 400)}`);
    if (view.space.url !== null) out.push(`Space address: ${brief(view.space.url, 300)}`);
    if (view.space.planSaved) {
      out.push(
        `The approved plan is saved there as draft ${brief(view.space.planVersion ?? '', 12)}. The space owner approves it in cloud-agents; Rangefinder does not.`,
      );
    }
  }
  if (run === null) {
    out.push('There is no cloud run of this ticket to show.');
    return out;
  }
  out.push(
    `Cloud run ${brief(run.session, 70)} on ${brief(run.branch, 100)}: ${brief(run.words, 300)}`,
    `Run status: ${brief(run.runStatus, 40)}`,
  );
  if (run.commitsAhead !== null) out.push(`Commits on the branch: ${run.commitsAhead}`);
  if (run.pullRequest !== null) {
    out.push(`Draft pull request ${run.pullRequest.number}: ${brief(run.pullRequest.url, 300)}`);
  }
  if (run.pushCode !== null) out.push(`Push code: ${brief(run.pushCode, 80)}`);
  out.push(`Capture: ${brief(run.capture.words, 300)}`);
  if (run.ledger !== null) {
    out.push(
      `Ledger: ${run.ledger.total} entries, ${run.ledger.pendingReview} to review, ${run.ledger.blockingCount} blocking.`,
    );
  }
  // Said in words every time, so it is never read as a verified result.
  out.push(`Proof: ${brief(run.proof.label, 80)}. ${brief(run.proof.note, 400)}`);
  return out;
}

/**
 * Hands the work to cloud-agents (the pack is sent, the run is cloud-agents'), or with `--check`
 * reads how the latest run stands. Rangefinder pushes nothing, opens no pull request and moves no
 * ticket: cloud-agents pushes the branch and opens the draft.
 */
export async function cloudHandoffCommand(deps: Deps, options: CloudHandoffCommandOptions): Promise<Lines> {
  if (deps.config.handoff?.cloud?.enabled !== true) {
    throw new InputError(
      'Hand-off to the cloud is not switched on here: set handoff.cloud.enabled in the config file. docs/handoff.md says how.',
    );
  }
  const actor = personAtKeyboard(deps);
  if (actor === null) {
    throw new InputError(
      'A hand-off is made by a person, and no person is at this keyboard: set identity.kind to local, on your own machine.',
    );
  }
  const sliceKey = options.slice ?? options.key;
  const task = options.slice === undefined ? undefined : options.key;
  const run = { gate: new DraftGate() };
  try {
    const view = options.check
      ? await checkCloudHandoff(deps, sliceKey, task, actor, run)
      : await startCloudHandoff(
          deps,
          sliceKey,
          {
            ...(task === undefined ? {} : { task }),
            ...(options.comment === undefined ? {} : { comment: options.comment }),
            ...(options.another ? { startAnother: true } : {}),
          },
          actor,
          run,
        );
    return {
      out: summary(view).map(withoutHiddenCharacters),
      err: [
        'Rangefinder did not push, open a pull request or move a ticket.',
        ...view.notes.map((note) => withoutHiddenCharacters(`Note: ${brief(note, 600)}`)),
      ],
    };
  } catch (error) {
    if (!(error instanceof HandoffRequestError)) throw error;
    if (error.code === 'slice_not_found' || error.code === 'task_not_found') {
      throw new InputError(
        `${brief(options.key, 60)} was not found. If it is a task, give its slice too: rangefinder hand-off <task> --slice <slice> --cloud.`,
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

export { readCloudHandoffView };
