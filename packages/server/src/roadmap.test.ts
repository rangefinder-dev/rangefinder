import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  FlowResponseSchema,
  ROADMAP_NEEDED_BY_NOTE,
  ROADMAP_NO_ORDER,
  ROADMAP_SHARE_LINE,
  type RoadmapResponse,
  RoadmapResponseSchema,
} from '@rangefinder-dev/core';
import { PortUnavailableError, type SliceList, type Tracker } from '@rangefinder-dev/ports';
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
const altered = (tracker: Tracker, over: Partial<Tracker>): Tracker =>
  new Proxy(tracker, {
    get(target, name) {
      if (name in over) return (over as Record<string | symbol, unknown>)[name];
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
    has: (target, name) => (name in over ? over[name as keyof Tracker] !== undefined : name in target),
  });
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
  // Now is what the Upstream board counts as in delivery; next is committed, ready or being shaped.
  expect(drawn.now.slices.length).toBeGreaterThan(3);
  for (const one of drawn.now.slices) {
    expect([
      'in-build',
      'in-review',
      'handover',
      'in-testing',
      'ready-for-release',
      'in-release-testing',
    ]).toContain(stageOf.get(one.key));
  }
  for (const one of drawn.next.slices) {
    expect(['being-sliced', 'committed', 'ready']).toContain(stageOf.get(one.key));
  }
  expect(drawn.next.slices.length).toBeGreaterThan(1);
  for (const band of [drawn.now.slices, drawn.next.slices]) {
    const ranks = band.map((one) => rankOf.get(one.key) ?? '');
    expect(ranks).toEqual([...ranks].sort());
  }
  // By slice, not by feature: one feature's slices are not all together in Next.
  const features = drawn.next.slices.map((one) => one.feature?.key ?? '');
  expect(features.some((key, at) => key !== features[at - 1] && features.indexOf(key) < at - 1)).toBe(true);
  expect(drawn.later.features.map((one) => [one.title, one.slices, one.firstSlice?.key ?? null])).toEqual([
    ['Cancel a policy', 2, 'END-1'],
    ['Pay monthly', 0, null],
  ]);
  // Every open slice is in one place and one only.
  const open = slices.length;
  const shown = keysOf(drawn);
  expect(new Set(shown).size).toBe(shown.length);
  const proposed = slices.filter((slice) => ['backlog', 'proposed'].includes(slice.stage)).length;
  expect(shown.length + proposed).toBe(open);
  expect(drawn.later.notes.join(' ')).toMatch(
    new RegExp(
      `^${proposed - 2} more slices? (has|have) been asked for under features that are already above, or under no feature\\.`,
    ),
  );
});

test('nothing on it names a stage, a person or a count of tasks, and no slice carries a needed-by point or a why today', async () => {
  const drawn = await setup().roadmap();
  expect(drawn.neededByNote).toBe(ROADMAP_NEEDED_BY_NOTE);
  for (const one of [...drawn.now.slices, ...drawn.next.slices]) {
    expect(Object.keys(one).sort()).toEqual(
      ['feature', 'key', 'title', 'url', ...('forecast' in one ? ['forecast'] : [])].sort(),
    );
  }
  expect(JSON.stringify(drawn)).not.toMatch(/owningTeam|assignee|in-build|in-review|progress|teamDone/);
});

test('with reporting off no slice has dates, and the band says why in one line', async () => {
  const drawn = await setup().roadmap();
  expect(drawn.now.slices.every((one) => one.forecast === undefined)).toBe(true);
  expect(drawn.now.datesNote).toBe('No dates: they come from Reporting, which is switched off here.');
});

test('with reporting on, each slice in delivery carries the range Reporting forecast for that slice', async () => {
  const { roadmap, app } = setup({ modules: { reporting: true } });
  const drawn = await roadmap();
  const flow = FlowResponseSchema.parse(await (await app.request('/api/reporting/flow')).json());
  expect(flow.forecast?.why).toBeNull();
  const forecastOf = new Map(flow.queue.map((slice, at) => [slice.key, flow.forecast?.items[at]]));
  const dated = drawn.now.slices.filter((one) => one.forecast !== undefined);
  expect(dated.length).toBeGreaterThan(3);
  for (const one of drawn.now.slices) {
    const made = forecastOf.get(one.key);
    if (made === undefined) expect(one.forecast).toBeUndefined();
    else expect(one.forecast).toEqual({ likelyBy: made.p50, safelyBy: made.p85 });
  }
  // A range: two dates, and the safe one never before the likely one.
  for (const one of dated) {
    expect(one.forecast?.likelyBy).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((one.forecast?.safelyBy ?? '9') >= (one.forecast?.likelyBy ?? '')).toBe(true);
  }
  const undated = drawn.now.slices.length - dated.length;
  expect(drawn.now.datesNote).toBe(
    undated === 0
      ? null
      : `${undated} of these ${undated === 1 ? 'has' : 'have'} no dates: Reporting forecasts only the first ${flow.queue.length} slices in line.`,
  );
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
  await app.request('/api/roadmap');
  expect(calls.splice(0).sort()).toEqual([...upstream, 'listFeatures'].sort());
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
