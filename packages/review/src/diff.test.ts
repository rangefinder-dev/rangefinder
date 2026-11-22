import { expect, test } from 'vitest';
import {
  MAX_DIFF_CHARS,
  MAX_DIFF_FILES,
  MAX_DIFF_LINES,
  MAX_HUNKS_PER_FILE,
  MAX_LINE_CHARS,
  parseDiff,
  parseUnifiedDiff,
} from './diff.js';
import { DUPLICATE_HELPER_DIFF, GIT_DIFF, SAMPLE_TEST_DIFF } from './fixtures/diffs.js';

const byPath = (text: string) => new Map(parseUnifiedDiff(text).map((f) => [f.path, f]));

test("the original's sample diff parses to one file with numbered added lines", () => {
  const files = parseUnifiedDiff(SAMPLE_TEST_DIFF);
  expect(files).toHaveLength(1);
  expect(files[0]).toMatchObject({
    path: 'services/loyalty/test/onboard.test.ts',
    status: 'modified',
    additions: 5,
    deletions: 0,
  });
  const hunk = files[0]?.hunks[0];
  expect(hunk).toMatchObject({
    oldStart: 10,
    newStart: 10,
    context: 'describe("OnboardServiceHandler", () => {',
  });
  expect(hunk?.lines.map((l) => l.newNumber)).toEqual([10, 11, 12, 13, 14]);
  expect(hunk?.lines[2]).toEqual({
    type: 'add',
    oldNumber: null,
    newNumber: 12,
    content: '    expect(res.status).toBe(200);',
  });
});

test('added, removed and context lines carry the right numbers on each side', () => {
  const file = byPath(GIT_DIFF).get('src/claims/submit.ts');
  expect(file).toMatchObject({
    status: 'modified',
    additions: 3,
    deletions: 1,
    binary: false,
    oldPath: null,
  });
  expect(file?.hunks).toHaveLength(2);
  expect(file?.hunks[0]?.lines.map((l) => [l.type, l.oldNumber, l.newNumber])).toEqual([
    ['ctx', 1, 1],
    ['ctx', 2, 2],
    ['del', 3, null],
    ['add', null, 3],
    ['add', null, 4],
    ['ctx', 4, 5],
    ['ctx', 5, 6],
  ]);
  expect(file?.hunks[1]?.lines.find((l) => l.type === 'add')).toMatchObject({ newNumber: 23 });
});

test('a rename keeps both paths, and its hunks belong to the new path', () => {
  const file = byPath(GIT_DIFF).get('src/claims/new-name.ts');
  expect(file).toMatchObject({
    status: 'renamed',
    oldPath: 'src/claims/old-name.ts',
    additions: 1,
    deletions: 1,
  });
});

test('a rename with no content change has no hunks', () => {
  const [file] = parseUnifiedDiff(
    ['diff --git a/a.ts b/lib/a.ts', 'similarity index 100%', 'rename from a.ts', 'rename to lib/a.ts'].join(
      '\n',
    ),
  );
  expect(file).toMatchObject({ path: 'lib/a.ts', oldPath: 'a.ts', status: 'renamed', hunks: [] });
});

test('a deleted file is reported under the path it had', () => {
  const file = byPath(GIT_DIFF).get('src/claims/legacy.ts');
  expect(file).toMatchObject({ status: 'deleted', additions: 0, deletions: 2 });
  expect(file?.hunks[0]?.lines.every((l) => l.newNumber === null)).toBe(true);
});

test('a new file is marked added, and a missing final newline is noted without becoming a line', () => {
  const file = byPath(GIT_DIFF).get('src/claims/submit.test.ts');
  expect(file).toMatchObject({ status: 'added', additions: 7, noNewlineAtEnd: true });
  expect(file?.hunks[0]?.lines).toHaveLength(7);
  expect(byPath(GIT_DIFF).get('src/claims/submit.ts')?.noNewlineAtEnd).toBe(false);
});

test('binary files are recognised in both forms git writes', () => {
  expect(byPath(GIT_DIFF).get('docs/flow.png')).toMatchObject({ binary: true, hunks: [], additions: 0 });
  const [patch] = parseUnifiedDiff(
    [
      'diff --git a/logo.png b/logo.png',
      'new file mode 100644',
      'GIT binary patch',
      'literal 12',
      'TcmZQzU|?imU|?ooU}9ioU|=u+0RR91',
      '',
      'literal 0',
      'HcmV?d00001',
    ].join('\n'),
  );
  expect(patch).toMatchObject({ path: 'logo.png', binary: true, status: 'added', hunks: [] });
});

test('CRLF line endings do not leak into paths or content', () => {
  const files = parseUnifiedDiff(GIT_DIFF.split('\n').join('\r\n'));
  expect(files.map((f) => f.path)).toEqual(parseUnifiedDiff(GIT_DIFF).map((f) => f.path));
  expect(files.flatMap((f) => f.hunks.flatMap((h) => h.lines)).some((l) => l.content.includes('\r'))).toBe(
    false,
  );
  expect(files[0]?.additions).toBe(3);
});

test.each([
  ['an empty string', ''],
  ['undefined', undefined],
  ['a number', 42],
  ['an object', { diff: 'x' }],
  ['prose', 'this is not a diff\nat all\n@@ nonsense @@\n+++ \n--- '],
  ['a hunk with no file', '@@ -1,2 +1,2 @@\n-a\n+b\n'],
  ['binary noise', '\u0000\u0001�\u0000diff --git\u0000'],
])('%s yields no files and does not throw', (_name, input) => {
  expect(parseDiff(input)).toEqual({ files: [], truncated: false });
});

test('half a diff still yields what could be read', () => {
  const files = parseUnifiedDiff('diff --git a/x.ts b/x.ts\n@@ -1,3 +1,3 @@\n-a\n+b');
  expect(files[0]).toMatchObject({ path: 'x.ts', additions: 1, deletions: 1 });
  expect(parseUnifiedDiff('diff --git')).toEqual([]);
  expect(parseUnifiedDiff('diff --git a/x.ts b/x.ts\n@@ -x,y +z @@\n+b')[0]?.hunks).toEqual([]);
});

test('a removed line that looks like a file header is still a removed line', () => {
  const [file] = parseUnifiedDiff(
    [
      'diff --git a/db/q.sql b/db/q.sql',
      '--- a/db/q.sql',
      '+++ b/db/q.sql',
      '@@ -1,3 +1,3 @@',
      ' select 1;',
      '--- old comment',
      '+++ new comment',
      ' select 2;',
    ].join('\n'),
  );
  expect(file?.path).toBe('db/q.sql');
  expect(file?.hunks[0]?.lines.map((l) => [l.type, l.content])).toEqual([
    ['ctx', 'select 1;'],
    ['del', '-- old comment'],
    ['add', '++ new comment'],
    ['ctx', 'select 2;'],
  ]);
});

test('a header-like line after a hunk cannot rename the file its hunks belong to', () => {
  const [file] = parseUnifiedDiff(
    ['diff --git a/safe.ts b/safe.ts', '@@ -1 +1 @@', '-a', '+b', '+++ b/src/auth/other.ts'].join('\n'),
  );
  expect(file?.path).toBe('safe.ts');
});

test('paths with spaces and quoted paths are read', () => {
  const files = parseUnifiedDiff(
    [
      'diff --git a/my docs/read me.md b/my docs/read me.md',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      'diff --git "a/caf\\303\\251/\\"x\\".txt" "b/caf\\303\\251/\\"x\\".txt"',
      '@@ -1 +1 @@',
      '-a',
      '+b',
    ].join('\n'),
  );
  expect(files.map((f) => f.path)).toEqual(['my docs/read me.md', 'café/"x".txt']);
});

test('control characters are removed from paths', () => {
  const [file] = parseUnifiedDiff(
    'diff --git a/a\u0007\u001b[31m.ts b/a\u0007\u001b[31m.ts\n@@ -1 +1 @@\n+x',
  );
  expect(file?.path).toBe('a[31m.ts');
});

test('a plain patch with no "diff --git" lines is read file by file', () => {
  const files = parseUnifiedDiff(
    [
      '--- a/one.ts\t2026-01-01',
      '+++ b/one.ts\t2026-01-02',
      '@@ -1 +1 @@',
      '-a',
      '+b',
      '--- a/two.ts',
      '+++ b/two.ts',
      '@@ -1 +1,2 @@',
      ' a',
      '+b',
    ].join('\n'),
  );
  expect(files.map((f) => [f.path, f.additions, f.deletions])).toEqual([
    ['one.ts', 1, 1],
    ['two.ts', 1, 0],
  ]);
});

test("the original's header-with-file-lines fixture parses as two added files", () => {
  const files = parseUnifiedDiff(DUPLICATE_HELPER_DIFF);
  expect(files.map((f) => [f.path, f.additions])).toEqual([
    ['src/a.ts', 3],
    ['src/b.ts', 3],
  ]);
});

test('a blank line inside a hunk is context, and a trailing one is not', () => {
  const [file] = parseUnifiedDiff('diff --git a/x.ts b/x.ts\n@@ -1,3 +1,4 @@\n a\n\n+b\n c\n\n');
  expect(file?.hunks[0]?.lines.map((l) => [l.type, l.newNumber])).toEqual([
    ['ctx', 1],
    ['ctx', 2],
    ['add', 3],
    ['ctx', 4],
  ]);
});

test('a 5 MB diff is cut at the limit, says so, and is read quickly', () => {
  const head = 'diff --git a/big.ts b/big.ts\n@@ -1,1 +1,400000 @@\n';
  const text = head + '+const value = 1;\n'.repeat(Math.ceil((5 * 1024 * 1024) / 18));
  expect(text.length).toBeGreaterThan(5 * 1024 * 1024);
  const started = performance.now();
  const parsed = parseDiff(text);
  expect(performance.now() - started).toBeLessThan(5_000);
  expect(parsed.truncated).toBe(true);
  expect(parsed.files).toHaveLength(1);
  expect(parsed.files[0]?.hunks[0]?.lines.length).toBe(MAX_DIFF_LINES);
  expect(parsed.files[0]?.additions).toBeLessThanOrEqual(MAX_DIFF_CHARS / 18);
});

test('one enormous line is cut, not kept whole', () => {
  const [file] = parseUnifiedDiff(`diff --git a/x.ts b/x.ts\n@@ -1 +1 @@\n+${'x'.repeat(1_000_000)}`);
  expect(file?.hunks[0]?.lines[0]?.content.length).toBe(MAX_LINE_CHARS);
});

test('too many files or hunks stop being collected, and the result says so', () => {
  const many = Array.from(
    { length: MAX_DIFF_FILES + 5 },
    (_, i) => `diff --git a/f${i}.ts b/f${i}.ts\n@@ -1 +1 @@\n+x`,
  );
  const files = parseDiff(many.join('\n'));
  expect(files.files).toHaveLength(MAX_DIFF_FILES);
  expect(files.truncated).toBe(true);

  const hunks = parseDiff(`diff --git a/x.ts b/x.ts\n${'@@ -1 +1 @@\n+x\n'.repeat(MAX_HUNKS_PER_FILE + 3)}`);
  expect(hunks.files[0]?.hunks).toHaveLength(MAX_HUNKS_PER_FILE);
  expect(hunks.truncated).toBe(true);
});
