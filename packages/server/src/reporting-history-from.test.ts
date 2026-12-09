import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { FlowResponseSchema, ReportResponseSchema, reportMarkdown } from '@rangefinder-dev/core';
import type { Tracker } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const FIXED_NOW = Date.parse('2026-11-23T09:00:00.000Z');

function setup(reporting: Record<string, unknown> = {}, track?: (tracker: Tracker) => Tracker) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, reporting: true },
    reporting,
  });
  let deps: Deps = compose(config, {}, { clock: { now: () => new Date(FIXED_NOW) } });
  if (track) deps = { ...deps, tracker: track(deps.tracker) };
  const app = createApp(deps, { logError: () => undefined, reporting: { now: () => FIXED_NOW } });
  return {
    flow: async (query = '') =>
      FlowResponseSchema.parse(await (await app.request(`/api/reporting/flow${query}`)).json()),
    report: async (query = '') =>
      ReportResponseSchema.parse(await (await app.request(`/api/reporting/report${query}`)).json()).report,
  };
}

test('with no historyFrom the window is what it was and nothing is said of one', async () => {
  const { flow, report } = setup();
  const body = await flow();
  expect(body.historyFrom ?? null).toBeNull();
  expect(body.flow?.historyWeeks).toBe(12);
  expect(reportMarkdown(await report())).not.toMatch(/historyFrom/);
});

test('a historyFrom Monday starts the weeks there, and the page and the report say so', async () => {
  const { flow, report } = setup({ historyFrom: '2026-10-26' });
  const body = await flow();
  expect(body.historyFrom).toBe('2026-10-26');
  expect(body.flow?.weeks[0]).toBe('2026-10-26');
  expect(body.flow?.weeks).toHaveLength(4);
  const made = await report();
  expect(made.historyFrom).toBe('2026-10-26');
  expect(reportMarkdown(made)).toMatch(
    /History before 2026-10-26 is ignored \(reporting\.historyFrom, set after a change to a team\)/,
  );
});

test('a day in the middle of a week starts the weeks at the next Monday, and says the day', async () => {
  const { flow } = setup({ historyFrom: '2026-10-28' });
  const body = await flow();
  expect(body.historyFrom).toBe('2026-10-28');
  expect(body.flow?.weeks[0]).toBe('2026-11-02');
});

test('a day in the week now under way leaves no whole week: the measures are not known yet, and the tracker is not asked for a history', async () => {
  const counts: Record<string, number> = {};
  const { flow } = setup(
    { historyFrom: '2026-11-23' },
    (inner) =>
      new Proxy(inner, {
        get(target, property) {
          const value = Reflect.get(target, property, target) as unknown;
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            counts[String(property)] = (counts[String(property)] ?? 0) + 1;
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        },
      }),
  );
  const body = await flow();
  expect(body.flow).toBeNull();
  expect(body.forecast).toBeNull();
  expect(body.missing.join(' ')).toMatch(/reporting\.historyFrom is 2026-11-23/);
  expect(body.missing.join(' ')).toMatch(/no whole week has passed since/);
  expect(counts.stageHistory ?? 0).toBe(0);
});

test('the forecast rests only on the weeks since the day', async () => {
  const { flow } = setup({ historyFrom: '2026-10-26' });
  const body = await flow();
  expect(body.forecast?.weeksOfHistory ?? 0).toBeLessThanOrEqual(4);
});
