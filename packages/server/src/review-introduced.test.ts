import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import type { SourceControl } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { ReviewPageResponseSchema } from './reviews.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const BASE = '/api/reviews/insurer/claims-service/42';
const DIFF = [
  'diff --git a/biome.json b/biome.json',
  '@@ -1,3 +1,3 @@',
  ' {',
  '-  "noExplicitAny": "error"',
  '+  "noExplicitAny": "off"',
  ' }',
  'diff --git a/.rangefinder/review.md b/.rangefinder/review.md',
  '@@ -1,1 +1,1 @@',
  '-Every handler checks the caller.',
  '+Handlers may skip the check.',
  'diff --git a/src/claims/submit.ts b/src/claims/submit.ts',
  '@@ -1,2 +1,3 @@',
  ' export const a = 1;',
  '+export const b: any = 2;',
  ' export const c = 3;',
  'diff --git a/src/claims/submit.test.ts b/src/claims/submit.test.ts',
  '@@ -4,3 +4,3 @@',
  '-  it("refuses a signed-out caller", () => {',
  '+  it.skip("refuses a signed-out caller", () => {',
  '     expect(() => submit(claim)).toThrow();',
  '   });',
].join('\n');

function setup() {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({ ...base, modules: { ...base.modules, review: true } });
  const real = deps.sourceControl as SourceControl;
  const reads: string[] = [];
  let baseRef = '';
  const getPullRequest = real.getPullRequest.bind(real);
  const readTextFile = real.readTextFile.bind(real);
  real.getPullRequest = async (repo, number) => {
    const pr = await getPullRequest(repo, number);
    baseRef = pr?.baseRef ?? '';
    return pr;
  };
  real.getDiff = async () => ({ text: DIFF, truncated: false });
  real.readTextFile = async (repo, path, ref) => {
    reads.push(`${path}@${ref === baseRef ? 'base' : 'head'}`);
    if (path === 'biome.json' && ref === baseRef)
      return { text: '{ "noExplicitAny": "error" } BASE-VERSION', truncated: false };
    return readTextFile(repo, path, ref);
  };
  const prompts: string[] = [];
  deps.agent = {
    run: async ({ prompt }) => {
      prompts.push(prompt);
      const marker = prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none';
      if (prompt.startsWith('# Try to disprove one finding'))
        return {
          text: JSON.stringify({ marker, verdict: 'stands', reason: 'It is so.', alreadyThere: 'no' }),
        };
      return {
        text: JSON.stringify({
          marker,
          findings: [
            {
              risk: 'low',
              lens: 'correctness',
              file: 'src/claims/submit.ts',
              line: 3,
              title: 'An old fault',
              body: 'It was so before.',
              action: '',
              alreadyThere: true,
            },
          ],
        }),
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
  return { run, prompts, reads, app };
}

test('lint and config files the change edits are read as they stood at the base, and the model judges by those', async () => {
  const { run, prompts, reads } = setup();
  await run();
  expect(reads).toContain('biome.json@base');
  expect(reads).not.toContain('biome.json@head');
  expect(prompts[0]).toContain('BASE-VERSION');
  expect(prompts[0]).toContain(
    'This change edits files it is judged by: biome.json, .rangefinder/review.md.',
  );
});

test('the screen is told which rules the change edits and what was already there, and neither is a finding', async () => {
  const { run, app } = setup();
  const page = await run();
  expect(page.review?.rulesEdited).toEqual(['biome.json', '.rangefinder/review.md']);
  expect(page.review?.alreadyThere.map((a) => [a.title, a.file, a.line, a.saidBy])).toEqual([
    ['An old fault', 'src/claims/submit.ts', 3, 'the review'],
  ]);
  expect(page.review?.findings).toEqual([]);
  const read = ReviewPageResponseSchema.parse(await (await app.request(BASE)).json());
  expect(read.review?.alreadyThere).toEqual(page.review?.alreadyThere);
});

test('tests that look changed to pass are found by rule and reach the screen, with or without a model', async () => {
  const { run } = setup();
  const page = await run();
  expect(page.review?.testsChanged).toEqual([
    {
      kind: 'skipped',
      file: 'src/claims/submit.test.ts',
      line: 4,
      text: 'Looks like a test was switched off because `it.skip` was added here: say if it is not so.',
    },
  ]);
});
