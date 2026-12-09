import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { CheckpointResponseSchema } from '@rangefinder-dev/core';
import type { Tracker } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
/** A Monday, 09:00 UTC. */
const FIXED_NOW = Date.parse('2026-11-23T09:00:00.000Z');

type Wrap = (tracker: Tracker) => Tracker;
function setup(options: { wrap?: Wrap; reporting?: Record<string, unknown>; off?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, reporting: options.off !== true },
    ...(options.reporting ? { reporting: options.reporting } : {}),
  });
  let deps: Deps = compose(config, {}, { clock: { now: () => new Date(FIXED_NOW) } });
  if (options.wrap) deps = { ...deps, tracker: options.wrap(deps.tracker) };
  const app = createApp(deps, { logError: () => undefined, reporting: { now: () => FIXED_NOW } });
  return {
    app,
    get: (query: string) => app.request(`/api/reporting/checkpoint${query}`),
    checkpoint: async (query: string) =>
      CheckpointResponseSchema.parse(await (await app.request(`/api/reporting/checkpoint${query}`)).json()),
  };
}

function counting(counts: Record<string, number>): Wrap {
  return (inner) =>
    new Proxy(inner, {
      get(target, property) {
        const value = Reflect.get(target, property, target) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          const name = String(property);
          counts[name] = (counts[name] ?? 0) + 1;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
}

test('with the reporting module off the checkpoint route is not there', async () => {
  const res = await setup({ off: true }).get('?since=2026-10-12');
  expect(res.status).toBe(404);
});

test('the checkpoint for a date six whole weeks back has figures for the six weeks after it', async () => {
  const body = await setup().checkpoint('?since=2026-10-12');
  expect(body.checkpoint?.first).toBe('2026-10-12');
  expect(body.checkpoint?.after.why).toBeNull();
  expect(body.checkpoint?.after.figures?.throughput.total).toBe(12);
  expect(body.checkpoint?.questions).toHaveLength(4);
});

test('a date less than six weeks back says how many weeks have passed', async () => {
  const body = await setup().checkpoint('?since=2026-11-02');
  expect(body.checkpoint?.after.figures).toBeNull();
  expect(body.checkpoint?.after.why).toMatch(/3 of the 6 whole weeks have passed/);
});

test.each(['', '?since=yesterday', '?since=2026-02-30', '?since=2026-12-07'])(
  'a missing, unreal or not yet passed date (%s) is refused before anything is read',
  async (query) => {
    const counts: Record<string, number> = {};
    const res = await setup({ wrap: counting(counts) }).get(query);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'bad_period' });
    expect(counts).toEqual({});
  },
);

test('a team name no ticket carries is said to be unknown', async () => {
  const body = await setup().checkpoint('?since=2026-10-12&team=Nobody');
  expect(body.checkpoint).toBeNull();
  expect(body.missing.join(' ')).toMatch(/Nothing is known for the team "Nobody"/);
});

test('what it costs the tracker is pinned: the history of the page is reused when it reaches back far enough', async () => {
  const flowCounts: Record<string, number> = {};
  await setup({ wrap: counting(flowCounts) }).app.request('/api/reporting/flow');
  const counts: Record<string, number> = {};
  const { checkpoint } = setup({ wrap: counting(counts) });
  await checkpoint('?since=2026-10-12');
  expect(counts).toEqual(flowCounts);
  const after = { ...counts };
  await checkpoint('?since=2026-10-12');
  expect(counts).toEqual(after);
});

test('a date further back than the page reads costs one more history, held, and says what it reads from', async () => {
  const counts: Record<string, number> = {};
  const { checkpoint } = setup({ wrap: counting(counts) });
  const body = await checkpoint('?since=2026-08-03');
  expect(counts.stageHistory).toBe(2);
  expect(body.checkpoint?.before.why === null || body.checkpoint?.before.why.startsWith('n/a')).toBe(true);
  await checkpoint('?since=2026-08-03');
  expect(counts.stageHistory).toBe(2);
});

test('reporting.historyFrom after the six weeks before makes them n/a and says so', async () => {
  const body = await setup({ reporting: { historyFrom: '2026-10-05' } }).checkpoint('?since=2026-10-12');
  expect(body.historyFrom).toBe('2026-10-05');
  expect(body.checkpoint?.before.figures).toBeNull();
  expect(body.checkpoint?.before.why).toMatch(/reporting\.historyFrom/);
});

test('a tracker with no history says so and gives no checkpoint', async () => {
  const body = await setup({
    wrap: (inner) =>
      new Proxy(inner, {
        get(target, property) {
          if (property === 'stageHistory') return undefined;
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      }),
  }).checkpoint('?since=2026-10-12');
  expect(body.checkpoint).toBeNull();
  expect(body.missing.join(' ')).toMatch(/gives no history/);
});

test('no wider history is read when it would begin where the page already reads from', async () => {
  const widest: Record<string, number> = {};
  await setup({ wrap: counting(widest), reporting: { weeks: 26 } }).checkpoint('?since=2026-04-06');
  expect(widest.stageHistory).toBe(1);
  const bounded: Record<string, number> = {};
  await setup({ wrap: counting(bounded), reporting: { historyFrom: '2026-10-05' } }).checkpoint(
    '?since=2026-08-03',
  );
  expect(bounded.stageHistory).toBe(1);
});
