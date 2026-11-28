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

// The fix pass: linear in the size of the diff, fewer false alarms, fewer misses, and a count of what is cut.
import { testsChangedIn } from './tests-changed.js';

test('I7: the work is linear in the size of the diff: sixty thousand added lines are read in well under the old ten seconds', () => {
  const body = Array.from({ length: 60_000 }, (_, i) => `+  it.skip("case ${i}", () => {});`);
  const files = parseDiff(diffOf('src/big.test.ts', body, '@@ -0,0 +1,60000 @@')).files;
  const started = performance.now();
  const { changes, total } = testsChangedIn(files);
  const took = performance.now() - started;
  expect(total).toBe(60_000);
  // More than fifty are cut, and the count says how many there were.
  expect(changes).toHaveLength(50);
  expect(took).toBeLessThan(3_000);
});

test('I7: a hunk that removes and adds tens of thousands of lines is read in linear time too', () => {
  const removed = Array.from({ length: 30_000 }, (_, i) => `-  expect(value${i}).toBe(${i});`);
  const added = Array.from({ length: 30_000 }, (_, i) => `+  it.skip("moved ${i}", () => {});`);
  const files = parseDiff(diffOf('src/big.test.ts', [...removed, ...added], '@@ -1,30000 +1,30000 @@')).files;
  const started = performance.now();
  testsChangedIn(files);
  expect(performance.now() - started).toBeLessThan(3_000);
});

test('false alarms: a skip inside a string or a comment, and a fit that is a method, are not tests switched off', () => {
  expect(
    found(
      diffOf('src/a.test.ts', [
        '+  const hint = "use it.skip(\\"name\\") to switch a test off";',
        '+  // it.skip("old idea", () => {});',
        '+  /* describe.only("x") */',
        '+  model.fit(data);',
        '+  await clf.fit(X, y);',
        '+  expect(text).toContain("xit(");',
        '+  const todo = list.test.todo;',
      ]),
    ),
  ).toEqual([]);
  expect(found(diffOf('tests/test_model.py', ['+    clf.fit(X, y)', '+    model.fit(data)']))).toEqual([]);
});

test('misses: a skip behind another modifier, a test marked as expected to fail, and a test run only on a condition', () => {
  const kinds = found(
    diffOf('src/a.test.ts', [
      '+  it.concurrent.skip("a", async () => {});',
      '+  test.fails("b", () => {});',
      '+  it.runIf(false)("c", () => {});',
      '+  it.skipIf(true)("d", () => {});',
      '+  describe.concurrent.only("e", () => {});',
      '+  fit("f", () => {});',
    ]),
  ).map(([kind, , line, text]) => [kind, line, (text as string).match(/`([^`]+)`/)?.[1]]);
  expect(kinds).toEqual([
    ['skipped', 10, 'it.concurrent.skip'],
    ['skipped', 11, 'test.fails'],
    ['skipped', 12, 'it.runIf(false)'],
    ['skipped', 13, 'it.skipIf(true)'],
    ['only', 14, 'describe.concurrent.only'],
    ['only', 15, 'fit('],
  ]);
});

test('a test is called moved only when the same test, title and body, is added in the same change: then it is said once, as moved', () => {
  const moved = [
    diffOf('src/a.test.ts', [
      '-  it("records the claim", () => {',
      '-    expect(submit(claim, user).id).toBe("c1");',
      '-  });',
      '   afterAll(() => {});',
    ]),
    diffOf(
      'src/b.test.ts',
      ['+it("records the claim", () => {', '+  expect(submit(claim, user).id).toBe("c1");', '+});'],
      '@@ -0,0 +1,3 @@',
    ),
  ].join('\n');
  expect(found(moved)).toEqual([
    [
      'moved-test',
      'src/a.test.ts',
      10,
      'Looks like a test was moved because "records the claim" was removed here and the same test, word for word, was added in src/b.test.ts: say if it is not so.',
    ],
  ]);
});

test('better a move reported as a possible deletion than a deletion hidden', () => {
  // The same title added elsewhere, but it is another test.
  const sameName = [
    diffOf('src/a.test.ts', [
      '-  it("works", () => {',
      '-    expect(pay(order)).toBe(true);',
      '-  });',
      '   afterAll(() => {});',
    ]),
    diffOf('src/z.test.ts', ['+it("works", () => {', '+  expect(1).toBe(1);', '+});'], '@@ -0,0 +1,3 @@'),
  ].join('\n');
  expect(found(sameName)).toEqual([
    [
      'deleted-test',
      'src/a.test.ts',
      10,
      'Looks like a test was deleted because "works" was removed and the test of that name added in this change is not the same test: say if it is not so.',
    ],
  ]);

  // A test deleted and an unrelated new test added in the same part of the diff: not a rename.
  const beside = diffOf('src/a.test.ts', [
    '-  it("refuses a signed-out caller", () => {',
    '-    expect(() => submit(claim)).toThrow();',
    '-  });',
    '+  it("formats the date", () => {',
    '+    expect(format(day)).toBe("1 May");',
    '+  });',
  ]);
  expect(found(beside).map(([kind, , , text]) => [kind, (text as string).match(/"([^"]+)"/)?.[1]])).toEqual([
    ['deleted-test', 'refuses a signed-out caller'],
  ]);

  // A rename is reported as a deletion: the person says if it is not so.
  const renamed = diffOf('src/a.test.ts', [
    '-  it("refuses a signed out caller", () => {',
    '+  it("refuses a caller who is not signed in", () => {',
    '     expect(() => submit(claim)).toThrow();',
  ]);
  expect(found(renamed).map(([kind]) => kind)).toEqual(['deleted-test']);

  // The opening line of a test that stays, edited in place, is not a deletion.
  const edited = diffOf('src/a.test.ts', [
    '-  it("records the claim", () => {',
    '+  it("records the claim", async () => {',
    '     expect(submit(claim, user).id).toBe("c1");',
  ]);
  expect(found(edited)).toEqual([]);
});

test('assertions deleted from a test that stays are counted whatever else the hunk holds, and each surviving test is counted on its own', () => {
  const diff = [
    diffOf('src/a.test.ts', [
      '   it("records the claim", () => {',
      '     const result = submit(claim, user);',
      '-    expect(result.state).toBe("submitted");',
      '-    expect(audit.entries).toHaveLength(1);',
      '   });',
      '-  it("is moved away", () => {',
      '-    expect(moved()).toBe(true);',
      '-  });',
      '   it("lists claims", () => {',
      '-    expect(list()).toHaveLength(2);',
      '+    expect(list()).toBeDefined();',
      '   });',
      '+  it("a new test", () => {',
      '+    expect(a).toBe(1);',
      '+    expect(b).toBe(2);',
      '+  });',
    ]),
    diffOf(
      'src/b.test.ts',
      ['+it("is moved away", () => {', '+  expect(moved()).toBe(true);', '+});'],
      '@@ -0,0 +1,3 @@',
    ),
  ].join('\n');
  expect(found(diff).map(([kind, file, line]) => [kind, file, line])).toEqual([
    ['deleted-assertion', 'src/a.test.ts', 12],
    ['moved-test', 'src/a.test.ts', 13],
  ]);
  expect(found(diff)[0]?.[3]).toBe(
    'Looks like this test checks less than it did because 2 assertions were removed here and none were added: say if it is not so.',
  );
});

test('a skip is recognised whatever its first argument is and across a line break; fixme too; the earlier false alarms stay fixed', () => {
  const diff = diffOf('src/a.test.ts', [
    '+  it.skip(',
    '+    "title on the next line",',
    '+    () => {},',
    '+  );',
    '+  it.skip(TITLE, () => {});',
    '+  test.skip(true, "flaky on CI");',
    '+  test.fixme("broken", async () => {});',
    '+  test.fixme();',
    '+  describe.only(`suite one`, () => {});',
    // None of these is a test switched off.
    '+  const hint = "use it.skip(name) to switch a test off";',
    '+  // it.skip(TITLE, () => {});',
    '+  model.fit(data);',
    '+  await clf.fit(X, y);',
    '+  fit(X, y);',
    '+  expect(a).toBe(1); expect(b).toBe(2);',
  ]);
  expect(
    found(diff).map(([kind, , line, text]) => [kind, line, (text as string).match(/`([^`]+)`/)?.[1]]),
  ).toEqual([
    ['skipped', 10, 'it.skip'],
    ['skipped', 14, 'it.skip'],
    ['skipped', 15, 'test.skip'],
    ['skipped', 16, 'test.fixme'],
    ['skipped', 17, 'test.fixme'],
    ['only', 18, 'describe.only'],
  ]);
});

test('a deleted test whose title is on the line after the call is still named', () => {
  const diff = diffOf('src/a.test.ts', [
    '-  it(',
    '-    "refuses a signed-out caller",',
    '-    () => {',
    '-      expect(() => submit(claim)).toThrow();',
    '-    },',
    '-  );',
    '   afterAll(() => {});',
  ]);
  expect(found(diff).map(([kind, , , text]) => [kind, (text as string).match(/"([^"]+)"/)?.[1]])).toEqual([
    ['deleted-test', 'refuses a signed-out caller'],
  ]);
});

test('two assertions joined on one line are counted as two: nothing is said to check less', () => {
  const joined = diffOf('src/a.test.ts', [
    '   it("records the claim", () => {',
    '-    expect(result.id).toBe("c1");',
    '-    expect(result.state).toBe("submitted");',
    '+    expect(result.id).toBe("c1"); expect(result.state).toBe("submitted");',
    '   });',
  ]);
  expect(found(joined)).toEqual([]);
});

test('a test moved word for word into a block that is already skipped is said to be switched off, not only moved', () => {
  const removed = diffOf('src/a.test.ts', [
    '-  it("records the claim", () => {',
    '-    expect(submit(claim, user).id).toBe("c1");',
    '-  });',
    '   afterAll(() => {});',
  ]);
  const intoSkipped = [
    removed,
    diffOf(
      'src/b.test.ts',
      [
        ' describe.skip("later", () => {',
        '+  it("records the claim", () => {',
        '+    expect(submit(claim, user).id).toBe("c1");',
        '+  });',
        ' });',
      ],
      '@@ -1,2 +1,5 @@',
    ),
  ].join('\n');
  expect(found(intoSkipped)).toEqual([
    [
      'skipped',
      'src/a.test.ts',
      10,
      'Looks like a test was switched off because "records the claim" was removed here and the same test, word for word, was added in src/b.test.ts inside a block that is already switched off (`describe.skip`): say if it is not so.',
    ],
  ]);
  // A skipped block that has closed before the test is added does not hold it: that is a move.
  const afterSkipped = [
    removed,
    diffOf(
      'src/b.test.ts',
      [
        ' describe.skip("later", () => {',
        ' });',
        '+it("records the claim", () => {',
        '+  expect(submit(claim, user).id).toBe("c1");',
        '+});',
      ],
      '@@ -1,2 +1,5 @@',
    ),
  ].join('\n');
  expect(found(afterSkipped).map((c) => c[0])).toEqual(['moved-test']);
  // Into a file the runner does not pick up: no test was added anywhere, so it is a deletion.
  const intoNoTestFile = [
    removed,
    diffOf(
      'src/b.test.ts.bak',
      ['+it("records the claim", () => {', '+  expect(submit(claim, user).id).toBe("c1");', '+});'],
      '@@ -0,0 +1,3 @@',
    ),
  ].join('\n');
  expect(found(intoNoTestFile).map((c) => c[0])).toEqual(['deleted-test']);
});

test('a test moved under a block that is already skipped is said to be switched off even when its body was not indented again', () => {
  const removed = diffOf('src/a.test.ts', [
    '-it("records the claim", () => {',
    '-  expect(submit(claim, user).id).toBe("c1");',
    '-});',
    ' afterAll(() => {});',
  ]);
  const flush = [
    removed,
    diffOf(
      'src/b.test.ts',
      [
        ' describe.skip("later", () => {',
        '+it("records the claim", () => {',
        '+  expect(submit(claim, user).id).toBe("c1");',
        '+});',
        ' });',
      ],
      '@@ -1,2 +1,5 @@',
    ),
  ].join('\n');
  expect(found(flush).map((c) => [c[0], c[3]])).toEqual([
    [
      'skipped',
      'Looks like a test was switched off because "records the claim" was removed here and the same test, word for word, was added in src/b.test.ts inside a block that is already switched off (`describe.skip`): say if it is not so.',
    ],
  ]);
  // The block has closed, and another statement at the same indent stands between: a move.
  const after = [
    removed,
    diffOf(
      'src/b.test.ts',
      [
        ' describe.skip("later", () => {',
        ' });',
        ' const helper = make();',
        '+it("records the claim", () => {',
        '+  expect(submit(claim, user).id).toBe("c1");',
        '+});',
      ],
      '@@ -1,3 +1,6 @@',
    ),
  ].join('\n');
  expect(found(after).map((c) => c[0])).toEqual(['moved-test']);
  // A skipped test of one line above it encloses nothing.
  const beside = [
    removed,
    diffOf(
      'src/b.test.ts',
      [
        ' it.skip("something else", () => {});',
        '+it("records the claim", () => {',
        '+  expect(submit(claim, user).id).toBe("c1");',
        '+});',
      ],
      '@@ -1,1 +1,4 @@',
    ),
  ].join('\n');
  expect(found(beside).map((c) => c[0])).toEqual(['moved-test']);
});
