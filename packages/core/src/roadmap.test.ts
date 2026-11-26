import { expect, test } from 'vitest';
import {
  ROADMAP_BARE_NOUN,
  ROADMAP_SHARE_LINE,
  type RoadmapBandsInput,
  type RoadmapResponse,
  RoadmapResponseSchema,
  roadmapBands,
  roadmapMarkdown,
  roadmapOn,
  roadmapRangeWords,
  roadmapSized,
  roadmapSvg,
} from './roadmap.js';
import type { Stage } from './stage.js';

const slice = (key: string, stage: Stage, rank: string | null, featureKey: string | null = 'F-1') => ({
  key,
  title: `Title of ${key}`,
  stage,
  rank,
  featureKey,
  url: null,
});
const feature = (key: string, title = `Feature ${key}`) => ({ key, title, url: null });
const input = (more: Partial<RoadmapBandsInput>): RoadmapBandsInput => ({
  slices: [],
  featureByKey: new Map([
    ['F-1', feature('F-1')],
    ['F-2', feature('F-2')],
    ['F-3', feature('F-3')],
  ]),
  listed: null,
  ...more,
});

test('the roadmap is on with the boards unless the setting says otherwise', () => {
  expect(roadmapOn({ plan: false, review: false, boardSummary: true })).toBe(true);
  expect(roadmapOn({ plan: false, review: false, boardSummary: false })).toBe(false);
  expect(roadmapOn({ plan: false, review: false, boardSummary: true, roadmap: false })).toBe(false);
  expect(roadmapOn({ plan: false, review: false, boardSummary: false, roadmap: true })).toBe(true);
});

test('now holds what is in delivery and next what is committed or being shaped, each in rank order across features', () => {
  const bands = roadmapBands(
    input({
      slices: [
        slice('A-1', 'in-build', 'c', 'F-1'),
        slice('A-2', 'in-release-testing', 'a', 'F-2'),
        slice('A-3', 'ready-for-release', 'b', 'F-1'),
        slice('A-4', 'committed', 'e', 'F-1'),
        slice('A-5', 'being-sliced', 'd', 'F-2'),
        slice('A-6', 'ready', 'f', 'F-1'),
      ],
    }),
  );
  expect(bands.now.map((one) => one.key)).toEqual(['A-2', 'A-3', 'A-1']);
  expect(bands.next.map((one) => one.key)).toEqual(['A-5', 'A-4', 'A-6']);
  // A feature's first slice sits well ahead of its last, and each names its feature beside it.
  expect(bands.now[0]?.feature).toEqual({ key: 'F-2', title: 'Feature F-2' });
  expect(bands.order).toEqual({ by: 'rank', note: null });
});

test('released and closed work is not on the roadmap', () => {
  const bands = roadmapBands(
    input({
      slices: [slice('A-1', 'released', 'a'), slice('A-2', 'closed', 'b'), slice('A-3', 'in-build', 'c')],
    }),
  );
  expect(bands.now.map((one) => one.key)).toEqual(['A-3']);
  expect(bands.next).toEqual([]);
  expect(bands.later).toEqual([]);
});

test('later holds features, not slices: those whose slices are all still proposed, by their best-ranked slice', () => {
  const bands = roadmapBands(
    input({
      slices: [
        slice('B-1', 'proposed', 'm', 'F-2'),
        slice('B-2', 'backlog', 'k', 'F-2'),
        slice('C-1', 'proposed', 'j', 'F-3'),
        // F-1 is under way, so its proposed slice makes it no feature of Later.
        slice('A-1', 'in-build', 'a', 'F-1'),
        slice('A-2', 'proposed', 'b', 'F-1'),
        slice('Z-1', 'proposed', 'c', null),
      ],
    }),
  );
  expect(bands.later).toEqual([
    {
      key: 'F-3',
      title: 'Feature F-3',
      url: null,
      slices: 1,
      firstSlice: { key: 'C-1', title: 'Title of C-1' },
    },
    {
      key: 'F-2',
      title: 'Feature F-2',
      url: null,
      slices: 2,
      firstSlice: { key: 'B-2', title: 'Title of B-2' },
    },
  ]);
  // Nothing vanishes: the proposed slices that are under no feature of Later are counted.
  expect(bands.proposedElsewhere).toBe(2);
});

test('a feature the tracker lists with no slice at all is in later, after the ranked ones, as a bare noun', () => {
  const bands = roadmapBands(
    input({
      slices: [slice('B-1', 'proposed', 'm', 'F-2')],
      listed: [
        { feature: feature('F-9', 'Pay by instalments'), slices: 0 },
        // It has slices, and none of them is in flight here: released long ago, or another team's.
        { feature: feature('F-8'), slices: 3 },
        { feature: feature('F-2'), slices: 1 },
      ],
    }),
  );
  expect(bands.later.map((one) => [one.key, one.slices, one.firstSlice])).toEqual([
    ['F-2', 1, { key: 'B-1', title: 'Title of B-1' }],
    ['F-9', 0, null],
  ]);
  expect(roadmapSized(bands.later[0]?.slices ?? -1)).toBe('1 slice so far');
  expect(roadmapSized(3)).toBe('3 slices so far');
  expect(roadmapSized(0)).toBe('not sliced yet');
  expect(ROADMAP_BARE_NOUN).toBe(
    'Nothing goes on the roadmap as a bare noun: this feature has no first slice',
  );
});

test('a slice is in exactly one band, or counted in exactly one place', () => {
  const stages: Stage[] = [
    'backlog',
    'proposed',
    'being-sliced',
    'committed',
    'ready',
    'in-build',
    'in-review',
    'handover',
    'in-testing',
    'ready-for-release',
    'in-release-testing',
    'released',
    'closed',
  ];
  const slices = stages.flatMap((stage, at) => [
    slice(`A-${at}`, stage, `r${at}`, 'F-1'),
    slice(`B-${at}`, stage, null, 'F-2'),
    slice(`C-${at}`, stage, `q${at}`, null),
  ]);
  const proposedOnly = [slice('D-1', 'proposed', 'x', 'F-3'), slice('D-2', 'backlog', null, 'F-3')];
  const bands = roadmapBands(input({ slices: [...slices, ...proposedOnly] }));
  const now = bands.now.map((one) => one.key);
  const next = bands.next.map((one) => one.key);
  expect(new Set([...now, ...next]).size).toBe(now.length + next.length);
  const open = slices.length + proposedOnly.length - 3 * 2;
  const underLater = bands.later.reduce((sum, one) => sum + one.slices, 0);
  expect(now.length + next.length + underLater + bands.proposedElsewhere).toBe(open);
  expect(now).toHaveLength(3 * 6);
  expect(next).toHaveLength(3 * 3);
  expect(underLater).toBe(2);
  expect(bands.proposedElsewhere).toBe(3 * 2);
});

test('where some slices have no rank it says how many and puts them last; with none it is in key order and says so', () => {
  const some = roadmapBands(
    input({
      slices: [
        slice('A-10', 'in-build', null),
        slice('A-2', 'in-build', null),
        slice('A-3', 'in-build', 'a'),
      ],
    }),
  );
  expect(some.now.map((one) => one.key)).toEqual(['A-3', 'A-2', 'A-10']);
  expect(some.order).toEqual({
    by: 'rank',
    note: '2 of these have no place in the order of priority and come last.',
  });
  const none = roadmapBands(
    input({ slices: [slice('A-10', 'in-build', null), slice('A-2', 'in-build', null)] }),
  );
  expect(none.now.map((one) => one.key)).toEqual(['A-2', 'A-10']);
  expect(none.order.by).toBe('key');
  expect(none.order.note).toBe(
    'The tracker gave no order of priority, so this list is in the order the Upstream board falls back to, which is not an order of priority.',
  );
});

test('a forecast is said as two dates together, never one date as if it were a range', () => {
  const drawn = '2026-11-26T03:00:00.000Z';
  expect(roadmapRangeWords({ likelyBy: '2026-12-13', safelyBy: '2027-01-10' }, drawn)).toBe(
    'likely by 13 Dec, safely by 10 Jan 2027',
  );
  expect(roadmapRangeWords({ likelyBy: '2026-12-06', safelyBy: '2026-12-13' }, drawn)).toBe(
    'likely by 6 Dec, safely by 13 Dec',
  );
  expect(roadmapRangeWords({ likelyBy: '2026-12-13', safelyBy: '2026-12-13' }, drawn)).toBe(
    'by 13 Dec (the history was too regular to give a range)',
  );
  expect(roadmapRangeWords({ likelyBy: '2026-12-13', safelyBy: null }, drawn)).toBe(
    'likely by 13 Dec, with no safe date within two years',
  );
  expect(roadmapRangeWords({ likelyBy: null, safelyBy: null }, drawn)).toBeNull();
});

const evil = '<img src=x onerror=alert(1)> [x](http://evil.example)';
const roadmap = (more: Partial<RoadmapResponse> = {}): RoadmapResponse =>
  RoadmapResponseSchema.parse({
    drawnAt: '2026-11-26T03:00:00.000Z',
    team: 'claims',
    order: { by: 'rank', note: null },
    now: {
      slices: [
        {
          key: 'A-1',
          title: `Track a claim ${evil}`,
          url: null,
          feature: { key: 'F-1', title: 'Make a claim' },
          forecast: { likelyBy: '2026-12-13', safelyBy: '2027-01-10' },
        },
        { key: 'A-2', title: 'Withdraw a claim', url: null, feature: null },
      ],
      datesNote: null,
    },
    next: {
      slices: [
        {
          key: 'A-3',
          title: 'Upload photos',
          url: null,
          feature: { key: 'F-1', title: 'Make a claim' },
          neededBy: { name: 'Renewal season', date: '2027-03-01' },
          why: 'The regulator asked for it.',
        },
      ],
    },
    later: {
      features: [
        {
          key: 'F-2',
          title: 'Renew a policy',
          url: null,
          slices: 2,
          firstSlice: { key: 'B-1', title: 'Renew one' },
        },
        { key: 'F-9', title: 'Pay by instalments', url: null, slices: 0, firstSlice: null },
      ],
      notes: [],
    },
    neededByNote: null,
    problems: [],
    ...more,
  });

test('the shape takes a needed-by point and a why on a slice, and both are left out when there is none', () => {
  const made = roadmap();
  expect(made.next.slices[0]?.neededBy).toEqual({ name: 'Renewal season', date: '2027-03-01' });
  expect(made.next.slices[0]?.why).toBe('The regulator asked for it.');
  expect('neededBy' in (made.now.slices[0] ?? {})).toBe(false);
  expect('why' in (made.now.slices[0] ?? {})).toBe(false);
  // Nothing about a person, a stage or a count of tasks fits the shape.
  for (const extra of [{ assignee: 'x' }, { stage: 'in-build' }, { tasks: 3 }]) {
    const bad = { ...made, now: { ...made.now, slices: [{ ...made.now.slices[0], ...extra }] } };
    expect(RoadmapResponseSchema.safeParse(bad).success).toBe(false);
  }
});

test('the Markdown carries the date drawn, the team, the line about sharing, the bands and the ranges', () => {
  const text = roadmapMarkdown(roadmap());
  expect(text).toContain('# Roadmap');
  expect(text).toContain('Drawn on 26 Nov 2026 UTC. Team: claims.');
  expect(text).toContain(ROADMAP_SHARE_LINE);
  expect(ROADMAP_SHARE_LINE).toBe('Check with whoever owns priority before sharing.');
  expect(text).toContain('## Now');
  expect(text).toContain('## Next');
  expect(text).toContain('## Later');
  expect(text).toContain('likely by 13 Dec, safely by 10 Jan 2027');
  expect(text).toContain('Needed by 1 Mar 2027: Renewal season');
  expect(text).toContain('Why here: The regulator asked for it.');
  expect(text).toContain('**Renew a policy** (2 slices so far). First slice: Renew one');
  expect(text).toContain(
    '**Pay by instalments** (not sliced yet). Nothing goes on the roadmap as a bare noun: this feature has no first slice.',
  );
  // Text from a ticket is only ever text.
  expect(text).toContain('\\<img src=x');
  expect(text).not.toMatch(/(^|[^\\])<img/);
  expect(text).not.toContain('](http');
  // No ticket keys unless asked for, and no em dash anywhere.
  expect(text).not.toMatch(/\bA-1\b/);
  expect(roadmapMarkdown(roadmap(), { keys: true })).toMatch(/\bA-1\b/);
  expect(text).not.toContain('—');
  expect(roadmapMarkdown(roadmap({ team: null }))).toContain('Drawn on 26 Nov 2026 UTC. All teams.');
});

test('the Markdown says why a band has no dates, and that needed-by points are not recorded', () => {
  const text = roadmapMarkdown(
    roadmap({
      now: {
        slices: [{ key: 'A-1', title: 'Track a claim', url: null, feature: null }],
        datesNote: 'No dates: x.',
      },
      neededByNote: 'Needed-by points are not recorded yet.',
    }),
  );
  expect(text).toContain('No dates: x.');
  expect(text).toContain('Needed-by points are not recorded yet.');
  expect(roadmapMarkdown(roadmap({ now: { slices: [], datesNote: null } }))).toContain(
    'Nothing is being built now.',
  );
});

test('the picture is one SVG with the same words, and text from a ticket is only ever text in it', () => {
  const svg = roadmapSvg(roadmap());
  expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
  expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
  expect(svg).toContain('Drawn on 26 Nov 2026 UTC. Team: claims.');
  expect(svg).toContain(ROADMAP_SHARE_LINE);
  expect(svg).toContain('likely by 13 Dec, safely by 10 Jan 2027');
  expect(svg).toContain('Pay by instalments');
  expect(svg).not.toContain('<img');
  expect(svg).toContain('&lt;img');
  // Nothing in it reaches outside itself: no link, no script, no font or image fetched.
  expect(svg).not.toMatch(/<script|<a\b|href=|<image|<foreignObject|url\(/i);
  expect(svg).not.toMatch(/\bA-1\b/);
  expect(roadmapSvg(roadmap(), { keys: true })).toMatch(/\bA-1\b/);
});
