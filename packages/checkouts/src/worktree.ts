import { execFile } from 'node:child_process';
import { lstat, mkdir, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';

/**
 * Git worktrees for work handed to an agent on a person's own machine. Everything here is local:
 * there is no push, fetch, pull, clone or remote anywhere in this file, and a test holds that.
 * What a person's checkout holds, and what is uncommitted in it, is never touched: the work is
 * done in a separate worktree, on a branch made for it, from the default branch's tip as it is
 * in the checkout now.
 */

export type WorktreeCode =
  | 'git_missing'
  | 'not_a_repo'
  | 'no_default_branch'
  | 'bad_branch'
  | 'branch_exists'
  | 'path_exists'
  | 'dir_unsafe'
  | 'tampered'
  | 'git_failed';

/** Why a worktree could not be made, read, or removed, in words a page can show as they are. */
export class WorktreeError extends Error {
  constructor(
    readonly code: WorktreeCode,
    message: string,
  ) {
    super(message);
    this.name = 'WorktreeError';
  }
}

export interface GitOptions {
  /** The git program. Tests pass a stand-in; the default is `git` on the PATH. */
  git?: string | undefined;
  timeoutMs?: number | undefined;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 1_000_000;
/** The branches a hand-off makes: rf/<ticket-key>-<slug>, bounded. Anything else is refused. */
const BRANCH = /^rf\/[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,12}(?:-[a-z0-9]+)*$/;
const MAX_BRANCH = 80;
const MAX_COMMITS_SHOWN = 30;
const MAX_STAT_LINES = 40;
const MAX_UNCOMMITTED_SHOWN = 50;

/** Text from git (a commit's subject, a file name) as plain text a page may show. */
const plain = (text: string): string =>
  text.replace(/[\p{Cc}\p{Zl}\p{Zp}\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/gu, (char) =>
    char === '\n' || char === '\t' ? char : '',
  );

function gitEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...extra };
  for (const name of ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'USER', 'LOGNAME', 'SystemRoot']) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

interface Ran {
  code: number;
  stdout: string;
  stderr: string;
}

/** One git command: fixed arguments, a made-up environment, a time limit. Never a shell. */
function run(
  cwd: string,
  args: readonly string[],
  options: GitOptions = {},
  extraEnv: Record<string, string> = {},
): Promise<Ran> {
  return new Promise((resolveRun, reject) => {
    // The person's own hooks are not run by Rangefinder's git commands.
    const argv = [
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'diff.external=',
      '-c',
      'core.pager=cat',
      ...args,
    ];
    execFile(
      options.git ?? 'git',
      argv,
      {
        cwd,
        env: gitEnv(extraEnv),
        timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT_BYTES,
        windowsHide: true,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (error === null) return resolveRun({ code: 0, stdout, stderr });
        const failure = error as NodeJS.ErrnoException & { code?: string | number };
        if (failure.code === 'ENOENT') {
          return reject(new WorktreeError('git_missing', 'git was not found on this machine.'));
        }
        if (typeof failure.code === 'number') return resolveRun({ code: failure.code, stdout, stderr });
        reject(
          new WorktreeError('git_failed', 'git did not finish: it could not be run or it took too long.'),
        );
      },
    );
  });
}

/** What `git --version` says, or null when git is not there. */
export async function gitVersion(options: GitOptions = {}): Promise<string | null> {
  try {
    const ran = await run(process.cwd(), ['--version'], options);
    return ran.code === 0 ? plain(ran.stdout).trim().slice(0, 100) : null;
  } catch {
    return null;
  }
}

/** Where worktrees go when the config does not say: under the person's own cache directory. */
export function defaultWorktreeDir(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string {
  const cache =
    env.XDG_CACHE_HOME !== undefined && isAbsolute(env.XDG_CACHE_HOME)
      ? env.XDG_CACHE_HOME
      : join(home, '.cache');
  return join(cache, 'rangefinder', 'handoff');
}

/** The real path of a path that may not exist yet: its nearest existing parent, with what follows. */
async function realish(path: string): Promise<string> {
  const absolute = resolve(path);
  const rest: string[] = [];
  let at = absolute;
  for (;;) {
    try {
      return join(await realpath(at), ...rest.reverse());
    } catch {
      const up = dirname(at);
      if (up === at) return absolute;
      rest.push(basename(at));
      at = up;
    }
  }
}

const inside = (inner: string, outer: string): boolean =>
  inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);

/**
 * Whether a directory may hold worktrees: absolute, not the whole filesystem or the home
 * directory, and outside every checkout (neither inside one nor holding one). An agent started
 * in a worktree must never be started somewhere a checkout is.
 */
export async function checkWorktreeDir(
  path: string,
  checkoutDirs: readonly string[],
): Promise<{ ok: true; dir: string } | { ok: false; reason: string }> {
  if (!isAbsolute(path)) return { ok: false, reason: 'handoff.worktreeDir must be an absolute path.' };
  const dir = await realish(path);
  if (parse(dir).root === dir) {
    return {
      ok: false,
      reason: 'handoff.worktreeDir is the whole filesystem: it must be a directory of its own.',
    };
  }
  const home = await realpath(homedir()).catch(() => null);
  if (home !== null && dir === home) {
    return {
      ok: false,
      reason: 'handoff.worktreeDir is your home directory: it must be a directory of its own.',
    };
  }
  for (const checkout of checkoutDirs) {
    const there = await realish(checkout);
    if (inside(dir, there) || inside(there, dir)) {
      return {
        ok: false,
        reason:
          'handoff.worktreeDir is a checkout, is inside one, or holds one. It must be a directory outside every checkout, so that an agent started there never reads or changes your own working tree.',
      };
    }
  }
  return { ok: true, dir };
}

async function isRepo(repoDir: string, options: GitOptions): Promise<boolean> {
  const ran = await run(repoDir, ['rev-parse', '--is-inside-work-tree'], options);
  return ran.code === 0 && ran.stdout.trim() === 'true';
}

/** The default branch's name and its tip, as the checkout has them now: the local branch where there is one. */
async function defaultTip(repoDir: string, options: GitOptions): Promise<{ branch: string; commit: string }> {
  const candidates: string[] = [];
  const head = await run(repoDir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], options);
  const named = head.code === 0 ? head.stdout.trim().replace(/^origin\//, '') : '';
  if (/^[A-Za-z0-9._/-]{1,100}$/.test(named)) candidates.push(named);
  candidates.push('main', 'master');
  for (const name of candidates) {
    for (const ref of [`refs/heads/${name}`, `refs/remotes/origin/${name}`]) {
      const found = await run(repoDir, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], options);
      if (found.code === 0 && /^[0-9a-f]{40,64}$/.test(found.stdout.trim())) {
        return { branch: name, commit: found.stdout.trim() };
      }
    }
  }
  throw new WorktreeError(
    'no_default_branch',
    'No default branch was found in this checkout (the one origin names, main or master), so there is nothing to cut the work from.',
  );
}

const segment = (name: string): string =>
  name
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^\.+/, '_')
    .slice(0, 80) || 'repo';

/** Where the worktree for a branch of a repo is, under the worktree directory. */
export const worktreePath = (worktreeDir: string, repoName: string, branch: string): string =>
  join(worktreeDir, segment(repoName), segment(branch.replace(/\//g, '__')));

export interface CreatedWorktree {
  path: string;
  branch: string;
  /** The default branch the work was cut from, and the commit its tip was at. */
  baseBranch: string;
  commit: string;
}

/**
 * Makes a worktree on a new branch, cut from the tip of the checkout's default branch as it is
 * locally (nothing is fetched). Refuses a branch that exists and a path that is there; nothing is
 * left behind by a refusal.
 */
export async function createWorktree(
  input: {
    repoDir: string;
    repoName: string;
    worktreeDir: string;
    branch: string;
  } & GitOptions,
): Promise<CreatedWorktree> {
  const { repoDir, branch } = input;
  if (!BRANCH.test(branch) || branch.length > MAX_BRANCH) {
    throw new WorktreeError('bad_branch', 'That is not a branch name a hand-off makes.');
  }
  if (!(await isRepo(repoDir, input))) {
    throw new WorktreeError('not_a_repo', 'The checkout configured for this repo is not a git repository.');
  }
  const exists = await run(repoDir, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], input);
  if (exists.code === 0) {
    throw new WorktreeError(
      'branch_exists',
      `The branch ${branch} already exists in that checkout. Nothing was made.`,
    );
  }
  const base = await defaultTip(repoDir, input);
  const path = worktreePath(input.worktreeDir, input.repoName, branch);
  if (
    await stat(path).then(
      () => true,
      () => false,
    )
  ) {
    throw new WorktreeError(
      'path_exists',
      'The directory for this worktree is already there. Nothing was made.',
    );
  }
  await mkdir(dirname(path), { recursive: true });
  const added = await run(repoDir, ['worktree', 'add', '-q', '-b', branch, path, base.commit], input);
  if (added.code !== 0) {
    await rm(path, { recursive: true, force: true }).catch(() => undefined);
    throw new WorktreeError(
      'git_failed',
      `git could not make the worktree: ${plain(added.stderr).trim().split('\n')[0]?.slice(0, 200) ?? 'no reason given'}`,
    );
  }
  return { path: await realpath(path), branch, baseBranch: base.branch, commit: base.commit };
}

export interface WorktreeState {
  commitCount: number;
  commits: Array<{ sha: string; subject: string }>;
  /** `git diff --stat` between the commit the work was cut from and the branch's tip, bounded. */
  diffStat: string;
  /** Lines of `git status --porcelain`: what is not committed. */
  uncommitted: string[];
  uncommittedCount: number;
}

const TAMPERED =
  'The worktree was changed so that its .git file no longer points where Rangefinder made it, so it was not read: an agent may have tampered with it. Nothing in it was run. Look at it yourself before you trust anything in it.';

/**
 * The directory git keeps for this worktree in the checkout's own .git: somewhere an agent
 * working in the worktree cannot write. Found from the checkout's list, never from the worktree.
 */
async function adminDirOf(repoDir: string, path: string, options: GitOptions): Promise<string | null> {
  const common = await run(repoDir, ['rev-parse', '--git-common-dir'], options);
  if (common.code !== 0) return null;
  const commonDir = resolve(repoDir, common.stdout.trim());
  const here = await realpath(path).catch(() => null);
  if (here === null) return null;
  const listed = await readdir(join(commonDir, 'worktrees')).catch(() => [] as string[]);
  for (const id of listed) {
    const admin = join(commonDir, 'worktrees', id);
    const pointer = await readFile(join(admin, 'gitdir'), 'utf8').catch(() => null);
    if (pointer === null) continue;
    const dotGit = await realpath(pointer.trim()).catch(() => null);
    if (dotGit === join(here, '.git')) return admin;
  }
  return null;
}

/** Whether the worktree's .git is a plain file holding exactly the one line that names its admin directory. */
async function dotGitIsUntouched(path: string, admin: string): Promise<boolean> {
  const file = join(path, '.git');
  const info = await lstat(file).catch(() => null);
  if (info === null || !info.isFile() || info.size > 4096) return false;
  const text = await readFile(file, 'utf8').catch(() => '');
  const match = /^gitdir: ([^\n\r]+)\n?$/.exec(text);
  if (match?.[1] === undefined) return false;
  const named = await realpath(match[1]).catch(() => null);
  const expected = await realpath(admin).catch(() => null);
  return named !== null && named === expected;
}

/**
 * What the branch holds beyond the commit it was cut from, and what is not yet committed. Reads
 * only. The worktree is a directory an agent could write, so git is not allowed to find its
 * repository there: it is told the checkout's own directory for this worktree, and the worktree's
 * .git must still be exactly what git wrote. Config of the person and of the system is not read
 * and diff drivers, filters and hooks are off.
 */
export async function inspectWorktree(
  input: {
    path: string;
    baseCommit: string;
    /** The checkout the worktree was made from. */
    repoDir: string;
    /** Takes values (an agent's environment) out of what git says. */
    scrub?: ((text: string) => string) | undefined;
  } & GitOptions,
): Promise<WorktreeState> {
  if (!/^[0-9a-f]{7,64}$/.test(input.baseCommit)) {
    throw new WorktreeError('git_failed', 'The commit the work was cut from is not known.');
  }
  const admin = await adminDirOf(input.repoDir, input.path, input);
  if (admin === null || !(await dotGitIsUntouched(input.path, admin))) {
    throw new WorktreeError('tampered', TAMPERED);
  }
  const env = {
    GIT_DIR: admin,
    GIT_WORK_TREE: input.path,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ATTR_NOSYSTEM: '1',
  };
  const scrub = input.scrub ?? ((text: string) => text);
  const read = (args: string[]) => run(input.path, args, input, env);
  const range = `${input.baseCommit}..HEAD`;
  const count = await read(['rev-list', '--count', range]);
  const log = await read(['log', '--no-textconv', '--format=%h%x09%s', `-n${MAX_COMMITS_SHOWN}`, range]);
  const stat = await read(['diff', '--no-textconv', '--no-ext-diff', '--stat=100', input.baseCommit, 'HEAD']);
  const status = await read(['status', '--porcelain=v1', '--untracked-files=all']);
  if (count.code !== 0 || log.code !== 0) {
    throw new WorktreeError('git_failed', 'git could not read the branch in that worktree.');
  }
  const statLines = plain(scrub(stat.stdout)).split('\n').filter(Boolean);
  const dirty = plain(scrub(status.stdout)).split('\n').filter(Boolean);
  return {
    commitCount: Number.parseInt(count.stdout.trim(), 10) || 0,
    commits: scrub(log.stdout)
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [sha = '', ...subject] = plain(line).split('\t');
        return { sha, subject: subject.join('\t').slice(0, 200) };
      }),
    diffStat: [
      ...statLines.slice(0, MAX_STAT_LINES),
      ...(statLines.length > MAX_STAT_LINES
        ? [`(${statLines.length - MAX_STAT_LINES} more lines not shown)`]
        : []),
    ].join('\n'),
    uncommitted: dirty.slice(0, MAX_UNCOMMITTED_SHOWN).map((line) => line.slice(0, 300)),
    uncommittedCount: dirty.length,
  };
}

/**
 * Removes a worktree and its branch: an explicit person's act. It refuses a path that is not
 * under the worktree directory, so that no call can ever remove a checkout. Nothing there to
 * remove is not a failure.
 */
export async function removeWorktree(
  input: { repoDir: string; worktreeDir: string; path: string; branch: string } & GitOptions,
): Promise<void> {
  if (!BRANCH.test(input.branch) || input.branch.length > MAX_BRANCH) {
    throw new WorktreeError('bad_branch', 'That is not a branch name a hand-off makes.');
  }
  const root = await realish(input.worktreeDir);
  const path = await realish(input.path);
  if (!inside(path, root) || path === root) {
    throw new WorktreeError(
      'dir_unsafe',
      'That directory is not under the worktree directory, so it was not removed.',
    );
  }
  if (
    await stat(path).then(
      () => true,
      () => false,
    )
  ) {
    const removed = await run(input.repoDir, ['worktree', 'remove', '--force', path], input);
    if (removed.code !== 0) {
      await rm(path, { recursive: true, force: true });
    }
  }
  await run(input.repoDir, ['worktree', 'prune'], input);
  const there = await run(
    input.repoDir,
    ['rev-parse', '--verify', '--quiet', `refs/heads/${input.branch}`],
    input,
  );
  if (there.code === 0) {
    const deleted = await run(input.repoDir, ['branch', '-D', input.branch], input);
    if (deleted.code !== 0) {
      throw new WorktreeError('git_failed', `git could not remove the branch ${input.branch}.`);
    }
  }
}
