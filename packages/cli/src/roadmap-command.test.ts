import { fileURLToPath } from 'node:url';
import { ROADMAP_SHARE_LINE, RoadmapResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { type Io, run } from './main.js';
import { formatRoadmap } from './roadmap-command.js';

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

test('with dates, roadmap says the list is in order of importance and the dates follow how far along each slice is', async () => {
  const t = io(REPORTING);
  expect(await run(['roadmap'], t.value)).toBe(0);
  expect(t.out).toContain(
    'Being built, or deployed and waiting to be switched on, most important first. The dates depend on how far along each slice is, so a slice lower down can be due sooner. Each pair of dates is a range worked out from how fast work has gone out lately. It is not a promise.',
  );
});

test('only a slice with a place in the order is numbered, and a slice with no dates says why in its own line', () => {
  const slice = (key: string, ranked: boolean, more: Record<string, unknown> = {}) => ({
    key,
    title: `Title of ${key}`,
    url: null,
    feature: null,
    ranked,
    ...more,
  });
  const out = formatRoadmap(
    RoadmapResponseSchema.parse({
      drawnAt: '2026-11-26T03:00:00.000Z',
      team: null,
      order: { by: 'rank', note: null },
      now: {
        slices: [
          slice('A-1', true, { undated: 'no forecast yet: only the ten slices furthest along are forecast' }),
          slice('A-2', true, { forecast: { likelyBy: '2026-12-06', safelyBy: '2026-12-13' } }),
          slice('A-3', false),
        ],
        datesNote: null,
      },
      next: { slices: [slice('B-1', false)] },
      later: {
        slices: [
          {
            key: 'S-1',
            title: 'Cancel within the cooling-off period',
            url: null,
            feature: null,
            ranked: true,
          },
        ],
        features: [
          {
            key: 'F-1',
            title: 'Renew a policy',
            url: null,
            slices: 1,
            othersReleased: true,
            firstSlice: { key: 'R-1', title: 'Renew one' },
          },
        ],
        notes: [],
      },
      neededByNote: null,
      problems: [],
    }),
  );
  expect(out).toContain(
    '  1. Title of A-1: no forecast yet: only the ten slices furthest along are forecast',
  );
  expect(out).toContain('  2. Title of A-2: likely by 6 Dec, safely by 13 Dec');
  expect(out).toContain('  -  Title of A-3');
  expect(out).toContain(
    '1 of these has no place in the order of importance and comes last, without a number.',
  );
  expect(out).toContain('  -  Title of B-1');
  expect(out).toContain(
    'Agreed, and next in line when there is room. The order of importance is not known here. No dates.',
  );
  expect(out).toContain(
    '  Renew a policy (1 slice still to do (others already released)). First slice: Renew one',
  );
  expect(out.join('\n')).not.toMatch(/\d\. Title of (A-3|B-1)/);
  // The sliced slices of Later come before its features, numbered, with no date.
  const sliced = out.indexOf('  1. Cancel within the cooling-off period');
  expect(sliced).toBeGreaterThan(-1);
  expect(sliced).toBeLessThan(out.findIndex((one) => one.startsWith('  Renew a policy')));
});

test('roadmap prints why a slice is where it is under the slice, with no ticket key and nobody named', async () => {
  const t = io();
  expect(await run(['roadmap'], t.value)).toBe(0);
  const text = t.out.join('\n');
  expect(text).toContain(
    '     Why here: The status screen is what the pilot group asked for first, and the photo slice cannot be shown without it.',
  );
  expect(text.match(/Why here:/g)).toHaveLength(1);
  expect(text).not.toMatch(/Priya|\b(CLAIM|QUOTE|RENEW)-\d/);
  const md = io();
  expect(await run(['roadmap', '--markdown'], md.value)).toBe(0);
  expect(md.out.join('\n')).toContain('Why here: The status screen is what the pilot group asked for first');
});

test('roadmap prints a needed-by point under its slice, and says when the slice is likely out later than that', () => {
  const slice = (key: string, more: Record<string, unknown> = {}) => ({
    key,
    title: `Title of ${key}`,
    url: null,
    feature: null,
    ranked: true,
    ...more,
  });
  const out = formatRoadmap(
    RoadmapResponseSchema.parse({
      drawnAt: '2026-11-26T03:00:00.000Z',
      team: null,
      order: { by: 'rank', note: null },
      now: {
        slices: [
          slice('A-1', {
            forecast: { likelyBy: '2027-03-14', safelyBy: '2027-03-28' },
            neededBy: { name: 'Pilot start', date: '2027-03-01' },
            neededBySaid: 'late: needed by 1 Mar for Pilot start; likely by 14 Mar',
          }),
        ],
        datesNote: null,
      },
      next: { slices: [] },
      later: { slices: [], features: [], notes: [] },
      neededByNote: null,
      problems: [],
    }),
  );
  expect(out).toContain('     Needed by 1 Mar 2027: Pilot start');
  expect(out).toContain('     Late: needed by 1 Mar for Pilot start; likely by 14 Mar');
});

test('roadmap says, under a slice of Now or Next, how many of its feature’s slices are released', () => {
  const slice = (key: string, more: Record<string, unknown> = {}) => ({
    key,
    title: `Title of ${key}`,
    url: null,
    feature: null,
    ranked: true,
    ...more,
  });
  const out = formatRoadmap(
    RoadmapResponseSchema.parse({
      drawnAt: '2026-11-26T03:00:00.000Z',
      team: null,
      order: { by: 'rank', note: null },
      now: {
        slices: [
          slice('A-1', { ofFeature: { released: 2, total: 5 } }),
          slice('A-2', { ofFeature: { released: 3, total: null, withinDays: 90 } }),
        ],
        datesNote: null,
      },
      next: { slices: [slice('B-1', { ofFeature: { released: 0, total: 1 } })] },
      later: { slices: [], features: [], notes: [] },
      neededByNote: null,
      problems: [],
    }),
  );
  expect(out).toContain('     2 of 5 slices released');
  expect(out).toContain('     3 released so far (counting the last 90 days)');
  expect(out).toContain('     0 of 1 slice released');
});
