import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SlicesResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { type Io, run } from './main.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.json', import.meta.url));

function io(env: Record<string, string | undefined> = { RANGEFINDER_CONFIG: DEMO }) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env };
  return { out, err, value };
}

test('slices prints a line per slice', async () => {
  const t = io();
  expect(await run(['slices'], t.value)).toBe(0);
  expect(t.out).toHaveLength(4);
  expect(t.out.some((l) => /^CLAIM-1\s+in-build\s+1\/4\s+Claim for one item/.test(l))).toBe(true);
});

test('slices --json matches the API shape', async () => {
  const t = io();
  expect(await run(['slices', '--json'], t.value)).toBe(0);
  const body = SlicesResponseSchema.parse(JSON.parse(t.out.join('\n')));
  expect(body.slices.map((s) => s.key)).toEqual(['CLAIM-1', 'CLAIM-2', 'QUOTE-2', 'OPS-7']);
});

test('--config wins over RANGEFINDER_CONFIG', async () => {
  const t = io({ RANGEFINDER_CONFIG: 'nope.json' });
  expect(await run(['slices', '--config', DEMO], t.value)).toBe(0);
});

test('RANGEFINDER_CONFIG is used when --config is absent', async () => {
  const t = io({ RANGEFINDER_CONFIG: 'missing-file.json' });
  expect(await run(['slices'], t.value)).toBe(1);
  expect(t.err.join('\n')).toMatch(/missing-file\.json/);
});

test('bad config exits 1 naming the field', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-')), 'c.json');
  writeFileSync(path, JSON.stringify({ tracker: { kind: 'jira' } }));
  const t = io({});
  expect(await run(['slices', '--config', path], t.value)).toBe(1);
  expect(t.err.join('\n')).toMatch(/tracker\.kind/);
  expect(t.out).toEqual([]);
});

test('unknown command exits 2 with usage', async () => {
  const t = io();
  expect(await run(['frobnicate'], t.value)).toBe(2);
  expect(t.err.join('\n')).toMatch(/Usage: rangefinder/);
});

test('unknown flag exits 2 with usage', async () => {
  const t = io();
  expect(await run(['slices', '--nope'], t.value)).toBe(2);
  expect(t.err.join('\n')).toMatch(/Usage: rangefinder/);
});

test('no command prints usage and exits 2', async () => {
  const t = io();
  expect(await run([], t.value)).toBe(2);
});

test('--help exits 0 with usage on stdout; --version prints a version', async () => {
  const h = io();
  expect(await run(['--help'], h.value)).toBe(0);
  expect(h.out.join('\n')).toMatch(/Usage: rangefinder/);
  const v = io();
  expect(await run(['--version'], v.value)).toBe(0);
  expect(v.out[0]).toMatch(/^\d+\.\d+\.\d+/);
});

test('serve refuses an unsafe configuration with exit 1', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-')), 'c.json');
  writeFileSync(
    path,
    JSON.stringify({
      server: { host: '0.0.0.0', port: 4400 },
      modules: { plan: false, review: false, boardSummary: false },
      tracker: { kind: 'memory' },
      identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
      owningTeam: null,
    }),
  );
  const t = io({});
  expect(await run(['serve', '--config', path], t.value)).toBe(1);
  expect(t.err.join('\n')).toMatch(/local identity/);
});
