import { z } from 'zod';

/**
 * Where the tasks of an approved plan go for a slice a tracker shows from several stories, one
 * for each platform: each task under the story whose platform has the task's repo. Everything
 * here is pure. It decides nothing by itself: a task that leads to no story, or to more than
 * one, is left for a person to place.
 */

const OWNER = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?';
const PATTERN = new RegExp(`^${OWNER}/(?:\\*|(?!\\.{1,2}$)[A-Za-z0-9._-]{1,100})$`);
const REPO = new RegExp(`^${OWNER}/(?!\\.{1,2}$)[A-Za-z0-9._-]{1,100}$`);

/** `owner/name`, or `owner/*` for every repo of one owner. The star is only ever the whole last part. */
export const RepoPatternSchema = z
  .string()
  .max(140)
  .regex(PATTERN, 'must be a repository such as owner/name, or owner/* for every repo of one owner');

/** ASCII only: Unicode's lower-casing turns some look-alikes into ordinary letters. */
const lower = (text: string): string =>
  text.replace(/[A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));

/** Whether a repo, named `owner/name`, is one the pattern covers. Letter case (ASCII) is ignored. */
export function repoMatches(pattern: string, repo: string): boolean {
  if (!PATTERN.test(pattern) || !REPO.test(repo)) return false;
  const [owner = '', name = ''] = lower(pattern).split('/');
  const [repoOwner = '', repoName = ''] = lower(repo).split('/');
  return owner === repoOwner && (name === '*' || name === repoName);
}

/**
 * The repos each platform has, by the platform's name: its `repos`, and its one `repo` (where
 * its stories' code lives) when that is set and not already among them.
 */
export function platformReposOf(
  platforms: Readonly<Record<string, { repo: string | null; repos: readonly string[] }>>,
): Record<string, string[]> {
  return Object.fromEntries(
    Object.entries(platforms).map(([platform, { repo, repos }]) => [
      platform,
      repo !== null && !repos.some((pattern) => lower(pattern) === lower(repo))
        ? [...repos, repo]
        : [...repos],
    ]),
  );
}

/** The stories a slice is shown from, each with its platform, and the repos each platform has. */
export interface StoryPlatforms {
  /** The slice's stories, the one it is shown under first. */
  stories: ReadonlyArray<{ key: string; platform: string }>;
  /** Each platform's repo patterns, by the platform's name. A platform with none has no repo. */
  repos: Readonly<Record<string, readonly string[]>>;
}

/**
 * Why a task was not placed: it names no repo; no platform has its repo; a platform has it and
 * the slice has no story of that platform; or it leads to more than one story.
 */
export type Unplaced = 'no_repo' | 'no_platform' | 'no_story' | 'several';

export interface TaskPlacement {
  ref: string;
  repo: string | null;
  /** The story the task goes under, or null when it is not placed. */
  under: string | null;
  /** The platform that has the repo, when exactly one does. */
  platform: string | null;
  why: Unplaced | null;
}

/** Each task with the one story it goes under, or why it has none. In the order given. */
export function placeTasks(
  platforms: StoryPlatforms,
  tasks: ReadonlyArray<{ ref: string; repo: string | null }>,
): TaskPlacement[] {
  return tasks.map(({ ref, repo }): TaskPlacement => {
    const none = (why: Unplaced, platform: string | null = null): TaskPlacement => ({
      ref,
      repo,
      under: null,
      platform,
      why,
    });
    if (repo === null) return none('no_repo');
    const having = Object.entries(platforms.repos)
      .filter(([, patterns]) => patterns.some((pattern) => repoMatches(pattern, repo)))
      .map(([platform]) => platform);
    const [platform] = having;
    if (platform === undefined) return none('no_platform');
    const one = having.length === 1 ? platform : null;
    const stories = platforms.stories.filter((story) => having.includes(story.platform));
    const [story] = stories;
    if (story === undefined) return none('no_story', one);
    if (stories.length > 1) return none('several', one);
    return { ref, repo, under: story.key, platform: story.platform, why: null };
  });
}

/** Why a task was not placed, in a few plain words that end a sentence begun with the task. */
export function unplacedWords(placement: TaskPlacement): string {
  const repo = placement.repo ?? '';
  switch (placement.why) {
    case 'no_repo':
      return 'it names no repo, so no platform can be told for it';
    case 'no_platform':
      return `no platform has the repo ${repo}`;
    case 'no_story':
      return `this slice has no ${placement.platform ?? 'such'} story for the repo ${repo}`;
    case 'several':
      return `the repo ${repo} leads to more than one story of this slice`;
    default:
      return 'it has a story';
  }
}

/** What is wrong with a mapping of platforms to repos, for a check to report. It refuses nothing. */
export interface PlatformRepoProblems {
  /** Platforms with no repo: none of the slice's tasks can be placed under their stories. */
  noRepos: string[];
  /** A repo two platforms both have, by the narrower of the two patterns. */
  twice: Array<{ pattern: string; platforms: [string, string] }>;
  /** Configured repos that no platform has. */
  unmatched: string[];
}

/** Two patterns cover a common repo: they are the same, or one is the star of the other's owner. */
function clash(a: string, b: string): string | null {
  const [ownerA = '', nameA = ''] = lower(a).split('/');
  const [ownerB = '', nameB = ''] = lower(b).split('/');
  if (ownerA !== ownerB) return null;
  if (nameA === nameB) return a;
  if (nameA === '*') return b;
  if (nameB === '*') return a;
  return null;
}

export function platformRepoProblems(
  repos: Readonly<Record<string, readonly string[]>>,
  configured: readonly string[],
): PlatformRepoProblems {
  const platforms = Object.entries(repos);
  const twice: PlatformRepoProblems['twice'] = [];
  const said = new Set<string>();
  platforms.forEach(([first, mine], at) => {
    for (const [second, theirs] of platforms.slice(at + 1)) {
      for (const a of mine) {
        for (const b of theirs) {
          const pattern = clash(a, b);
          const key = `${first}\n${second}\n${pattern === null ? '' : lower(pattern)}`;
          if (pattern === null || said.has(key)) continue;
          said.add(key);
          twice.push({ pattern, platforms: [first, second] });
        }
      }
    }
  });
  const every = platforms.flatMap(([, patterns]) => patterns);
  return {
    noRepos: platforms.filter(([, patterns]) => patterns.length === 0).map(([platform]) => platform),
    twice,
    unmatched: [...new Set(configured)].filter(
      (repo) => !every.some((pattern) => repoMatches(pattern, repo)),
    ),
  };
}
