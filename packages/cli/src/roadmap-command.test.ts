import { fileURLToPath } from 'node:url';
import { ROADMAP_SHARE_LINE, RoadmapResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { type Io, run } from './main.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const REPORTING = fileURLToPath(new URL('../../../config/demo.reporting.yaml', import.meta.url));

function io(config = DEMO, env: Record<string, string> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    env: { RANGEFINDER_CONFIG: config, ...env },
  };
  return { out, err, value };
}

test('roadmap prints the three bands in plain words, with the date drawn and the line about sharing', async () => {
  const t = io();
  expect(await run(['roadmap'], t.value)).toBe(0);
  const text = t.out.join('\n');
  expect(text).toMatch(/^Roadmap\nDrawn on \d{1,2} [A-Z][a-z]{2} \d{4} UTC\. All teams\.\n/);
  expect(text).toContain(ROADMAP_SHARE_LINE);
  for (const heading of ['NOW', 'NEXT', 'LATER']) expect(t.out).toContain(heading);
  expect(text).toContain('Cancel a policy (2 slices so far). First slice: Cancel a policy online');
  expect(text).toContain(
    'Pay monthly (not sliced yet). Nothing goes on the roadmap as a bare noun: this feature has no first slice.',
  );
  expect(text).toContain('No dates: they come from Reporting, which is switched off here.');
  // For people who do not read boards: no ticket keys, no stage names, no Markdown.
  expect(text).not.toMatch(/\b(CLAIM|QUOTE|RENEW)-\d/);
  expect(text).not.toMatch(/in-build|in build|committed|\*\*|^#/m);
  expect(text).not.toContain('—');
});

test('roadmap --markdown prints the Markdown the app copies, and --team draws one team', async () => {
  const t = io();
  expect(await run(['roadmap', '--markdown', '--team', 'claims'], t.value)).toBe(0);
  const text = t.out.join('\n');
  expect(text).toMatch(/^# Roadmap\n\nDrawn on .* UTC\. Team: claims\.\n/);
  expect(text).toContain(ROADMAP_SHARE_LINE);
  expect(text).toContain('## Later');
  expect(text).not.toContain('Renew a policy');
});

test('with reporting on, roadmap gives each slice being built its range, two dates together', async () => {
  const t = io(REPORTING);
  expect(await run(['roadmap'], t.value)).toBe(0);
  expect(t.out.join('\n')).toMatch(
    /likely by \d{1,2} [A-Z][a-z]{2}( \d{4})?, safely by \d{1,2} [A-Z][a-z]{2}/,
  );
});

test('roadmap --json is the API shape', async () => {
  const t = io();
  expect(await run(['roadmap', '--json'], t.value)).toBe(0);
  const drawn = RoadmapResponseSchema.parse(JSON.parse(t.out.join('\n')));
  expect(drawn.later.features.length).toBe(2);
});

test('roadmap says it is switched off where modules.roadmap is false, and takes no arguments', async () => {
  const off = io('', {
    RANGEFINDER_CONFIG_YAML:
      'modules: { plan: false, review: false, boardSummary: true, roadmap: false }\ntracker: { kind: memory }\nidentity: { kind: local, user: { id: d, name: D, email: d@example.com } }\ndemo: true\nsourceControl: { kind: none }\n',
  });
  expect(await run(['roadmap'], off.value)).not.toBe(0);
  expect(off.out).toEqual([]);
  expect(off.err.join('\n')).toMatch(/The roadmap is switched off here: set modules\.roadmap to true/);
  const extra = io();
  expect(await run(['roadmap', 'now'], extra.value)).not.toBe(0);
  expect(extra.err.join('\n')).toMatch(/roadmap takes no arguments/);
});
