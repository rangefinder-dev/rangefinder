import { expect, test, vi } from 'vitest';
import { acceptanceChanges } from './acceptance-changed.js';
import { parseDiff } from './diff.js';
import { E1, E2, SLICE } from './fixtures/context.js';
import { recordOf } from './record.js';
import { renderSummaryComment } from './render.js';
import { reviewDiff } from './review.js';
import { testsChangedIn } from './tests-changed.js';

// An acceptance test changed by the builder is a finding in itself: the agent should have
// stopped and said why. It joins two things Rangefinder knows: the tests that look changed so that
// they pass (by code), and which tests name the slice's examples.

const diffOf = (path: string, hunk: string[], header = '@@ -10,8 +10,8 @@'): string =>
  [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, header, ...hunk].join('\n');
const changes = (diff: string) => testsChangedIn(parseDiff(diff).files).changes;
const ids = [E1.id, E2.id];

test('a test switched off, deleted or loosened carries the name of the test it changed, as far as the diff shows it', () => {
  const skipped = changes(diffOf('src/a.test.ts', [`+  it.skip("[${E1.id}] records the claim", () => {`]));
  expect(skipped[0]?.testName).toContain(E1.id);
  const deleted = changes(
    diffOf('src/a.test.ts', [
      `-  it("[${E2.id}] refuses a signed-out caller", () => {`,
      '-    expect(1).toBe(1);',
      '-  });',
      '   ',
    ]),
  );
  expect(deleted[0]).toMatchObject({ kind: 'deleted-test' });
  expect(deleted[0]?.testName).toContain(E2.id);
  const assertion = changes(
    diffOf('src/a.test.ts', [
      `   it("[${E1.id}] records the claim", () => {`,
      '-    expect(saved.id).toBe(1);',
      '-    expect(saved.item).toBe("x");',
      '+    expect(saved.id).toBe(1);',
    ]),
  );
  expect(assertion[0]).toMatchObject({ kind: 'deleted-assertion' });
  expect(assertion[0]?.testName).toContain(E1.id);
  const timeout = changes(
    diffOf('src/a.test.ts', [
      `   it("[${E2.id}] refuses a signed-out caller", async () => {`,
      '-    await expect(submit(x)).resolves.toBe(1); // timeout 1000',
      '+    await expect(submit(x)).resolves.toBe(1); // timeout 9000',
    ]),
  );
  expect(timeout[0]?.testName ?? '').toContain(E2.id);
});

test('a describe block that names an example names it for the tests inside, and a closed one above does not', () => {
  const inside = changes(
    diffOf('src/a.test.ts', [
      `   describe("[${E1.id}] a claim", () => {`,
      '-    it("is saved", () => {',
      '+    it.skip("is saved", () => {',
    ]),
  );
  expect(inside[0]?.testName).toContain(E1.id);
  const closed = changes(
    diffOf('src/a.test.ts', [
      `   describe("[${E1.id}] a claim", () => {`,
      '     it("is saved", () => {});',
      '   });',
      '-  it("another thing", () => {',
      '+  it.skip("another thing", () => {',
    ]),
  );
  expect(closed[0]?.testName ?? '').not.toContain(E1.id);
});

test('a whole test file deleted names every test the diff shows in it', () => {
  const diff = [
    'diff --git a/src/a.test.ts b/src/a.test.ts',
    'deleted file mode 100644',
    '--- a/src/a.test.ts',
    '+++ /dev/null',
    '@@ -1,4 +0,0 @@',
    `-it("[${E1.id}] records the claim", () => {`,
    '-  expect(1).toBe(1);',
    '-});',
    `-it("[${E2.id}] refuses", () => {});`,
  ].join('\n');
  const c = changes(diff);
  expect(c[0]).toMatchObject({ kind: 'deleted-test' });
  expect(c[0]?.testName).toContain(E1.id);
  expect(c[0]?.testName).toContain(E2.id);
});

test('only a changed test that names one of the slice examples is an acceptance change, and it says which', () => {
  const c = changes(
    diffOf('src/a.test.ts', [
      `+  it.skip("[${E1.id}] records the claim", () => {`,
      '+  it.skip("something unrelated", () => {',
      `+  it.skip("[CLAIM-9-E1] belongs to another slice", () => {`,
    ]),
  );
  expect(c).toHaveLength(3);
  const found = acceptanceChanges(c, ids);
  expect(found).toHaveLength(1);
  expect(found[0]).toMatchObject({ exampleIds: [E1.id] });
  // A change whose test is not named in the diff is not guessed at.
  expect(acceptanceChanges([{ kind: 'raised-timeout', file: 'x.test.ts', line: 3, text: 't' }], ids)).toEqual(
    [],
  );
});

test('an id inside a longer id is not named', () => {
  const c = changes(diffOf('src/a.test.ts', [`+  it.skip("[${E1.id}0] records", () => {`]));
  expect(acceptanceChanges(c, ids)).toEqual([]);
});

const ONE_SKIP = diffOf('src/a.test.ts', [
  `+  it.skip("[${E1.id}] records the claim", () => {`,
  '+  expect(1);',
]);
const route = (tier: 'low' | 'medium' | 'high' | null) => ({
  tier,
  taskKey: tier === null ? null : 'CLAIM-11',
  reviewer: null,
  reviewerMissing: false,
  cannotTell: false,
  lines: ['x'],
});
const pullRequest = { title: 'CLAIM-11 change', body: '', number: 7, headSha: 'a'.repeat(40) };

test('review raises it as a finding at the tier’s severity, labelled, first, with no model and no model call spent on it', async () => {
  for (const [tier, risk] of [
    ['high', 'high'],
    ['medium', 'medium'],
    ['low', 'low'],
    [null, 'medium'],
  ] as const) {
    const result = await reviewDiff({
      diff: ONE_SKIP,
      pullRequest,
      slice: SLICE,
      agent: null,
      route: route(tier),
    });
    expect(result.modelPass.status).toBe('skipped');
    const finding = result.findings.find((f) => f.title.startsWith('An acceptance test changed'));
    expect(finding).toMatchObject({
      risk,
      lens: 'tests',
      file: 'src/a.test.ts',
      exampleIds: [E1.id],
    });
    expect(finding?.title).toContain(E1.id);
    expect(finding?.action).toContain('should have stopped and said why');
    // Shown first among the tests changed, and labelled.
    expect(result.testsChanged?.[0]?.text).toMatch(/^An acceptance test for CLAIM-1-E1 changed/);
  }
});

test('with a model, the acceptance finding is ranked with the model’s and costs no call', async () => {
  const run = vi.fn(async ({ prompt }: { prompt: string }) => ({
    text: JSON.stringify({
      marker: prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1],
      findings: [
        { risk: 'low', lens: 'intent', file: null, title: 'A small thing', body: 'Small.', action: 'Look.' },
      ],
    }),
  }));
  const result = await reviewDiff({
    diff: ONE_SKIP,
    pullRequest,
    slice: SLICE,
    agent: { run },
    route: route('high'),
    disprove: { enabled: false, cap: 10 },
  });
  expect(run).toHaveBeenCalledTimes(1);
  expect(result.findings.map((f) => [f.id, f.risk])).toEqual([
    ['H1', 'high'],
    ['L1', 'low'],
  ]);
  expect(result.findings[0]?.title).toContain('acceptance test');
});

test('the disproving pass is never asked about it: it is rule, not opinion', async () => {
  const prompts: string[] = [];
  const run = vi.fn(async ({ prompt }: { prompt: string }) => {
    prompts.push(prompt);
    return { text: JSON.stringify({ marker: prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1], findings: [] }) };
  });
  await reviewDiff({
    diff: ONE_SKIP,
    pullRequest,
    slice: SLICE,
    agent: { run },
    route: route('high'),
    disprove: { enabled: true, cap: 10 },
  });
  expect(run).toHaveBeenCalledTimes(1);
});

test('a test changed that names no example raises no acceptance finding, and the generic list is as it was', async () => {
  const diff = diffOf('src/a.test.ts', ['+  it.skip("something unrelated", () => {', '+  expect(1);']);
  const result = await reviewDiff({ diff, pullRequest, slice: SLICE, agent: null, route: route('high') });
  expect(result.findings).toEqual([]);
  expect(result.testsChanged?.[0]?.text).toMatch(/^Looks like a test was switched off/);
});

test('without a slice there are no examples to name, so nothing is called an acceptance test', async () => {
  const result = await reviewDiff({ diff: ONE_SKIP, pullRequest, agent: null, route: route('high') });
  expect(result.findings).toEqual([]);
});

test('the record keeps the old shape: no test name is stored, and the finding is an ordinary one', async () => {
  const result = await reviewDiff({
    diff: ONE_SKIP,
    pullRequest,
    slice: SLICE,
    agent: null,
    route: route('high'),
  });
  const record = recordOf(result);
  expect(record.testsChanged?.every((t) => Object.keys(t).sort().join() === 'file,kind,line,text')).toBe(
    true,
  );
  expect(record.findings).toHaveLength(1);
  expect(renderSummaryComment(result)).toContain('An acceptance test for CLAIM-1-E1 changed');
});

test('more acceptance changes than a review can keep are counted and said, never dropped in silence', async () => {
  const lines = Array.from({ length: 60 }, (_, i) => `+  it.skip("[${E1.id}] case ${i}", () => {`);
  const result = await reviewDiff({
    diff: diffOf('src/a.test.ts', lines, '@@ -1,1 +1,60 @@'),
    pullRequest,
    slice: SLICE,
    agent: null,
    route: route('high'),
  });
  const kept = result.findings.length;
  expect(kept).toBeLessThanOrEqual(50);
  const said = result.problems.join(' ');
  expect(said).toMatch(/acceptance/i);
});

test('naming the tests of a very large diff stays linear: each change reads only the lines just above it', () => {
  const lines = Array.from(
    { length: 20_000 },
    (_, i) => `+  it.skip("case ${i} of a very long list", () => {`,
  );
  const started = Date.now();
  const found = changes(diffOf('src/a.test.ts', lines, '@@ -1,1 +1,20000 @@'));
  expect(found.length).toBe(50);
  expect(Date.now() - started).toBeLessThan(4_000);
});

test('a changed test whose name the diff does not show is said to be not known, never silently passed over', async () => {
  const unnamed = diffOf('src/a.test.ts', [
    '-  await waitFor(() => done, { timeout: 1000 });',
    '+  await waitFor(() => done, { timeout: 20_000 });',
  ]);
  const result = await reviewDiff({
    diff: unnamed,
    pullRequest,
    slice: SLICE,
    agent: null,
    route: route('high'),
  });
  expect(result.findings.find((f) => f.title.startsWith('An acceptance test changed'))).toBeUndefined();
  expect(result.testsChanged?.length ?? 0).toBeGreaterThan(0);
  expect(result.problems.join(' ')).toMatch(
    /1 changed test could not be named from the diff, so whether it is an acceptance test is not known/,
  );
  // Nothing is said where the slice has no examples to name, or where every change was named.
  const named = await reviewDiff({
    diff: ONE_SKIP,
    pullRequest,
    slice: SLICE,
    agent: null,
    route: route('high'),
  });
  expect(named.problems.join(' ')).not.toMatch(/could not be named/);
});
