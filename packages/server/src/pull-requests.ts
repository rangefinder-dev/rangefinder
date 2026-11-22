import type { Deps } from '@rangefinder-dev/compose';
import type { Slice, SlicePullRequest, SlicePullRequestsResponse, Task } from '@rangefinder-dev/core';
import { isRepo } from '@rangefinder-dev/ports';

/** A slice spread over more repos than this is itself the finding; the rest are named in a note. */
const MAX_REPOS = 20;
const MAX_KEYS = 200;
const AT_A_TIME = 3;

/** Only an https address is ever passed on as a link; anything else could be a script. */
function safeUrl(url: string): string | null {
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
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
  if (!sourceControl) return { configured: false, pullRequests: [], notes: [] };

  const notes: string[] = [];
  const named = [...new Set(tasks.map((task) => task.repo).filter((repo): repo is string => repo !== null))];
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
        });
      }
    });
  }
  return { configured: true, pullRequests, notes };
}
