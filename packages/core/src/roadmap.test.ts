import { expect, test } from 'vitest';
import {
  ROADMAP_BARE_NOUN,
  ROADMAP_SHARE_LINE,
  ROADMAP_UNREAD_FEATURE,
  type RoadmapBandsInput,
  type RoadmapResponse,
  RoadmapResponseSchema,
  roadmapBandNotes,
  roadmapBandSays,
  roadmapBands,
  roadmapDatesWords,
  roadmapMarkdown,
  roadmapOn,
  roadmapProgressWords,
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

test('now holds what is claimed, and what is deployed and not yet released; next what is committed, each in rank order across features', () => {
  const bands = roadmapBands(
    input({
      slices: [
        slice('A-1', 'in-build', 'c', 'F-1'),
        slice('A-2', 'deployed', 'a', 'F-2'),
        slice('A-3', 'proved', 'b', 'F-1'),
        slice('A-4', 'committed', 'e', 'F-1'),
        slice('A-5', 'being-sliced', 'd', 'F-2'),
        slice('A-6', 'planning', 'f', 'F-1'),
      ],
    }),
  );
  // Planning is claimed, so it is in now; deployed is not claimed but is not out, so it stays there.
  expect(bands.now.map((one) => one.key)).toEqual(['A-2', 'A-3', 'A-1', 'A-6']);
  expect(bands.next.map((one) => one.key)).toEqual(['A-4']);
  // A slice still in Selected is a request: no band of slices holds it, and it is counted.
  expect(bands.sliced).toEqual([]);
  expect(bands.proposedElsewhere).toBe(1);
  // A feature's first slice sits well ahead of its last, and each names its feature beside it.
  expect(bands.now[0]?.feature).toEqual({ key: 'F-2', title: 'Feature F-2' });
  expect(bands.order).toEqual({ by: 'rank', note: null });
  expect([...bands.now, ...bands.next].every((one) => one.ranked)).toBe(true);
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

test('later holds the slices that are sliced and not committed, in rank order, with no dates', () => {
  const bands = roadmapBands(
    input({
      slices: [
        slice('S-1', 'sliced', 'c', 'F-1'),
        slice('S-2', 'sliced', 'a', 'F-1'),
        slice('S-3', 'sliced', null, 'F-2'),
        slice('S-4', 'committed', 'b', 'F-1'),
      ],
    }),
  );
  expect(bands.sliced.map((one) => [one.key, one.ranked])).toEqual([
    ['S-2', true],
    ['S-1', true],
    ['S-3', false],
  ]);
  expect(bands.next.map((one) => one.key)).toEqual(['S-4']);
  // A feature with a slice in Sliced is under way: it is no feature of Later, and nothing is lost.
  expect(bands.later).toEqual([]);
  expect(bands.proposedElsewhere).toBe(0);
  for (const one of bands.sliced) expect(one).not.toHaveProperty('forecast');
});

test('later holds features, not slices, for those whose slices are all still proposed or selected, by their best-ranked slice', () => {
  const bands = roadmapBands(
    input({
      slices: [
        slice('B-1', 'proposed', 'm', 'F-2'),
        slice('B-2', 'backlog', 'k', 'F-2'),
        slice('C-1', 'being-sliced', 'j', 'F-3'),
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
      othersReleased: false,
      firstSlice: { key: 'C-1', title: 'Title of C-1' },
    },
    {
      key: 'F-2',
      title: 'Feature F-2',
      url: null,
      slices: 2,
      othersReleased: false,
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
    'sliced',
    'committed',
    'specifying',
    'planning',
    'ready',
    'in-build',
    'in-review',
    'handover',
    'in-testing',
    'proved',
    'deployed',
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
  const sliced = bands.sliced.map((one) => one.key);
  expect(new Set([...now, ...next, ...sliced]).size).toBe(now.length + next.length + sliced.length);
  const open = slices.length + proposedOnly.length - 3 * 2;
  const underLater = bands.later.reduce((sum, one) => sum + one.slices, 0);
  expect(now.length + next.length + sliced.length + underLater + bands.proposedElsewhere).toBe(open);
  // Everything from Specifying to Proved is claimed, and Deployed is not out yet: they are all now.
  expect(now).toHaveLength(3 * 9);
  expect(next).toHaveLength(3 * 1);
  expect(sliced).toHaveLength(3);
  expect(underLater).toBe(2);
  expect(bands.proposedElsewhere).toBe(3 * 3);
});

test('with some ranks, the ranked slices come first and each slice says whether it has a place in the order', () => {
  const some = roadmapBands(
    input({
      slices: [
        slice('A-10', 'in-build', null),
        slice('A-2', 'in-build', null),
        slice('A-3', 'in-build', 'a'),
        slice('A-4', 'committed', 'b'),
        slice('A-5', 'committed', null),
      ],
    }),
  );
  expect(some.now.map((one) => [one.key, one.ranked])).toEqual([
    ['A-3', true],
    ['A-2', false],
    ['A-10', false],
  ]);
  expect(some.next.map((one) => [one.key, one.ranked])).toEqual([
    ['A-4', true],
    ['A-5', false],
  ]);
  // Not one total above both bands: each band says its own, from its own slices.
  expect(some.order).toEqual({ by: 'rank', note: null });
});

test('with no rank at all it is in key order, says so, and no slice has a place in the order', () => {
  const none = roadmapBands(
    input({ slices: [slice('A-10', 'in-build', null), slice('A-2', 'in-build', null)] }),
  );
  expect(none.now.map((one) => one.key)).toEqual(['A-2', 'A-10']);
  expect(none.now.every((one) => !one.ranked)).toBe(true);
  expect(none.order.by).toBe('key');
  expect(none.order.note).toBe(
    'The tracker gave no order of priority, so this list is in the order the Upstream board falls back to, which is not an order of priority.',
  );
});

test('whether a feature is under way, and how many slices it has, is decided from every team, not the team shown', () => {
  const all = [
    slice('SPLIT-1', 'in-build', 'a', 'F-1'),
    slice('SPLIT-2', 'proposed', 'b', 'F-1'),
    slice('ASK-1', 'proposed', 'c', 'F-2'),
    slice('ASK-2', 'proposed', 'd', 'F-2'),
    slice('ASK-3', 'backlog', 'e', 'F-2'),
  ];
  // The team shown has SPLIT-2 and ASK-2 only.
  const bands = roadmapBands(input({ slices: [all[1], all[3]] as typeof all, all }));
  // F-1 is being built by another team: it is not "asked for, nothing promised" here.
  expect(bands.later.map((one) => one.key)).toEqual(['F-2']);
  expect(bands.proposedElsewhere).toBe(1);
  // F-2's size and first slice are the feature's, whichever team is looking.
  expect(bands.later[0]?.slices).toBe(3);
  expect(bands.later[0]?.firstSlice).toEqual({ key: 'ASK-1', title: 'Title of ASK-1' });
  expect(bands.now).toEqual([]);
  expect(bands.next).toEqual([]);
});

test('a feature with slices already released says so, from a released slice in view or from the count the tracker gives', () => {
  const seen = roadmapBands(
    input({ slices: [slice('B-1', 'proposed', 'a', 'F-2'), slice('B-0', 'released', 'b', 'F-2')] }),
  );
  expect(seen.later[0]).toMatchObject({ key: 'F-2', slices: 1, othersReleased: true });
  const counted = roadmapBands(
    input({
      slices: [slice('B-1', 'proposed', 'a', 'F-2'), slice('C-1', 'proposed', 'b', 'F-3')],
      listed: [
        { feature: feature('F-2'), slices: 3, released: 2 },
        { feature: feature('F-3'), slices: 1, released: 0 },
      ],
    }),
  );
  expect(counted.later.map((one) => [one.key, one.othersReleased])).toEqual([
    ['F-2', true],
    ['F-3', false],
  ]);
  expect(roadmapSized(1, true)).toBe('1 slice still to do (others already released)');
  expect(roadmapSized(2, true)).toBe('2 slices still to do (others already released)');
  expect(roadmapSized(1, false)).toBe('1 slice so far');
});

test('a feature that could not be read is called that, never by its key', () => {
  const bands = roadmapBands(
    input({
      slices: [slice('A-1', 'in-build', 'a', 'GONE-1'), slice('B-1', 'proposed', 'b', 'GONE-2')],
      listed: [{ feature: { key: 'GONE-3', title: '', url: null }, slices: 0 }],
    }),
  );
  expect(ROADMAP_UNREAD_FEATURE).toBe('a feature that could not be read');
  expect(bands.now[0]?.feature).toEqual({ key: 'GONE-1', title: ROADMAP_UNREAD_FEATURE });
  expect(bands.later.map((one) => [one.key, one.title])).toEqual([
    ['GONE-2', ROADMAP_UNREAD_FEATURE],
    ['GONE-3', ROADMAP_UNREAD_FEATURE],
  ]);
});

test('a title longer than the shape allows is cut to fit, with an ellipsis', () => {
  const long = 'x'.repeat(400);
  const bands = roadmapBands(
    input({
      slices: [
        { ...slice('A-1', 'in-build', 'a', 'F-1'), title: long },
        { ...slice('B-1', 'proposed', 'b', 'F-2'), title: long },
      ],
      featureByKey: new Map([
        ['F-1', feature('F-1', long)],
        ['F-2', feature('F-2', long)],
      ]),
    }),
  );
  const cut = `${'x'.repeat(299)}…`;
  expect(bands.now[0]?.title).toBe(cut);
  expect(bands.now[0]?.feature?.title).toBe(cut);
  expect(bands.later[0]?.title).toBe(cut);
  expect(bands.later[0]?.firstSlice?.title).toBe(cut);
  const fits = roadmapBands(
    input({ slices: [{ ...slice('A-1', 'in-build', 'a'), title: 'y'.repeat(300) }] }),
  );
  expect(fits.now[0]?.title).toBe('y'.repeat(300));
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
    'by 13 Dec (both dates fall in the same week)',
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
          ranked: true,
          forecast: { likelyBy: '2026-12-13', safelyBy: '2027-01-10' },
        },
        { key: 'A-2', title: 'Withdraw a claim', url: null, feature: null, ranked: true },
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
          ranked: true,
          neededBy: { name: 'Renewal season', date: '2027-03-01' },
          why: 'The regulator asked for it.',
        },
      ],
    },
    later: {
      slices: [
        {
          key: 'A-7',
          title: 'Cancel within the cooling-off period',
          url: null,
          feature: { key: 'F-4', title: 'Cancel a policy' },
          ranked: true,
        },
      ],
      features: [
        {
          key: 'F-2',
          title: 'Renew a policy',
          url: null,
          slices: 2,
          othersReleased: false,
          firstSlice: { key: 'B-1', title: 'Renew one' },
        },
        {
          key: 'F-9',
          title: 'Pay by instalments',
          url: null,
          slices: 0,
          othersReleased: false,
          firstSlice: null,
        },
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
  // B2: the copy says what it was drawn from, under the day it was drawn.
  expect(roadmapMarkdown(roadmap({ team: null }))).toContain(
    'Drawn on 26 Nov 2026 UTC. All teams.\nDrawn from the tracker: the ordered list of slices, their stages and the history of their status changes. Nobody writes this by hand, and no copy is kept: a copy is as old as the day above.\n',
  );
});

test('the Markdown says why a band has no dates, and that needed-by points are not recorded', () => {
  const text = roadmapMarkdown(
    roadmap({
      now: {
        slices: [{ key: 'A-1', title: 'Track a claim', url: null, feature: null, ranked: true }],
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

const plain = (key: string, ranked: boolean, more: Record<string, unknown> = {}) => ({
  key,
  title: `Title of ${key}`,
  url: null,
  feature: null,
  ranked,
  ...more,
});

test('a band says it is in order of importance only where it is, and each band counts its own slices with no place', () => {
  const full = roadmap();
  expect(roadmapBandSays(full, 'now')).toBe(
    'Being built, or deployed and waiting to be switched on, most important first. The dates depend on how far along each slice is, so a slice lower down can be due sooner. Each pair of dates is a range worked out from how fast work has gone out lately. It is not a promise.',
  );
  expect(roadmapBandSays(full, 'next')).toBe(
    'Agreed, and next in line when there is room, most important first. No dates.',
  );
  expect(roadmapBandSays(full, 'later')).toBe(
    'Cut into slices but not yet agreed, and features chosen or asked for. Nothing has been promised, and there are no dates.',
  );
  expect(roadmapBandNotes(full, 'now')).toEqual([]);

  // No dates in the band: nothing is said about dates that are not there.
  const undated = roadmap({ now: { slices: [plain('A-1', true)], datesNote: 'No dates: x.' } });
  expect(roadmapBandSays(undated, 'now')).toBe(
    'Being built, or deployed and waiting to be switched on, most important first.',
  );
  expect(roadmapBandNotes(undated, 'now')).toEqual(['No dates: x.']);

  const some = roadmap({
    now: { slices: [plain('A-1', true), plain('A-2', false), plain('A-3', false)], datesNote: null },
    next: { slices: [plain('B-1', true), plain('B-2', false)] },
  });
  expect(roadmapBandSays(some, 'now')).toBe(
    'Being built, or deployed and waiting to be switched on, most important first.',
  );
  expect(roadmapBandNotes(some, 'now')).toEqual([
    '2 of these have no place in the order of importance and come last, without a number.',
  ]);
  expect(roadmapBandNotes(some, 'next')).toEqual([
    '1 of these has no place in the order of importance and comes last, without a number.',
  ]);

  const none = roadmap({
    order: { by: 'key', note: 'The tracker gave no order of priority.' },
    now: {
      slices: [plain('A-1', false, { forecast: { likelyBy: '2026-12-13', safelyBy: '2026-12-20' } })],
      datesNote: null,
    },
    next: { slices: [plain('B-1', false)] },
  });
  expect(roadmapBandSays(none, 'now')).toBe(
    'Being built, or deployed and waiting to be switched on. The order of importance is not known here. The dates depend on how far along each slice is. Each pair of dates is a range worked out from how fast work has gone out lately. It is not a promise.',
  );
  expect(roadmapBandSays(none, 'next')).toBe(
    'Agreed, and next in line when there is room. The order of importance is not known here. No dates.',
  );
  expect(roadmapBandNotes(none, 'now')).toEqual([]);
  const empty = roadmap({ now: { slices: [], datesNote: null }, next: { slices: [] } });
  expect(roadmapBandSays(empty, 'now')).toBe('Being built, or deployed and waiting to be switched on.');
  expect(roadmapBandSays(empty, 'next')).toBe('Agreed, and next in line when there is room. No dates.');
});

test('the copies number only the slices that have a place in the order, and say why a slice has no dates', () => {
  const some = roadmap({
    now: {
      slices: [
        plain('A-1', true, { undated: 'no forecast yet: only the ten slices furthest along are forecast' }),
        plain('A-2', true, { forecast: { likelyBy: '2026-12-06', safelyBy: '2026-12-13' } }),
        plain('A-3', false),
      ],
      datesNote: null,
    },
    next: { slices: [plain('B-1', false), plain('B-2', false)] },
    order: { by: 'rank', note: null },
  });
  const text = roadmapMarkdown(some);
  expect(text).toContain(
    '1. **Title of A-1**: no forecast yet: only the ten slices furthest along are forecast',
  );
  expect(text).toContain('2. **Title of A-2**: likely by 6 Dec, safely by 13 Dec');
  expect(text).toContain('- **Title of A-3**');
  expect(text).not.toContain('3. **Title of A-3**');
  expect(text).toContain('so a slice lower down can be due sooner');
  expect(text).toContain(
    '1 of these has no place in the order of importance and comes last, without a number.',
  );
  // Nothing in Next has a place: no numbers, and the band says the order is not known.
  expect(text).toContain('- **Title of B-1**');
  expect(text).not.toMatch(/\d\. \*\*Title of B-/);
  expect(text).toContain(
    'Agreed, and next in line when there is room. The order of importance is not known here.',
  );

  const svg = roadmapSvg(some);
  expect(svg).toContain('1. Title of A-1');
  expect(svg).toContain('no forecast yet: only the ten slices furthest along are forecast');
  // The picture wraps its lines, so the sentence is looked for where it does not break.
  expect(svg).toContain('a slice lower down can be due sooner');
  expect(svg).not.toContain('3. Title of A-3');
  expect(svg).toContain('>Title of A-3<');
  expect(svg).not.toMatch(/\d\. Title of B-/);
  expect(svg).toContain('The order of importance is not known here.');
});

test('the copies say "still to do" of a feature whose other slices are out', () => {
  const base = roadmap();
  const first = base.later.features[0] as (typeof base.later.features)[number];
  const out = roadmap({
    later: { slices: [], features: [{ ...first, slices: 1, othersReleased: true }], notes: [] },
  });
  expect(roadmapMarkdown(out)).toContain(
    '**Renew a policy** (1 slice still to do (others already released)).',
  );
  expect(roadmapSvg(out)).toContain('1 slice still to do (others already released).');
});

test('a range drawn for every team says whose forecast it is: the slice’s own team’s, or every team’s for a slice with none', () => {
  const drawn = '2026-11-26T03:00:00.000Z';
  const base = {
    key: 'A-1',
    title: 'One',
    url: null,
    feature: null,
    ranked: true,
    forecast: { likelyBy: '2026-12-06', safelyBy: '2026-12-13' },
  };
  expect(roadmapDatesWords(base, drawn)).toBe('likely by 6 Dec, safely by 13 Dec');
  expect(roadmapDatesWords({ ...base, forecastOf: 'sales' }, drawn)).toBe(
    'likely by 6 Dec, safely by 13 Dec (the sales team’s forecast)',
  );
  expect(roadmapDatesWords({ ...base, forecastOf: null }, drawn)).toBe(
    'likely by 6 Dec, safely by 13 Dec (every team’s forecast)',
  );
});

test('Later in the copies lists the sliced slices first, then the features, and says there are no dates; Now and Next say what they hold', () => {
  const full = roadmap();
  const markdown = roadmapMarkdown(full);
  const later = markdown.slice(markdown.indexOf('## Later'));
  expect(later).toContain(
    'Cut into slices but not yet agreed, and features chosen or asked for. Nothing has been promised, and there are no dates.',
  );
  expect(later.indexOf('Cancel within the cooling-off period')).toBeGreaterThan(-1);
  expect(later.indexOf('Cancel within the cooling-off period')).toBeLessThan(later.indexOf('Renew a policy'));
  // A slice of Later has no date and no range, whatever the page above it shows.
  expect(later).not.toMatch(/likely by|Needed by/);
  expect(roadmapSvg(full)).toContain('Cancel within the cooling-off period');
  // A Later with only sliced slices is not empty.
  const onlySliced = roadmap({ later: { slices: full.later.slices, features: [], notes: [] } });
  expect(roadmapMarkdown(onlySliced)).not.toContain('Nothing else has been cut into slices or asked for.');
  const nothing = roadmap({ later: { slices: [], features: [], notes: [] } });
  expect(roadmapMarkdown(nothing)).toContain('Nothing else has been cut into slices or asked for.');
});

test('the sliced slices of Later say when some have no place in the order', () => {
  const some = roadmap({
    later: {
      slices: [
        { key: 'S-1', title: 'One', url: null, feature: null, ranked: true },
        { key: 'S-2', title: 'Two', url: null, feature: null, ranked: false },
      ],
      features: [],
      notes: ['A note.'],
    },
  });
  expect(roadmapBandNotes(some, 'later')).toEqual([
    '1 of the slices here has no place in the order of importance and comes last, without a number.',
    'A note.',
  ]);
});

test('progress says how many of a feature’s slices are released, and where the total is not known, only how many so far and over what window', () => {
  expect(roadmapProgressWords({ released: 2, total: 5 })).toBe('2 of 5 slices released');
  expect(roadmapProgressWords({ released: 0, total: 3 })).toBe('0 of 3 slices released');
  expect(roadmapProgressWords({ released: 1, total: 1 })).toBe('1 of 1 slice released');
  expect(roadmapProgressWords({ released: 3, total: null })).toBe('3 released so far');
  expect(roadmapProgressWords({ released: 3, total: null, withinDays: 90 })).toBe(
    '3 released so far (counting the last 90 days)',
  );
  // Where the slices read were cut, the count may be low, and the line says so.
  expect(roadmapProgressWords({ released: 2, total: 5, mayBeLow: true })).toBe(
    '2 of 5 slices released (may be low: not every slice was read)',
  );
  expect(roadmapProgressWords({ released: 3, total: null, withinDays: 90, mayBeLow: true })).toBe(
    '3 released so far (counting the last 90 days; may be low: not every slice was read)',
  );
  // Nothing is said of a total that is not known when none is released: it would read as none.
  expect(roadmapProgressWords({ released: 0, total: null, withinDays: 90 })).toBeNull();
});

test('a row in Now or Next shows its feature’s progress in the Markdown and the picture, and a row with none shows nothing', () => {
  const withProgress = roadmap({
    now: {
      slices: [
        plain('A-1', true, { ofFeature: { released: 2, total: 5 } }),
        plain('A-2', true, { ofFeature: { released: 3, total: null, withinDays: 90 } }),
        plain('A-3', true),
      ],
      datesNote: null,
    },
    next: { slices: [plain('B-1', true, { ofFeature: { released: 0, total: 4 } })] },
  });
  for (const text of [roadmapMarkdown(withProgress), roadmapSvg(withProgress)]) {
    expect(text).toContain('2 of 5 slices released');
    expect(text).toContain('3 released so far');
    expect(text).toContain('counting the last 90 days');
    expect(text).toContain('0 of 4 slices released');
  }
  expect(RoadmapResponseSchema.safeParse(withProgress).success).toBe(true);
  expect(roadmapMarkdown(roadmap())).not.toMatch(/released so far|slices? released/);
});
