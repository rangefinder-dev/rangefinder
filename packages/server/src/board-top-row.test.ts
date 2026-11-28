import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { BoardTopRowSchema } from '@rangefinder-dev/core';
import type { MainLineBuild } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

// The Team board's top row: open production incidents, and the state of the main line's build.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = new Date('2026-11-23T09:00:00.000Z');

function setup(
  options: {
    sourceControl?: 'none';
    builds?: Record<string, MainLineBuild | null>;
    noIncidents?: boolean;
    failBuild?: boolean;
  } = {},
) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    ...(options.sourceControl === 'none'
      ? { sourceControl: { kind: 'none' }, modules: { ...base.modules, review: false } }
      : {}),
  });
  let deps: Deps = compose(config, {});
  const asked: string[] = [];
  const calls = { listIncidents: 0 };
  const tracker = new Proxy(deps.tracker, {
    get(target, name) {
      if (name === 'listIncidents') {
        if (options.noIncidents) return undefined;
        return async (query: { owningTeam?: string }) => {
          calls.listIncidents += 1;
          return target.listIncidents?.(query);
        };
      }
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const sourceControl =
    deps.sourceControl && options.builds
      ? Object.assign(Object.create(deps.sourceControl) as NonNullable<Deps['sourceControl']>, {
          listRepos: () => Object.keys(options.builds ?? {}),
          mainLineBuild: async (repo: string, branch: string) => {
            asked.push(`${repo}@${branch}`);
            if (options.failBuild) throw new Error('boom');
            return branch === 'main' ? (options.builds?.[repo] ?? null) : null;
          },
        })
      : deps.sourceControl;
  deps = { ...deps, tracker, sourceControl, clock: { now: () => NOW } };
  const app = createApp(deps, { logError: () => undefined });
  const get = async (path = '/api/board/top-row') => {
    const res = await app.request(path);
    expect(res.status).toBe(200);
    return BoardTopRowSchema.parse(await res.json());
  };
  return { get, asked, calls };
}
const GREEN: MainLineBuild = { state: 'green', redSince: null, redSinceAtLeast: false, mergedWhileRed: [] };
const RED: MainLineBuild = {
  state: 'red',
  redSince: '2026-11-21T10:00:00.000Z',
  redSinceAtLeast: false,
  mergedWhileRed: [
    { sha: 'a'.repeat(40), title: 'Add the receipt total', at: '2026-11-21T12:00:00.000Z' },
    { sha: 'b'.repeat(40), title: 'Fix the date on the claim', at: '2026-11-22T08:00:00.000Z' },
  ],
};

test('open production incidents are listed, counted, for the team chosen and those with no team; closed ones are not; nobody is named; one reading of incidents', async () => {
  const { get, calls } = setup();
  const row = await get();
  expect(row.incidents.recognised).toBe(true);
  expect(row.incidents.listed.map((one) => one.key)).toEqual(['OPS-1']);
  expect(row.incidents).toMatchObject({ count: 1, notListed: 0 });
  expect(row.incidents.listed[0]).toMatchObject({
    title: 'Claims intake queue is backing up',
    stage: 'in-build',
  });
  expect(calls.listIncidents).toBe(1);
  expect(row.asOf).toBe(NOW.toISOString());
  expect((await get('/api/board/top-row?team=sales')).incidents.listed).toEqual([]);
  expect(JSON.stringify(row)).not.toMatch(/Demo User|assignee|author/);
});

test('a tracker that recognises no incident says so, never "none open"', async () => {
  const row = await setup({ noIncidents: true }).get();
  expect(row.incidents).toMatchObject({ recognised: false, count: 0, listed: [] });
  expect(row.incidents.notes).toEqual(['Incidents are not recognised here: tracker.incidents is not set.']);
});

test('the build is green when every repo’s main line is green; it asks each repo once for the first main-line branch that is there', async () => {
  const { get, asked } = setup({ builds: { 'insurer/a': GREEN, 'insurer/b': GREEN } });
  const row = await get();
  expect(row.build.state).toBe('green');
  expect(row.build.words).toBe('The build of the main line is green in 2 repos.');
  expect(row.build.repos.map((one) => [one.repo, one.branch, one.state])).toEqual([
    ['insurer/a', 'main', 'green'],
    ['insurer/b', 'main', 'green'],
  ]);
  expect(asked).toEqual(['insurer/a@main', 'insurer/b@main']);
});

test('red: since when, and what was merged while red, as advice; no person', async () => {
  const row = await setup({ builds: { 'insurer/a': GREEN, 'insurer/b': RED } }).get();
  expect(row.build.state).toBe('red');
  expect(row.build.words).toBe(
    // Commits, as the code host lists them, and that it cannot tell which checks are required.
    'The build of the main line is red in insurer/b, since 21 Nov 2026 10:00 UTC. 2 commits reached it while it was red. This is advice: nothing is prevented. Any failing check counts: Rangefinder cannot tell which checks are required.',
  );
  const red = row.build.repos.find((one) => one.repo === 'insurer/b');
  expect(red?.mergedWhileRed).toEqual([
    { title: 'Add the receipt total', at: '2026-11-21T12:00:00.000Z' },
    { title: 'Fix the date on the claim', at: '2026-11-22T08:00:00.000Z' },
  ]);
  const least = await setup({ builds: { 'insurer/b': { ...RED, redSinceAtLeast: true } } }).get();
  expect(least.build.words).toMatch(
    /red in insurer\/b, since at least 21 Nov 2026 10:00 UTC \(no green build among the 6 newest commits\)/,
  );
});

test('not known: source control not connected, a repo with no main line found, a build still running, or a code host that fails. Never green by default', async () => {
  const none = await setup({ sourceControl: 'none' }).get();
  expect(none.build).toMatchObject({
    state: 'not-known',
    words: 'The state of the build is not known: source control is not connected.',
    repos: [],
  });
  const missing = await setup({ builds: { 'insurer/a': GREEN, 'insurer/b': null } }).get();
  expect(missing.build.state).toBe('not-known');
  expect(missing.build.words).toBe(
    'The state of the build is not known in 1 of 2 repos (insurer/b: no main-line branch was found); it is green in the other 1.',
  );
  const failing = await setup({ builds: { 'insurer/a': GREEN }, failBuild: true }).get();
  expect(failing.build.state).toBe('not-known');
  expect(failing.build.repos[0]).toMatchObject({ repo: 'insurer/a', state: 'not-known' });
  // Why, in plain words of our own: never the code host's text, and never a secret.
  expect(failing.build.words).toBe(
    'The state of the build is not known in 1 of 1 repo (insurer/a: reading it from the code host failed).',
  );
});

test('the sample’s stand-in for source control has a red main line, for a demo', async () => {
  const row = await setup().get();
  expect(row.build.state).toBe('red');
  expect(row.build.repos.find((one) => one.state === 'red')?.mergedWhileRed.length).toBeGreaterThan(0);
});

test('the Team board’s own answer carries the top row, so the page asks once; a top row that cannot be made leaves the board as it was', async () => {
  const base = loadConfig(DEMO);
  const deps = compose(RangefinderConfigSchema.parse(base), {});
  const app = createApp(deps, { logError: () => undefined });
  const board = (await (await app.request('/api/board/columns')).json()) as {
    topRow?: unknown;
    columns: unknown[];
  };
  expect(BoardTopRowSchema.parse(board.topRow).incidents.listed.map((one) => one.key)).toEqual(['OPS-1']);
  const broken = createApp(
    {
      ...deps,
      tracker: new Proxy(deps.tracker, {
        get(target, name) {
          if (name === 'listIncidents') {
            return async () => {
              throw new Error('not a port failure');
            };
          }
          const value = Reflect.get(target, name, target) as unknown;
          return typeof value === 'function' ? value.bind(target) : value;
        },
      }),
    },
    { logError: () => undefined },
  );
  const res = await broken.request('/api/board/columns');
  expect(res.status).toBe(200);
  const without = (await res.json()) as { topRow?: unknown; columns: unknown[] };
  expect(without.topRow).toBeUndefined();
  expect(without.columns.length).toBe(board.columns.length);
});
