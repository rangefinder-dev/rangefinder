import { fileURLToPath } from 'node:url';
import { InMemoryTracker, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  FlowResponseSchema,
  ROADMAP_NEEDED_BY_NOTE,
  ROADMAP_NO_ORDER,
  ROADMAP_SHARE_LINE,
  type RoadmapResponse,
  RoadmapResponseSchema,
  type Slice,
  type Stage,
  type StageHistory,
} from '@rangefinder-dev/core';
import { type FeatureList, PortUnavailableError, type SliceList, type Tracker } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };

function setup(
  options: { modules?: Record<string, boolean>; tracker?: (tracker: Tracker) => Tracker; now?: string } = {},
) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({ ...base, modules: { ...base.modules, ...options.modules } });
  let deps: Deps = compose(config, {});
  if (options.tracker) deps = { ...deps, tracker: options.tracker(deps.tracker) };
  if (options.now !== undefined) {
    const at = options.now;
    deps = { ...deps, clock: { now: () => new Date(at) } };
  }
  const app = createApp(deps, quiet);
  const roadmap = async (query = ''): Promise<RoadmapResponse> => {
    const res = await app.request(`/api/roadmap${query}`);
    expect(res.status).toBe(200);
    return RoadmapResponseSchema.parse(await res.json());
  };
  return { app, deps, roadmap };
}
/** The tracker with some of its methods answered otherwise. */
const altered = (tracker: Tracker, given: Partial<Tracker>): Tracker => {
  // The roadmap reads a ticket's notes together (`getNotes`): a test that answers `getNote`
  // otherwise answers that reading too, kind by kind, so what it asserts is asked of it as before.
  const stubbed = given.getNote;
  const over: Partial<Tracker> =
    stubbed && !('getNotes' in given)
      ? {
          ...given,
          getNotes: async (key: string, markers: readonly string[]) =>
            Object.fromEntries(
              await Promise.all(markers.map(async (marker) => [marker, await stubbed(key, marker)] as const)),
            ),
        }
      : given;
  return new Proxy(tracker, {
    get(target, name) {
      if (name in over) return (over as Record<string | symbol, unknown>)[name];
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
    has: (target, name) => (name in over ? over[name as keyof Tracker] !== undefined : name in target),
  });
};
const keysOf = (drawn: RoadmapResponse): string[] => [
  ...drawn.now.slices.map((slice) => slice.key),
  ...drawn.next.slices.map((slice) => slice.key),
];

test('the sample is drawn in three bands, in rank order across features, and says when it was drawn', async () => {
  const { roadmap, deps } = setup({ now: '2026-11-26T03:00:00.000Z' });
  const drawn = await roadmap();
  expect(drawn.drawnAt).toBe('2026-11-26T03:00:00.000Z');
  expect(drawn.team).toBeNull();
  expect(drawn.order).toEqual({ by: 'rank', note: null });
  const { slices } = await deps.tracker.listSlices({});
  const stageOf = new Map(slices.map((slice) => [slice.key, slice.stage]));
  const rankOf = new Map(slices.map((slice) => [slice.key, slice.rank]));
  // Now is what a team has claimed, and what is deployed and not yet released; next is committed.
  expect(drawn.now.slices.length).toBeGreaterThan(3);
  for (const one of drawn.now.slices) {
    expect(['specifying', 'planning', 'in-build', 'in-testing', 'proved', 'deployed']).toContain(
      stageOf.get(one.key),
    );
  }
  for (const one of drawn.next.slices) {
    expect(['committed']).toContain(stageOf.get(one.key));
  }
  expect(drawn.next.slices.length).toBeGreaterThan(0);
  for (const band of [drawn.now.slices, drawn.next.slices]) {
    const ranks = band.map((one) => rankOf.get(one.key) ?? '');
    expect(ranks).toEqual([...ranks].sort());
  }
  // By slice, not by feature: one feature's slices are not all together in Now.
  const features = drawn.now.slices.map((one) => one.feature?.key ?? '');
  expect(features.some((key, at) => key !== features[at - 1] && features.indexOf(key) < at - 1)).toBe(true);
  expect(drawn.later.features.map((one) => [one.title, one.slices, one.firstSlice?.key ?? null])).toEqual([
    ['Cancel a policy', 2, 'END-1'],
    ['Pay monthly', 0, null],
  ]);
  // Every open slice is in one place and one only.
  // A slice, that is: the sample's spike and its enabling work are on no roadmap.
  const own = slices.filter((slice) => slice.kind === undefined);
  expect(slices.length - own.length).toBe(2);
  const open = own.length;
  const shown = [...keysOf(drawn), ...drawn.later.slices.map((slice) => slice.key)];
  expect(new Set(shown).size).toBe(shown.length);
  const proposed = own.filter((slice) =>
    ['backlog', 'proposed', 'being-sliced'].includes(slice.stage),
  ).length;
  expect(shown.length + proposed).toBe(open);
  expect(drawn.later.notes.join(' ')).toMatch(
    new RegExp(
      `^${proposed - 2} more slices? (has|have) been asked for or chosen under features that are already under way, or under no feature\\.`,
    ),
  );
});

test('nothing on it names a stage, a person or a count of tasks; no slice carries a needed-by point, and only the slice that has a why carries one', async () => {
  const drawn = await setup().roadmap();
  expect(drawn.neededByNote).toBe(ROADMAP_NEEDED_BY_NOTE);
  for (const one of [...drawn.now.slices, ...drawn.next.slices]) {
    expect(Object.keys(one).sort()).toEqual(
      [
        'feature',
        'key',
        'ranked',
        'title',
        'url',
        ...('forecast' in one ? ['forecast'] : []),
        ...(one.feature === null ? [] : ['ofFeature']),
        ...(one.key === 'CLAIM-3' ? ['why'] : []),
      ].sort(),
    );
  }
  expect(JSON.stringify(drawn)).not.toMatch(/owningTeam|assignee|in-build|in-review|progress|teamDone/);
  // Who wrote a why is on the slice's page and never here.
  expect(JSON.stringify(drawn)).not.toMatch(/Priya|Written by/);
});

test('with reporting off no slice has dates, and the band says why in one line', async () => {
  const drawn = await setup().roadmap();
  expect(drawn.now.slices.every((one) => one.forecast === undefined)).toBe(true);
  expect(drawn.now.datesNote).toBe('No dates: they come from Reporting, which is switched off here.');
});

test('with reporting on, each slice in delivery carries the range Reporting forecast for that slice', async () => {
  const { roadmap, app } = setup({ modules: { reporting: true } });
  const drawn = await roadmap();
  // One forecast for a row: on the roadmap of every team each slice carries the range of its
  // own team's forecast, the one Reporting shows for that team, and says whose it is.
  const dated = drawn.now.slices.filter((one) => one.forecast !== undefined);
  expect(dated.length).toBeGreaterThan(3);
  const flows = new Map<string | null, Map<string, { p50: string | null; p85: string | null } | undefined>>();
  for (const one of dated) {
    const whose = one.forecastOf;
    if (whose === undefined) throw new Error('a range on the roadmap of every team says whose it is');
    if (!flows.has(whose)) {
      const query = whose === null ? '' : `?team=${encodeURIComponent(whose)}`;
      const flow = FlowResponseSchema.parse(await (await app.request(`/api/reporting/flow${query}`)).json());
      expect(flow.forecast?.why).toBeNull();
      flows.set(whose, new Map(flow.queue.map((slice, at) => [slice.key, flow.forecast?.items[at]])));
    }
    const made = flows.get(whose)?.get(one.key);
    expect(one.forecast).toEqual({ likelyBy: made?.p50, safelyBy: made?.p85 });
  }
  // A range: two dates, and the safe one never before the likely one.
  for (const one of dated) {
    expect(one.forecast?.likelyBy).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((one.forecast?.safelyBy ?? '9') >= (one.forecast?.likelyBy ?? '')).toBe(true);
  }
  // A slice Reporting did not reach says why in its own line; nothing is said of "slices in line".
  // Each team's own forecast reaches every one of its slices in the sample: none is without dates.
  expect(
    drawn.now.slices.filter((slice) => slice.forecast === undefined).map((slice) => slice.undated),
  ).toEqual([]);
  expect(drawn.now.datesNote).toBeNull();
  // Next and Later never carry a date.
  expect(drawn.next.slices.every((one) => one.forecast === undefined)).toBe(true);
});

test('with too little history for a forecast there are no dates, and the band says why', async () => {
  const drawn = await setup({
    modules: { reporting: true },
    tracker: (tracker) => altered(tracker, { stageHistory: undefined }),
  }).roadmap();
  expect(drawn.now.slices.length).toBeGreaterThan(0);
  expect(drawn.now.slices.every((one) => one.forecast === undefined)).toBe(true);
  expect(drawn.now.datesNote).toBe(
    'No dates: there is no history to forecast from. The Reporting page says what is missing.',
  );
  const short = await setup({
    modules: { reporting: true },
    tracker: (tracker) =>
      altered(tracker, {
        stageHistory: async (query, options) => {
          const all = await (tracker.stageHistory as NonNullable<Tracker['stageHistory']>)(query, options);
          // Nothing was released in what is left: there is no rate to forecast from.
          return {
            ...all,
            items: all.items.filter((item) => !item.transitions.some((t) => t.stage === 'released')),
          };
        },
      }),
  }).roadmap();
  expect(short.now.slices.every((one) => one.forecast === undefined)).toBe(true);
  expect(short.now.datesNote).toMatch(/^No dates: .*so there is no rate to forecast from\.$/);
  expect(short.now.datesNote).not.toMatch(/n\/a/);
});

test('one team is drawn on its own, and a feature with no slices is shown to every team and says so', async () => {
  const { roadmap, deps } = setup();
  const drawn = await roadmap('?team=claims');
  expect(drawn.team).toBe('claims');
  const { slices } = await deps.tracker.listSlices({ owningTeam: 'claims' });
  const mine = new Set(slices.map((slice) => slice.key));
  expect(keysOf(drawn).length).toBeGreaterThan(0);
  expect(keysOf(drawn).every((key) => mine.has(key))).toBe(true);
  expect(drawn.later.features.map((one) => one.title)).toEqual(['Pay monthly']);
  expect(drawn.later.notes).toContain(
    'A feature with no slices has no team yet, so it is shown for every team.',
  );
  const all = await roadmap('?team=*');
  expect(all.team).toBeNull();
  expect(all.later.notes.join(' ')).not.toMatch(/shown for every team/);
});

test('where the tracker gives no rank it says so and falls back to the order of the Upstream board', async () => {
  const why = { code: 'rank_unavailable', message: 'The tracker is reordering its ranks.' };
  const { roadmap } = setup({
    tracker: (tracker) =>
      altered(tracker, {
        listSlices: async (query): Promise<SliceList> => {
          const list = await tracker.listSlices(query);
          return { slices: list.slices.map((slice) => ({ ...slice, rank: null })), problems: [why] };
        },
      }),
  });
  const drawn = await roadmap();
  expect(drawn.order).toEqual({ by: 'key', note: ROADMAP_NO_ORDER });
  expect(drawn.problems).toContainEqual(why);
  const numeric = (keys: string[]) => [...keys].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  expect(drawn.now.slices.map((one) => one.key)).toEqual(numeric(drawn.now.slices.map((one) => one.key)));
  expect(drawn.next.slices.map((one) => one.key)).toEqual(numeric(drawn.next.slices.map((one) => one.key)));
});

test('a tracker that lists no features says that a feature with no slices is not known of', async () => {
  const drawn = await setup({
    tracker: (tracker) => altered(tracker, { listFeatures: undefined }),
  }).roadmap();
  expect(drawn.later.features.map((one) => one.title)).toEqual(['Cancel a policy']);
  expect(drawn.later.notes).toContain(
    'This tracker does not list features, so a feature that has no slices yet is not shown.',
  );
});

test('when the features cannot be listed the roadmap is still drawn, and says what is missing', async () => {
  const drawn = await setup({
    tracker: (tracker) =>
      altered(tracker, {
        listFeatures: async () => {
          throw new PortUnavailableError('tracker', new Error('secret detail'));
        },
      }),
  }).roadmap();
  expect(drawn.now.slices.length).toBeGreaterThan(0);
  expect(drawn.later.features.map((one) => one.title)).toEqual(['Cancel a policy']);
  expect(drawn.later.notes).toContain(
    'The features could not be listed, so a feature that has no slices yet is not shown.',
  );
  expect(JSON.stringify(drawn)).not.toContain('secret detail');
});

test('it is on with the boards unless modules.roadmap says otherwise, and is not there when off', async () => {
  for (const path of ['/api/roadmap', '/api/roadmap.md']) {
    expect((await setup().app.request(path)).status).toBe(200);
    expect((await setup({ modules: { roadmap: false } }).app.request(path)).status).toBe(404);
    expect((await setup({ modules: { boardSummary: false } }).app.request(path)).status).toBe(404);
    expect((await setup({ modules: { boardSummary: false, roadmap: true } }).app.request(path)).status).toBe(
      200,
    );
  }
});

test('it reads and writes nothing: the same readings the Upstream board makes, and one list of features', async () => {
  const calls: string[] = [];
  const counted = (tracker: Tracker): Tracker =>
    new Proxy(tracker, {
      get(target, name) {
        const value = Reflect.get(target, name, target) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          calls.push(String(name));
          return (value as (...given: unknown[]) => unknown).apply(target, args);
        };
      },
    });
  const { app } = setup({ tracker: counted });
  await app.request('/api/upstream');
  const upstream = calls.splice(0).sort();
  const drawn = RoadmapResponseSchema.parse(await (await app.request('/api/roadmap')).json());
  // And, for why each slice is where it is and its needed-by point: ONE reading of the notes of
  // each slice in Now and Next (the why and the slice card together), and one list
  // of the slices in flight to say whether the order has changed since a why was written.
  const shown = keysOf(drawn).length;
  expect(shown).toBeLessThanOrEqual(30);
  expect(calls.splice(0).sort()).toEqual(
    [
      ...upstream,
      ...Array.from({ length: shown }, () => 'getNotes'),
      'listSlices',
      // And one note read from the ticket of each feature in Later, for its rough count.
      ...Array.from({ length: drawn.later.features.length }, () => 'getFeatureNote'),
    ].sort(),
  );
});

test('GET /api/roadmap.md is the same roadmap as Markdown, with the date, the team and the line about sharing', async () => {
  const { app } = setup({ now: '2026-11-26T03:00:00.000Z' });
  const res = await app.request('/api/roadmap.md?team=claims');
  expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
  const text = await res.text();
  expect(text).toContain('# Roadmap');
  expect(text).toContain('Drawn on 26 Nov 2026 UTC. Team: claims.');
  expect(text).toContain(ROADMAP_SHARE_LINE);
  expect(text).toContain('## Now');
  expect(text).toContain('Pay monthly');
  expect(text).not.toMatch(/\bCLAIM-\d/);
  expect(await (await app.request('/api/roadmap.md?team=claims&keys=1')).text()).toMatch(/\bCLAIM-\d/);
});

// --- seeds of the tests' own: what the sample does not hold ---

const NOW = '2026-11-25T09:00:00.000Z';
const DAY = 24 * 60 * 60 * 1000;
const seeded = (key: string, stage: Stage, over: Partial<Slice> = {}): Slice => ({
  key,
  title: `Slice ${key}`,
  featureKey: null,
  stage,
  intent: '',
  intentBlocks: [],
  examples: [],
  owningTeam: 'claims',
  updatedAt: '2026-11-24T00:00:00.000Z',
  blockers: [],
  url: null,
  rank: null,
  grouped: null,
  ...over,
});
/** One slice released in each of the last nine whole weeks: enough history for a forecast. */
const steady = (): StageHistory[] =>
  [1, 2, 3, 4, 5, 6, 7, 8, 9].map((week) => {
    const at = Date.parse('2026-11-23T00:00:00.000Z') - week * 7 * DAY + DAY;
    return {
      key: `OLD-${week}`,
      kind: 'slice' as const,
      owningTeam: 'claims',
      transitions: (
        [
          ['committed', at - 6 * DAY],
          ['in-build', at - 4 * DAY],
          ['released', at],
        ] as Array<[Stage, number]>
      ).map(([stage, ms]) => ({ stage, at: new Date(ms).toISOString() })),
    };
  });
function own(seed: TrackerSeed, modules: Record<string, boolean> = {}) {
  return setup({
    modules,
    now: NOW,
    tracker: () => new InMemoryTracker(seed, { now: () => Date.parse(NOW) }),
  });
}

test("a feature another team is building is not in this team's Later: its proposed slice is counted, not promised nothing", async () => {
  const { roadmap } = own({
    features: [
      { key: 'SPLIT', title: 'Split a bill', url: null },
      { key: 'ASK', title: 'Ask for a refund', url: null },
    ],
    slices: [
      seeded('SPLIT-1', 'in-build', { featureKey: 'SPLIT', owningTeam: 'claims', rank: 'a' }),
      seeded('SPLIT-2', 'proposed', { featureKey: 'SPLIT', owningTeam: 'sales', rank: 'b' }),
      seeded('ASK-1', 'proposed', { featureKey: 'ASK', owningTeam: 'claims', rank: 'c' }),
      seeded('ASK-2', 'proposed', { featureKey: 'ASK', owningTeam: 'sales', rank: 'd' }),
    ],
    tasks: [],
  });
  const sales = await roadmap('?team=sales');
  expect(sales.now.slices).toEqual([]);
  expect(sales.later.features.map((one) => one.title)).toEqual(['Ask for a refund']);
  // The feature's size is the feature's, whichever team is looking.
  expect(sales.later.features[0]).toMatchObject({ slices: 2, firstSlice: { key: 'ASK-1' } });
  expect(sales.later.notes[0]).toBe(
    '1 more slice has been asked for or chosen under features that are already under way, or under no feature. Nothing has been promised about them.',
  );
  const all = await roadmap('?team=*');
  expect(all.later.features.map((one) => one.title)).toEqual(['Ask for a refund']);
  expect(all.now.slices.map((one) => one.key)).toEqual(['SPLIT-1']);
});

test('one team costs one more list of slices than every team: the features are judged from all of them', async () => {
  const calls: string[] = [];
  const { app } = setup({
    tracker: (tracker) =>
      new Proxy(tracker, {
        get(target, name) {
          const value = Reflect.get(target, name, target) as unknown;
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            calls.push(String(name));
            return (value as (...given: unknown[]) => unknown).apply(target, args);
          };
        },
      }),
  });
  await app.request('/api/upstream?team=claims');
  const upstream = calls.splice(0).sort();
  const drawn = RoadmapResponseSchema.parse(await (await app.request('/api/roadmap?team=claims')).json());
  // The notes read for the whys, and the list they are judged against, are the same for one team.
  expect(calls.splice(0).sort()).toEqual(
    [
      ...upstream,
      'listSlices',
      ...Array.from({ length: keysOf(drawn).length }, () => 'getNotes'),
      'listSlices',
      ...Array.from({ length: drawn.later.features.length }, () => 'getFeatureNote'),
    ].sort(),
  );
});

test('the dates follow how far along a slice is, not its place in the list, and the roadmap says so everywhere', async () => {
  // Nine slices in build ranked first, then four in testing: Reporting forecasts the four
  // furthest along first, and ten in all.
  const building = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => seeded(`A-${n}`, 'in-build', { rank: `a${n}` }));
  const testing = [1, 2, 3, 4].map((n) => seeded(`T-${n}`, 'in-testing', { rank: `z${n}` }));
  const { roadmap, app } = own(
    { features: [], slices: [...building, ...testing], tasks: [], history: steady() },
    { reporting: true },
  );
  const drawn = await roadmap();
  expect(drawn.now.slices.map((one) => one.key)).toEqual([
    ...building.map((one) => one.key),
    ...testing.map((one) => one.key),
  ]);
  const at = (key: string) => drawn.now.slices.find((one) => one.key === key);
  // The first in the list is due after the tenth: the list is not in date order.
  expect(at('A-1')?.forecast?.likelyBy).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect((at('T-1')?.forecast?.likelyBy ?? '9') < (at('A-1')?.forecast?.likelyBy ?? '')).toBe(true);
  // Items 7 to 9 have no dates while items 10 to 13 do, and each says why in its own line.
  for (const key of ['A-7', 'A-8', 'A-9']) {
    expect(at(key)?.forecast).toBeUndefined();
    expect(at(key)?.undated).toBe('no forecast yet: only the ten slices furthest along are forecast');
  }
  for (const key of ['A-1', 'A-6', 'T-1', 'T-4']) expect(at(key)?.undated).toBeUndefined();
  expect(drawn.now.datesNote).toBeNull();
  expect(JSON.stringify(drawn)).not.toMatch(/first 10 slices in line|slices in line/);
  const text = await (await app.request('/api/roadmap.md')).text();
  expect(text).toContain(
    'Being built, or deployed and waiting to be switched on, most important first. The dates depend on how far along each slice is, so a slice lower down can be due sooner.',
  );
  expect(text).toContain(
    '7. **Slice A-7**: no forecast yet: only the ten slices furthest along are forecast',
  );
});

test('with no rank there are no places in the order, and with some each band keeps its own count', async () => {
  const none = await own({
    features: [],
    slices: [seeded('A-2', 'in-build'), seeded('A-10', 'in-build'), seeded('B-1', 'committed')],
    tasks: [],
  }).roadmap();
  expect(none.order.by).toBe('key');
  expect([...none.now.slices, ...none.next.slices].map((one) => one.ranked)).toEqual([false, false, false]);
  const some = own({
    features: [],
    slices: [
      seeded('A-1', 'in-build', { rank: 'b' }),
      seeded('A-2', 'in-build'),
      seeded('B-1', 'committed', { rank: 'a' }),
      seeded('B-2', 'committed'),
      seeded('B-3', 'committed'),
    ],
    tasks: [],
  });
  const drawn = await some.roadmap();
  expect(drawn.order).toEqual({ by: 'rank', note: null });
  expect(drawn.now.slices.map((one) => [one.key, one.ranked])).toEqual([
    ['A-1', true],
    ['A-2', false],
  ]);
  const text = await (await some.app.request('/api/roadmap.md')).text();
  expect(text).toContain('1. **Slice A-1**');
  expect(text).toContain('- **Slice A-2**');
  expect(text).toContain(
    '1 of these has no place in the order of importance and comes last, without a number.',
  );
  expect(text).toContain(
    '2 of these have no place in the order of importance and come last, without a number.',
  );
});

test('a title longer than the answer can carry is cut, so the answer is always one the page can read', async () => {
  const long = `Start ${'very '.repeat(120)}long`;
  expect(long.length).toBeGreaterThan(300);
  const { roadmap } = own({
    features: [{ key: 'F', title: long, url: null }],
    slices: [
      seeded('A-1', 'in-build', { title: long, featureKey: 'F', rank: 'a' }),
      seeded('B-1', 'proposed', { title: long, featureKey: 'G', rank: 'b' }),
    ],
    tasks: [],
  });
  // `roadmap` reads the answer with the schema the page reads it with.
  const drawn = await roadmap();
  expect(drawn.now.slices[0]?.title).toHaveLength(300);
  expect(drawn.now.slices[0]?.title.endsWith('…')).toBe(true);
  expect(drawn.now.slices[0]?.feature?.title).toHaveLength(300);
  expect(drawn.later.features[0]?.firstSlice?.title).toHaveLength(300);
});

test('a feature that cannot be read is called that, and one with slices already out says the rest are still to do', async () => {
  const { roadmap, app } = own({
    features: [{ key: 'PART', title: 'Part done', url: null }],
    slices: [
      seeded('A-1', 'in-build', { featureKey: 'GONE', rank: 'a' }),
      seeded('P-1', 'released', { featureKey: 'PART', rank: 'b', updatedAt: '2026-01-05T00:00:00.000Z' }),
      seeded('P-2', 'proposed', { featureKey: 'PART', rank: 'c' }),
      seeded('Q-1', 'proposed', { featureKey: 'LOST', rank: 'd' }),
    ],
    tasks: [],
  });
  const drawn = await roadmap();
  expect(drawn.now.slices[0]?.feature).toEqual({ key: 'GONE', title: 'a feature that could not be read' });
  // P-1 was released long ago, outside any window read: the tracker's own count says it is out.
  expect(drawn.later.features.map((one) => [one.title, one.slices, one.othersReleased])).toEqual([
    ['Part done', 1, true],
    ['a feature that could not be read', 1, false],
  ]);
  const text = await (await app.request('/api/roadmap.md')).text();
  expect(text).toContain('**Part done** (1 slice still to do (others already released)).');
  expect(text).not.toMatch(/GONE|LOST/);
  expect(await (await app.request('/api/roadmap.md?keys=1')).text()).toContain(
    'LOST **a feature that could not be read**',
  );
});

const SAMPLE_WHY =
  'The status screen is what the pilot group asked for first, and the photo slice cannot be shown without it.';
const whyNote = (key: string, why: string, above: string | null) => ({
  text: `Why ${key} is ahead of what follows: ${why}\nKept by Rangefinder. It reads the next line, so please leave it as it is.\n${JSON.stringify(
    { version: 1, sliceKey: key, why, by: 'Dana Secret', at: '2026-11-20T09:00:00.000Z', above },
  )}`,
  by: 'Rangefinder',
});
const whysOf = (drawn: RoadmapResponse) =>
  Object.fromEntries(
    [...drawn.now.slices, ...drawn.next.slices].flatMap((slice) =>
      slice.why ? [[slice.key, slice.why]] : [],
    ),
  );

test('a slice in Now or Next carries the why a person wrote for its position, as it was written, in the API, the Markdown and the picture', async () => {
  const { roadmap, app } = setup();
  const drawn = await roadmap();
  expect(whysOf(drawn)).toEqual({ 'CLAIM-3': SAMPLE_WHY });
  const markdown = await (await app.request('/api/roadmap.md')).text();
  expect(markdown).toContain(`Why here: ${SAMPLE_WHY}`);
  expect(markdown).not.toMatch(/Priya|CLAIM-1\b/);
  const { roadmapSvg } = await import('@rangefinder-dev/core');
  expect(roadmapSvg(drawn)).toContain('Why here: The status screen');
});

test('when the order has changed since a why was written the roadmap says what it was ahead of then, by title, and names nobody', async () => {
  const { roadmap, deps } = setup({
    tracker: (tracker) =>
      altered(tracker, {
        getNote: async (key: string, marker: string) =>
          marker !== 'position-why'
            ? tracker.getNote(key, marker)
            : key === 'CLAIM-3'
              ? whyNote('CLAIM-3', 'It unblocks the pilot.', 'CLAIM-2')
              : key === 'CLAIM-4'
                ? whyNote('CLAIM-4', 'The receipt is a legal duty.', 'GONE-9')
                : null,
      } as Partial<Tracker>),
  });
  const title = (await deps.tracker.getSlice('CLAIM-2'))?.title ?? '';
  expect(title).not.toBe('');
  const drawn = await roadmap();
  expect(whysOf(drawn)).toEqual({
    'CLAIM-3': `It unblocks the pilot. (Written when this was ahead of "${title}". The order has changed since.)`,
    // A slice that is no longer on any list is not named at all.
    'CLAIM-4':
      'The receipt is a legal duty. (Written when this was ahead of another slice. The order has changed since.)',
  });
  expect(JSON.stringify(drawn)).not.toMatch(/Dana|GONE-9/);
});

test('a note that cannot be read, or a tracker that fails on it, leaves the why out and the roadmap still draws', async () => {
  const failing = setup({
    tracker: (tracker) =>
      altered(tracker, {
        getNote: async (key: string, marker: string) => {
          if (marker === 'position-why') throw new PortUnavailableError('tracker');
          return tracker.getNote(key, marker);
        },
      } as Partial<Tracker>),
  });
  const drawn = await failing.roadmap();
  expect(whysOf(drawn)).toEqual({});
  expect(drawn.now.slices.length).toBeGreaterThan(3);
  const damaged = setup({
    tracker: (tracker) =>
      altered(tracker, {
        getNote: async (key: string, marker: string) =>
          marker === 'position-why'
            ? { text: 'Typed over.\n{"version":9}', by: 'x' }
            : tracker.getNote(key, marker),
      } as Partial<Tracker>),
  });
  expect(whysOf(await damaged.roadmap())).toEqual({});
  // Something that is not the tracker being away is still drawn through, and logged.
  const broken = setup({
    tracker: (tracker) =>
      altered(tracker, {
        getNote: async (key: string, marker: string) => {
          if (marker === 'position-why') throw new Error('boom');
          return tracker.getNote(key, marker);
        },
      } as Partial<Tracker>),
  });
  expect(whysOf(await broken.roadmap())).toEqual({});
});

test('at most 30 whys are read for one roadmap, Now first and then Next, in the order shown', async () => {
  const asked: string[] = [];
  const { roadmap } = setup({
    tracker: (tracker) =>
      altered(tracker, {
        listSlices: async (query: Parameters<Tracker['listSlices']>[0]): Promise<SliceList> => {
          const list = await tracker.listSlices(query);
          const model = list.slices.find((slice) => slice.key === 'CLAIM-2');
          if (!model) return list;
          const more = Array.from({ length: 40 }, (_, i) => ({
            ...model,
            key: `CLAIM-${900 + i}`,
            rank: `0|z${String(i).padStart(4, '0')}:`,
          }));
          return { ...list, slices: [...list.slices, ...more] };
        },
        getNote: async (key: string, marker: string) => {
          if (marker === 'position-why') asked.push(key);
          return tracker.getNote(key, marker);
        },
      } as Partial<Tracker>),
  });
  const drawn = await roadmap();
  const shown = keysOf(drawn);
  expect(shown.length).toBeGreaterThan(30);
  expect(asked).toEqual(shown.slice(0, 30));
});

test('with a team chosen the whys are the same', async () => {
  const drawn = await setup().roadmap('?team=claims');
  expect(whysOf(drawn)).toEqual({ 'CLAIM-3': SAMPLE_WHY });
});

test("a team's roadmap never shows another team's slice title in the why: only a slice shown on that roadmap is named", async () => {
  const noted = (tracker: Tracker) =>
    altered(tracker, {
      getNote: async (key: string, marker: string) =>
        marker !== 'position-why'
          ? tracker.getNote(key, marker)
          : key === 'CLAIM-3'
            ? whyNote('CLAIM-3', 'It unblocks the pilot.', 'QUOTE-2')
            : null,
    } as Partial<Tracker>);
  const { roadmap, deps } = setup({ tracker: noted });
  const title = (await deps.tracker.getSlice('QUOTE-2'))?.title ?? '';
  expect(title).not.toBe('');
  const team = await roadmap('?team=claims');
  expect(keysOf(team)).not.toContain('QUOTE-2');
  expect(whysOf(team)).toEqual({
    'CLAIM-3':
      'It unblocks the pilot. (Written when this was ahead of another slice. The order has changed since.)',
  });
  expect(JSON.stringify(team)).not.toContain(title);
  // With every team shown that slice is on the page, and is named.
  const all = await roadmap();
  expect(keysOf(all)).toContain('QUOTE-2');
  expect(whysOf(all)['CLAIM-3']).toBe(
    `It unblocks the pilot. (Written when this was ahead of "${title}". The order has changed since.)`,
  );
});

test('the longest why with the longest title beside it is carried whole: nothing is cut without saying so', async () => {
  const why = `${'A reason that runs to the very end of what a why may hold. '.repeat(5).slice(0, 239).trim()}.`;
  const long = 'T'.repeat(150);
  const { roadmap } = setup({
    tracker: (tracker) =>
      altered(tracker, {
        getNote: async (key: string, marker: string) =>
          marker !== 'position-why'
            ? tracker.getNote(key, marker)
            : key === 'CLAIM-3'
              ? whyNote('CLAIM-3', why, 'CLAIM-2')
              : null,
        listSlices: async (query: Parameters<Tracker['listSlices']>[0]): Promise<SliceList> => {
          const list = await tracker.listSlices(query);
          return {
            ...list,
            slices: list.slices.map((slice) => (slice.key === 'CLAIM-2' ? { ...slice, title: long } : slice)),
          };
        },
      } as Partial<Tracker>),
  });
  expect(why.length).toBeGreaterThanOrEqual(235);
  const said = whysOf(await roadmap())['CLAIM-3'] ?? '';
  // The title is cut to 100 characters with an ellipsis; the why and the sentence are whole.
  expect(said).toBe(
    `${why} (Written when this was ahead of "${'T'.repeat(99)}…". The order has changed since.)`,
  );
});

test('on the roadmap of every team a row whose own team has no forecast says exactly that, in its own line, while another team’s rows keep their dates', async () => {
  // claims has released a slice a week for nine weeks; sales has released nothing: no rate.
  const { roadmap } = own(
    {
      features: [],
      slices: [
        seeded('A-1', 'in-build', { rank: 'a', owningTeam: 'claims' }),
        seeded('B-1', 'in-build', { rank: 'b', owningTeam: 'sales' }),
      ],
      tasks: [],
      history: steady(),
    },
    { reporting: true },
  );
  const drawn = await roadmap();
  const at = (key: string) => drawn.now.slices.find((one) => one.key === key);
  expect(at('A-1')?.forecast?.likelyBy).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  expect(at('A-1')?.forecastOf).toBe('claims');
  expect(at('B-1')?.forecast).toBeUndefined();
  expect(at('B-1')?.undated).toBe('no forecast: the sales team’s forecast has no dates');
  expect(drawn.now.datesNote).toBeNull();
});

test('the sample’s sliced slices are in Later, in order, with no dates; its sliced feature is no feature of Later', async () => {
  const drawn = await setup().roadmap();
  expect(drawn.later.slices.map((one) => [one.key, one.ranked, one.feature?.title])).toEqual([
    ['ADDON-1', true, 'Add extra cover to a policy'],
    ['ADDON-2', true, 'Add extra cover to a policy'],
  ]);
  for (const one of drawn.later.slices) {
    expect(one).not.toHaveProperty('forecast');
    expect(one).not.toHaveProperty('neededBy');
    expect(one).not.toHaveProperty('why');
  }
  expect(drawn.later.features.map((one) => one.title)).not.toContain('Add extra cover to a policy');
  expect(drawn.next.slices.map((one) => one.key)).not.toContain('ADDON-1');
});

test('a slice in Now or Next shows how far its feature has got: of how many in all where the tracker can say, so far where it cannot', async () => {
  const seed: TrackerSeed = {
    features: [
      { key: 'FIVE', title: 'Five parts', url: null },
      { key: 'ONE', title: 'One part', url: null },
    ],
    slices: [
      seeded('F-1', 'released', { featureKey: 'FIVE', rank: 'a', updatedAt: '2026-11-20T00:00:00.000Z' }),
      seeded('F-2', 'released', { featureKey: 'FIVE', rank: 'b', updatedAt: '2026-11-21T00:00:00.000Z' }),
      seeded('F-3', 'in-build', { featureKey: 'FIVE', rank: 'c' }),
      seeded('F-4', 'committed', { featureKey: 'FIVE', rank: 'd' }),
      seeded('F-5', 'sliced', { featureKey: 'FIVE', rank: 'e' }),
      seeded('O-1', 'committed', { featureKey: 'ONE', rank: 'f' }),
      seeded('N-1', 'in-build', { featureKey: null, rank: 'g' }),
    ],
    tasks: [],
  };
  const { roadmap, app } = own(seed);
  const drawn = await roadmap();
  const progress = (key: string) =>
    [...drawn.now.slices, ...drawn.next.slices].find((one) => one.key === key)?.ofFeature;
  expect(progress('F-3')).toEqual({ released: 2, total: 5 });
  expect(progress('F-4')).toEqual({ released: 2, total: 5 });
  expect(progress('O-1')).toEqual({ released: 0, total: 1 });
  // No feature, nothing to say.
  expect(progress('N-1')).toBeUndefined();
  const text = await (await app.request('/api/roadmap.md')).text();
  expect(text).toContain('2 of 5 slices released');
  expect(text).toContain('0 of 1 slice released');

  // Where the list of slices was cut, the count may be low and says so.
  const cut = setup({
    now: NOW,
    tracker: () => {
      const memory = new InMemoryTracker(seed, { now: () => Date.parse(NOW) });
      return altered(memory, {
        listSlices: async (...args: Parameters<Tracker['listSlices']>) => {
          const list = await memory.listSlices(...args);
          return { ...list, problems: [...list.problems, { code: 'too_many_released', message: 'cut' }] };
        },
      });
    },
  });
  const cutDrawn = await cut.roadmap();
  const cutRow = [...cutDrawn.now.slices, ...cutDrawn.next.slices].find((one) => one.key === 'F-3');
  expect(cutRow?.ofFeature?.mayBeLow).toBe(true);
  expect(progress('F-3')).not.toHaveProperty('mayBeLow');

  // A tracker that cannot say how many a feature has in all: only the released slices read.
  const unsure = setup({
    now: NOW,
    tracker: () => {
      const memory = new InMemoryTracker(seed, { now: () => Date.parse(NOW) });
      return altered(memory, {
        listFeatures: async () => {
          const list = await memory.listFeatures?.();
          return {
            ...(list ?? { problems: [] }),
            features: (list?.features ?? []).map(({ released: _released, ...rest }) => rest),
          } as FeatureList;
        },
      });
    },
  });
  const vague = await unsure.roadmap();
  const found = [...vague.now.slices, ...vague.next.slices].find((one) => one.key === 'F-3');
  expect(found?.ofFeature?.total).toBeNull();
  expect(found?.ofFeature?.released).toBe(2);
  expect(found?.ofFeature?.withinDays).toBeGreaterThan(0);
});
