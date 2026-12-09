import { fileURLToPath } from 'node:url';
import { InMemoryTracker, InMemoryTrackerWriter, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import {
  BoardColumnsResponseSchema,
  type Defect,
  makeExample,
  type Slice,
  type Stage,
  type Task,
} from '@rangefinder-dev/core';
import type { Tracker } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = '2026-11-23T00:00:00.000Z';

const slice = (key: string, stage: Stage, team: string, over: Partial<Slice> = {}): Slice => ({
  key,
  title: `Title of ${key}`,
  featureKey: null,
  stage,
  intent: '',
  intentBlocks: [],
  examples: [makeExample(`${key}-E1`, 'a holder', 'they claim', 'it is recorded')],
  owningTeam: team,
  updatedAt: '2026-11-22T00:00:00.000Z',
  blockers: [],
  url: null,
  ...over,
});
const task = (key: string, sliceKey: string, repo: string | null): Task => ({
  key,
  sliceKey,
  title: `Task ${key}`,
  stage: 'in-build',
  repo,
  blockers: [],
  url: null,
});
const defect = (key: string, title: string, stage: Stage, team: string | null): Defect => ({
  key,
  title,
  stage,
  url: null,
  priority: 'Medium',
  urgent: false,
  owningTeam: team,
  updatedAt: '2026-11-22T00:00:00.000Z',
  blockers: [],
  featureKey: null,
});

const seed = (defects: Defect[], slices?: Slice[]): TrackerSeed => ({
  features: [],
  slices: slices ?? [
    slice('C-1', 'in-build', 'claims'),
    slice('S-1', 'in-build', 'sales', { title: 'Secret sales title' }),
  ],
  tasks: [task('T-1', 'C-1', 'acme/quote-service'), task('T-2', 'S-1', 'acme/pricing-engine')],
  defects,
});

function setup(data: TrackerSeed, countBy: 'slice' | 'task' = 'slice', wrap?: (t: Tracker) => Tracker) {
  const composed = compose(loadConfig(DEMO));
  const memory = new InMemoryTracker(data, { now: () => Date.parse(NOW) });
  const tracker: Tracker = wrap ? wrap(memory) : memory;
  const deps: Deps = {
    ...composed,
    tracker,
    trackerWriter: new InMemoryTrackerWriter(memory),
    clock: { now: () => new Date(NOW) },
    config: {
      ...composed.config,
      defaultTeam: null,
      board: { ...composed.config.board, countBy } as Deps['config']['board'],
    },
  };
  const app = createApp(deps, { logError: () => undefined });
  return async (query = '') => {
    const res = await app.request(`/api/board/columns${query}`);
    expect(res.status).toBe(200);
    return BoardColumnsResponseSchema.parse(await res.json());
  };
}

test('a defect no team owns that names a repo of one team carries an offered team, with why', async () => {
  const columns = setup(seed([defect('D-1', 'Rider breaks quote-service totals', 'specifying', null)]));
  const body = await columns('?team=claims');
  expect(body.defects[0]?.suggestedTeam).toEqual({
    team: 'claims',
    repo: 'acme/quote-service',
    why: 'The title names the repo acme/quote-service, which only claims has tasks in.',
  });
});

test('no offer for a defect that has a team, names no repo, or names one the teams share or none owns', async () => {
  const columns = setup(
    seed([
      defect('D-1', 'Owned: quote-service totals', 'specifying', 'claims'),
      defect('D-2', 'Nothing named here', 'specifying', null),
      defect('D-3', 'Unknown-repo fails', 'specifying', null),
    ]),
  );
  const body = await columns('?team=claims');
  expect(body.defects.map((one) => one.suggestedTeam)).toEqual([undefined, undefined, undefined]);
});

test("another team's page is offered the team's name and never the other team's slice titles", async () => {
  const columns = setup(seed([defect('D-1', 'Rider breaks quote-service totals', 'specifying', null)]));
  const body = await columns('?team=sales');
  expect(body.defects[0]?.suggestedTeam?.team).toBe('claims');
  expect(JSON.stringify(body)).not.toContain('Title of C-1');
  expect(JSON.stringify(body)).not.toMatch(/Ada|assignee/);
});

test('the offer costs the tracker nothing: the same calls as a board with no unrouted defect', async () => {
  const count = async (data: TrackerSeed) => {
    const counts: Record<string, number> = {};
    const columns = setup(
      data,
      'slice',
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
    await columns('?team=claims');
    return counts;
  };
  const without = await count(seed([defect('D-1', 'Owned thing', 'specifying', 'claims')]));
  const withOffer = await count(
    seed([defect('D-1', 'Rider breaks quote-service totals', 'specifying', null)]),
  );
  expect(withOffer).toEqual(without);
});

test('defects in progress that exceed slices in progress are said, as advice, with both counts', async () => {
  const columns = setup(
    seed([
      defect('D-1', 'One', 'in-build', 'claims'),
      defect('D-2', 'Two', 'specifying', 'claims'),
      defect('D-3', 'Backlog does not count', 'backlog', 'claims'),
      defect('D-4', 'Another team does not count', 'in-build', 'sales'),
    ]),
  );
  const body = await columns('?team=claims');
  expect(body.defectShare).toEqual({
    defects: 2,
    slices: 1,
    advice: expect.stringMatching(/^Defects in progress \(2\) exceed slices in progress \(1\)/),
  });
});

test('no advice when defects in progress do not exceed slices in progress, and none on the task view', async () => {
  const equal = await setup(seed([defect('D-1', 'One', 'in-build', 'claims')]))('?team=claims');
  expect(equal.defectShare).toEqual({ defects: 1, slices: 1, advice: null });
  const task = await setup(
    seed([defect('D-1', 'One', 'in-build', 'claims'), defect('D-2', 'Two', 'in-build', 'claims')]),
    'task',
  )('?team=claims');
  expect(task.defectShare).toBeUndefined();
});

test('on the task view, where only the viewed team is read, no team is offered: the one-team rule could not be told', async () => {
  const data = seed([defect('D-1', 'Rider breaks quote-service totals', 'specifying', null)]);
  data.tasks = [...(data.tasks ?? []), task('T-3', 'S-1', 'acme/quote-service')];
  const body = await setup(data, 'task')('?team=claims');
  expect(body.defects[0]?.suggestedTeam).toBeUndefined();
});
