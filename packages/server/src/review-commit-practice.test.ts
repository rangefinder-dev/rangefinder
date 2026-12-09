import { fileURLToPath } from 'node:url';
import { InMemorySourceControl, sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { ReviewPageResponseSchema } from './reviews.js';

// Test-first and tidy-ups in commits of their own, read from the commit titles where the code host
// gives them, and not known where it does not. One read of the commits for one read of the page.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
const PATH = '/api/reviews/insurer/claims-service/42';

function setup(options: { titles?: string[]; fail?: boolean; noCompare?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({ ...base, modules: { ...base.modules, review: true } });
  const seed = sampleSourceControl();
  const repo = seed.repos.find((one) => one.repo === 'insurer/claims-service');
  const pr = repo?.pullRequests.find((one) => one.number === 42);
  if (!repo || !pr) throw new Error('no pull request');
  if (options.titles) {
    repo.comparisons = [
      ...(repo.comparisons ?? []),
      {
        base: pr.baseRef,
        head: pr.headSha,
        commits: options.titles.map((title, i) => ({
          sha: `${(i + 1).toString(16).padStart(7, '0')}${'0'.repeat(33)}`,
          title,
          author: 'Sam Reyes',
        })),
      },
    ];
  }
  const sourceControl = new InMemorySourceControl(seed);
  let reads = 0;
  const compare = sourceControl.compareRefs.bind(sourceControl);
  sourceControl.compareRefs = async (...args) => {
    reads += 1;
    if (options.fail) throw new Error('token ghp_secret failed');
    return compare(...args);
  };
  if (options.noCompare) (sourceControl as { compareRefs?: unknown }).compareRefs = undefined;
  deps.sourceControl = sourceControl;
  const app = createApp(deps, quiet);
  const page = async () => ReviewPageResponseSchema.parse(await (await app.request(PATH)).json());
  return { page, reads: () => reads };
}

test('the page says whether the tests came first and the tidy-ups were apart, from the commit titles', async () => {
  const { page } = setup({
    titles: ['test: a refused claim is listed', 'refactor: split the claims store', 'Add the endpoint'],
  });
  const practice = (await page()).commitPractice;
  expect(practice.map((one) => [one.id, one.answer])).toEqual([
    ['test-first', 'yes'],
    ['tidy-apart', 'yes'],
  ]);
  expect(practice[0]?.evidence).toContain('test: a refused claim is listed');
});

test('where the commits cannot be found, read, or the code host cannot compare, both are not known', async () => {
  for (const options of [{}, { fail: true }, { noCompare: true }]) {
    const practice = (await setup(options).page()).commitPractice;
    expect(practice.map((one) => one.answer)).toEqual(['not known', 'not known']);
    expect(practice[0]?.evidence).toMatch(/could not be read/);
    // No word of a failure is repeated: an error could carry a credential.
    expect(JSON.stringify(practice)).not.toContain('ghp_secret');
  }
});

test('reading the page costs one read of the commits, however many times the page is asked for', async () => {
  const { page, reads } = setup({ titles: ['Add it'] });
  await page();
  expect(reads()).toBe(1);
  await page();
  expect(reads()).toBe(2);
});

test('the cost of the review page is pinned: one read of the checks and one of the commits for each page, a run, or a decision', async () => {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({ ...base, modules: { ...base.modules, review: true } });
  const sourceControl = new InMemorySourceControl(sampleSourceControl());
  const counts = { checks: 0, commits: 0 };
  const listChecks = sourceControl.listChecks?.bind(sourceControl);
  const compare = sourceControl.compareRefs.bind(sourceControl);
  sourceControl.listChecks = async (...args) => {
    counts.checks += 1;
    return listChecks ? listChecks(...args) : null;
  };
  sourceControl.compareRefs = async (...args) => {
    counts.commits += 1;
    return compare(...args);
  };
  deps.sourceControl = sourceControl;
  deps.agent = {
    run: async ({ prompt }) => ({
      text: JSON.stringify({
        marker: prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none',
        findings: [
          {
            risk: 'low',
            layer: 2,
            lens: 'correctness',
            file: 'src/claims/submit.ts',
            line: 3,
            title: 'One thing',
            body: 'One thing. src/claims/submit.ts:3',
            action: 'Look.',
          },
        ],
      }),
    }),
  };
  deps.config.review.disprove.enabled = false;
  const app = createApp(deps, quiet);
  const send = async (path: string, body?: unknown) =>
    ReviewPageResponseSchema.parse(
      await (
        await app.request(path, {
          method: body === undefined ? 'GET' : 'POST',
          ...(body === undefined
            ? {}
            : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        })
      ).json(),
    );
  const used = async (act: () => Promise<unknown>) => {
    counts.checks = 0;
    counts.commits = 0;
    await act();
    return { ...counts };
  };
  expect(await used(() => send(PATH))).toEqual({ checks: 1, commits: 1 });
  let fingerprint = '';
  const run = await used(async () => {
    fingerprint = (await send(`${PATH}/run`, { model: true })).review?.findings[0]?.fingerprint ?? '';
  });
  expect(run).toEqual({ checks: 1, commits: 1 });
  expect(fingerprint).not.toBe('');
  expect(
    await used(() => send(`${PATH}/decisions`, { fingerprint, decision: 'comment', note: 'seen' })),
  ).toEqual({ checks: 1, commits: 1 });
});
