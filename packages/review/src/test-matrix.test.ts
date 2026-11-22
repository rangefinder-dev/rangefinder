import { expect, test } from 'vitest';
import { classifyDiff } from './classify.js';
import { parseUnifiedDiff } from './diff.js';
import { ATTENTION_DIFF, GIT_DIFF, SAMPLE_TEST_DIFF } from './fixtures/diffs.js';
import { hardRuleFindings, matchExampleCoverage, type TestSuite } from './test-matrix.js';

const matrixOf = (diff: string) => classifyDiff(parseUnifiedDiff(diff)).testMatrix;

test("the original's sample: one behaviour, two assertions, a solid suite", () => {
  const [suite] = matrixOf(SAMPLE_TEST_DIFF);
  expect(suite).toMatchObject({
    file: 'services/loyalty/test/onboard.test.ts',
    totalCases: 1,
    assertionsCount: 2,
    status: 'solid',
  });
  expect(suite?.cases[0]).toMatchObject({
    behaviour: 'reactivates CLOSED member',
    line: 10,
    assertions: 2,
    hollow: false,
    mockOnly: false,
    status: 'solid',
    targets: ['res.status', 'mockHubspot.update'],
  });
});

test('a tautology and a mock of an internal seam are flagged, and the suite is a gap', () => {
  const [suite] = matrixOf(ATTENTION_DIFF);
  expect(suite?.suite).toBe('issueRefund');
  expect(suite?.internalMocks).toEqual(['../src/refund-repo']);
  expect(suite?.cases.map((c) => [c.behaviour, c.status])).toEqual([
    ['tautology test', 'tautology'],
    ['internal seam mock test', 'internal-mock'],
  ]);
  expect(suite?.cases[1]?.note).toBe('Mocks internal relative seam (../src/refund-repo)');
  expect(suite?.status).toBe('gap');
});

test('a test with no assertion is hollow, and is the one hard rule', () => {
  const matrix = matrixOf(GIT_DIFF);
  expect(matrix[0]?.cases.map((c) => [c.hollow, c.status])).toEqual([
    [false, 'solid'],
    [true, 'hollow'],
  ]);
  expect(hardRuleFindings(matrix)).toEqual([
    {
      rule: 'hollow-test',
      file: 'src/claims/submit.test.ts',
      line: 5,
      detail: '[CLAIM-1-E2] refuses a claim with no user',
    },
  ]);
});

test('assertions that only check a mock was called are mock-only', () => {
  const [suite] = matrixOf(
    [
      'diff --git a/src/a.test.ts b/src/a.test.ts',
      '@@ -0,0 +1,4 @@',
      '+test("notifies", () => {',
      '+  expect(notify).toHaveBeenCalledWith("x");',
      '+});',
    ].join('\n'),
  );
  expect(suite?.cases[0]).toMatchObject({ mockOnly: true, internalMock: false, status: 'flawed-spec' });
  expect(suite?.status).toBe('warning');
});

test('removed test lines are not counted, and tests in other styles are listed with no cases', () => {
  const [removed] = matrixOf(
    [
      'diff --git a/src/a.test.ts b/src/a.test.ts',
      '@@ -1,3 +0,0 @@',
      '-it("old", () => {',
      '-  expect(1).toBe(1);',
      '-});',
    ].join('\n'),
  );
  expect(removed?.cases).toEqual([]);
  const [python] = matrixOf(
    'diff --git a/tests/test_x.py b/tests/test_x.py\n@@ -0,0 +1,2 @@\n+def test_x():\n+    assert f() == 1',
  );
  expect(python).toMatchObject({ totalCases: 0, status: 'solid' });
});

const suite = (file: string, name: string, cases: [string, boolean][]): TestSuite => ({
  file,
  suite: name,
  changedLines: 1,
  totalCases: cases.length,
  assertionsCount: 0,
  internalMocks: [],
  status: 'solid',
  cases: cases.map(([behaviour, hollow]) => ({
    behaviour,
    line: 1,
    assertions: hollow ? 0 : 1,
    hollow,
    mockOnly: false,
    tautology: false,
    internalMock: false,
    targets: [],
    status: hollow ? 'hollow' : 'solid',
    note: '',
  })),
});

test('example coverage: covered, no test, and named only by a hollow test', () => {
  const matrix = [
    suite('src/offline.test.ts', 'offline redemption', [
      ['[LUP-204-E1] member sees the offline barcode', false],
      ['[LUP-204-E2] shows retry on timeout', true],
      ['[LUP-999-E1] belongs to another slice', false],
    ]),
  ];
  const r = matchExampleCoverage(['LUP-204-E1', 'LUP-204-E2', 'LUP-204-E3'], matrix);
  expect(r).toEqual({
    total: 3,
    covered: ['LUP-204-E1'],
    uncovered: [
      { id: 'LUP-204-E2', reason: 'hollow-only' },
      { id: 'LUP-204-E3', reason: 'no-test' },
    ],
    testCounts: { 'LUP-204-E1': 1, 'LUP-204-E2': 1, 'LUP-204-E3': 0 },
  });
  expect(matchExampleCoverage(['LUP-204-E1'], []).uncovered).toEqual([
    { id: 'LUP-204-E1', reason: 'no-test' },
  ]);
});

test('example coverage: the suite name counts, several tests count once, duplicate ids collapse', () => {
  const matrix = [
    suite('a.test.ts', '[LUP-5-E1] whole suite', [['x', false]]),
    suite('b.test.ts', 's', [
      ['[lup-5-e2] a', false],
      ['LUP-5-E2: b', false],
    ]),
  ];
  const r = matchExampleCoverage(['LUP-5-E1', 'LUP-5-E2', 'LUP-5-E1'], matrix);
  expect(r.total).toBe(2);
  expect(r.covered).toEqual(['LUP-5-E1', 'LUP-5-E2']);
  expect(r.testCounts['LUP-5-E2']).toBe(2);
});

test('example coverage: an id is not found inside a longer id', () => {
  const matrix = [
    suite('a.test.ts', 's', [
      ['[LUP-5-E12] a', false],
      ['XLUP-5-E1 b', false],
      ['LUP-5-E1-extra', false],
    ]),
  ];
  expect(matchExampleCoverage(['LUP-5-E1'], matrix).covered).toEqual([]);
  expect(matchExampleCoverage(['E1'], [suite('a.test.ts', 's', [['(E1) ok', false]])]).covered).toEqual([
    'E1',
  ]);
});

test('example coverage from a real diff', () => {
  const r = matchExampleCoverage(['CLAIM-1-E1', 'CLAIM-1-E2', 'CLAIM-1-E3'], matrixOf(GIT_DIFF));
  expect(r.covered).toEqual(['CLAIM-1-E1']);
  expect(r.uncovered).toEqual([
    { id: 'CLAIM-1-E2', reason: 'hollow-only' },
    { id: 'CLAIM-1-E3', reason: 'no-test' },
  ]);
});
