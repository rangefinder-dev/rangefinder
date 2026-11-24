import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { CheckoutError, Checkouts, type CheckoutsOptions, CREDENTIAL_HELPER, dirSize } from './checkouts.js';
import { parseRepoPattern, type RepoPattern } from './repo-id.js';

const HOST = 'git.example.com';
const TOKEN = 'MARKER-git-token-5e1f0c9a';
const scratch = () => mkdtempSync(join(tmpdir(), 'rf-checkouts-'));

const GIT_ENV = {
  PATH: process.env.PATH ?? '',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.com',
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).toString();

/** A bare repo at <root>/<owner>/<repo>.git, standing in for the remote, and a work tree to push from. */
function remote(
  root: string,
  owner: string,
  repo: string,
  files: Record<string, string>,
  fill?: (work: string) => void,
) {
  const bare = join(root, owner, `${repo}.git`);
  mkdirSync(bare, { recursive: true });
  git(bare, 'init', '--bare', '--quiet', '--initial-branch=main');
  const work = join(root, 'work', owner, repo);
  mkdirSync(work, { recursive: true });
  git(work, 'init', '--quiet', '--initial-branch=main');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(work, name, '..'), { recursive: true });
    writeFileSync(join(work, name), text);
  }
  fill?.(work);
  git(work, 'add', '-A');
  git(work, 'commit', '--quiet', '-m', 'first');
  git(work, 'push', '--quiet', bare, 'main');
  return {
    bare,
    work,
    push(more: Record<string, string>) {
      for (const [name, text] of Object.entries(more)) writeFileSync(join(work, name), text);
      git(work, 'add', '-A');
      git(work, 'commit', '--quiet', '-m', 'more');
      git(work, 'push', '--quiet', bare, 'main');
    },
  };
}

const patterns = (...texts: string[]): RepoPattern[] =>
  texts.map((text) => {
    const read = parseRepoPattern(text, [HOST]);
    if (!read.ok) throw new Error(read.problem);
    return read.pattern;
  });

function checkouts(root: string, over: Partial<CheckoutsOptions> = {}) {
  let now = 1_000_000;
  const dir = join(root, 'clones');
  const made = new Checkouts({
    dir,
    allowed: patterns('acme/*'),
    maxRepos: 5,
    maxRepoBytes: 5_000_000,
    gitTimeoutMs: 20_000,
    fileRemotes: (url) => `file://${join(root, new URL(url).pathname)}`,
    now: () => now,
    ...over,
  });
  return {
    made,
    dir,
    tick: (ms: number) => {
      now += ms;
    },
  };
}
const acme = (repo: string, ref?: string) => ({
  id: { host: HOST, owner: 'acme', repo },
  ...(ref ? { ref } : {}),
});

function code(work: Promise<unknown>): Promise<string> {
  return work.then(
    () => 'no error',
    (error) => (error instanceof CheckoutError ? error.code : `other: ${String(error)}`),
  );
}

/** Every file under a directory, as path and text. */
function everything(dir: string): string {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      out.push(path);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push(readFileSync(path, 'latin1'));
    }
  };
  walk(dir);
  return out.join('\n');
}

test('a repo is cloned on first need, shallow, into a directory named by a hash and closed to others', async () => {
  const root = scratch();
  remote(root, 'acme', 'claims', { 'README.md': 'hello\n', 'src/a.ts': 'export const a = 1;\n' });
  const { made, dir } = checkouts(root);
  const lease = await made.ensure(acme('claims'), TOKEN);
  expect(lease.how).toBe('cloned');
  expect(readFileSync(join(lease.dir, 'src/a.ts'), 'utf8')).toBe('export const a = 1;\n');
  expect(lease.dir).not.toContain('claims');
  expect(lease.dir).toMatch(/\/repos\/[0-9a-f]{32}\/t-[0-9a-f]{12}$/);
  expect(statSync(join(lease.dir, '..')).mode & 0o777).toBe(0o700);
  expect(statSync(join(dir, 'repos')).mode & 0o777).toBe(0o700);
  expect(git(lease.dir, 'rev-list', '--count', 'HEAD').trim()).toBe('1');
  expect(await made.fetchedAt(acme('claims'))).toBe(lease.fetchedAt);
  lease.release();
});

test('the token is nowhere in the clone directory, and the address is not in its config', async () => {
  const root = scratch();
  remote(root, 'acme', 'claims', { 'README.md': 'hello\n' });
  const { made, dir } = checkouts(root);
  (await made.ensure(acme('claims'), TOKEN)).release();
  const all = everything(dir);
  expect(all).not.toContain(TOKEN);
  expect(all).not.toContain('x-access-token');
  const lease = await made.ensure(acme('claims'), TOKEN);
  expect(readFileSync(join(lease.dir, '.git/config'), 'utf8')).not.toContain('url');
});

/** A stand-in for git that writes down its arguments and its environment, and makes what a clone would. */
function stubGit(
  root: string,
  behaviour = '',
): { program: string; calls: () => { argv: string[]; env: string }[] } {
  const log = join(root, 'git-calls');
  mkdirSync(log, { recursive: true });
  const program = join(root, 'stub-git.sh');
  writeFileSync(
    program,
    `#!/bin/sh
n=$(ls "${log}" | wc -l)
for a in "$@"; do printf '%s\\n' "$a"; done > "${log}/$n.argv"
env > "${log}/$n.env"
${behaviour}
for a in "$@"; do last="$a"; done
case " $* " in *" init "*) mkdir -p "$last/.git"; : > "$last/.git/HEAD";; esac
exit 0
`,
  );
  chmodSync(program, 0o755);
  return {
    program,
    calls: () =>
      readdirSync(log)
        .filter((name) => name.endsWith('.argv'))
        .sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))
        .map((name) => ({
          argv: readFileSync(join(log, name), 'utf8').split('\n').slice(0, -1),
          env: readFileSync(join(log, name.replace('.argv', '.env')), 'utf8'),
        })),
  };
}

test('every git call is hardened, the address and ref come after --, and the token is in no argument', async () => {
  const root = scratch();
  const stub = stubGit(root);
  const { made, dir } = checkouts(root, { git: stub.program, fileRemotes: undefined as never });
  (await made.ensure(acme('Claims', 'release/1.2'), TOKEN)).release();
  const calls = stub.calls();
  expect(calls.map((call) => call.argv.find((arg) => ['init', 'fetch', 'reset'].includes(arg)))).toEqual([
    'init',
    'fetch',
    'reset',
  ]);
  for (const call of calls) {
    const text = call.argv.join('\n');
    for (const setting of [
      'protocol.allow=never',
      'protocol.https.allow=always',
      'core.hooksPath=/dev/null',
      'core.symlinks=false',
      'fetch.fsckObjects=true',
      'http.followRedirects=false',
      'credential.helper=',
    ]) {
      expect(call.argv).toContain(setting);
    }
    expect(text).not.toContain('protocol.file.allow');
    expect(text).not.toContain(TOKEN);
    expect(call.env).toContain('GIT_TERMINAL_PROMPT=0');
    expect(call.env).toContain('GIT_CONFIG_NOSYSTEM=1');
    expect(call.env).toContain('GIT_CONFIG_GLOBAL=/dev/null');
    expect(call.env).toContain('GIT_LFS_SKIP_SMUDGE=1');
    expect(call.env).toContain(`HOME=${join(dir, 'home')}`);
    // Nothing of the server's own environment but the few named things.
    expect(call.env).not.toContain('npm_');
  }
  const fetch = calls[1]?.argv ?? [];
  expect(fetch.slice(fetch.indexOf('fetch'))).toEqual([
    'fetch',
    '--quiet',
    '--depth=1',
    '--no-tags',
    '--no-recurse-submodules',
    '--',
    'https://git.example.com/acme/Claims.git',
    'release/1.2',
  ]);
  // Only the fetch is given the token, and only in its environment.
  expect(calls[1]?.env).toContain(`RANGEFINDER_GIT_TOKEN=${TOKEN}`);
  expect(calls[1]?.env).toContain(`RANGEFINDER_GIT_HOST=${HOST}`);
  expect(calls[0]?.env).not.toContain(TOKEN);
  expect(calls[2]?.env).not.toContain(TOKEN);
  expect(everything(dir)).not.toContain(TOKEN);
});

test('what is not allowed never reaches git, whatever it is', async () => {
  const root = scratch();
  const stub = stubGit(root);
  const { made } = checkouts(root, { git: stub.program });
  const tries = [
    { id: { host: HOST, owner: 'other', repo: 'claims' } },
    { id: { host: 'evil.example.com', owner: 'acme', repo: 'claims' } },
    { id: { host: HOST, owner: 'acme', repo: '..' } },
    { id: { host: HOST, owner: 'acme', repo: '--upload-pack=touch x' } },
    { id: { host: HOST, owner: 'acme', repo: '-x' } },
    { id: { host: HOST, owner: 'acme', repo: 'x.git' } },
    { id: { host: HOST, owner: 'acme', repo: 'a/b' } },
    { id: { host: HOST, owner: 'acme', repo: 'claims' }, ref: '--upload-pack=x' },
    { id: { host: HOST, owner: 'acme', repo: 'claims' }, ref: 'a..b' },
    { id: { host: HOST, owner: 'acme', repo: 'claims' }, ref: 'a b' },
  ];
  for (const spec of tries) expect(await code(made.ensure(spec, TOKEN))).toBe('not_allowed');
  expect(await code(made.ensure(acme('claims'), 'two\nlines'))).toBe('bad_token');
  expect(stub.calls()).toEqual([]);
});

test("a failure says a code, and git's own words carry no token", async () => {
  const root = scratch();
  const stub = stubGit(
    root,
    `case " $* " in *" fetch "*) echo "fatal: bad $RANGEFINDER_GIT_TOKEN here" >&2; exit 128;; esac`,
  );
  const { made, dir } = checkouts(root, { git: stub.program });
  const error = await made.ensure(acme('claims'), TOKEN).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(CheckoutError);
  const failure = error as CheckoutError;
  expect(failure.code).toBe('clone_failed');
  expect(failure.message).not.toContain(TOKEN);
  expect(failure.detail).not.toContain(TOKEN);
  expect(failure.detail).toContain('[removed]');
  // Nothing half-made is left behind.
  expect(readdirSync(join(dir, 'repos'))).toEqual([]);
  expect(
    await code(checkouts(root, { git: join(root, 'no-such-git') }).made.ensure(acme('claims'), TOKEN)),
  ).toBe('unusable');
});

test('the credential helper gives the token to the one host over https and to nothing else', () => {
  const ask = (wanted: string, env: Record<string, string>) =>
    spawnSync(
      'git',
      ['-c', 'credential.helper=', '-c', `credential.helper=${CREDENTIAL_HELPER}`, 'credential', 'fill'],
      {
        input: wanted,
        env: { ...GIT_ENV, GIT_TERMINAL_PROMPT: '0', ...env },
      },
    ).stdout.toString();
  const env = {
    RANGEFINDER_GIT_TOKEN: TOKEN,
    RANGEFINDER_GIT_HOST: HOST,
    RANGEFINDER_GIT_USER: 'x-access-token',
  };
  const right = ask(`protocol=https\nhost=${HOST}\n\n`, env);
  expect(right).toContain(`password=${TOKEN}`);
  expect(right).toContain('username=x-access-token');
  expect(ask('protocol=https\nhost=evil.example.com\n\n', env)).not.toContain(TOKEN);
  expect(ask(`protocol=https\nhost=${HOST}.evil.example\n\n`, env)).not.toContain(TOKEN);
  expect(ask(`protocol=http\nhost=${HOST}\n\n`, env)).not.toContain(TOKEN);
  expect(ask(`protocol=https\nhost=${HOST}\n\n`, { RANGEFINDER_GIT_HOST: HOST })).not.toContain('password=');
});

test('a clone is refreshed when it is old, and not before', async () => {
  const root = scratch();
  const origin = remote(root, 'acme', 'claims', { 'a.txt': 'one\n' });
  const { made, tick } = checkouts(root, { refreshAfterMs: 60_000 });
  const first = await made.ensure(acme('claims'), TOKEN);
  first.release();
  origin.push({ 'a.txt': 'two\n', 'b.txt': 'new\n' });
  tick(30_000);
  const soon = await made.ensure(acme('claims'), TOKEN);
  expect(soon.how).toBe('fresh');
  expect(readFileSync(join(soon.dir, 'a.txt'), 'utf8')).toBe('one\n');
  soon.release();
  tick(40_000);
  const later = await made.ensure(acme('claims'), TOKEN);
  expect(later.how).toBe('refreshed');
  expect(later.fetchedAt).toBeGreaterThan(first.fetchedAt);
  expect(readFileSync(join(later.dir, 'a.txt'), 'utf8')).toBe('two\n');
  expect(existsSync(join(later.dir, 'b.txt'))).toBe(true);
  later.release();
});

test('a refresh that fails keeps the old files and says how old they are', async () => {
  const root = scratch();
  const origin = remote(root, 'acme', 'claims', { 'a.txt': 'one\n' });
  const { made, tick } = checkouts(root, { refreshAfterMs: 60_000 });
  const first = await made.ensure(acme('claims'), TOKEN);
  first.release();
  execFileSync('mv', [origin.bare, `${origin.bare}.gone`]);
  tick(120_000);
  const kept = await made.ensure(acme('claims'), TOKEN);
  expect(kept.how).toBe('kept');
  expect(kept.fetchedAt).toBe(first.fetchedAt);
  expect(readFileSync(join(kept.dir, 'a.txt'), 'utf8')).toBe('one\n');
  kept.release();
});

test('one clone for a repo whatever the letter case, and another for another ref', async () => {
  const root = scratch();
  const origin = remote(root, 'acme', 'claims', { 'a.txt': 'one\n' });
  git(origin.work, 'checkout', '--quiet', '-b', 'next');
  writeFileSync(join(origin.work, 'a.txt'), 'next\n');
  git(origin.work, 'commit', '--quiet', '-am', 'next');
  git(origin.work, 'push', '--quiet', origin.bare, 'next');
  const { made } = checkouts(root, {
    fileRemotes: (url) => `file://${join(root, new URL(url).pathname.toLowerCase())}`,
  });
  const a = await made.ensure({ id: { host: HOST, owner: 'Acme', repo: 'Claims' } }, TOKEN);
  const b = await made.ensure(acme('claims'), TOKEN);
  expect(b.dir).toBe(a.dir);
  expect(b.how).toBe('fresh');
  const next = await made.ensure(acme('claims', 'next'), TOKEN);
  expect(next.dir).not.toBe(a.dir);
  expect(readFileSync(join(next.dir, 'a.txt'), 'utf8')).toBe('next\n');
  expect(await made.count()).toBe(2);
});

test('a repo over the size cap is removed and reported as too big', async () => {
  const root = scratch();
  remote(root, 'acme', 'huge', {}, (work) => {
    // Compresses to almost nothing and unpacks to 3 MB: the cap is on what lands on disk.
    writeFileSync(join(work, 'big.bin'), Buffer.alloc(3_000_000, 0x61));
  });
  const { made, dir } = checkouts(root, { maxRepoBytes: 1_000_000 });
  expect(await code(made.ensure(acme('huge'), TOKEN))).toBe('too_big');
  expect(readdirSync(join(dir, 'repos'))).toEqual([]);
});

test('a repo with more files than are counted is too big', async () => {
  const root = scratch();
  const dir = join(root, 'many');
  mkdirSync(dir);
  for (let i = 0; i < 30; i += 1) writeFileSync(join(dir, `f${i}`), '');
  expect((await dirSize(dir, 1_000_000, 20)).over).toBe(true);
  expect((await dirSize(dir, 1_000_000, 100)).over).toBe(false);
});

test('a git that never finishes is stopped at the time limit, and on abort', async () => {
  const root = scratch();
  const stub = stubGit(root, `case " $* " in *" fetch "*) sleep 30;; esac`);
  const slow = checkouts(root, { git: stub.program, gitTimeoutMs: 300 });
  const started = Date.now();
  expect(await code(slow.made.ensure(acme('claims'), TOKEN))).toBe('clone_failed');
  expect(Date.now() - started).toBeLessThan(5000);

  const abort = new AbortController();
  const waiting = checkouts(scratch(), { git: stub.program, gitTimeoutMs: 20_000 });
  const work = code(waiting.made.ensure(acme('claims'), TOKEN, { signal: abort.signal }));
  setTimeout(() => abort.abort(), 200);
  expect(await work).toBe('cancelled');
  expect(Date.now() - started).toBeLessThan(8000);
});

test('when full, the least recently used clone goes, and never one in use', async () => {
  const root = scratch();
  for (const name of ['a', 'b', 'c', 'd']) remote(root, 'acme', name, { 'f.txt': `${name}\n` });
  const { made, dir, tick } = checkouts(root, { maxRepos: 2 });
  const a = await made.ensure(acme('a'), TOKEN);
  a.release();
  tick(1000);
  const b = await made.ensure(acme('b'), TOKEN);
  b.release();
  tick(1000);
  // Used again, so "b" is now the one least recently used.
  (await made.ensure(acme('a'), TOKEN)).release();
  tick(1000);
  const c = await made.ensure(acme('c'), TOKEN);
  expect(await made.count()).toBe(2);
  expect(existsSync(join(dir, 'repos', Checkouts.dirName(`${HOST}/acme/b`)))).toBe(false);
  expect(existsSync(a.dir)).toBe(true);
  // Both that are left are held: there is no room, and nothing is removed to make any.
  const heldA = await made.ensure(acme('a'), TOKEN);
  expect(await code(made.ensure(acme('d'), TOKEN))).toBe('full');
  expect(existsSync(a.dir) && existsSync(c.dir)).toBe(true);
  heldA.release();
  c.release();
  (await made.ensure(acme('d'), TOKEN)).release();
  expect(await made.count()).toBe(2);
});

test('two askings for one repo at once make one clone', async () => {
  const root = scratch();
  remote(root, 'acme', 'claims', { 'a.txt': 'one\n' });
  const { made } = checkouts(root);
  const [a, b] = await Promise.all([made.ensure(acme('claims'), TOKEN), made.ensure(acme('claims'), TOKEN)]);
  expect([a.how, b.how].sort()).toEqual(['cloned', 'fresh']);
});

test('a hostile repo: links arrive as plain files, hooks and filters do not run, submodules and LFS are not fetched', async () => {
  const root = scratch();
  const ran = join(root, 'RAN');
  remote(root, 'acme', 'inner', { 'secret.txt': 'inner\n' });
  remote(
    root,
    'acme',
    'hostile',
    {
      '.gitattributes': '*.txt filter=evil\n*.bin filter=lfs diff=lfs merge=lfs -text\n',
      'a.txt': 'text\n',
      'model.bin': 'version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 12345\n',
      '.gitmodules': `[submodule "inner"]\n\tpath = inner\n\turl = file://${join(root, 'acme/inner.git')}\n`,
      '--upload-pack=x': 'a file named like an option\n',
      '-rf': 'another\n',
    },
    (work) => {
      symlinkSync('/etc/passwd', join(work, 'passwd-link'));
      symlinkSync('../../..', join(work, 'up-link'));
      // What a repo would need to run code on checkout, were its own config read: it is not sent by a fetch.
      writeFileSync(join(work, '.git/config'), `[filter "evil"]\n\tsmudge = touch ${ran}\n\tclean = cat\n`, {
        flag: 'a',
      });
      mkdirSync(join(work, '.git/hooks'), { recursive: true });
      writeFileSync(join(work, '.git/hooks/post-checkout'), `#!/bin/sh\ntouch ${ran}\n`, { mode: 0o755 });
      git(
        work,
        '-c',
        'protocol.file.allow=always',
        'submodule',
        'add',
        '--quiet',
        `file://${join(root, 'acme/inner.git')}`,
        'inner',
      );
    },
  );
  const { made } = checkouts(root);
  const lease = await made.ensure(acme('hostile'), TOKEN);
  expect(existsSync(ran)).toBe(false);
  // Links are written as ordinary files that hold the link's text.
  expect(lstatSync(join(lease.dir, 'passwd-link')).isFile()).toBe(true);
  expect(readFileSync(join(lease.dir, 'passwd-link'), 'utf8')).toBe('/etc/passwd');
  expect(lstatSync(join(lease.dir, 'up-link')).isFile()).toBe(true);
  // The submodule's place is there and empty; its repo was not fetched.
  expect(existsSync(join(lease.dir, 'inner/secret.txt'))).toBe(false);
  expect(existsSync(join(lease.dir, '.git/modules'))).toBe(false);
  expect(readFileSync(join(lease.dir, 'model.bin'), 'utf8')).toContain('git-lfs');
  expect(existsSync(join(lease.dir, '--upload-pack=x'))).toBe(true);
  expect(existsSync(join(lease.dir, '.git/hooks/post-checkout'))).toBe(false);
});

test('without the test option git will not speak the file protocol at all', async () => {
  const root = scratch();
  remote(root, 'acme', 'claims', { 'a.txt': 'one\n' });
  // A stand-in for a redirect or a rewritten address: git is handed a file address, and refuses it.
  const wrapper = join(root, 'git-file.sh');
  writeFileSync(
    wrapper,
    `#!/bin/sh\nfor a in "$@"; do case "$a" in https://*) set -- "$@" "file://${join(root, 'acme/claims.git')}";; *) set -- "$@" "$a";; esac; shift; done\nexec git "$@"\n`,
  );
  chmodSync(wrapper, 0o755);
  const { made } = checkouts(root, { git: wrapper, fileRemotes: undefined as never });
  const error = (await made.ensure(acme('claims'), TOKEN).catch((e: unknown) => e)) as CheckoutError;
  expect(error.code).toBe('clone_failed');
  expect(error.detail).toMatch(/transport 'file' not allowed/);
});

test('the directory for clones is never the root, the home directory or a link', async () => {
  const root = scratch();
  remote(root, 'acme', 'claims', { 'a.txt': 'one\n' });
  expect(await code(checkouts(root, { dir: '/' }).made.ensure(acme('claims'), TOKEN))).toBe('unusable');
  expect(await code(checkouts(root, { dir: 'relative/dir' }).made.ensure(acme('claims'), TOKEN))).toBe(
    'unusable',
  );
  const link = join(root, 'link');
  mkdirSync(join(root, 'real'));
  symlinkSync(join(root, 'real'), link);
  expect(await code(checkouts(root, { dir: link }).made.ensure(acme('claims'), TOKEN))).toBe('unusable');
});

// --- a tree is never changed under its reader ---

test('a lease held across a refresh reads the same bytes throughout, and its tree goes when it is released', async () => {
  const root = scratch();
  const origin = remote(root, 'acme', 'claims', { 'a.txt': 'one\n', 'gone.txt': 'here\n' });
  const { made, tick } = checkouts(root, { refreshAfterMs: 60_000 });
  const held = await made.ensure(acme('claims'), TOKEN);
  const before = everything(held.dir);
  origin.push({ 'a.txt': 'two\n' });
  git(origin.work, 'rm', '--quiet', 'gone.txt');
  origin.push({});
  tick(120_000);
  const next = await made.ensure(acme('claims'), TOKEN);
  expect(next.how).toBe('refreshed');
  expect(next.dir).not.toBe(held.dir);
  expect(readFileSync(join(next.dir, 'a.txt'), 'utf8')).toBe('two\n');
  expect(existsSync(join(next.dir, 'gone.txt'))).toBe(false);
  // The first reader's tree is exactly as it was.
  expect(everything(held.dir)).toBe(before);
  // A second lease on the old tree would keep it too: it goes with the last one.
  next.release();
  expect(existsSync(held.dir)).toBe(true);
  held.release();
  await made.settled();
  expect(existsSync(held.dir)).toBe(false);
  expect(existsSync(next.dir)).toBe(true);
  expect(await made.count()).toBe(1);
});

test('a forced refresh, as the admin test of repos does, leaves a held tree alone', async () => {
  const root = scratch();
  const origin = remote(root, 'acme', 'claims', { 'a.txt': 'one\n' });
  const { made } = checkouts(root);
  const held = await made.ensure(acme('claims'), TOKEN);
  const before = everything(held.dir);
  origin.push({ 'a.txt': 'two\n' });
  const tested = await made.ensure(acme('claims'), TOKEN, { refresh: true });
  expect(tested.how).toBe('refreshed');
  tested.release();
  expect(everything(held.dir)).toBe(before);
  held.release();
  await made.settled();
  expect(existsSync(held.dir)).toBe(false);
});

test('a repo that outgrows the cap is no longer a clone, but a held tree is read to the end', async () => {
  const root = scratch();
  const origin = remote(root, 'acme', 'claims', { 'a.txt': 'one\n' });
  const { made, tick, dir } = checkouts(root, { refreshAfterMs: 60_000, maxRepoBytes: 1_000_000 });
  const held = await made.ensure(acme('claims'), TOKEN);
  const before = everything(held.dir);
  writeFileSync(join(origin.work, 'big.bin'), Buffer.alloc(3_000_000, 0x61));
  origin.push({});
  tick(120_000);
  expect(await code(made.ensure(acme('claims'), TOKEN))).toBe('too_big');
  expect(await made.fetchedAt(acme('claims'))).toBeNull();
  expect(everything(held.dir)).toBe(before);
  held.release();
  await made.settled();
  expect(existsSync(held.dir)).toBe(false);
  expect(everything(dir)).not.toContain('big.bin');
});

// --- a wedged clone heals ---

test('a clone with a stale index.lock is dropped and cloned afresh, never mended or read', async () => {
  const root = scratch();
  remote(root, 'acme', 'claims', { 'a.txt': 'one\n' });
  const { made } = checkouts(root);
  const first = await made.ensure(acme('claims'), TOKEN);
  first.release();
  writeFileSync(join(first.dir, '.git', 'index.lock'), '');
  writeFileSync(join(first.dir, 'a.txt'), 'half written\n');
  const again = await made.ensure(acme('claims'), TOKEN);
  expect(again.how).toBe('cloned');
  expect(again.dir).not.toBe(first.dir);
  expect(readFileSync(join(again.dir, 'a.txt'), 'utf8')).toBe('one\n');
  expect(existsSync(join(again.dir, '.git', 'index.lock'))).toBe(false);
  expect(existsSync(first.dir)).toBe(false);
});

test('a reset that is killed is tried once more from nothing; "kept" is only said of a failed fetch', async () => {
  const root = scratch();
  const marker = join(root, 'reset-failed-once');
  // The first reset dies half way, leaving its lock; every later one works.
  const stub = stubGit(
    root,
    `for a in "$@"; do last="$a"; done
case " $* " in *" reset "*) if [ ! -e "${marker}" ]; then : > "${marker}"; : > "$GIT_DIR/index.lock"; kill -9 $$; fi;; esac`,
  );
  const { made, dir, tick } = checkouts(root, { git: stub.program, refreshAfterMs: 60_000 });
  const lease = await made.ensure(acme('claims'), TOKEN);
  expect(lease.how).toBe('cloned');
  expect(existsSync(join(lease.dir, '.git', 'index.lock'))).toBe(false);
  const commands = stub
    .calls()
    .map((call) => call.argv.find((arg) => ['init', 'fetch', 'reset'].includes(arg)));
  expect(commands).toEqual(['init', 'fetch', 'reset', 'init', 'fetch', 'reset']);
  // Nothing of the first try is left beside the clone.
  expect(readdirSync(join(lease.dir, '..')).sort()).toEqual(
    [lease.dir.split('/').at(-1), 'meta.json'].sort(),
  );
  lease.release();

  // A reset that always dies: no clone, an error, and the old tree is not passed off as "kept".
  const dead = stubGit(scratch(), `case " $* " in *" reset "*) kill -9 $$;; esac`);
  const failing = new Checkouts({
    dir,
    allowed: patterns('acme/*'),
    maxRepos: 5,
    maxRepoBytes: 5_000_000,
    git: dead.program,
    refreshAfterMs: 60_000,
    now: () => 9_000_000_000,
  });
  expect(await code(failing.ensure(acme('claims'), TOKEN))).toBe('clone_failed');
  void tick;
  // A fetch that fails, with the tree whole: that, and only that, is "kept".
  const noFetch = stubGit(scratch(), `case " $* " in *" fetch "*) exit 128;; esac`);
  const keeping = new Checkouts({
    dir,
    allowed: patterns('acme/*'),
    maxRepos: 5,
    maxRepoBytes: 5_000_000,
    git: noFetch.program,
    refreshAfterMs: 60_000,
    now: () => 9_000_000_000,
  });
  const kept = await keeping.ensure(acme('claims'), TOKEN);
  expect(kept.how).toBe('kept');
  expect(kept.dir).toBe(lease.dir);
});

test('trees left by a crash in the middle of a clone are swept away', async () => {
  const root = scratch();
  remote(root, 'acme', 'claims', { 'a.txt': 'one\n' });
  const { made } = checkouts(root);
  const first = await made.ensure(acme('claims'), TOKEN);
  first.release();
  const slot = join(first.dir, '..');
  mkdirSync(join(slot, 't-0123456789ab', '.git'), { recursive: true });
  mkdirSync(join(slot, 'new'));
  (await made.ensure(acme('claims'), TOKEN)).release();
  expect(readdirSync(slot).sort()).toEqual([first.dir.split('/').at(-1), 'meta.json'].sort());
});

// --- room is made one repo at a time ---

test('new repos arriving together never make more clones than the limit', async () => {
  const root = scratch();
  const names = ['a', 'b', 'c', 'd', 'e', 'f'];
  for (const name of names) remote(root, 'acme', name, { 'f.txt': `${name}\n` });
  const { made, dir } = checkouts(root, { maxRepos: 2 });
  const results = await Promise.allSettled(names.map((name) => made.ensure(acme(name), TOKEN)));
  // Every one that was given is held, so none could be removed to make room: two, and no more.
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
  for (const result of results) {
    if (result.status === 'rejected') expect((result.reason as CheckoutError).code).toBe('full');
  }
  expect(readdirSync(join(dir, 'repos'))).toHaveLength(2);
  expect(await made.count()).toBe(2);
});

// --- the token, whole and in part ---

test('a "name:token" secret is removed from git\'s words whole and as its token alone', async () => {
  const root = scratch();
  const stub = stubGit(
    root,
    `case " $* " in *" fetch "*) echo "fatal: denied for $RANGEFINDER_GIT_USER with $RANGEFINDER_GIT_TOKEN, also deploy:$RANGEFINDER_GIT_TOKEN" >&2; exit 128;; esac`,
  );
  const { made } = checkouts(root, { git: stub.program });
  const error = (await made
    .ensure(acme('claims'), `deploy:${TOKEN}`)
    .catch((e: unknown) => e)) as CheckoutError;
  expect(error.code).toBe('clone_failed');
  expect(error.detail).not.toContain(TOKEN);
  expect(error.detail).toContain('[removed]');
  expect(stub.calls()[1]?.env).toContain('RANGEFINDER_GIT_USER=deploy');
});
