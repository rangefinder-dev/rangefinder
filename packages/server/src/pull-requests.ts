import type { Deps } from '@rangefinder-dev/compose';
import type {
  Slice,
  SlicePullRequest,
  SlicePullRequestReview,
  SlicePullRequestsResponse,
  SliceReviewTotals,
  Task,
} from '@rangefinder-dev/core';
import { isRepo, PortUnavailableError } from '@rangefinder-dev/ports';
import type { ReviewRecord } from '@rangefinder-dev/review';
import { storedReview } from './reviews.js';

/** A slice spread over more repos than this is itself the finding; the rest are named in a note. */
const MAX_REPOS = 20;
const MAX_KEYS = 200;
const AT_A_TIME = 3;
/** Reviews read at once. Each read is one call to source control, under the adapter's own timeout. */
const REVIEWS_AT_A_TIME = 4;
/** Pull requests named in the note about reviews that could not be read; the rest are counted. */
const MAX_NAMED = 5;

/** Only an https address is ever passed on as a link; anything else could be a script. */
function safeUrl(url: string): string | null {
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/**
 * Where a pull request's review stands: what was found, and what people have decided about it.
 * `record` is the review as read back from the pull request, or null when none has been left.
 * Counts only, and no verdict: a finding nobody has decided on is reported as exactly that.
 */
export function reviewStanding(record: ReviewRecord | null, headSha: string): SlicePullRequestReview {
  if (!record) {
    return {
      state: 'none',
      modelPass: null,
      findings: 0,
      mustFix: 0,
      undecided: 0,
      undecidedHigh: 0,
      dismissed: 0,
    };
  }
  const decisions = Object.values(record.decisions);
  return {
    // A record that names no commit cannot be shown to be about this one.
    state: record.headSha === headSha ? 'current' : 'out-of-date',
    modelPass: record.modelPass,
    findings: record.findings.length,
    mustFix: decisions.filter((d) => d.decision === 'must-fix').length,
    // Every finding nobody has answered, at every risk level: a low one left open is not an answer.
    undecided: record.findings.filter((f) => !record.decisions[f.fingerprint]).length,
    undecidedHigh: record.findings.filter((f) => f.risk === 'high' && !record.decisions[f.fingerprint])
      .length,
    dismissed: decisions.filter((d) => d.decision === 'dismissed').length,
  };
}

/**
 * A slice's reviews added up, one entry per pull request listed; null is a review that could not be
 * read. An out-of-date review is still counted: what people decided on it stands until it is run again.
 */
export function reviewTotals(reviews: readonly (SlicePullRequestReview | null)[]): SliceReviewTotals {
  const totals = {
    pullRequests: reviews.length,
    reviewed: 0,
    outOfDate: 0,
    rulesOnly: 0,
    findings: 0,
    mustFix: 0,
    undecided: 0,
    undecidedHigh: 0,
  };
  for (const review of reviews) {
    if (!review || review.state === 'none') continue;
    totals.reviewed += 1;
    if (review.state === 'out-of-date') totals.outOfDate += 1;
    else if (review.modelPass !== 'ran') totals.rulesOnly += 1;
    totals.findings += review.findings;
    totals.mustFix += review.mustFix;
    totals.undecided += review.undecided;
    totals.undecidedHigh += review.undecidedHigh;
  }
  return totals;
}

/** A slice's page is opened often, and each review read is a request on the token reviews run on. */
const MAX_REVIEWS_READ = 50;

type Read = SlicePullRequestReview | 'failed' | 'not-tried' | 'not-read';

/**
 * Reads the review of each pull request, a few at a time, and returns them in the same order. One
 * that cannot be read never fails the list. Once a repo fails to answer, the rest of that repo's are
 * not asked, so a slice with many pull requests does not wait out a timeout for each; other repos
 * still are. Only the most recently updated are read at all.
 */
async function readReviews(
  deps: Deps,
  heads: readonly { repo: string; number: number; headSha: string; updatedAt: string }[],
): Promise<Read[]> {
  const reviews: Read[] = heads.map(() => 'not-read');
  const wanted = heads
    .map((head, index) => ({ ...head, index }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_REVIEWS_READ);
  const silent = new Set<string>();
  for (let i = 0; i < wanted.length; i += REVIEWS_AT_A_TIME) {
    await Promise.all(
      wanted.slice(i, i + REVIEWS_AT_A_TIME).map(async ({ repo, number, headSha, index }) => {
        if (silent.has(repo)) {
          reviews[index] = 'not-tried';
          return;
        }
        try {
          const stored = await storedReview(deps, { repo, number });
          reviews[index] = reviewStanding(stored?.record ?? null, headSha);
        } catch (error) {
          if (!(error instanceof PortUnavailableError)) throw error;
          reviews[index] = 'failed';
          silent.add(repo);
        }
      }),
    );
  }
  return reviews;
}

/** One sentence for all the reviews that could not be read, however many there are. */
function unreadNote(names: readonly string[], notTried: number): string {
  const one = names.length === 1;
  const more = names.length - MAX_NAMED;
  const named = names.slice(0, MAX_NAMED).join(', ') + (more > 0 ? ` and ${more} more` : '');
  const rest =
    notTried > 0
      ? ` ${notTried} more in the same ${notTried === 1 ? 'repo was' : 'repos were'} not tried after that.`
      : '';
  return `The ${one ? 'review' : 'reviews'} of ${names.length} pull ${one ? 'request' : 'requests'} could not be read (${named}), so ${one ? 'it is' : 'they are'} not counted.${rest}`;
}

/**
 * The pull requests that mention a slice or one of its tasks, in the repos its tasks name.
 * Titles and states only: the text of a pull request is not needed to see where the work is.
 */
export async function listSlicePullRequests(
  deps: Deps,
  slice: Slice,
  tasks: readonly Task[],
): Promise<SlicePullRequestsResponse> {
  const sourceControl = deps.sourceControl;
  if (!sourceControl) return { configured: false, pullRequests: [], notes: [], reviewTotals: null };

  const notes: string[] = [];
  // The repos the tasks name, and those the tracker's development information links to the slice's tickets.
  const developed = await developmentReposOf(deps, [slice.key, ...tasks.map((task) => task.key)]);
  const named = [
    ...new Set([
      ...tasks.map((task) => task.repo).filter((repo): repo is string => repo !== null),
      ...developed,
    ]),
  ];
  const repos = named.filter(isRepo).sort();
  const malformed = named.length - repos.length;
  if (malformed > 0) {
    notes.push(
      `${malformed} repo ${malformed === 1 ? 'name on a task is' : 'names on tasks are'} not of the form owner/name and ${malformed === 1 ? 'was' : 'were'} not searched.`,
    );
  }
  if (repos.length > MAX_REPOS) {
    notes.push(`This slice's tasks name ${repos.length} repos; only the first ${MAX_REPOS} were searched.`);
    repos.length = MAX_REPOS;
  }
  const keys = [slice.key, ...tasks.map((task) => task.key)].slice(0, MAX_KEYS);

  const pullRequests: SlicePullRequest[] = [];
  /** The commit each pull request is at, in the same order: a review is current only if it is of that commit. */
  const heads: string[] = [];
  for (let i = 0; i < repos.length; i += AT_A_TIME) {
    const batch = repos.slice(i, i + AT_A_TIME);
    const found = await Promise.all(
      batch.map((repo) => sourceControl.findPullRequests(repo, { mentions: keys })),
    );
    found.forEach((list, index) => {
      const repo = batch[index] as string;
      if (list === null) {
        notes.push(
          `${repo} is not a repo Rangefinder is set up to read, so its pull requests are not shown.`,
        );
        return;
      }
      if (list.truncated)
        notes.push(`${repo} has more pull requests than were searched; older ones may be missing.`);
      for (const { pullRequest, mentions } of list.matches) {
        pullRequests.push({
          repo: pullRequest.repo,
          number: pullRequest.number,
          title: pullRequest.title.slice(0, 300),
          state: pullRequest.state,
          draft: pullRequest.draft,
          url: safeUrl(pullRequest.url),
          updatedAt: pullRequest.updatedAt,
          mentions,
          review: null,
        });
        heads.push(pullRequest.headSha);
      }
    });
  }

  // The review module off means no review is read at all, not that none was found.
  if (!deps.config.modules.review) return { configured: true, pullRequests, notes, reviewTotals: null };
  const read = await readReviews(
    deps,
    pullRequests.map(({ repo, number, updatedAt }, index) => ({
      repo,
      number,
      updatedAt,
      headSha: heads[index] as string,
    })),
  );
  const failed: string[] = [];
  let notTried = 0;
  let notRead = 0;
  const reviews = read.map((review, index) => {
    const pullRequest = pullRequests[index] as SlicePullRequest;
    if (review === 'failed') failed.push(`${pullRequest.repo} #${pullRequest.number}`);
    if (review === 'not-tried') notTried += 1;
    if (review === 'not-read') notRead += 1;
    pullRequest.review = typeof review === 'string' ? null : review;
    return pullRequest.review;
  });
  if (failed.length > 0) notes.push(unreadNote(failed, notTried));
  if (notRead > 0) {
    notes.push(
      `Reviews were read for the ${MAX_REVIEWS_READ} most recently updated pull requests only; ${notRead} older ${notRead === 1 ? 'one is' : 'ones are'} not counted.`,
    );
  }
  // Totals over nothing would read as "none reviewed", which is not what is known.
  if (reviews.length > 0 && reviews.every((review) => review === null)) {
    return { configured: true, pullRequests, notes, reviewTotals: null };
  }
  return { configured: true, pullRequests, notes, reviewTotals: reviewTotals(reviews) };
}

/** What the tracker's development information links to these tickets; nothing where it has none or cannot be read. */
export async function developmentReposOf(deps: Deps, keys: readonly string[]): Promise<string[]> {
  const read = deps.tracker.developmentRepos;
  if (!read) return [];
  try {
    return await read.call(deps.tracker, keys);
  } catch {
    return [];
  }
}
