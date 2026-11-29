import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compose, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { afterAll, expect, test } from 'vitest';
import { handoffCommand } from './handoff-command.js';
import { type Io, run } from './main.js';

// Hand-off from the terminal. A small script stands in for the agent; no real agent, no network.

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const EDIT = `
const { writeFileSync, readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const wt = process.argv[process.argv.length - 1];
readFileSync(0, 'utf8');
writeFileSync(wt + '/NOTES.md', 'work\\n');
const g = (...a) => execFileSync('git', ['-C', wt, '-c', 'user.name=Agent', '-c', 'user.email=a@example.invalid', ...a]);
g('add', '-A'); g('commit', '-q', '-m', 'Add the notes');
process.stdout.write('Added NOTES.md.');
`;

function world(
  over: { mode?: 'run' | 'paste'; specify?: boolean; handoff?: boolean; identity?: boolean } = {},
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rf-handoff-cli-')));
  roots.push(root);
  const repo = join(root, 'claims-service');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  for (const [k, v] of [
    ['user.name', 'S'],
    ['user.email', 's@example.invalid'],
  ]) {
    execFileSync('git', ['-C', repo, 'config', k as string, v as string]);
  }
  writeFileSync(join(repo, 'README.md'), 'x\n');
  execFileSync('git', ['-C', repo, 'add', '-A']);
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'First']);
  const config = {
    modules: { plan: true, review: false, boardSummary: false, ...(over.specify ? { specify: true } : {}) },
    tracker: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'demo', name: 'Demo User', email: 'demo@example.com' } },
    defaultTeam: null,
    demo: true,
    agent: {
      kind: 'command',
      command: [process.execPath, '-e', 'process.exit(9)'],
      editCommand: [process.execPath, '-e', EDIT, '--', '{worktree}'],
      timeoutMs: 20_000,
      env: [],
    },
    plan: { draft: { checkouts: { 'insurer/claims-service': repo } } },
    ...(over.handoff === false
      ? {}
      : {
          handoff: {
            enabled: true,
            mode: over.mode ?? 'run',
            repos: ['insurer/claims-service'],
            worktreeDir: join(root, 'wt'),
          },
        }),
  };
  const path = join(root, 'config.json');
  writeFileSync(path, JSON.stringify(config));
  // One composition for the tests that make two hand-offs: the memory tracker of one `run` is not the next one's.
  const deps = compose(RangefinderConfigSchema.parse(config), {});
  return { root, repo, path, deps };
}

function io(path: string) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    env: { RANGEFINDER_CONFIG: path, PATH: process.env.PATH },
  };
  return { value, out: () => out.join('\n'), err: () => err.join('\n') };
}
const branches = (repo: string) =>
  execFileSync('git', ['-C', repo, 'branch', '--list', 'rf/*'], { encoding: 'utf8' }).trim();

test('hand-off --paste prints the pack, says where the worktree and the file are, and starts no agent', async () => {
  const w = world();
  const t = io(w.path);
  expect(await run(['hand-off', 'CLAIM-2', '--paste'], t.value)).toBe(0);
  expect(t.out()).toContain('<<<DATA hand-off>>>');
  expect(t.err()).toMatch(/Branch: rf\/CLAIM-2-/);
  expect(t.err()).toContain(`Worktree: ${join(w.root, 'wt')}`);
  expect(t.err()).toMatch(/Pack file: .*\.pack\.md/);
  expect(t.err()).toMatch(/No agent was started/);
  expect(t.err()).toMatch(/git push -u origin 'rf\/CLAIM-2-/);
  expect(t.err()).toMatch(/Rangefinder did not push/);
  expect(branches(w.repo)).toMatch(/rf\/CLAIM-2-/);
});

test('hand-off in run mode starts the agent in the worktree, and says what it did and what to run next', async () => {
  const w = world();
  const t = io(w.path);
  expect(await run(['hand-off', 'CLAIM-2'], t.value)).toBe(0);
  expect(t.out()).toMatch(/State: finished/);
  expect(t.out()).toMatch(/Commits on the branch: 1/);
  expect(t.out()).toContain('Add the notes');
  expect(t.out()).toContain('NOTES.md');
  expect(t.out()).toMatch(/gh pr create .*--title 'CLAIM-2: /);
  expect(t.out()).toMatch(/Rangefinder runs none of these/);
  expect(execFileSync('git', ['-C', w.repo, 'remote'], { encoding: 'utf8' }).trim()).toBe('');
});

test('a second start while the first is fresh is refused in words, and --another makes a second branch', async () => {
  const w = world({ mode: 'paste' });
  const first = { key: 'CLAIM-2', paste: false, discard: false, another: false };
  await handoffCommand(w.deps, first);
  await expect(handoffCommand(w.deps, first)).rejects.toThrow(/start another anyway.*--another/is);
  expect(branches(w.repo).split('\n')).toHaveLength(1);
  await handoffCommand(w.deps, { ...first, another: true });
  expect(branches(w.repo).split('\n')).toHaveLength(2);
});

test('the gate asks for a comment, with the reason and the flag to give it with, and does not prevent', async () => {
  const w = world({ mode: 'paste', specify: true });
  const asked = io(w.path);
  expect(await run(['hand-off', 'CLAIM-20'], asked.value)).toBe(5);
  expect(asked.err()).toMatch(/Hand-off before ready/);
  expect(asked.err()).toMatch(/--comment/);
  expect(branches(w.repo)).toBe('');
  const given = io(w.path);
  expect(await run(['hand-off', 'CLAIM-20', '--comment', 'Spiking this on purpose.'], given.value)).toBe(0);
  expect(branches(w.repo)).toMatch(/rf\/CLAIM-20-/);
});

test('--discard removes the worktree and the branch and says so', async () => {
  const w = world();
  const first = { key: 'CLAIM-2', paste: false, discard: false, another: false };
  await handoffCommand(w.deps, first);
  const worktrees = () =>
    execFileSync('git', ['-C', w.repo, 'worktree', 'list'], { encoding: 'utf8' }).trim().split('\n').length;
  expect(worktrees()).toBe(2);
  const done = await handoffCommand(w.deps, { ...first, discard: true, yes: true });
  expect(done.out.join('\n')).toMatch(/Discarded/);
  expect(branches(w.repo)).toBe('');
  expect(worktrees()).toBe(1);
  await expect(handoffCommand(w.deps, { ...first, discard: true, yes: true })).rejects.toThrow(
    /no hand-off of this ticket to discard/i,
  );
});

test('--discard asks first: with no terminal it needs --yes, on a terminal it asks, and a no removes nothing', async () => {
  const w = world();
  const first = { key: 'CLAIM-2', paste: false, discard: false, another: false };
  await handoffCommand(w.deps, first);
  const there = () => branches(w.repo);
  expect(there()).toMatch(/rf\/CLAIM-2-/);
  // No terminal and no --yes: refused in words that say what is lost, and nothing is removed.
  await expect(handoffCommand(w.deps, { ...first, discard: true })).rejects.toThrow(
    /--yes.*not pushed are lost|not pushed are lost.*--yes/is,
  );
  expect(there()).toMatch(/rf\/CLAIM-2-/);
  // On a terminal: asked, and a no leaves it all.
  const asked: string[] = [];
  const no = await handoffCommand(w.deps, {
    ...first,
    discard: true,
    confirm: async (question) => {
      asked.push(question);
      return false;
    },
  });
  expect(asked[0]).toMatch(/not pushed are lost/);
  expect(no.out.join('\n')).toMatch(/Nothing was discarded/);
  expect(there()).toMatch(/rf\/CLAIM-2-/);
  // A yes removes it.
  await handoffCommand(w.deps, { ...first, discard: true, confirm: async () => true });
  expect(there()).toBe('');
});

test('off, or with nobody at the keyboard, or with the wrong arguments, it says why and starts nothing', async () => {
  const off = world({ handoff: false });
  const a = io(off.path);
  expect(await run(['hand-off', 'CLAIM-2'], a.value)).toBe(5);
  expect(a.err()).toMatch(/not switched on/);
  const shared = world();
  const nobody = {
    ...shared.deps,
    config: { ...shared.deps.config, identity: { kind: 'trusted-proxy' } as never },
  };
  await expect(
    handoffCommand(nobody, { key: 'CLAIM-2', paste: false, discard: false, another: false }),
  ).rejects.toThrow(/no person is at this keyboard/);
  expect(branches(shared.repo)).toBe('');
  const c = io(world().path);
  expect(await run(['hand-off'], c.value)).toBe(2);
  const d = io(world().path);
  expect(await run(['hand-off', 'CLAIM-2', 'CLAIM-3'], d.value)).toBe(2);
  const e = io(world().path);
  expect(await run(['hand-off', 'NOPE-9'], e.value)).toBe(5);
  expect(e.err()).toMatch(/not found.*--slice/s);
});
