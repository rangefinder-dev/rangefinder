import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { AuditReportSchema } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, onTestFinished, test, vi } from 'vitest';
import { auditCommand, outDirRefusal } from './audit-command.js';
import { type Io, run } from './main.js';
import { InputError } from './plan-commands.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const REPO = fileURLToPath(new URL('../../../', import.meta.url));

function io(env: Record<string, string | undefined> = { RANGEFINDER_CONFIG: DEMO }) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env };
  return { out, err, value };
}
const scratch = () => realpathSync(mkdtempSync(join(tmpdir(), 'rf-audit-')));

test('audit prints the counts, what was read, and exits 0', async () => {
  const t = io();
  expect(await run(['audit'], t.value)).toBe(0);
  const text = t.out.join('\n');
  expect(text).toMatch(/Findings by kind/);
  expect(text).toMatch(/no_activity\s+\d+/);
  expect(text).toMatch(/Nothing was changed/);
  expect(text).toMatch(/Source control: pull requests were looked for/);
});

test('audit --json prints the report and nothing else', async () => {
  const t = io();
  expect(await run(['audit', '--json'], t.value)).toBe(0);
  const report = AuditReportSchema.parse(JSON.parse(t.out.join('\n')));
  expect(report.searched.sourceControl).toBe('searched');
  expect(report.searched.slices).toBe(12);
});

test('audit --no-source-control reads the tracker only', async () => {
  const t = io();
  expect(await run(['audit', '--json', '--no-source-control'], t.value)).toBe(0);
  expect(AuditReportSchema.parse(JSON.parse(t.out.join('\n'))).searched.sourceControl).toBe('off');
});

test('audit --team reads one team; a name that could not be one is a usage error', async () => {
  const t = io();
  expect(await run(['audit', '--json', '--team', 'Nobody'], t.value)).toBe(0);
  expect(AuditReportSchema.parse(JSON.parse(t.out.join('\n'))).searched).toMatchObject({
    team: 'Nobody',
    slices: 0,
  });
  // A mistyped team is not a clean bill: the text says nothing was read, and which teams there are.
  const typo = io();
  expect(await run(['audit', '--team', 'Nobody'], typo.value)).toBe(0);
  expect(typo.out.join('\n')).toMatch(
    /No slice in flight belongs to team "Nobody".*Teams with slices in flight: /,
  );
  expect(await run(['audit', '--team', ' x '], io().value)).toBe(2);
});

test('audit takes no arguments, and the help names it', async () => {
  const t = io();
  expect(await run(['audit', 'CLAIM-1'], t.value)).toBe(2);
  const help = io();
  await run(['--help'], help.value);
  expect(help.out.join('\n')).toMatch(/^\s+audit\s/m);
  expect(help.out.join('\n')).toMatch(/--out <dir>/);
  expect(help.out.join('\n')).toMatch(/--no-source-control/);
});

test('audit with a config that will not load exits 1', async () => {
  const path = join(scratch(), 'c.json');
  writeFileSync(path, JSON.stringify({ audit: { noActivityDays: 0 } }));
  const t = io({});
  expect(await run(['audit', '--config', path], t.value)).toBe(1);
  expect(t.err.join('\n')).toMatch(/audit\.noActivityDays/);
});

test('audit --out writes audit.csv and audit.md, making the directory and overwriting', async () => {
  const dir = join(scratch(), 'made', 'here');
  const t = io();
  // The demo's sample is dated from the moment it is started, so the two runs compared below
  // must start at the same moment. Only the date is held still: files and timers are real.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-23T00:00:00.000Z') });
  onTestFinished(() => void vi.useRealTimers());
  expect(await run(['audit', '--out', dir], t.value)).toBe(0);
  const csv = readFileSync(join(dir, 'audit.csv'), 'utf8');
  expect(csv).toMatch(/^kind,key,title,/);
  expect(readFileSync(join(dir, 'audit.md'), 'utf8')).toMatch(/^# Rangefinder audit/);
  expect(t.err.join('\n')).toContain(dir);
  // The text report is still printed.
  expect(t.out.join('\n')).toMatch(/Findings by kind/);

  writeFileSync(join(dir, 'audit.csv'), 'stale');
  expect(await run(['audit', '--out', dir, '--json'], io().value)).toBe(0);
  expect(readFileSync(join(dir, 'audit.csv'), 'utf8')).toBe(csv);
});

test('audit --out inside a repository is refused before anything is read, and says why', async () => {
  const repo = scratch();
  mkdirSync(join(repo, '.git'));
  const dir = join(repo, 'docs', 'audit');
  const t = io();
  expect(await run(['audit', '--out', dir], t.value)).not.toBe(0);
  expect(existsSync(dir)).toBe(false);
  expect(t.out).toEqual([]);
  const said = t.err.join('\n');
  expect(said).toMatch(/names real tickets/);
  expect(said).toMatch(/outside the repository/);
  expect(said).toMatch(/config\/local/);
});

test('where the output may go', () => {
  const repo = scratch();
  mkdirSync(join(repo, '.git'));
  mkdirSync(join(repo, 'packages'));
  expect(outDirRefusal(repo)).toMatch(/names real tickets/);
  expect(outDirRefusal(join(repo, 'packages', 'x', 'y'))).not.toBeNull();
  expect(outDirRefusal(join(repo, 'config'))).not.toBeNull();
  expect(outDirRefusal(join(repo, 'config', 'localish'))).not.toBeNull();
  expect(outDirRefusal(join(repo, 'config', 'local'))).toBeNull();
  expect(outDirRefusal(join(repo, 'config', 'local', 'audit'))).toBeNull();
  // A way round through "..", or through a link, is still inside.
  expect(outDirRefusal(join(repo, 'config', 'local', '..', '..', 'docs'))).not.toBeNull();
  expect(outDirRefusal(join(scratch(), 'anywhere'))).toBeNull();
  // This very checkout, whether a clone or a worktree (where .git is a file).
  expect(outDirRefusal(join(REPO, 'docs'))).not.toBeNull();
  expect(outDirRefusal(join(REPO, 'config', 'local', 'audit'))).toBeNull();
});

/** The demo's deps, counting every call made to the tracker. */
function counted(): { deps: Deps; calls: string[] } {
  const deps = compose(loadConfig(DEMO));
  const calls: string[] = [];
  const tracker = new Proxy(deps.tracker, {
    get(target, name, receiver) {
      const value = Reflect.get(target, name, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        calls.push(String(name));
        return value.apply(target, args);
      };
    },
  });
  return { deps: { ...deps, tracker }, calls };
}
const options = (out: string) => ({ team: null, sourceControl: true, json: false, out });

test('a refused --out costs no tracker call', async () => {
  const repo = scratch();
  mkdirSync(join(repo, '.git'));
  const { deps, calls } = counted();
  await expect(auditCommand(deps, options(join(repo, 'docs')))).rejects.toBeInstanceOf(InputError);
  expect(calls).toEqual([]);
});

test('an --out that cannot be made or written is found out before anything is read', async () => {
  const base = scratch();
  writeFileSync(join(base, 'file'), 'not a directory');
  const { deps, calls } = counted();
  const attempt = auditCommand(deps, options(join(base, 'file', 'sub')));
  await expect(attempt).rejects.toBeInstanceOf(InputError);
  await expect(attempt).rejects.toThrow(/Could not write .*Nothing was read/);
  expect(calls).toEqual([]);
  // The probe leaves nothing behind in a directory it could write to.
  const fine = join(base, 'fine');
  await auditCommand(counted().deps, options(fine));
  expect(readdirSync(fine).sort()).toEqual(['audit.csv', 'audit.md']);
});

test('a write that fails after the audit has run still prints the report, and exits non-zero', async () => {
  const dir = scratch();
  // A directory with something in it cannot be replaced by a file.
  mkdirSync(join(dir, 'audit.md'));
  writeFileSync(join(dir, 'audit.md', 'kept'), 'x');
  for (const flags of [[], ['--json']]) {
    const t = io();
    expect(await run(['audit', '--out', dir, ...flags], t.value)).toBe(5);
    const said = t.out.join('\n');
    if (flags.length === 0) expect(said).toMatch(/Findings by kind/);
    else expect(AuditReportSchema.parse(JSON.parse(said)).searched.slices).toBe(12);
    expect(t.err.join('\n')).toMatch(/Could not write audit\.md to .*The report is printed/);
    expect(t.err.join('\n')).not.toMatch(/^Wrote audit\.csv and audit\.md/m);
  }
  // Nothing half-written is left lying about.
  expect(readdirSync(dir).filter((name) => name.includes('.tmp'))).toEqual([]);
});

test('audit --out never writes through a link: the link is replaced, and what it pointed at is untouched', async () => {
  const dir = scratch();
  const victim = join(scratch(), 'victim.txt');
  writeFileSync(victim, 'do not touch');
  symlinkSync(victim, join(dir, 'audit.csv'));
  symlinkSync(join(scratch(), 'not-there-yet'), join(dir, 'audit.md'));
  expect(await run(['audit', '--out', dir], io().value)).toBe(0);
  expect(readFileSync(victim, 'utf8')).toBe('do not touch');
  for (const name of ['audit.csv', 'audit.md']) {
    expect(lstatSync(join(dir, name)).isSymbolicLink()).toBe(false);
    expect(lstatSync(join(dir, name)).isFile()).toBe(true);
  }
  expect(readFileSync(join(dir, 'audit.csv'), 'utf8')).toMatch(/^kind,key,title,/);
});

test('audit --out keeps the files to their owner, and a directory it makes too', async () => {
  const dir = join(scratch(), 'made');
  expect(await run(['audit', '--out', dir], io().value)).toBe(0);
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  expect(statSync(join(dir, 'audit.csv')).mode & 0o777).toBe(0o600);
  expect(statSync(join(dir, 'audit.md')).mode & 0o777).toBe(0o600);
});

test('why a repo could not be reached goes to stderr, and stays out of the report and its files', async () => {
  const deps = compose(loadConfig(DEMO));
  if (!deps.sourceControl) throw new Error('the demo has source control');
  deps.sourceControl.findPullRequests = async () => {
    throw new PortUnavailableError(
      'source-control',
      new Error(`rate limited\nretry later ${'x'.repeat(900)}`),
    );
  };
  const dir = scratch();
  const { out, err } = await auditCommand(deps, { ...options(dir), json: true });
  const reasons = err.filter((line) => line.includes('rate limited'));
  expect(reasons.length).toBeGreaterThan(0);
  for (const line of reasons) {
    expect(line).toMatch(/^Source control: \S+ could not be reached: rate limited retry later/);
    expect(line.length).toBeLessThanOrEqual(300);
  }
  expect(AuditReportSchema.parse(JSON.parse(out.join('\n'))).searched.sourceControl).toBe('unavailable');
  for (const text of [
    out.join('\n'),
    ...['audit.csv', 'audit.md'].map((f) => readFileSync(join(dir, f), 'utf8')),
  ]) {
    expect(text).not.toContain('rate limited');
  }
});
