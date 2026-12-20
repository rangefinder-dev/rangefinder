import { ConfigError, type Deps } from '@rangefinder-dev/compose';
import { brief, type Plan, type Slice, type User } from '@rangefinder-dev/core';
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
  parseDiff,
  type ReviewResult,
  type ReviewSpecification,
  renderInlineComments,
  reviewDiff,
  rulesEditedBy,
} from '@rangefinder-dev/review';
import { readSpecification } from '@rangefinder-dev/specify';
import { reviewRouteOf } from './review-route.js';

/** What the caller gave could not be reviewed: no such pull request, no such slice. One plain line. */
export class ReviewInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReviewInputError';
  }
}

export interface ReviewRunOptions {
  /** The slice the change belongs to. Left out, it is looked for among the keys the pull request mentions. */
  slice?: string | undefined;
  /** A plan for that slice, when there is one. */
  plan?: Plan | undefined;
  useModel: boolean;
}

export interface ReviewRun {
  repo: string;
  number: number;
  pullRequest: PullRequest;
  result: ReviewResult;
  /** What could not be done or was left out, as plain sentences. */
  notes: string[];
}

/** One comment per pull request carries this marker; a later run replaces it instead of adding another. */
export const SUMMARY_MARKER = 'rangefinder:review';
const GUIDANCE_DIR = '.rangefinder';
const MAX_GUIDANCE_FILES = 20;
const MAX_GUIDANCE_CHARS = 64_000;
const MAX_KEYS_TRIED = 10;
/** Lint and config files read at the base for one review. */
const MAX_RULES_BEFORE = 5;

export function parseReviewTarget(target: string): { repo: string; number: number } {
  const at = target.lastIndexOf('#');
  const repo = at > 0 ? target.slice(0, at) : '';
  const digits = at > 0 ? target.slice(at + 1) : '';
  const number = /^[0-9]{1,10}$/.test(digits) ? Number(digits) : 0;
  if (!isRepo(repo) || !isPullNumber(number)) {
    throw new ReviewInputError(`${brief(target, 80)} is not a pull request: write it as owner/name#123.`);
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
async function findSlice(
  deps: Deps,
  pullRequest: PullRequest,
): Promise<{ slice: Slice; why: string } | null> {
  const text = `${pullRequest.title}\n${pullRequest.headRef}\n${pullRequest.body}`.slice(0, 50_000);
  const candidates = [
    ...new Set(Array.from(text.matchAll(/[A-Za-z][A-Za-z0-9_]*-\d+/g), (m) => m[0].toUpperCase())),
  ];
  const keys = findMentions(text, candidates).slice(0, MAX_KEYS_TRIED);
  if (keys.length === 0) return null;
  // Where the key was named: said with the tie, so that a person can see how thin it is.
  const where = (key: string): string =>
    findMentions(pullRequest.title, [key]).length > 0
      ? 'in its title'
      : findMentions(pullRequest.headRef, [key]).length > 0
        ? 'in its branch name'
        : 'in its description';
  for (const key of keys) {
    const slice = await deps.tracker.getSlice(key);
    if (slice) return { slice, why: `the first slice the pull request names (${where(key)})` };
  }
  const { slices } = await deps.tracker.listSlices({});
  const { tasks } = await deps.tracker.listTasksFor(slices.map((s) => s.key));
  const wanted = new Set(keys);
  const task = tasks.find((t) => wanted.has(t.key.toUpperCase()));
  // Read by its key, not taken from the list: a slice read on its own carries the examples of its
  // specification where it has one, and a list is as the tracker gives it.
  if (!task || !slices.some((s) => s.key === task.sliceKey)) return null;
  const slice = await deps.tracker.getSlice(task.sliceKey);
  return slice
    ? {
        slice,
        why: `the slice of ${brief(task.key, 60)}, the first task the pull request names (${where(task.key.toUpperCase())})`,
      }
    : null;
}

/** Reads one pull request and reviews it. Writes nothing. */
export async function runReview(
  deps: Deps,
  target: { repo: string; number: number },
  options: ReviewRunOptions,
): Promise<ReviewRun> {
  const { repo, number } = target;
  const sourceControl = deps.sourceControl;
  if (!sourceControl) {
    throw new ConfigError(
      'No source control is configured: set "sourceControl" in the config to review a pull request.',
    );
  }
  const notes: string[] = [];

  const pullRequest = await sourceControl.getPullRequest(repo, number);
  if (!pullRequest) {
    throw new ReviewInputError(
      `Pull request ${repo}#${number} was not found, or ${repo} is not a repo Rangefinder may read.`,
    );
  }
  const diff = await sourceControl.getDiff(repo, number);
  if (!diff) throw new ReviewInputError(`Pull request ${repo}#${number} has no diff that could be read.`);

  let slice: Slice | null = null;
  let sliceTie: string | undefined;
  if (deps.config.tracker.kind === 'none') {
    // Nothing to look in. The change is reviewed on its own, and nobody is told to name a slice.
    if (options.slice) throw new ReviewInputError('A slice needs a tracker, and no tracker is configured.');
  } else if (options.slice) {
    slice = await deps.tracker.getSlice(options.slice);
    if (!slice) throw new ReviewInputError(`Slice ${brief(options.slice, 60)} was not found.`);
    sliceTie = `Checked against ${brief(slice.key, 60)}: the slice named by whoever ran the review.`;
  } else {
    try {
      const found = await findSlice(deps, pullRequest);
      slice = found?.slice ?? null;
      if (found) {
        sliceTie = `Checked against ${brief(found.slice.key, 60)}: ${found.why}. If that is the wrong slice, run the review again and name the right one.`;
      }
      if (!slice) {
        notes.push(
          'No slice was found from the pull request: name one to check the change against its examples.',
        );
      }
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      notes.push('The tracker could not be reached, so the change was reviewed without its slice.');
    }
  }

  // The slice's specification, where Specify is on and the slice has one: the change is held
  // against what it says is out of scope as well as its examples. Null means none was found.
  let specification: ReviewSpecification | null = null;
  if (slice && deps.config.modules.specify === true) {
    try {
      const kept = await readSpecification(deps.tracker, slice.key);
      if (kept.state === 'kept') {
        specification = {
          outOfScope: kept.spec.outOfScope.map((o) => ({ id: o.id, text: o.text, why: o.why })),
        };
      }
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      notes.push('The tracker could not be reached, so the change was not checked against a specification.');
    }
  }

  // Where the pull request's branch left its base: the rules the change started from are read
  // there. Not the head of the base branch, which may have moved on since.
  let mergeBase: string | null = null;
  try {
    mergeBase = (await sourceControl.mergeBase?.(repo, pullRequest.baseRef, pullRequest.headSha)) ?? null;
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
  }
  // The repo's guidance at the merge base where it is known; else at the base branch as it is
  // now, and the review then says that is the version it used.
  const guidanceAt = mergeBase === null ? ('base-branch' as const) : ('merge-base' as const);
  const guidance = await readRepoGuidance(sourceControl, repo, mergeBase ?? pullRequest.baseRef, notes);
  // Lint and config files the change itself edits, as they stood where the pull request's branch
  // left the base: its merge base. Not the head of the base branch, which may have moved on and
  // hold newer rules than the change started from. What cannot be read is said, never assumed.
  const rulesBefore: GuidanceFile[] = [];
  const edited = rulesEditedBy(parseDiff(diff.text).files).filter((r) => r.kind === 'lint or config');
  if (edited.length > 0) {
    const unread: string[] = [];
    for (const [index, rule] of edited.entries()) {
      if (mergeBase === null || index >= MAX_RULES_BEFORE) {
        unread.push(rule.file);
        continue;
      }
      try {
        const file = await sourceControl.readTextFile(repo, rule.file, mergeBase);
        if (file) rulesBefore.push({ repo, name: rule.file, text: file.text.slice(0, MAX_GUIDANCE_CHARS) });
        else unread.push(rule.file);
      } catch (error) {
        if (!(error instanceof PortUnavailableError)) throw error;
        unread.push(rule.file);
      }
    }
    if (unread.length > 0) {
      const names = unread
        .slice(0, 5)
        .map((name) => brief(name, 80))
        .join(', ');
      const more = unread.length > 5 ? ` and ${unread.length - 5} more` : '';
      notes.push(
        mergeBase === null
          ? `Where this pull request left its base branch could not be read, so ${names}${more} could not be read as it stood before the change: the change was not judged by the earlier version.`
          : `${names}${more} could not be read as it stood before the change (it was not there, could not be read, or is past the ${MAX_RULES_BEFORE} such files read for one review): the change was not judged by the earlier version.`,
      );
    }
  }
  // What the review asks of people, by the tier of the task the change names.
  const guidanceEdited = rulesEditedBy(parseDiff(diff.text).files)
    .filter((r) => r.kind === 'guidance')
    .map((r) => r.file);
  const routed = await reviewRouteOf(deps, pullRequest, guidanceEdited);
  if (routed.notice !== null) notes.push(routed.notice);
  const result = await reviewDiff({
    diff: diff.text,
    pullRequest: { title: pullRequest.title, body: pullRequest.body, number, headSha: pullRequest.headSha },
    slice: slice ?? undefined,
    plan: options.plan,
    guidance,
    agent: options.useModel ? deps.agent : null,
    route: routed.route ?? undefined,
    // The disproving pass: one more call for each finding, up to the cap the config gives.
    rulesBefore,
    specification,
    sliceTie,
    guidanceAt,
    // At the highest tier, where the config names another model, it makes the second check.
    disprove: {
      ...deps.config.review.disprove,
      ...(routed.route?.tier === 'high' && options.useModel && deps.disproveAgentAtHigh
        ? { agent: deps.disproveAgentAtHigh }
        : {}),
    },
    // The file as the change leaves it, for that pass. A file that cannot be read is done without.
    readFile: async (path) => {
      try {
        return (await sourceControl.readTextFile(repo, path, pullRequest.headSha))?.text ?? null;
      } catch {
        return null;
      }
    },
  });
  if (diff.truncated)
    result.problems.unshift('Source control cut the diff short: part of the change was not reviewed.');
  if (!options.useModel && result.modelPass.status === 'skipped') {
    result.modelPass = { status: 'skipped', reason: 'Turned off by whoever ran it.' };
  }
  return { repo, number, pullRequest, result, notes };
}

const SKIP_REASONS: Record<string, string> = {
  not_in_diff: 'the line is not part of the diff',
  duplicate: 'the same comment is already there',
  stale_head: 'the pull request has moved on since it was read; run the review again',
  too_many: 'more than one review may carry',
};

/** Leaves the findings that name a line of the diff as inline comments. Returns what it did. */
export async function publishInline(
  deps: Deps,
  run: ReviewRun,
  actor: User,
  inlineAs: SourceControl | null = null,
): Promise<string[]> {
  const { repo, number, pullRequest, result } = run;
  // The summary and its record stay with the deployment's own account, which is what they are trusted
  // for; the inline findings are the signed-in person's own comments when they have connected GitHub.
  const sourceControl = inlineAs ?? deps.sourceControl;
  if (!sourceControl) throw new ConfigError('No source control is configured.');
  const comments = renderInlineComments(result).map(({ path, line, body }) => ({ path, line, body }));
  if (comments.length === 0) return ['Left 0 inline comments: no finding names a line of the diff.'];
  const review = await sourceControl.publishReview(repo, number, {
    headSha: pullRequest.headSha,
    comments,
    actor,
  });
  if (!review) throw new ReviewInputError(`Pull request ${repo}#${number} could not be commented on.`);
  const done = [`Left ${review.posted} inline comment${review.posted === 1 ? '' : 's'}.`];
  const reasons = new Map<string, number>();
  for (const skipped of review.skipped) reasons.set(skipped.reason, (reasons.get(skipped.reason) ?? 0) + 1);
  for (const [reason, count] of reasons) {
    done.push(`Skipped ${count} inline comment${count === 1 ? '' : 's'}: ${SKIP_REASONS[reason] ?? reason}.`);
  }
  return done;
}
