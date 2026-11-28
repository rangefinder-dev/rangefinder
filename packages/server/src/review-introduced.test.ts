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
  // A part of the diff where nothing changes: the only place a low finding may be "already there".
  '@@ -20,2 +21,2 @@',
  ' export const x = 1;',
  ' export const y = 2;',
  'diff --git a/src/claims/submit.test.ts b/src/claims/submit.test.ts',
  '@@ -4,3 +4,3 @@',
  '-  it("refuses a signed-out caller", () => {',
  '+  it.skip("refuses a signed-out caller", () => {',
  '     expect(() => submit(claim)).toThrow();',
  '   });',
].join('\n');

const MERGE_BASE = 'd'.repeat(40);

function setup(mergeBase: string | null | 'absent' = MERGE_BASE) {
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
    reads.push(`${path}@${ref === MERGE_BASE ? 'merge-base' : ref === baseRef ? 'base-branch' : 'head'}`);
    if (path === 'biome.json' && ref === MERGE_BASE)
      return { text: '{ "noExplicitAny": "error" } MERGE-BASE-VERSION', truncated: false };
    // The base branch has moved on since the pull request was cut: its head holds newer rules.
    if (path === 'biome.json' && ref === baseRef)
      return { text: 'NEWER-RULES-ON-THE-BASE-BRANCH', truncated: false };
    return readTextFile(repo, path, ref);
  };
  const asked: string[] = [];
  if (mergeBase === 'absent') delete (real as { mergeBase?: unknown }).mergeBase;
  else
    real.mergeBase = async (_repo, base, head) => {
      asked.push(`${base === baseRef ? 'base' : base}...${head}`);
      return mergeBase;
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
              line: 21,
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
  const comment = async () =>
    ((await real.listIssueComments('insurer/claims-service', 42)) ?? [])
      .filter((c) => c.own)
      .map((c) => c.body)
      .join('\n');
  return { run, prompts, reads, app, asked, comment, deps };
}

test('lint and config files the change edits are read at the merge base of the pull request, not at the head of the base branch', async () => {
  const { run, prompts, reads, asked, comment } = setup();
  const page = await run();
  expect(asked[0]).toMatch(/^base\.\.\.[0-9a-f]{7,64}$/);
  expect(reads).toContain('biome.json@merge-base');
  expect(reads).not.toContain('biome.json@base-branch');
  expect(reads).not.toContain('biome.json@head');
  expect(prompts[0]).toContain('MERGE-BASE-VERSION');
  expect(prompts[0]).not.toContain('NEWER-RULES-ON-THE-BASE-BRANCH');
  expect(prompts[0]).toContain(
    'This change edits files it is judged by: biome.json, .rangefinder/review.md.',
  );
  expect(page.review?.rulesUnread).toEqual([]);
  expect(await comment()).toContain('The review judged the change by these files as they stood before it.');
});

for (const [why, mergeBase] of [
  ['the code host names no merge base', null],
  ['the adapter cannot say', 'absent'],
] as const) {
  test(`when the merge base cannot be read (${why}), the model is told so and nothing claims the change was judged by the earlier rules`, async () => {
    const { run, prompts, reads, comment } = setup(mergeBase);
    const page = await run();
    expect(reads.filter((r) => r.startsWith('biome.json'))).toEqual([]);
    expect(prompts[0]).not.toContain('NEWER-RULES-ON-THE-BASE-BRANCH');
    expect(prompts[0]).toContain(
      'The earlier version of these could not be read: biome.json. For them you have only what the diff shows was removed.',
    );
    expect(page.review?.rulesEdited).toEqual(['biome.json', '.rangefinder/review.md']);
    expect(page.review?.rulesUnread).toEqual(['biome.json']);
    const body = await comment();
    expect(body).not.toContain('The review judged the change by these files as they stood before it.');
    expect(body).toContain(
      'The earlier version of `biome.json` could not be read, so the change was not judged by it as it stood before the change.',
    );
    expect(page.notices.join(' ')).toContain('could not be read as it stood before the change');
  });
}

test('the screen is told which rules the change edits and what was already there, and neither is a finding', async () => {
  const { run, app } = setup();
  const page = await run();
  expect(page.review?.rulesEdited).toEqual(['biome.json', '.rangefinder/review.md']);
  expect(page.review?.alreadyThere.map((a) => [a.title, a.file, a.line, a.saidBy])).toEqual([
    ['An old fault', 'src/claims/submit.ts', 21, 'the review'],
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

test('guidance is read at the merge base too, where the code host gives one; where it does not, the comment says which version was used', async () => {
  const withBase = setup();
  const dirs: string[] = [];
  const sc = withBase.deps.sourceControl as SourceControl;
  const list = sc.listDirectory.bind(sc);
  sc.listDirectory = async (repo, path, ref) => {
    dirs.push(`${path}@${ref === MERGE_BASE ? 'merge-base' : 'other'}`);
    return list(repo, path, ref);
  };
  await withBase.run();
  expect(dirs).toEqual(['.rangefinder@merge-base']);
  expect(await withBase.comment()).toContain(
    'The review judged the change by these files as they stood before it.',
  );

  const without = setup(null);
  await without.run();
  const body = await without.comment();
  expect(body).not.toContain('The review judged the change by these files as they stood before it.');
  expect(body).toContain('as they stand on the base branch now');
});
