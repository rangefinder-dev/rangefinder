import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AuditReportSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { outDirRefusal } from './audit-command.js';
import { type Io, run } from './main.js';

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
  expect(report.searched.slices).toBe(11);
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
