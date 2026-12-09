import { type SourceControlSeed, sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import { expect, test } from 'vitest';
import { GitHubConfigSchema } from './config.js';
import { GitHubSourceControl } from './github-source-control.js';
import { fakeGitHub, TOKEN } from './test-support/fake-github.js';

// The state of the main line's latest build, from the code host's check runs and statuses.

const REPO = 'insurer/claims-service';
const sha = (n: number) => n.toString(16).padStart(40, '0');
type Build = 'green' | 'red' | 'pending' | 'none';
const commit = (n: number, build: Build, by: 'check' | 'status' = 'check') => ({
  sha: sha(n),
  title: `Commit ${n}\n\nA body that is not shown.`,
  at: `2026-11-2${n}T10:00:00Z`,
  build,
  by,
});

function make(commits: ReturnType<typeof commit>[]) {
  const seed: SourceControlSeed = sampleSourceControl();
  const repo = seed.repos.find((one) => one.repo === REPO);
  if (!repo) throw new Error('no repo');
  repo.mainLine = { branch: 'main', commits };
  const github = fakeGitHub(seed, {});
  const config = GitHubConfigSchema.parse({ kind: 'github', tokenEnv: 'GITHUB_TOKEN', repos: [REPO] });
  const sourceControl = new GitHubSourceControl(config, { token: TOKEN }, { fetch: github.fetch });
  return { github, sourceControl };
}

test('green: the latest commit’s check runs all passed. One list of commits and the two readings of its build, and nothing more', async () => {
  const { sourceControl, github } = make([commit(5, 'green'), commit(4, 'red')]);
  expect(await sourceControl.mainLineBuild?.(REPO, 'main')).toEqual({
    state: 'green',
    redSince: null,
    redSinceAtLeast: false,
    mergedWhileRed: [],
  });
  expect(github.calls.map((call) => call.path)).toEqual([
    `/repos/${REPO}/commits?sha=main&per_page=6`,
    `/repos/${REPO}/commits/${sha(5)}/check-runs?per_page=100`,
    `/repos/${REPO}/commits/${sha(5)}/status`,
  ]);
});

test('red since when: the first failing commit after the last green one, and what reached the main line after it, oldest first, with no person', async () => {
  const { sourceControl } = make([
    commit(5, 'red'),
    commit(4, 'pending'),
    commit(3, 'red', 'status'),
    commit(2, 'green'),
    commit(1, 'red'),
  ]);
  const build = await sourceControl.mainLineBuild?.(REPO, 'main');
  expect(build).toEqual({
    state: 'red',
    redSince: '2026-11-23T10:00:00.000Z',
    redSinceAtLeast: false,
    mergedWhileRed: [
      { sha: sha(4), title: 'Commit 4', at: '2026-11-24T10:00:00.000Z' },
      { sha: sha(5), title: 'Commit 5', at: '2026-11-25T10:00:00.000Z' },
    ],
  });
  expect(JSON.stringify(build)).not.toMatch(/author|Ada|login/i);
});

test('red with no green among the commits read: red at least since the oldest one read, and it says so', async () => {
  const { sourceControl, github } = make([1, 2, 3, 4, 5, 6, 7, 8].reverse().map((n) => commit(n, 'red')));
  const build = await sourceControl.mainLineBuild?.(REPO, 'main');
  expect(build).toMatchObject({ state: 'red', redSince: '2026-11-23T10:00:00.000Z', redSinceAtLeast: true });
  expect(build?.mergedWhileRed.map((one) => one.title)).toEqual([
    'Commit 4',
    'Commit 5',
    'Commit 6',
    'Commit 7',
    'Commit 8',
  ]);
  // Bounded: six commits at most, each read for its build once.
  expect(github.calls.length).toBeLessThanOrEqual(1 + 6 * 2);
});

test('not known: the latest commit has no check run and no status, or they have not finished; a branch or repo that is not there is null', async () => {
  expect(
    (await make([commit(5, 'none'), commit(4, 'green')]).sourceControl.mainLineBuild?.(REPO, 'main'))?.state,
  ).toBe('unknown');
  expect(
    (await make([commit(5, 'pending'), commit(4, 'red')]).sourceControl.mainLineBuild?.(REPO, 'main'))?.state,
  ).toBe('unknown');
  const { sourceControl, github } = make([commit(5, 'green')]);
  expect(await sourceControl.mainLineBuild?.(REPO, 'nope')).toBeNull();
  const before = github.calls.length;
  expect(await sourceControl.mainLineBuild?.('nobody/nothing', 'main')).toBeNull();
  expect(await sourceControl.mainLineBuild?.(REPO, 'a..b')).toBeNull();
  expect(github.calls.length).toBe(before);
});

// How each check of one commit went, by name: what a merge condition about checks reads.

test('listChecks names each check and how it went, and reads two things only', async () => {
  const { sourceControl, github } = make([
    {
      ...commit(5, 'green'),
      named: [
        { name: 'build', build: 'green' },
        { name: 'lint', build: 'red' },
        { name: 'e2e', build: 'pending' },
      ],
    },
  ]);
  expect(await sourceControl.listChecks?.(REPO, sha(5))).toEqual({
    checks: [
      { name: 'build', state: 'passed' },
      { name: 'lint', state: 'failed' },
      { name: 'e2e', state: 'pending' },
    ],
    truncated: false,
  });
  expect(github.calls.map((call) => call.path)).toEqual([
    `/repos/${REPO}/commits/${sha(5)}/check-runs?per_page=100`,
    `/repos/${REPO}/commits/${sha(5)}/status`,
  ]);
});

test('listChecks says nothing for a commit that is not there or is not a commit id', async () => {
  const { sourceControl } = make([commit(5, 'green')]);
  expect(await sourceControl.listChecks?.(REPO, sha(9))).toBeNull();
  expect(await sourceControl.listChecks?.(REPO, 'main')).toBeNull();
  expect(await sourceControl.listChecks?.('someone/else', sha(5))).toBeNull();
});
