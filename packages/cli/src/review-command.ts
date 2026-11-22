import type { Deps } from '@rangefinder-dev/compose';
import { brief, type Plan } from '@rangefinder-dev/core';
import { renderSummaryComment } from '@rangefinder-dev/review';
import {
  parseReviewTarget,
  publishRun,
  ReviewInputError,
  ReviewRequestError,
  runReview,
} from '@rangefinder-dev/server';
import { AUTOMATION, InputError, type Lines, readPlan } from './plan-commands.js';

export interface ReviewOptions {
  /** The slice the change belongs to. Left out, it is looked for among the keys the pull request mentions. */
  slice?: string | undefined;
  /** A plan file for that slice, when there is one. */
  file?: string | undefined;
  useModel: boolean;
  /** Leave the summary and the inline findings on the pull request. Without it nothing is written. */
  publish: boolean;
  json: boolean;
}

/** Reviews one pull request. It points things out; with `publish` it leaves comments, and nothing else, ever. */
export async function reviewCommand(deps: Deps, target: string, options: ReviewOptions): Promise<Lines> {
  try {
    const where = parseReviewTarget(target);
    const notes: string[] = [];
    let plan: Plan | undefined;
    if (options.file) {
      const read = await readPlan(options.file);
      plan = read.plan;
      if (read.ignored.length > 0)
        notes.push(`Ignored fields the plan format does not have: ${read.ignored.join(', ')}`);
    }
    const run = await runReview(deps, where, { slice: options.slice, plan, useModel: options.useModel });
    // The run's notes are written for any caller; here the way to name a slice is a flag.
    notes.push(
      ...run.notes.map((note) => note.replace('name one to check', 'name one with --slice to check')),
    );
    if (options.publish) {
      const actor = deps.config.identity.kind === 'local' ? deps.config.identity.user : AUTOMATION;
      notes.push(...(await publishRun(deps, run, actor)));
    }
    // The first line is a machine-readable marker for the code host; a person at a terminal has no use for it.
    const summary = renderSummaryComment(run.result);
    const shown = summary.startsWith('<!--') ? summary.slice(summary.indexOf('\n') + 1) : summary;
    return {
      out: [options.json ? JSON.stringify(run.result, null, 2) : shown.trimEnd()],
      err: notes.map((note) => `Note: ${note}`),
    };
  } catch (error) {
    if (error instanceof ReviewInputError) throw new InputError(error.message);
    if (error instanceof ReviewRequestError) {
      throw new InputError(
        `The pull request ${brief(target, 80)} could not be reviewed: ${error.code.replace(/_/g, ' ')}.`,
      );
    }
    throw error;
  }
}
