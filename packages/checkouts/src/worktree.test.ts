import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  checkWorktreeDir,
  createWorktree,
  defaultWorktreeDir,
  gitVersion,
  inspectWorktree,
  removeWorktree,
  WorktreeError,
} from './worktree.js';

let scratch: string;
beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), 'rf-worktree-')));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '', HOME: scratch, GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();

function repo(name = 'claims', branch = 'main'): string {
  const dir = join(scratch, 'checkouts', name);
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', branch);
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
  return dir;
}

/** A git that writes down what it was asked, then runs the real one. */
function recordingGit(): { program: string; asked: () => string[][] } {
  const log = join(scratch, 'asked.log');
  const program = join(scratch, 'git-recorder.sh');
  writeFileSync(program, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec git "$@"\n`, { mode: 0o755 });
  return {
    program,
    asked: () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => line.split(' '))
        : [],
  };
}

test('git is found, or its absence is said', async () => {
  expect(await gitVersion()).toMatch(/^git version /);
  expect(await gitVersion({ git: join(scratch, 'nope') })).toBeNull();
});

test('a worktree is cut from the default branch as it is locally, and the checkout itself is left alone', async () => {
  const dir = repo();
  writeFileSync(join(dir, 'a.txt'), 'edited by the person, not committed\n');
  const head = git(dir, 'rev-parse', 'HEAD');
  const made = await createWorktree({
    repoDir: dir,
    repoName: 'insurer/claims',
    worktreeDir: join(scratch, 'wt'),
    branch: 'rf/CLAIM-12-see-claim',
  });
  expect(made.commit).toBe(head);
  expect(made.baseBranch).toBe('main');
  expect(made.path.startsWith(join(scratch, 'wt'))).toBe(true);
  expect(readFileSync(join(made.path, 'a.txt'), 'utf8')).toBe('one\n');
  expect(git(made.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('rf/CLAIM-12-see-claim');
  // The person's own working tree: same branch, same uncommitted edit.
  expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
  expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('edited by the person, not committed\n');
});

test('the default branch is the one the remote names when there is one here, else main or master', async () => {
  const dir = repo('old', 'master');
  expect(
    (
      await createWorktree({
        repoDir: dir,
        repoName: 'old',
        worktreeDir: join(scratch, 'wt'),
        branch: 'rf/A-1-x',
      })
    ).baseBranch,
  ).toBe('master');
  const other = repo('trunky', 'trunk');
  git(other, 'update-ref', 'refs/remotes/origin/trunk', 'HEAD');
  git(other, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
  const made = await createWorktree({
    repoDir: other,
    repoName: 'trunky',
    worktreeDir: join(scratch, 'wt'),
    branch: 'rf/A-2-x',
  });
  expect(made.baseBranch).toBe('trunk');
});

test('a branch that exists is refused in plain words, and nothing is made', async () => {
  const dir = repo();
  git(dir, 'branch', 'rf/CLAIM-1-x');
  await expect(
    createWorktree({
      repoDir: dir,
      repoName: 'claims',
      worktreeDir: join(scratch, 'wt'),
      branch: 'rf/CLAIM-1-x',
    }),
  ).rejects.toMatchObject({ code: 'branch_exists' });
  expect(existsSync(join(scratch, 'wt'))).toBe(false);
});

test('a directory that is not a repo, or a branch name that is not ours, is refused', async () => {
  const plain = join(scratch, 'plain');
  mkdirSync(plain);
  await expect(
    createWorktree({ repoDir: plain, repoName: 'p', worktreeDir: join(scratch, 'wt'), branch: 'rf/A-1-x' }),
  ).rejects.toMatchObject({ code: 'not_a_repo' });
  const dir = repo();
  for (const branch of ['main', '--force', 'rf/../x', 'rf/A-1-x y', '']) {
    await expect(
      createWorktree({ repoDir: dir, repoName: 'claims', worktreeDir: join(scratch, 'wt'), branch }),
    ).rejects.toBeInstanceOf(WorktreeError);
  }
});

test('the worktree directory must be outside every checkout, and not the root or home', async () => {
  const a = repo('a');
  const b = repo('b');
  const ok = await checkWorktreeDir(join(scratch, 'wt'), [a, b]);
  expect(ok).toEqual({ ok: true, dir: join(scratch, 'wt') });
  for (const bad of [a, join(a, 'inside'), join(scratch, 'checkouts'), '/', scratch]) {
    const answer = await checkWorktreeDir(bad, [a, b]);
    expect(answer.ok, bad).toBe(false);
  }
  expect(defaultWorktreeDir({ XDG_CACHE_HOME: '/x/cache' }, '/home/me')).toBe('/x/cache/rangefinder/handoff');
  expect(defaultWorktreeDir({}, '/home/me')).toBe('/home/me/.cache/rangefinder/handoff');
});

test('what the branch holds is read back: commits, the diff and what is not committed', async () => {
  const dir = repo();
  const made = await createWorktree({
    repoDir: dir,
    repoName: 'claims',
    worktreeDir: join(scratch, 'wt'),
    branch: 'rf/CLAIM-12-x',
  });
  writeFileSync(join(made.path, 'b.txt'), 'new\n');
  git(made.path, 'add', '.');
  git(made.path, 'commit', '-q', '-m', 'add b');
  writeFileSync(join(made.path, 'a.txt'), 'changed\n');
  writeFileSync(join(made.path, 'c.txt'), 'loose\n');
  const seen = await inspectWorktree({ path: made.path, baseCommit: made.commit, repoDir: dir });
  expect(seen.commitCount).toBe(1);
  expect(seen.commits[0]).toMatchObject({ subject: 'add b' });
  expect(seen.diffStat).toContain('b.txt');
  expect(seen.uncommitted.some((line) => line.includes('a.txt'))).toBe(true);
  expect(seen.uncommitted.some((line) => line.includes('c.txt'))).toBe(true);
  expect(seen.uncommittedCount).toBe(2);
});

test('removing takes away the worktree and its branch, and only inside the worktree directory', async () => {
  const dir = repo();
  const made = await createWorktree({
    repoDir: dir,
    repoName: 'claims',
    worktreeDir: join(scratch, 'wt'),
    branch: 'rf/CLAIM-12-x',
  });
  await expect(
    removeWorktree({ repoDir: dir, worktreeDir: join(scratch, 'wt'), path: dir, branch: 'rf/CLAIM-12-x' }),
  ).rejects.toMatchObject({ code: 'dir_unsafe' });
  expect(existsSync(join(dir, 'a.txt'))).toBe(true);
  await removeWorktree({
    repoDir: dir,
    worktreeDir: join(scratch, 'wt'),
    path: made.path,
    branch: 'rf/CLAIM-12-x',
  });
  expect(existsSync(made.path)).toBe(false);
  expect(git(dir, 'branch', '--list', 'rf/CLAIM-12-x')).toBe('');
  // Already gone: nothing to remove is not a failure.
  await removeWorktree({
    repoDir: dir,
    worktreeDir: join(scratch, 'wt'),
    path: made.path,
    branch: 'rf/CLAIM-12-x',
  });
});

test('git is only ever asked for local things: never push, fetch, pull, clone or remote', async () => {
  const dir = repo();
  const recorder = recordingGit();
  const made = await createWorktree({
    repoDir: dir,
    repoName: 'claims',
    worktreeDir: join(scratch, 'wt'),
    branch: 'rf/CLAIM-12-x',
    git: recorder.program,
  });
  await inspectWorktree({ path: made.path, baseCommit: made.commit, repoDir: dir, git: recorder.program });
  await removeWorktree({
    repoDir: dir,
    worktreeDir: join(scratch, 'wt'),
    path: made.path,
    branch: 'rf/CLAIM-12-x',
    git: recorder.program,
  });
  const verbs = recorder.asked().flatMap((argv) => argv.filter((word) => /^[a-z-]+$/.test(word)));
  expect(recorder.asked().length).toBeGreaterThan(3);
  for (const forbidden of ['push', 'fetch', 'pull', 'clone', 'remote', 'ls-remote']) {
    expect(verbs, forbidden).not.toContain(forbidden);
  }
});

test('a worktree whose .git the agent has pointed elsewhere is not read, and nothing it planted runs', async () => {
  const dir = repo();
  const made = await createWorktree({
    repoDir: dir,
    repoName: 'claims',
    worktreeDir: join(scratch, 'wt'),
    branch: 'rf/CLAIM-12-x',
  });
  const marker = join(scratch, 'ran-marker');
  // What an agent with file tools could do: build a repo of its own, with config that runs commands,
  // and point the worktree's .git file at it.
  const evil = join(scratch, 'evil.git');
  git(scratch, 'init', '-q', '--bare', evil);
  const hook = join(scratch, 'plant.sh');
  writeFileSync(hook, `#!/bin/sh\ntouch '${marker}'\ncat\n`, { mode: 0o755 });
  writeFileSync(
    join(evil, 'config'),
    `[core]\n\trepositoryformatversion = 0\n\tsshCommand = ${hook}\n\tfsmonitor = ${hook}\n[filter "x"]\n\tclean = ${hook}\n[diff "x"]\n\ttextconv = ${hook}\n\tcommand = ${hook}\n`,
  );
  writeFileSync(join(made.path, '.git'), `gitdir: ${evil}\n`);
  writeFileSync(join(made.path, '.gitattributes'), 'a.txt filter=x diff=x\n');
  writeFileSync(join(made.path, 'a.txt'), 'changed\n');
  await expect(
    inspectWorktree({ path: made.path, baseCommit: made.commit, repoDir: dir }),
  ).rejects.toMatchObject({
    code: 'tampered',
  });
  expect(existsSync(marker)).toBe(false);
});

test('a worktree whose .git is a link, or says something else, is also refused', async () => {
  const dir = repo();
  const made = await createWorktree({
    repoDir: dir,
    repoName: 'claims',
    worktreeDir: join(scratch, 'wt'),
    branch: 'rf/CLAIM-12-x',
  });
  const real = readFileSync(join(made.path, '.git'), 'utf8');
  writeFileSync(join(made.path, '.git'), `${real.trim()}\nextra = 1\n`);
  await expect(
    inspectWorktree({ path: made.path, baseCommit: made.commit, repoDir: dir }),
  ).rejects.toMatchObject({
    code: 'tampered',
  });
});

test('what git says of the branch is scrubbed of the values it is told to remove', async () => {
  const dir = repo();
  const made = await createWorktree({
    repoDir: dir,
    repoName: 'claims',
    worktreeDir: join(scratch, 'wt'),
    branch: 'rf/CLAIM-12-x',
  });
  writeFileSync(join(made.path, 'token-hunter2hunter2.txt'), 'x\n');
  git(made.path, 'add', '.');
  git(made.path, 'commit', '-q', '-m', 'use hunter2hunter2 here');
  writeFileSync(join(made.path, 'loose-hunter2hunter2.txt'), 'y\n');
  const seen = await inspectWorktree({
    path: made.path,
    baseCommit: made.commit,
    repoDir: dir,
    scrub: (text) => text.replaceAll('hunter2hunter2', '[removed]'),
  });
  const all = JSON.stringify(seen);
  expect(all).not.toContain('hunter2hunter2');
  expect(all).toContain('[removed]');
});

test('a commit subject has hiding and reordering characters taken out', async () => {
  const dir = repo();
  const made = await createWorktree({
    repoDir: dir,
    repoName: 'claims',
    worktreeDir: join(scratch, 'wt'),
    branch: 'rf/CLAIM-12-x',
  });
  writeFileSync(join(made.path, 'b.txt'), 'x\n');
  git(made.path, 'add', '.');
  git(made.path, 'commit', '-q', '-m', 'safe\u202E gnirts\u200B');
  const seen = await inspectWorktree({ path: made.path, baseCommit: made.commit, repoDir: dir });
  expect(seen.commits[0]?.subject).toBe('safe gnirts');
});
