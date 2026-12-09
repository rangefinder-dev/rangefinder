import { fileURLToPath } from 'node:url';
import { InMemoryTracker, InMemoryTrackerWriter, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { type Defect, makeExample, type Slice, type Stage } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { BoardResponseSchema } from './board.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = '2026-12-10T00:00:00.000Z';

const slice = (key: string, stage: Stage, withExamples: boolean): Slice => ({
  key,
  title: `Slice ${key}`,
  featureKey: null,
  stage,
  intent: '',
  intentBlocks: [],
  examples: withExamples ? [makeExample(`${key}-E1`, 'a person', 'they act', 'it is done')] : [],
  owningTeam: 'claims',
  updatedAt: '2026-12-09T00:00:00.000Z',
  blockers: [],
  url: null,
  rank: '0|a',
});

function setup(slices: Slice[], modules: Record<string, boolean> = {}, defects: Defect[] = []) {
  const seed: TrackerSeed = { features: [], slices, tasks: [], ...(defects.length > 0 ? { defects } : {}) };
  const composed = compose(loadConfig(DEMO));
  const real = new InMemoryTracker(seed, { now: () => Date.parse(NOW) });
  const calls: string[] = [];
  const tracker = new Proxy(real, {
    get(target, name) {
      const value = Reflect.get(target, name, target) as unknown;
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        calls.push(String(name));
        return (value as (...given: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  const deps: Deps = {
    ...composed,
    tracker,
    trackerWriter: new InMemoryTrackerWriter(real),
    clock: { now: () => new Date(NOW) },
    config: { ...composed.config, defaultTeam: null, modules: { ...composed.config.modules, ...modules } },
  };
  const app = createApp(deps, { logError: () => undefined });
  return {
    calls,
    walk: async () => BoardResponseSchema.parse(await (await app.request('/api/board')).json()),
  };
}

test('the walk lists the symptoms its data can show, each with a chapter, and a note that the team confirms them', async () => {
  const { walk } = setup([slice('CLAIM-1', 'planning', false), slice('CLAIM-2', 'planning', true)]);
  const { symptoms } = await walk();
  expect(symptoms?.rows.map((row) => row.id)).toEqual([
    'over-limit',
    'no-examples',
    'ageing',
    'defects-no-team',
    'unplanned-rising',
    'learn-undecided',
  ]);
  const row = (id: string) => symptoms?.rows.find((one) => one.id === id);
  expect(row('no-examples')).toMatchObject({
    state: 'seen',
    chapter: 8,
    says: '1 slice is in Planning with no examples.',
  });
  expect(symptoms?.note).toMatch(/not a diagnosis/);
});

test('with the modules for them off, the rows that need them are n/a and say why, and nothing more is read', async () => {
  const { walk, calls } = setup([slice('CLAIM-1', 'planning', true)], { release: false, reporting: false });
  const { symptoms } = await walk();
  const row = (id: string) => symptoms?.rows.find((one) => one.id === id);
  expect(row('no-examples')?.state).toBe('not seen');
  expect(row('unplanned-rising')?.state).toBe('n/a');
  expect(row('learn-undecided')?.state).toBe('n/a');
  expect(calls).not.toContain('stageHistory');
});

test('with Reporting on, the row for unplanned work asks the reporting module’s held reading of the history, and is n/a where the history is too short', async () => {
  const { walk, calls } = setup([slice('CLAIM-1', 'planning', true)], { reporting: true });
  const { symptoms } = await walk();
  expect(calls).toContain('stageHistory');
  expect(symptoms?.rows.find((one) => one.id === 'unplanned-rising')?.state).toBe('n/a');
});

test('work that has stopped moving counts stale slices only: stale defects are not slices', async () => {
  const stale = (key: string): Slice => ({
    ...slice(key, 'in-build', true),
    updatedAt: '2026-11-01T00:00:00.000Z',
  });
  const staleDefect = (key: string): Defect => ({
    key,
    title: `Defect ${key}`,
    stage: 'in-build',
    url: null,
    priority: null,
    urgent: false,
    owningTeam: 'claims',
    updatedAt: '2026-11-01T00:00:00.000Z',
    blockers: [],
    featureKey: null,
  });
  const { walk } = setup([stale('CLAIM-1')], {}, [staleDefect('CLAIM-8'), staleDefect('CLAIM-9')]);
  const row = (await walk()).symptoms?.rows.find((one) => one.id === 'ageing');
  expect(row?.says).toBe('1 slice has not moved for longer than the days agreed.');
});
