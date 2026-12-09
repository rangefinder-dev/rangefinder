import { expect, test } from 'vitest';
import { parseDiff } from './diff.js';
import { SLICE } from './fixtures/context.js';
import { reviewDiff } from './review.js';
import { MAX_SUPPRESSIONS, suppressionsIn } from './suppressions-added.js';

// A lint rule, a type check or a static-analysis warning switched off in the change: a way to make
// the build pass without fixing what it said. Found by rule, from the added lines of the diff.

const diffOf = (path: string, hunk: string[], header = '@@ -10,4 +10,5 @@'): string =>
  [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, header, ...hunk].join('\n');
const found = (diff: string) =>
  suppressionsIn(parseDiff(diff).files).found.map((s) => [s.kind, s.file, s.line, s.rule]);

test('a lint, type or static-analysis suppression added in the change is pointed out, with its file, line and rule', () => {
  const diff = diffOf('src/a.ts', [
    '   const a = 1;',
    '+  // eslint-disable-next-line @typescript-eslint/no-explicit-any',
    '+  const b: any = a;',
    '+  // biome-ignore lint/suspicious/noExplicitAny: legacy',
    '+  // @ts-ignore',
    '+  // @ts-expect-error: the library types are wrong',
    '+  /* eslint-disable */',
  ]);
  expect(found(diff)).toEqual([
    ['eslint', 'src/a.ts', 11, '@typescript-eslint/no-explicit-any'],
    ['biome', 'src/a.ts', 13, 'lint/suspicious/noExplicitAny'],
    ['typescript', 'src/a.ts', 14, '@ts-ignore'],
    ['typescript', 'src/a.ts', 15, '@ts-expect-error'],
    ['eslint', 'src/a.ts', 16, null],
  ]);
});

test('the other languages: Python, Java, Go, C#, Rust and Ruby', () => {
  expect(
    found(
      diffOf('app/a.py', ['+x = f()  # noqa: E501', '+y = g()  # type: ignore', '+# pylint: disable=foo']),
    ),
  ).toEqual([
    ['python', 'app/a.py', 10, 'E501'],
    ['python', 'app/a.py', 11, 'type: ignore'],
    ['python', 'app/a.py', 12, 'foo'],
  ]);
  expect(found(diffOf('A.java', ['+@SuppressWarnings("unchecked")', '+int x = 1; // NOSONAR']))).toEqual([
    ['java', 'A.java', 10, 'unchecked'],
    ['sonar', 'A.java', 11, null],
  ]);
  expect(found(diffOf('a.go', ['+//nolint:errcheck']))).toEqual([['go', 'a.go', 10, 'errcheck']]);
  expect(found(diffOf('A.cs', ['+#pragma warning disable CS0168']))).toEqual([
    ['csharp', 'A.cs', 10, 'CS0168'],
  ]);
  expect(found(diffOf('a.rs', ['+#[allow(dead_code)]']))).toEqual([['rust', 'a.rs', 10, 'dead_code']]);
  expect(found(diffOf('a.rb', ['+x = 1 # rubocop:disable Style/Foo']))).toEqual([
    ['ruby', 'a.rb', 10, 'Style/Foo'],
  ]);
});

test('only an added line counts: a suppression removed, or already there, is not pointed out', () => {
  const diff = diffOf('src/a.ts', [
    '-  // eslint-disable-next-line no-console',
    '   // @ts-ignore',
    '+  const fixed = 1;',
  ]);
  expect(found(diff)).toEqual([]);
});

test('words that only contain one of the marks are not suppressions, and documents are not read', () => {
  expect(
    found(diffOf('src/a.ts', ['+  const eslintDisabled = true;', '+  // the noqa_list is empty'])),
  ).toEqual([]);
  expect(found(diffOf('docs/lint.md', ['+Use `eslint-disable-next-line` sparingly.']))).toEqual([]);
});

test('a long run of them is listed up to a bound and the rest counted, and a long line is read in linear time', () => {
  const many = Array.from({ length: MAX_SUPPRESSIONS + 5 }, () => '+// @ts-ignore');
  const result = suppressionsIn(parseDiff(diffOf('src/a.ts', many, '@@ -1,1 +1,60 @@')).files);
  expect(result.found).toHaveLength(MAX_SUPPRESSIONS);
  expect(result.total).toBe(MAX_SUPPRESSIONS + 5);
  const started = Date.now();
  suppressionsIn(parseDiff(diffOf('src/a.ts', [`+${'eslint-disable '.repeat(130)}`])).files);
  expect(Date.now() - started).toBeLessThan(500);
});

const pullRequest = { title: 'CLAIM-11 change', body: '', number: 7, headSha: 'a'.repeat(40) };
const route = (tier: 'low' | 'medium' | 'high' | null) => ({
  tier,
  taskKey: tier === null ? null : 'CLAIM-11',
  reviewer: null,
  reviewerMissing: false,
  cannotTell: false,
  lines: ['x'],
});
const TWO = diffOf('src/a.ts', [
  '+  // @ts-ignore',
  '+  // eslint-disable-next-line no-console',
  '+  console.log(1);',
]);

test('review raises one finding for each file at the tier’s severity, by rule, with no model call spent on it', async () => {
  for (const [tier, risk] of [
    ['high', 'high'],
    ['medium', 'medium'],
    ['low', 'low'],
    [null, 'medium'],
  ] as const) {
    const result = await reviewDiff({
      diff: TWO,
      pullRequest,
      slice: SLICE,
      agent: null,
      route: route(tier),
    });
    const hits = result.findings.filter((f) => f.title.startsWith('A rule was switched off'));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ risk, lens: 'standards', file: 'src/a.ts' });
    expect(hits[0]?.title).toBe('A rule was switched off in src/a.ts');
    expect(hits[0]?.body).toContain('line 10: @ts-ignore');
    expect(hits[0]?.body).toContain('line 11: eslint-disable-next-line, rule no-console');
    expect(hits[0]?.action).toMatch(/fix what the rule said/);
    expect(result.modelPass.status).toBe('skipped');
  }
});

test('a change with no suppression raises nothing', async () => {
  const diff = diffOf('src/a.ts', ['+  const a = 1;']);
  const result = await reviewDiff({ diff, pullRequest, slice: SLICE, agent: null });
  expect(result.findings.some((f) => f.title.startsWith('A rule was switched off'))).toBe(false);
});

test('a long line of spaces after any mark is read in linear time, never a quadratic search', () => {
  const marks = [
    '// eslint-disable',
    '// biome-ignore',
    '// @ts-ignore',
    '# noqa:',
    '# type:',
    '# pylint: disable=',
    '# nosec',
    '@SuppressWarnings(',
    '@SuppressWarnings({',
    '// NOSONAR',
    '// nolint:',
    '#pragma warning disable',
    '[SuppressMessage(',
    '#[allow(',
    '# rubocop:disable',
    '#',
    '#   #',
  ];
  const lines = marks.flatMap((mark) => Array.from({ length: 60 }, () => `+${mark}${' '.repeat(2000)}`));
  const many = Array.from({ length: 1000 }, () => `+@SuppressWarnings(${' '.repeat(2000)}`);
  const started = Date.now();
  suppressionsIn(parseDiff(diffOf('src/A.java', [...lines, ...many], '@@ -1,1 +1,2000 @@')).files);
  expect(Date.now() - started).toBeLessThan(1500);
});
