import { expect, test } from 'vitest';
import { parseDiff } from './diff.js';
import { recordOf } from './record.js';
import { renderSummaryComment } from './render.js';
import { reviewDiff } from './review.js';
import { testsChanged } from './tests-changed.js';

const diffOf = (path: string, hunk: string[], header = '@@ -10,8 +10,8 @@'): string =>
  [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, header, ...hunk].join('\n');
const found = (diff: string) =>
  testsChanged(parseDiff(diff).files).map((c) => [c.kind, c.file, c.line, c.text]);

test('a test newly skipped, marked todo or marked only is pointed out, with its file and line', () => {
  const diff = diffOf('src/a.test.ts', [
    '-  it("refuses a signed-out caller", () => {',
    '+  it.skip("refuses a signed-out caller", () => {',
    '     expect(submit(claim)).toThrow();',
    '   });',
    '+  it.todo("checks the limit");',
    '+  describe.only("submit", () => {',
    '+  xit("old style", () => {});',
  ]);
  expect(found(diff)).toEqual([
    [
      'skipped',
      'src/a.test.ts',
      10,
      'Looks like a test was switched off because `it.skip` was added here: say if it is not so.',
    ],
    [
      'todo',
      'src/a.test.ts',
      13,
      'Looks like a test was left unwritten because `it.todo` was added here: say if it is not so.',
    ],
    [
      'only',
      'src/a.test.ts',
      14,
      'Looks like the rest of this file will not run because `describe.only` was added here: say if it is not so.',
    ],
    [
      'skipped',
      'src/a.test.ts',
      15,
      'Looks like a test was switched off because `xit(` was added here: say if it is not so.',
    ],
  ]);
});

test('a skip that was already there, or was only moved, is not pointed out', () => {
  expect(
    found(
      diffOf('src/a.test.ts', [
        '-  it.skip("refuses a signed-out caller", () => {',
        '+  it.skip("refuses a signed-out caller", async () => {',
        '   it.skip("was skipped before", () => {});',
      ]),
    ),
  ).toEqual([]);
});

test('a deleted test is pointed out by its name; a renamed or moved one is not', () => {
  const diff = diffOf('src/a.test.ts', [
    '-  it("refuses a signed-out caller", () => {',
    '-    expect(() => submit(claim)).toThrow();',
    '-  });',
    '-  it("records the claim", () => {',
    '+  it("records the claim", async () => {',
    '     expect(submit(claim, user).id).toBe("c1");',
  ]);
  expect(found(diff)).toEqual([
    [
      'deleted-test',
      'src/a.test.ts',
      10,
      'Looks like a test was deleted because "refuses a signed-out caller" was removed and no test of that name was added: say if it is not so.',
    ],
  ]);
});

test('assertions removed from a test that stays are pointed out, with how many', () => {
  const diff = diffOf('src/a.test.ts', [
    '   it("records the claim", () => {',
    '     expect(result.id).toBe("c1");',
    '-    expect(result.state).toBe("submitted");',
    '-    expect(audit.entries).toHaveLength(1);',
    '+    expect(result).toBeDefined();',
    '   });',
  ]);
  expect(found(diff)).toEqual([
    [
      'deleted-assertion',
      'src/a.test.ts',
      12,
      'Looks like this test checks less than it did because 2 assertions were removed here and 1 was added: say if it is not so.',
    ],
  ]);
});

test('a raised timeout and an added retry are pointed out, in a test file or a test runner config', () => {
  const diff = [
    diffOf('src/a.test.ts', [
      '-  }, 5000);',
      '+  }, 30000);',
      '-  await waitFor(() => done, { timeout: 1000 });',
      '+  await waitFor(() => done, { timeout: 20_000 });',
      '+  jest.retryTimes(3);',
    ]),
    diffOf('vitest.config.ts', ['-    testTimeout: 5000,', '+    testTimeout: 60000,', '+    retry: 2,']),
  ].join('\n');
  expect(found(diff)).toEqual([
    [
      'raised-timeout',
      'src/a.test.ts',
      10,
      'Looks like a test was given longer to pass because a timeout went from 5000 to 30000: say if it is not so.',
    ],
    [
      'raised-timeout',
      'src/a.test.ts',
      11,
      'Looks like a test was given longer to pass because a timeout went from 1000 to 20000: say if it is not so.',
    ],
    [
      'retry-added',
      'src/a.test.ts',
      12,
      'Looks like a failing test may now pass on a later try because `jest.retryTimes(3)` was added here: say if it is not so.',
    ],
    [
      'raised-timeout',
      'vitest.config.ts',
      10,
      'Looks like a test was given longer to pass because a timeout went from 5000 to 60000: say if it is not so.',
    ],
    [
      'retry-added',
      'vitest.config.ts',
      11,
      'Looks like a failing test may now pass on a later try because `retry: 2` was added here: say if it is not so.',
    ],
  ]);
});

test('a threshold or tolerance in an assertion made more permissive is pointed out; one made stricter is not', () => {
  const diff = diffOf('src/a.test.ts', [
    '-    expect(elapsed).toBeLessThan(200);',
    '+    expect(elapsed).toBeLessThan(2000);',
    '-    expect(score).toBeGreaterThanOrEqual(0.9);',
    '+    expect(score).toBeGreaterThanOrEqual(0.5);',
    '-    expect(total).toBeCloseTo(10.25, 2);',
    '+    expect(total).toBeCloseTo(10.25, 0);',
    '-    expect(diff).toBeLessThan(5);',
    '+    expect(diff).toBeLessThan(1);',
    '-    assertAlmostEqual(a, b, delta=0.01)',
    '+    assertAlmostEqual(a, b, delta=0.5)',
  ]);
  expect(found(diff).map(([kind, , line, text]) => [kind, line, text])).toEqual([
    [
      'loosened-threshold',
      10,
      'Looks like a check was made easier to pass because `toBeLessThan` went from 200 to 2000: say if it is not so.',
    ],
    [
      'loosened-threshold',
      11,
      'Looks like a check was made easier to pass because `toBeGreaterThanOrEqual` went from 0.9 to 0.5: say if it is not so.',
    ],
    [
      'loosened-threshold',
      12,
      'Looks like a check was made easier to pass because the digits `toBeCloseTo` holds to went from 2 to 0: say if it is not so.',
    ],
    [
      'loosened-threshold',
      14,
      'Looks like a check was made easier to pass because `delta` went from 0.01 to 0.5: say if it is not so.',
    ],
  ]);
});

test('a snapshot rewritten wholesale is pointed out; one with a line or two changed is not', () => {
  const old = Array.from({ length: 12 }, (_, i) => `-old line ${i}`);
  const now = Array.from({ length: 12 }, (_, i) => `+new line ${i}`);
  const rewritten = diffOf(
    'src/__snapshots__/a.test.ts.snap',
    [' // Vitest Snapshot v1', ...old, ...now],
    '@@ -1,13 +1,13 @@',
  );
  expect(found(rewritten)).toEqual([
    [
      'snapshot-rewritten',
      'src/__snapshots__/a.test.ts.snap',
      1,
      'Looks like this snapshot was regenerated to match the new output because 12 of the 13 lines shown were replaced: say if it is not so.',
    ],
  ]);
  const touched = diffOf(
    'src/__snapshots__/a.test.ts.snap',
    [...Array.from({ length: 12 }, (_, i) => ` kept ${i}`), '-old', '+new'],
    '@@ -1,13 +1,13 @@',
  );
  expect(found(touched)).toEqual([]);
});

test('files that are not tests, snapshots or test runner config are left alone', () => {
  expect(
    found(
      diffOf('src/a.ts', ['+  it.skip("x", () => {});', '+  retry: 3,', '-  timeout: 1,', '+  timeout: 9,']),
    ),
  ).toEqual([]);
});

test('other languages: a Python, Go, Java or Rust test switched off is recognised', () => {
  const kinds = (path: string, line: string) => found(diffOf(path, [`+${line}`])).map(([kind]) => kind);
  expect(kinds('tests/test_claims.py', '@pytest.mark.skip(reason="flaky")')).toEqual(['skipped']);
  expect(kinds('claims/submit_test.go', '\tt.Skip("later")')).toEqual(['skipped']);
  expect(kinds('src/test/java/ClaimTest.java', '  @Disabled')).toEqual(['skipped']);
  expect(kinds('tests/claims_test.rs', '#[ignore]')).toEqual(['skipped']);
});

test('the review carries them with no model, the summary lists them under "Tests changed" before the findings, and the record keeps them', async () => {
  const diff = diffOf('src/a.test.ts', ['-  it("x", () => {', '+  it.skip("x", () => {', '   });']);
  const result = await reviewDiff({ diff, pullRequest: { title: 't', body: '' }, agent: null });
  expect(result.testsChanged?.map((c) => c.kind)).toEqual(['skipped']);
  const summary = renderSummaryComment(result);
  expect(summary).toContain('### Tests changed (1)');
  expect(summary).toContain('`src/a.test.ts:10`');
  expect(summary).toContain('say if it is not so.');
  expect(summary.indexOf('### Tests changed (1)')).toBeLessThan(summary.indexOf('**Pre-scan**'));
  expect(recordOf(result).testsChanged).toEqual([
    {
      kind: 'skipped',
      file: 'src/a.test.ts',
      line: 10,
      text: 'Looks like a test was switched off because `it.skip` was added here: say if it is not so.',
    },
  ]);
  const none = await reviewDiff({
    diff: diffOf('src/a.ts', ['+const a = 1;']),
    pullRequest: { title: 't' },
    agent: null,
  });
  expect(none.testsChanged).toBeUndefined();
  expect(renderSummaryComment(none)).not.toContain('Tests changed');
});
