import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  type Defect,
  type ReleaseBoardRow,
  ReleaseOpenDefectsSchema,
  ReleaseResponseSchema,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

// The Release board's "Open release defects" column and its four rows (the book, chapter 16).

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

const defect = (key: string, over: Partial<Defect> = {}): Defect => ({
  key,
  title: `Defect ${key}`,
  stage: 'in-build',
  url: null,
  priority: 'Medium',
  urgent: false,
  owningTeam: 'claims',
  updatedAt: '2026-11-20T00:00:00.000Z',
  blockers: [],
  featureKey: null,
  releases: [],
  ...over,
});

function setup(options: { defects?: Defect[]; release?: boolean; failDefects?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: options.release !== false },
  });
  let deps: Deps = compose(config, {});
  const inner = deps.tracker;
  const calls = { listDefects: 0 };
  deps = {
    ...deps,
    tracker: new Proxy(inner, {
      get(target, name) {
        if (name === 'listDefects') {
          return async (query: { owningTeam?: string }) => {
            calls.listDefects += 1;
            if (options.failDefects) throw new PortUnavailableError('tracker', new Error('boom'));
            if (!options.defects) return target.listDefects?.(query);
            return {
              defects: options.defects.filter(
                (one) =>
                  query.owningTeam === undefined ||
                  one.owningTeam === null ||
                  one.owningTeam === query.owningTeam,
              ),
              problems: [],
            };
          };
        }
        const value = Reflect.get(target, name, target) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
  };
  const app = createApp(deps, { logError: () => undefined });
  const get = async (path: string) => {
    const res = await app.request(path);
    return { status: res.status, body: (await res.json()) as unknown };
  };
  return { app, deps, get, calls };
}

test('the Release board lists the defects raised against a release that are still open, by priority and counted, from the one reading of defects it already makes', async () => {
  const { get, calls } = setup({
    defects: [
      defect('D-1', { releases: ['2026.11'], priority: 'Low' }),
      defect('D-2', { releases: ['2026.11'], priority: 'Highest', urgent: true, stage: 'ready' }),
      defect('D-3', { releases: ['2026.12'], priority: 'High', urgent: true, owningTeam: null }),
      // Raised against no release: not a release defect.
      defect('D-4', { priority: 'Highest', urgent: true }),
      // Fixed and with the release owner: in its own column of the board, not open.
      defect('D-5', { releases: ['2026.11'], stage: 'in-release-testing' }),
      defect('D-6', { releases: ['2026.11'], stage: 'ready-for-release' }),
    ],
  });
  const board = ReleaseResponseSchema.parse((await get('/api/release')).body);
  expect(calls.listDefects).toBe(1);
  expect(board.openDefects).toMatchObject({ count: 3, urgent: 2, notListed: 0 });
  // Urgent first, as everywhere; each says which release it was raised against.
  expect(board.openDefects?.defects.map((one) => [one.key, one.releases])).toEqual([
    ['D-2', ['2026.11']],
    ['D-3', ['2026.12']],
    ['D-1', ['2026.11']],
  ]);
  expect(board.openDefects?.byPriority).toEqual([
    { priority: 'Highest', count: 1 },
    { priority: 'High', count: 1 },
    { priority: 'Low', count: 1 },
  ]);
  // No people: a defect card names nobody.
  expect(JSON.stringify(board.openDefects)).not.toMatch(/assignee|reporter/i);
  // One team's board: that team's, and those with no team.
  const sales = ReleaseResponseSchema.parse((await get('/api/release?team=sales')).body);
  expect(sales.openDefects?.defects.map((one) => one.key)).toEqual(['D-3']);
});

test('more open release defects than are listed are counted and said, never dropped silently', async () => {
  const many = Array.from({ length: 60 }, (_, n) => defect(`D-${n + 1}`, { releases: ['2026.11'] }));
  const board = ReleaseResponseSchema.parse((await setup({ defects: many }).get('/api/release')).body);
  expect(board.openDefects?.count).toBe(60);
  expect(board.openDefects?.defects).toHaveLength(50);
  expect(board.openDefects?.notListed).toBe(10);
});

test('the sample has an open release defect, and a tracker that reads no release of a defect shows none', async () => {
  const board = ReleaseResponseSchema.parse((await setup().get('/api/release')).body);
  expect(board.openDefects?.count).toBeGreaterThan(0);
  const none = ReleaseResponseSchema.parse(
    (await setup({ defects: [defect('D-1'), defect('D-2')] }).get('/api/release')).body,
  );
  expect(none.openDefects).toMatchObject({ count: 0, defects: [] });
});

test('the four rows: in release testing; ready for release; released, on for some; released, on for everyone. From the flags the marks already read: nothing more is read', async () => {
  const { get, deps } = setup();
  const flags = deps.flags;
  if (!flags) throw new Error('the sample records flags');
  let reads = 0;
  const read = flags.read.bind(flags);
  flags.read = async (...args: Parameters<typeof read>) => {
    reads += 1;
    return read(...args);
  };
  const marks = (await get('/api/release/marks')).body as {
    rows?: ReleaseBoardRow[];
    releasedInNeither?: number;
  };
  expect(marks.rows?.map((row) => row.id)).toEqual([
    'in-release-testing',
    'ready-for-release',
    'released-on-for-some',
    'released-on-for-everyone',
  ]);
  const board = ReleaseResponseSchema.parse((await get('/api/release')).body);
  const at = (stage: string) =>
    board.slices.filter((slice) => slice.stage === stage).map((slice) => slice.key);
  const row = (id: string) => marks.rows?.find((one) => one.id === id);
  expect(row('in-release-testing')?.keys.slice().sort()).toEqual(at('in-release-testing').sort());
  expect(row('ready-for-release')?.keys.slice().sort()).toEqual(at('ready-for-release').sort());
  for (const one of marks.rows ?? []) expect(one.count).toBe(one.keys.length + one.notListed);
  // Every released slice whose flag was read is in one of the two released rows or counted as in neither.
  const released = [...at('released'), ...at('closed')];
  const placed =
    (row('released-on-for-some')?.count ?? 0) +
    (row('released-on-for-everyone')?.count ?? 0) +
    (marks.releasedInNeither ?? 0);
  expect(placed).toBe(released.length);
  // One flag reading for each slice, as before the rows.
  expect(reads).toBeLessThanOrEqual(30);
  expect(reads).toBe(new Set([...at('in-release-testing'), ...at('ready-for-release'), ...released]).size);
});

test('a release with open defects raised against it is pointed out beside its page: advice, counted, by priority', async () => {
  const { get } = setup({
    defects: [
      defect('D-1', { releases: ['2026.11'], priority: 'Low' }),
      defect('D-2', { releases: ['2026.11'], priority: 'Highest', urgent: true }),
      defect('D-3', { releases: ['2026.12'] }),
    ],
  });
  const said = ReleaseOpenDefectsSchema.parse((await get('/api/releases/rel-2026-11/open-defects')).body);
  expect(said).toMatchObject({
    release: '2026.11',
    count: 2,
    urgent: 1,
    words:
      '2 defects raised against 2026.11 are still open, 1 of them urgent. This is advice: nothing is prevented.',
  });
  expect(said.defects.map((one) => one.key)).toEqual(['D-2', 'D-1']);
  const none = ReleaseOpenDefectsSchema.parse((await get('/api/releases/rel-2026-10/open-defects')).body);
  expect(none).toMatchObject({ count: 0, words: null });
  expect((await get('/api/releases/no-such/open-defects')).status).toBe(404);
});

test('defects that could not be read are not "none open": the release’s page and the board’s column each say they could not be read', async () => {
  const { get } = setup({ failDefects: true });
  const said = ReleaseOpenDefectsSchema.parse((await get('/api/releases/rel-2026-11/open-defects')).body);
  expect(said).toMatchObject({
    count: 0,
    unreadable: true,
    words:
      'The defects could not be read, so it is not known whether any raised against 2026.11 is still open.',
  });
  const board = ReleaseResponseSchema.parse((await get('/api/release')).body);
  expect(board.openDefects).toMatchObject({ count: 0, unreadable: true });
});
