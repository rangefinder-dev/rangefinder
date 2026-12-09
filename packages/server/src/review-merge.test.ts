import { fileURLToPath } from 'node:url';
import type { InMemorySourceControl } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import type { AgentRuntime } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { ReviewPageResponseSchema } from './reviews.js';

// The merge conditions panel: five conditions, each answered from what can be known, advice only.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
const BASE = '/api/reviews/insurer/claims-service/42';

const answer = JSON.stringify({
  marker: '__MARKER__',
  findings: [
    {
      risk: 'low',
      layer: 2,
      lens: 'correctness',
      file: 'src/claims/submit.ts',
      line: 3,
      title: 'A small thing',
      body: 'Could be clearer. src/claims/submit.ts:3',
      action: 'Reword it.',
    },
  ],
});

function setup(blockingChecks: string[] = []) {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({
    ...base,
    modules: { ...base.modules, review: true },
    review: { ...base.review, blockingChecks },
  });
  const agent: AgentRuntime = {
    run: async ({ prompt }) => ({
      text: answer.split('__MARKER__').join(prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none'),
    }),
  };
  deps.agent = agent;
  const app = createApp(deps, quiet);
  const sourceControl = deps.sourceControl as InMemorySourceControl;
  const post = async (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const page = async (res: Response) => ReviewPageResponseSchema.parse(await res.json());
  return { deps, app, sourceControl, post, page, get: async () => page(await app.request(BASE)) };
}

const answerOf = (page: { mergeConditions: { id: string; answer: string }[] }, id: string) =>
  page.mergeConditions.find((c) => c.id === id)?.answer;

test('the review page lists the five merge conditions even with no review, each answered and with its evidence', async () => {
  const { get } = setup();
  const page = await get();
  expect(page.mergeConditions.map((c) => c.id)).toEqual([
    'build-green',
    'blocking-checks',
    'reviewed-by-tier',
    'findings-answered',
    'inside-slice',
  ]);
  for (const c of page.mergeConditions) expect(c.evidence).not.toBe('');
  // Nothing was left, so what depends on a review is not known.
  expect(answerOf(page, 'findings-answered')).toBe('not known');
});

test('without a code host that names checks, the build condition is not known, not guessed', async () => {
  const { get, sourceControl } = setup();
  (sourceControl as { listChecks?: unknown }).listChecks = undefined;
  expect(answerOf(await get(), 'build-green')).toBe('not known');
});

test('the checks of the head commit are read once for a page, and what they say is shown', async () => {
  const { get, sourceControl, deps } = setup(['build']);
  let reads = 0;
  const head = (await deps.sourceControl?.getPullRequest('insurer/claims-service', 42))?.headSha;
  sourceControl.listChecks = async (_repo, sha) => {
    reads += 1;
    expect(sha).toBe(head);
    return {
      checks: [
        { name: 'build', state: 'passed' },
        { name: 'lint', state: 'failed' },
      ],
      truncated: false,
    };
  };
  const page = await get();
  expect(reads).toBe(1);
  expect(answerOf(page, 'build-green')).toBe('no');
  expect(answerOf(page, 'blocking-checks')).toBe('yes');
});

test('a code host that cannot be reached for the checks leaves them not known, and the page still loads', async () => {
  const { get, sourceControl } = setup();
  sourceControl.listChecks = async () => {
    throw new Error('GitHub token ghp_SECRET was refused');
  };
  const res = await get();
  expect(answerOf(res, 'build-green')).toBe('not known');
  expect(JSON.stringify(res)).not.toContain('ghp_SECRET');
});

test('every finding answered goes from no to yes when the person decides, at any risk level', async () => {
  const { post, page, get } = setup();
  const ran = await page(await post(`${BASE}/run`, { model: true }));
  const finding = ran.review?.findings.find((f) => f.risk === 'low');
  expect(finding).toBeDefined();
  expect(answerOf(ran, 'findings-answered')).toBe('no');
  const decided = await page(
    await post(`${BASE}/decisions`, {
      fingerprint: finding?.fingerprint,
      decision: 'dismissed',
      note: 'Fine as it is.',
    }),
  );
  expect(answerOf(decided, 'findings-answered')).toBe('yes');
  expect(answerOf(await get(), 'findings-answered')).toBe('yes');
});

test('the panel never merges, approves or blocks: nothing is written to the pull request but comments', async () => {
  const { post, sourceControl, page } = setup();
  await page(await post(`${BASE}/run`, { model: true }));
  expect(sourceControl.publishedReviews().every((r) => r.event === 'COMMENT')).toBe(true);
});
