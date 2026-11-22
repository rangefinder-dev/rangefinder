import { ConfigError, type Deps, visibleSlice } from '@rangefinder-dev/compose';
import { brief, type Plan, type Slice } from '@rangefinder-dev/core';
import {
  findMentions,
  isPullNumber,
  isRepo,
  PortUnavailableError,
  type PullRequest,
  type SourceControl,
} from '@rangefinder-dev/ports';
import {
  type GuidanceFile,
  renderInlineComments,
  renderSummaryComment,
  reviewDiff,
} from '@rangefinder-dev/review';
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

/** One comment per pull request carries this marker; a later run replaces it instead of adding another. */
const SUMMARY_MARKER = 'rangefinder:review';
const GUIDANCE_DIR = '.rangefinder';
const MAX_GUIDANCE_FILES = 20;
const MAX_GUIDANCE_CHARS = 64_000;
const MAX_KEYS_TRIED = 10;

function parseTarget(target: string): { repo: string; number: number } {
  const at = target.lastIndexOf('#');
  const repo = at > 0 ? target.slice(0, at) : '';
  const digits = at > 0 ? target.slice(at + 1) : '';
  const number = /^[0-9]{1,10}$/.test(digits) ? Number(digits) : 0;
  if (!isRepo(repo) || !isPullNumber(number)) {
    throw new InputError(`${brief(target, 80)} is not a pull request: write it as owner/name#123.`);
  }
  return { repo, number };
}

/**
 * The repo's own guidance, read at the base branch: a pull request must not be able to rewrite the
 * rules it is judged by.
 */
async function readRepoGuidance(
  sourceControl: SourceControl,
  repo: string,
  ref: string,
  notes: string[],
): Promise<GuidanceFile[]> {
  const entries = await sourceControl.listDirectory(repo, GUIDANCE_DIR, ref);
  if (!entries) return [];
  const names = entries.filter((e) => e.type === 'file' && e.name.endsWith('.md')).map((e) => e.name);
  if (names.length > MAX_GUIDANCE_FILES) {
    notes.push(`${repo} has ${names.length} guidance files; only the first ${MAX_GUIDANCE_FILES} were used.`);
  }
  const files: GuidanceFile[] = [];
  for (const name of names.slice(0, MAX_GUIDANCE_FILES)) {
    const file = await sourceControl.readTextFile(repo, `${GUIDANCE_DIR}/${name}`, ref);
    if (!file) continue;
    if (file.truncated || file.text.length > MAX_GUIDANCE_CHARS) {
      notes.push(`The guidance file ${brief(name, 80)} was too long and was cut.`);
    }
    files.push({ repo, name, text: file.text.slice(0, MAX_GUIDANCE_CHARS) });
  }
  return files;
}

/**
 * The slice a pull request belongs to: the first key it mentions that is a slice, or the slice of the
 * first task it mentions. Never guessed beyond that; when nothing matches the review runs without one.
 */
async function findSlice(deps: Deps, pullRequest: PullRequest): Promise<Slice | null> {
  const text = `${pullRequest.title}\n${pullRequest.headRef}\n${pullRequest.body}`.slice(0, 50_000);
  const candidates = [
    ...new Set(Array.from(text.matchAll(/[A-Za-z][A-Za-z0-9_]*-\d+/g), (m) => m[0].toUpperCase())),
  ];
  const keys = findMentions(text, candidates).slice(0, MAX_KEYS_TRIED);
  if (keys.length === 0) return null;
  for (const key of keys) {
    const slice = await visibleSlice(deps, key);
    if (slice) return slice;
  }
  const { slices } = await deps.tracker.listSlices(
    deps.config.owningTeam ? { owningTeam: deps.config.owningTeam } : {},
  );
  const { tasks } = await deps.tracker.listTasksFor(slices.map((s) => s.key));
  const wanted = new Set(keys);
  const task = tasks.find((t) => wanted.has(t.key.toUpperCase()));
  return task ? (slices.find((s) => s.key === task.sliceKey) ?? null) : null;
}

/** Reviews one pull request. It points things out; with `publish` it leaves comments, and nothing else, ever. */
export async function reviewCommand(deps: Deps, target: string, options: ReviewOptions): Promise<Lines> {
  const { repo, number } = parseTarget(target);
  const sourceControl = deps.sourceControl;
  if (!sourceControl) {
    throw new ConfigError(
      'No source control is configured: set "sourceControl" in the config to review a pull request.',
    );
  }
  const notes: string[] = [];

  const pullRequest = await sourceControl.getPullRequest(repo, number);
  if (!pullRequest) {
    throw new InputError(
      `Pull request ${repo}#${number} was not found, or ${repo} is not a repo Rangefinder may read.`,
    );
  }
  const diff = await sourceControl.getDiff(repo, number);
  if (!diff) throw new InputError(`Pull request ${repo}#${number} has no diff that could be read.`);

  let slice: Slice | null = null;
  if (deps.config.tracker.kind === 'none') {
    // Nothing to look in. The change is reviewed on its own, and nobody is told to name a slice.
    if (options.slice) throw new InputError('--slice needs a tracker, and no tracker is configured.');
  } else if (options.slice) {
    slice = await visibleSlice(deps, options.slice);
    if (!slice) throw new InputError(`Slice ${brief(options.slice, 60)} was not found.`);
  } else {
    try {
      slice = await findSlice(deps, pullRequest);
      if (!slice) {
        notes.push(
          'No slice was found from the pull request: name one with --slice to check the change against its examples.',
        );
      }
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      notes.push('The tracker could not be reached, so the change was reviewed without its slice.');
    }
  }

  let plan: Plan | undefined;
  if (options.file) {
    const read = await readPlan(options.file);
    plan = read.plan;
    if (read.ignored.length > 0)
      notes.push(`Ignored fields the plan format does not have: ${read.ignored.join(', ')}`);
  }

  const guidance = await readRepoGuidance(sourceControl, repo, pullRequest.baseRef, notes);
  const result = await reviewDiff({
    diff: diff.text,
    pullRequest: { title: pullRequest.title, body: pullRequest.body, number, headSha: pullRequest.headSha },
    slice: slice ?? undefined,
    plan,
    guidance,
    agent: options.useModel ? deps.agent : null,
  });
  if (diff.truncated)
    result.problems.unshift('Source control cut the diff short: part of the change was not reviewed.');
  if (!options.useModel && result.modelPass.status === 'skipped') {
    result.modelPass = { status: 'skipped', reason: 'Turned off with --no-model.' };
  }

  const summary = renderSummaryComment(result);
  if (options.publish) {
    const actor = deps.config.identity.kind === 'local' ? deps.config.identity.user : AUTOMATION;
    const posted = await sourceControl.upsertSummaryComment(repo, number, {
      marker: SUMMARY_MARKER,
      body: summary,
      actor,
    });
    if (!posted) throw new InputError(`Pull request ${repo}#${number} could not be commented on.`);
    notes.push(posted.created ? 'Left the summary comment.' : 'Replaced the earlier summary comment.');
    const comments = renderInlineComments(result).map(({ path, line, body }) => ({ path, line, body }));
    if (comments.length > 0) {
      const review = await sourceControl.publishReview(repo, number, {
        headSha: pullRequest.headSha,
        comments,
        actor,
      });
      if (!review) throw new InputError(`Pull request ${repo}#${number} could not be commented on.`);
      notes.push(`Left ${review.posted} inline comment${review.posted === 1 ? '' : 's'}.`);
      const reasons = new Map<string, number>();
      for (const skipped of review.skipped)
        reasons.set(skipped.reason, (reasons.get(skipped.reason) ?? 0) + 1);
      for (const [reason, count] of reasons)
        notes.push(
          `Skipped ${count} inline comment${count === 1 ? '' : 's'}: ${SKIP_REASONS[reason] ?? reason}.`,
        );
    } else {
      notes.push('Left 0 inline comments: no finding names a line of the diff.');
    }
  }

  // The first line is a machine-readable marker for the code host; a person at a terminal has no use for it.
  const shown = summary.startsWith('<!--') ? summary.slice(summary.indexOf('\n') + 1) : summary;
  return {
    out: [options.json ? JSON.stringify(result, null, 2) : shown.trimEnd()],
    err: notes.map((note) => `Note: ${note}`),
  };
}

const SKIP_REASONS: Record<string, string> = {
  not_in_diff: 'the line is not part of the diff',
  duplicate: 'the same comment is already there',
  stale_head: 'the pull request has moved on since it was read; run the review again',
  too_many: 'more than one review may carry',
};
