import { fileURLToPath } from 'node:url';
import { GitHubConfigSchema, GitHubSourceControl } from '@rangefinder-dev/adapter-github';
import { type SourceControlSeed, sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { type BoardTopRow, BoardTopRowSchema } from '@rangefinder-dev/core';
import type { MainLineBuild } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
// The stand-in for GitHub is the adapter's own test support, which no package exports.
import { fakeGitHub, TOKEN } from '../../adapter-github/src/test-support/fake-github.js';
import { createApp } from './app.js';
import { BUILD_BUDGET_MS, BUILD_HELD_MS } from './board-top-row.js';

// The build's state is held on the server and never keeps the Team board waiting on the code host.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const sha = (n: number) => n.toString(16).padStart(40, '0');

/** Five repos on a stand-in for GitHub, each with a main line of four commits: all green, or red for three. */
function overGitHub(red: boolean) {
  const seed: SourceControlSeed = sampleSourceControl();
  const template = seed.repos[0];
  if (!template) throw new Error('no repo');
  const names = ['insurer/r1', 'insurer/r2', 'insurer/r3', 'insurer/r4', 'insurer/r5'];
  seed.repos = names.map((repo, at) => ({
    ...template,
    repo,
    pullRequests: [],
    mainLine: {
      branch: 'main',
      commits: [4, 3, 2, 1].map((n) => ({
        sha: sha(at * 10 + n),
        title: `Commit ${n}`,
        at: `2026-11-2${n}T10:00:00Z`,
        build: red && n > 1 ? ('red' as const) : ('green' as const),
      })),
    },
  }));
  const github = fakeGitHub(seed, {});
  const sourceControl = new GitHubSourceControl(
    GitHubConfigSchema.parse({ kind: 'github', tokenEnv: 'GITHUB_TOKEN', repos: names }),
    { token: TOKEN },
    { fetch: github.fetch },
  );
  const clock = { ms: Date.parse('2026-11-25T09:00:00.000Z') };
  const base = compose(RangefinderConfigSchema.parse(loadConfig(DEMO)), {});
  const deps: Deps = { ...base, sourceControl, clock: { now: () => new Date(clock.ms) } };
  const app = createApp(deps, { logError: () => undefined });
  const view = async (query = ''): Promise<BoardTopRow> => {
    const board = (await (await app.request(`/api/board/columns${query}`)).json()) as { topRow?: unknown };
    return BoardTopRowSchema.parse(board.topRow);
  };
  return { github, view, clock };
}

test('pinned: five green repos cost the code host 15 requests on the first Team board view and none on the second; held for two minutes and said as of when', async () => {
  const { github, view, clock } = overGitHub(false);
  const first = await view();
  expect(first.build.state).toBe('green');
  expect(github.calls).toHaveLength(15);
  expect(first.build.asOf).toBe('2026-11-25T09:00:00.000Z');
  clock.ms += 60_000;
  const second = await view();
  expect(github.calls).toHaveLength(15);
  // Still the reading of a minute ago, and it says so.
  expect(second.build.asOf).toBe('2026-11-25T09:00:00.000Z');
  expect(second.build.state).toBe('green');
  expect(BUILD_HELD_MS).toBe(120_000);
  // Past the hold it is read again.
  clock.ms += BUILD_HELD_MS;
  const third = await view();
  expect(github.calls).toHaveLength(30);
  expect(third.build.asOf).toBe(new Date(clock.ms).toISOString());
});

test('pinned: five red repos cost 45 requests on the first view (a list and two readings for each of four commits) and none on the second', async () => {
  const { github, view } = overGitHub(true);
  expect((await view()).build.state).toBe('red');
  expect(github.calls).toHaveLength(45);
  await view();
  expect(github.calls).toHaveLength(45);
});

test('asking afresh forgets what is held, under the bound there already is: once a minute for one person', async () => {
  const { github, view, clock } = overGitHub(false);
  await view();
  await view('?fresh=1');
  expect(github.calls).toHaveLength(30);
  // Sooner than a minute after: from what is held.
  clock.ms += 10_000;
  await view('?fresh=1');
  expect(github.calls).toHaveLength(30);
});

/** A code host stand-in whose repos answer when the test lets them. */
function slow(names: string[], budgetMs: number) {
  const GREEN: MainLineBuild = { state: 'green', redSince: null, redSinceAtLeast: false, mergedWhileRed: [] };
  const release = new Map<string, () => void>();
  const asked: string[] = [];
  let atOnce = 0;
  let most = 0;
  const base = compose(RangefinderConfigSchema.parse(loadConfig(DEMO)), {});
  const sourceControl = Object.assign(
    Object.create(base.sourceControl) as NonNullable<Deps['sourceControl']>,
    {
      listRepos: () => names,
      mainLineBuild: async (repo: string) => {
        asked.push(repo);
        atOnce += 1;
        most = Math.max(most, atOnce);
        await new Promise<void>((done) => release.set(repo, done));
        atOnce -= 1;
        return GREEN;
      },
    },
  );
  const app = createApp({ ...base, sourceControl }, { logError: () => undefined, buildBudgetMs: budgetMs });
  const view = async () => {
    const res = await app.request('/api/board/columns');
    const board = (await res.json()) as { topRow?: unknown; columns: unknown[] };
    return { row: BoardTopRowSchema.parse(board.topRow), columns: board.columns };
  };
  return { view, release, asked, most: () => most };
}

test('the board never waits on the code host past one overall budget: it draws, says the build is not known yet for the repos not answered, and the next view has them', async () => {
  expect(BUILD_BUDGET_MS).toBe(2_000);
  const names = ['insurer/a', 'insurer/b', 'insurer/c', 'insurer/d'];
  const world = slow(names, 30);
  const started = Date.now();
  const first = await world.view();
  expect(Date.now() - started).toBeLessThan(1_000);
  expect(first.columns.length).toBeGreaterThan(0);
  expect(first.row.build.state).toBe('not-known');
  expect(first.row.build.words).toBe(
    'The state of the build is not known yet in 4 of 4 repos (insurer/a, insurer/b, insurer/c, insurer/d): the code host has not answered in time. It is still being read.',
  );
  // A few at a time, never all at once.
  expect(world.most()).toBe(3);
  // A second view while they are still being read asks the code host nothing more.
  await world.view();
  expect(world.asked).toEqual(['insurer/a', 'insurer/b', 'insurer/c']);
  for (const repo of names) {
    await new Promise((done) => setTimeout(done, 5));
    world.release.get(repo)?.();
  }
  await new Promise((done) => setTimeout(done, 20));
  world.release.get('insurer/d')?.();
  await new Promise((done) => setTimeout(done, 20));
  const later = await world.view();
  expect(later.row.build.state).toBe('green');
  expect(world.asked).toEqual(names);
});
