/**
 * Which repos the server may clone, and how one is named. Everything here is pure: text in, a
 * checked value or a refusal out. A clone's address is never taken from text as it stands; it is
 * built from three parts that each passed these checks.
 */

/** A repo on a git host, each part as it was given (letter case kept). */
export interface RepoId {
  host: string;
  owner: string;
  repo: string;
}

/** One entry of `plan.serverDraft.allowedRepos`: a repo, or every repo of one owner (`repo` null). */
export interface RepoPattern {
  host: string;
  owner: string;
  repo: string | null;
}

/** ASCII only: Unicode's lower-casing turns some look-alikes into ordinary letters. */
const lower = (text: string): string =>
  text.replace(/[A-Z]/g, (letter) => String.fromCharCode(letter.charCodeAt(0) + 32));

const SEGMENT = /^[A-Za-z0-9._-]{1,100}$/;

/** An owner or a repo: letters, digits, "-", "_" and "."; not "." or ".."; no leading dash; no ".git" ending. */
export function isRepoSegment(text: unknown): text is string {
  return (
    typeof text === 'string' &&
    SEGMENT.test(text) &&
    text !== '.' &&
    text !== '..' &&
    !text.startsWith('-') &&
    !lower(text).endsWith('.git')
  );
}

const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/**
 * A host name as a config may list it: lower case, dotted, no port, and not a number address (its
 * last part is not all digits), so nothing on a private network is named by accident of shape.
 */
export function isHostName(text: unknown): text is string {
  return typeof text === 'string' && HOST.test(text) && !/^[0-9]+$/.test(text.split('.').at(-1) ?? '');
}

export type PatternResult = { ok: true; pattern: RepoPattern } | { ok: false; problem: string };

/**
 * Reads one allowed-repos pattern: "owner/repo", "owner/*", or either with a host in front. The
 * star is only ever the whole last part. With no host, the one allowed git host is meant, and
 * there must be exactly one. The words of a refusal never repeat what was given.
 */
export function parseRepoPattern(text: unknown, gitHosts: readonly string[]): PatternResult {
  const no = (problem: string): PatternResult => ({ ok: false, problem });
  if (typeof text !== 'string' || text.length === 0 || text.length > 400) {
    return no('must be "owner/repo" or "owner/*", optionally with a host in front');
  }
  // Before anything is split: "%2f", a space, "@", "\" or any letter outside ASCII is refused here.
  if (!/^[A-Za-z0-9._\-/*]+$/.test(text)) {
    return no('may hold only letters, digits, ".", "-", "_", "/" and one final "*"');
  }
  const parts = text.split('/');
  if (parts.length !== 2 && parts.length !== 3) {
    return no('must have two parts (owner/repo) or three (host/owner/repo)');
  }
  const [last, owner, hostPart] = [
    parts.at(-1) ?? '',
    parts.at(-2) ?? '',
    parts.length === 3 ? parts[0] : undefined,
  ];
  let host: string;
  if (hostPart === undefined) {
    if (gitHosts.length !== 1) {
      return no(
        'needs a host in front (host/owner/repo) when allowedGitHosts does not hold exactly one host',
      );
    }
    host = gitHosts[0] ?? '';
  } else {
    host = lower(hostPart);
    if (!isHostName(host) || !gitHosts.includes(host))
      return no('names a host that is not in allowedGitHosts');
  }
  if (!isRepoSegment(owner)) {
    return no(
      'has an owner that is not a plain name (a "*" is never an owner, and ".git" endings are refused)',
    );
  }
  if (last === '*') return { ok: true, pattern: { host, owner: lower(owner), repo: null } };
  if (!isRepoSegment(last)) {
    return no(
      'has a repo that is neither a plain name nor a single "*" (no partial wildcards, no ".git" ending)',
    );
  }
  return { ok: true, pattern: { host, owner: lower(owner), repo: lower(last) } };
}

/** Whether a repo is one the patterns allow. Host exactly; owner and repo without regard to ASCII letter case. */
export function repoAllowed(id: RepoId, patterns: readonly RepoPattern[]): boolean {
  if (!isRepoSegment(id.owner) || !isRepoSegment(id.repo)) return false;
  const host = lower(id.host);
  const owner = lower(id.owner);
  const repo = lower(id.repo);
  return patterns.some(
    (pattern) =>
      pattern.host === host && pattern.owner === owner && (pattern.repo === null || pattern.repo === repo),
  );
}

/** "owner/repo" as a task names a repo, or null when the name is not of that shape. */
export function parseOwnerRepo(name: unknown): { owner: string; repo: string } | null {
  if (typeof name !== 'string' || name.length > 201) return null;
  const parts = name.split('/');
  const [owner, repo] = parts;
  if (parts.length !== 2 || !isRepoSegment(owner) || !isRepoSegment(repo)) return null;
  return { owner, repo };
}

/**
 * Where a repo named "owner/repo" may be cloned from under the patterns: the one host whose
 * patterns allow it. None, or more than one, and it is not resolved: a guess between two hosts
 * would send a token's request to the wrong one.
 */
export function resolveOwnerRepo(name: unknown, patterns: readonly RepoPattern[]): RepoId | null {
  const named = parseOwnerRepo(name);
  if (!named) return null;
  const hosts = [
    ...new Set(
      patterns
        .filter((pattern) => repoAllowed({ host: pattern.host, ...named }, [pattern]))
        .map((pattern) => pattern.host),
    ),
  ];
  const [host] = hosts;
  return hosts.length === 1 && host !== undefined ? { host, ...named } : null;
}

/**
 * A repo's address as an admin may type it: https://<host>/<owner>/<repo>, with ".git" on the end
 * or not. Nothing else: no port, no sign-in, no query, no fragment, no further path, nothing
 * percent-encoded. Null when it is not that.
 */
export function parseRepoUrl(url: unknown): RepoId | null {
  if (typeof url !== 'string' || url.length > 400) return null;
  const match = /^https:\/\/([a-z0-9.-]+)\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/.exec(url);
  if (!match) return null;
  const [, host = '', owner = '', last = ''] = match;
  const repo = last.endsWith('.git') ? last.slice(0, -4) : last;
  if (!isHostName(host) || !isRepoSegment(owner) || !isRepoSegment(repo)) return null;
  return { host, owner, repo };
}

/** The address a repo is cloned from. Built from checked parts, and only here. */
export function cloneUrl(id: RepoId): string {
  if (!isHostName(lower(id.host)) || !isRepoSegment(id.owner) || !isRepoSegment(id.repo)) {
    throw new Error('not a repo that can be cloned');
  }
  return `https://${lower(id.host)}/${id.owner}/${id.repo}.git`;
}

/** A branch or a tag by name: plain characters, no "..", no leading dash, nothing git reads as syntax. */
export function isRepoRef(ref: unknown): ref is string {
  return (
    typeof ref === 'string' &&
    /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(ref) &&
    !ref.includes('..') &&
    !ref.includes('//') &&
    !ref.endsWith('/') &&
    !ref.endsWith('.') &&
    !ref.endsWith('.lock')
  );
}

/**
 * The one name a clone is kept under: host, owner and repo in lower case, and the ref when one is
 * asked for. "Org/Repo" and "org/repo" are one clone; the same repo at two refs is two.
 */
export function cloneKey(id: RepoId, ref?: string | undefined): string {
  return `${lower(id.host)}/${lower(id.owner)}/${lower(id.repo)}${ref === undefined ? '' : `#${ref}`}`;
}
