import { fileURLToPath } from 'node:url';
import type { InMemorySourceControl } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { ReviewPageResponseSchema } from './reviews.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const BASE = '/api/reviews/insurer/claims-service/42';
const finding = (title: string, line: number) => ({
  risk: 'high',
  lens: 'correctness',
  file: 'src/claims/submit.ts',
  line,
  title,
  body: `Body of ${title}.`,
  action: 'Do something.',
});

function setup(review?: { disprove: { enabled?: boolean; cap?: number } }) {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({
    ...base,
    modules: { ...base.modules, review: true },
    ...(review ? { review: { disprove: { enabled: true, cap: 10, ...review.disprove } } } : {}),
  });
  const prompts: string[] = [];
  deps.agent = {
    run: async ({ prompt }) => {
      prompts.push(prompt);
      const marker = prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none';
      if (!prompt.startsWith('# Try to disprove one finding')) {
        return { text: JSON.stringify({ marker, findings: [finding('Kept', 3), finding('Wrong', 2)] }) };
      }
      return {
        text: JSON.stringify(
          prompt.includes('Title: Wrong')
            ? { marker, verdict: 'disproved', reason: 'Line 2 is guarded above.', alreadyThere: 'no' }
            : { marker, verdict: 'stands', reason: 'src/claims/submit.ts:3 shows it.', alreadyThere: 'no' },
        ),
      };
    },
  };
  const app = createApp(deps, { logError: () => undefined });
  const run = async () =>
    ReviewPageResponseSchema.parse(
      await (
        await app.request(`${BASE}/run`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: true }),
        })
      ).json(),
    );
  const comment = async () =>
    (
      (await (deps.sourceControl as InMemorySourceControl).listIssueComments('insurer/claims-service', 42)) ??
      []
    )
      .filter((c) => c.own)
      .map((c) => c.body)
      .join('\n');
  return { deps, app, prompts, run, comment };
}

test('the config says nothing of the review: the disproving pass is on, with its cap of ten', () => {
  expect(loadConfig(DEMO).review).toEqual({ disprove: { enabled: true, cap: 10 } });
});

test('a run from the screen checks each finding: the one that stands says so, the disproved one is listed apart with why and is not a finding', async () => {
  const { run, comment, prompts, app } = setup();
  const page = await run();

  expect(prompts).toHaveLength(3);
  expect(page.review?.findings.map((f) => [f.title, f.check, f.checkNote])).toEqual([
    ['Kept', 'stands', 'src/claims/submit.ts:3 shows it.'],
  ]);
  expect(page.review?.disproved).toEqual([
    {
      title: 'Wrong',
      risk: 'high',
      lens: 'correctness',
      file: 'src/claims/submit.ts',
      line: 2,
      reason: 'Line 2 is guarded above.',
    },
  ]);
  // Read back from the pull request, by anyone, with no memory of the run.
  const read = ReviewPageResponseSchema.parse(await (await app.request(BASE)).json());
  expect(read.review?.disproved).toEqual(page.review?.disproved);

  const body = await comment();
  expect(body).toContain('<details><summary>Raised and disproved (1)</summary>');
  expect(body).toContain('Line 2 is guarded above.');
  expect(body).toContain('1 finding(s), each one advice to check. 1 raised and disproved.');
  // Not among the findings, and not counted.
  expect(body).toContain('### Findings (1), most severe first');
  expect(body).toContain('Checked: it stands.');
});

test('with review.disprove.enabled false there is one model call and nothing of the pass', async () => {
  const { run, comment, prompts } = setup({ disprove: { enabled: false } });
  const page = await run();
  expect(prompts).toHaveLength(1);
  expect(page.review?.findings.map((f) => [f.title, f.check])).toEqual([
    ['Kept', undefined],
    ['Wrong', undefined],
  ]);
  expect(page.review?.disproved).toEqual([]);
  expect(await comment()).not.toContain('disproved');
});

test('the cap in the config is the cap in use', async () => {
  const { run, prompts } = setup({ disprove: { cap: 1 } });
  const page = await run();
  expect(prompts).toHaveLength(2);
  expect(page.review?.findings.map((f) => f.check)).toEqual(['stands', 'not-checked']);
});
