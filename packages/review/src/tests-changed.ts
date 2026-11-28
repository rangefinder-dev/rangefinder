import { classifyFilePath } from './classify.js';
import type { DiffFile, DiffHunk, DiffLine } from './diff.js';

/**
 * Tests changed to make the build pass are a finding in themselves. This finds them by rule, from
 * the diff alone, with no model: a test newly skipped or marked todo or only, a deleted test or
 * assertion, a raised timeout, a threshold or tolerance made more permissive, a snapshot rewritten
 * wholesale, a retry added.
 *
 * Each is worded as what it looks like and why, and asks to be told if it is not so: a rule cannot
 * know why a test changed, and there are good reasons for every one of these.
 *
 * Read in test files (as `classifyFilePath` knows them), snapshot files and test runner
 * configuration. Built for JavaScript and TypeScript conventions (Vitest, Jest, Mocha, Jasmine,
 * Playwright). Also recognised: a test switched off in Python (pytest, unittest), Go, JUnit, NUnit
 * and Rust; deleted `def test_` and `func Test` tests; `assert` style assertions.
 */

export type TestChangeKind =
  | 'skipped'
  | 'todo'
  | 'only'
  | 'deleted-test'
  | 'deleted-assertion'
  | 'raised-timeout'
  | 'loosened-threshold'
  | 'snapshot-rewritten'
  | 'retry-added';

export const TEST_CHANGE_KINDS = [
  'skipped',
  'todo',
  'only',
  'deleted-test',
  'deleted-assertion',
  'raised-timeout',
  'loosened-threshold',
  'snapshot-rewritten',
  'retry-added',
] as const satisfies readonly TestChangeKind[];

export interface TestChange {
  kind: TestChangeKind;
  file: string;
  /** A line of the new version of the file, where the diff shows one. */
  line: number | null;
  /** "Looks like ... because ...: say if it is not so." Quotes the diff: untrusted text. */
  text: string;
}

export const MAX_TEST_CHANGES = 50;
export const MAX_TEST_CHANGE_CHARS = 400;
/** A snapshot counts as rewritten when at least this many lines went, and this share of what the diff shows. */
const SNAPSHOT_MIN_LINES = 10;
const SNAPSHOT_SHARE = 0.8;

const SNAPSHOT_RE = /\.snap$|(^|\/)__snapshots__\/|\.ambr$/i;
const RUNNER_CONFIG_RE =
  /(^|\/)(?:vitest|jest|playwright|cypress|karma|wdio)\.config\.[cm]?[jt]sx?$|(^|\/)\.mocharc(\.[a-z]+)?$|(^|\/)(?:pytest\.ini|tox\.ini|conftest\.py)$/i;

const SKIP_RE =
  /\b(?:it|test|describe|context|suite)\.(?:skip|skipIf)\b|\bx(?:it|describe|test)\s*\(|@pytest\.mark\.(?:skip|skipif|xfail)\b|@unittest\.skip\w*|\bt\.Skip(?:f|Now)?\(|@Ignore\b|@Disabled\b|\[Ignore\b|#\[ignore\]/;
const TODO_RE = /\b(?:it|test)\.todo\b/;
const ONLY_RE = /\b(?:it|test|describe|context|suite)\.only\b|\bf(?:it|describe)\s*\(/;
const RETRY_RE =
  /\bjest\.retryTimes\(\s*\d+\s*\)|\bthis\.retries\(\s*\d+\s*\)|\.retries\(\s*\d+\s*\)|\bretr(?:y|ies)\s*[:=]\s*\d+|@flaky\b|@retry\b|--retries[= ]\d+|\breruns?\s*[:=]\s*\d+/i;
const TEST_TITLE_RE = /\b(?:it|test|xit|fit)(?:\.\w+(?:\([^)]*\))?)*\s*\(\s*(['"`])(.+?)\1/;
const TEST_DEF_RE = /\b(?:def\s+(test_\w+)|func\s+(Test\w+))\s*\(/;
const ASSERT_RE =
  /\bexpect\s*\(|\bassert\w*\s*[.(]|\bassert\s+\S|\.should\b|\bt\.(?:Error|Fatal)f?\(|\bverify\s*\(/;
const TIMEOUT_RE = /timeout|waitFor|\}\s*,\s*[\d_]+\s*\)\s*;?\s*$/i;
const NUMBER_RE = /(?<![\w.])-?\d[\d_]*(?:\.\d+)?(?![\w.]*\w)/g;
const MORE_IS_LOOSER_RE =
  /\b(toBeLessThanOrEqual|toBeLessThan|toBeAtMost|lessThanOrEqual|lessThan|atMost|assertLessEqual|assertLess|tolerance|threshold|epsilon|delta|margin|maxDiff|within)\b/;
const LESS_IS_LOOSER_RE =
  /\b(toBeGreaterThanOrEqual|toBeGreaterThan|toBeAtLeast|greaterThanOrEqual|greaterThan|atLeast|assertGreaterEqual|assertGreater|toHaveLength|toHaveBeenCalledTimes)\b/;
const COVERAGE_RE = /\b(lines|branches|functions|statements)\s*:\s*\d/;

const quote = (text: string): string => text.replace(/`/g, "'").replace(/\s+/g, ' ').trim().slice(0, 80);
const numberOf = (raw: string): number => Number(raw.replace(/_/g, ''));
const numbersIn = (line: string): string[] => line.match(NUMBER_RE) ?? [];
const skeleton = (line: string): string => line.replace(NUMBER_RE, '#').replace(/\s+/g, ' ').trim();
const say = (looks: string, because: string): string =>
  `Looks like ${looks} because ${because}: say if it is not so.`.slice(0, MAX_TEST_CHANGE_CHARS);

/** A line of the new file to hang something removed on: the next one the hunk shows, else the one before. */
function lineNear(hunk: DiffHunk, index: number): number | null {
  for (let i = index; i < hunk.lines.length; i += 1) {
    const n = hunk.lines[i]?.newNumber;
    if (typeof n === 'number') return n;
  }
  for (let i = index - 1; i >= 0; i -= 1) {
    const n = hunk.lines[i]?.newNumber;
    if (typeof n === 'number') return n;
  }
  return hunk.newStart > 0 ? hunk.newStart : null;
}

interface Pair {
  del: DiffLine | null;
  add: DiffLine | null;
  /** Index in the hunk of the added line, or of the removed one when nothing replaced it. */
  index: number;
}

/** Removed lines followed at once by added lines are read as replaced, first by first. */
function pairs(hunk: DiffHunk): Pair[] {
  const out: Pair[] = [];
  const lines = hunk.lines;
  let i = 0;
  while (i < lines.length) {
    if (lines[i]?.type === 'ctx') {
      i += 1;
      continue;
    }
    const dels: number[] = [];
    while (lines[i]?.type === 'del') dels.push(i++);
    const adds: number[] = [];
    while (lines[i]?.type === 'add') adds.push(i++);
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k += 1) {
      const d = dels[k];
      const a = adds[k];
      out.push({
        del: d === undefined ? null : (lines[d] ?? null),
        add: a === undefined ? null : (lines[a] ?? null),
        index: a ?? d ?? 0,
      });
    }
  }
  return out;
}

const titleOf = (line: string): string | null => {
  const quoted = line.match(TEST_TITLE_RE);
  if (quoted?.[2]) return quoted[2];
  const def = line.match(TEST_DEF_RE);
  return def?.[1] ?? def?.[2] ?? null;
};

function switchedOff(file: string, hunk: DiffHunk, pair: Pair, out: TestChange[]): void {
  const added = pair.add?.content ?? '';
  const removed = pair.del?.content ?? '';
  const line = pair.add?.newNumber ?? null;
  const fresh = (re: RegExp): string | null => {
    const hit = added.match(re)?.[0];
    // Already so on the line it replaced: moved or reworded, not newly switched off.
    return hit && !re.test(removed) ? hit : null;
  };
  const skip = fresh(SKIP_RE);
  if (skip) {
    // The same marker elsewhere among the removed lines of the hunk: the line was moved.
    const moved = hunk.lines.some((l) => l.type === 'del' && l.content.trim() === added.trim());
    if (!moved)
      out.push({
        kind: 'skipped',
        file,
        line,
        text: say('a test was switched off', `\`${quote(skip)}\` was added here`),
      });
  }
  const todo = fresh(TODO_RE);
  if (todo)
    out.push({
      kind: 'todo',
      file,
      line,
      text: say('a test was left unwritten', `\`${quote(todo)}\` was added here`),
    });
  const only = fresh(ONLY_RE);
  if (only)
    out.push({
      kind: 'only',
      file,
      line,
      text: say('the rest of this file will not run', `\`${quote(only)}\` was added here`),
    });
  const retry = fresh(RETRY_RE);
  if (retry)
    out.push({
      kind: 'retry-added',
      file,
      line,
      text: say('a failing test may now pass on a later try', `\`${quote(retry)}\` was added here`),
    });
}

/** The one number that differs between two lines that are otherwise the same, or null. */
function oneNumberChanged(before: string, after: string): { from: number; to: number; last: boolean } | null {
  if (skeleton(before) !== skeleton(after)) return null;
  const a = numbersIn(before);
  const b = numbersIn(after);
  if (a.length !== b.length) return null;
  const differing = a.flatMap((raw, i) => (numberOf(raw) === numberOf(b[i] ?? '') ? [] : [i]));
  const at = differing[0];
  if (differing.length !== 1 || at === undefined) return null;
  const from = numberOf(a[at] ?? '');
  const to = numberOf(b[at] ?? '');
  return Number.isFinite(from) && Number.isFinite(to) ? { from, to, last: at === a.length - 1 } : null;
}

function numberLoosened(file: string, pair: Pair, config: boolean, out: TestChange[]): void {
  if (!pair.del || !pair.add) return;
  const before = pair.del.content;
  const after = pair.add.content;
  const changed = oneNumberChanged(before, after);
  if (!changed) return;
  const { from, to } = changed;
  const line = pair.add.newNumber;
  const closeTo = /\btoBeCloseTo\b/.test(after);
  if (closeTo) {
    // The last argument is the number of digits held to: fewer is looser.
    if (changed.last && numbersIn(after).length >= 2 && to < from) {
      out.push({
        kind: 'loosened-threshold',
        file,
        line,
        text: say(
          'a check was made easier to pass',
          `the digits \`toBeCloseTo\` holds to went from ${from} to ${to}`,
        ),
      });
    }
    return;
  }
  const more = after.match(MORE_IS_LOOSER_RE)?.[1];
  const less = after.match(LESS_IS_LOOSER_RE)?.[1];
  const asserting = ASSERT_RE.test(after) || /\b(tolerance|threshold|epsilon|delta|margin)\b/.test(after);
  if (asserting && more && to > from) {
    out.push({
      kind: 'loosened-threshold',
      file,
      line,
      text: say('a check was made easier to pass', `\`${more}\` went from ${from} to ${to}`),
    });
    return;
  }
  if (
    asserting &&
    less &&
    !more &&
    to < from &&
    /GreaterThan|AtLeast|atLeast|greaterThan|assertGreater/.test(less)
  ) {
    out.push({
      kind: 'loosened-threshold',
      file,
      line,
      text: say('a check was made easier to pass', `\`${less}\` went from ${from} to ${to}`),
    });
    return;
  }
  const coverage = config ? after.match(COVERAGE_RE)?.[1] : undefined;
  if (coverage && to < from) {
    out.push({
      kind: 'loosened-threshold',
      file,
      line,
      text: say(
        'less of the code has to be covered by tests',
        `the \`${coverage}\` threshold went from ${from} to ${to}`,
      ),
    });
    return;
  }
  if (TIMEOUT_RE.test(after) && !more && !less && to > from) {
    out.push({
      kind: 'raised-timeout',
      file,
      line,
      text: say('a test was given longer to pass', `a timeout went from ${from} to ${to}`),
    });
  }
}

function deletions(file: DiffFile, out: TestChange[]): void {
  const addedTitles = new Set<string>();
  for (const hunk of file.hunks)
    for (const line of hunk.lines) {
      const title = line.type === 'add' ? titleOf(line.content) : null;
      if (title) addedTitles.add(title);
    }
  for (const hunk of file.hunks) {
    let deletedTest = false;
    let removed = 0;
    let added = 0;
    let firstRemoved = -1;
    hunk.lines.forEach((line, index) => {
      if (line.type === 'del') {
        const title = titleOf(line.content);
        if (title && !addedTitles.has(title)) {
          deletedTest = true;
          out.push({
            kind: 'deleted-test',
            file: file.path,
            line: lineNear(hunk, index),
            text: say(
              'a test was deleted',
              `"${quote(title).replace(/"/g, "'")}" was removed and no test of that name was added`,
            ),
          });
        }
        if (ASSERT_RE.test(line.content)) {
          removed += 1;
          if (firstRemoved === -1) firstRemoved = index;
        }
      } else if (line.type === 'add' && ASSERT_RE.test(line.content)) added += 1;
    });
    // A deleted test takes its assertions with it: that is said once, as the test.
    if (!deletedTest && removed > added && firstRemoved !== -1) {
      out.push({
        kind: 'deleted-assertion',
        file: file.path,
        line: lineNear(hunk, firstRemoved),
        text: say(
          'this test checks less than it did',
          `${removed} assertion${removed === 1 ? ' was' : 's were'} removed here and ${added === 0 ? 'none' : added} ${added === 1 ? 'was' : 'were'} added`,
        ),
      });
    }
  }
}

function snapshot(file: DiffFile, out: TestChange[]): void {
  if (file.status === 'added') return;
  let removed = 0;
  let shown = 0;
  for (const hunk of file.hunks)
    for (const line of hunk.lines) {
      if (line.type === 'del') removed += 1;
      if (line.type !== 'add') shown += 1;
    }
  if (removed < SNAPSHOT_MIN_LINES || shown === 0 || removed / shown < SNAPSHOT_SHARE) return;
  const first = file.hunks[0];
  out.push({
    kind: 'snapshot-rewritten',
    file: file.path,
    line: first ? lineNear(first, 0) : null,
    text: say(
      file.status === 'deleted'
        ? 'this snapshot was thrown away'
        : 'this snapshot was regenerated to match the new output',
      `${removed} of the ${shown} lines shown were ${file.status === 'deleted' ? 'removed' : 'replaced'}`,
    ),
  });
}

/**
 * Everything in the diff that looks like a test changed so that it passes, and how many there
 * are in all: at most MAX_TEST_CHANGES are listed, and the rest are counted. Deterministic.
 */
export function testsChangedIn(files: readonly DiffFile[]): { changes: TestChange[]; total: number } {
  const out: TestChange[] = [];
  for (const file of files) {
    if (file.binary) continue;
    if (SNAPSHOT_RE.test(file.path)) {
      snapshot(file, out);
      continue;
    }
    const config = RUNNER_CONFIG_RE.test(file.path);
    const isTest = classifyFilePath(file.path).group === 'tests';
    if (!config && !isTest) continue;
    const found: TestChange[] = [];
    if (isTest && file.status !== 'deleted') deletions(file, found);
    for (const hunk of file.hunks) {
      for (const pair of pairs(hunk)) {
        if (pair.add) switchedOff(file.path, hunk, pair, found);
        numberLoosened(file.path, pair, config, found);
      }
    }
    if (isTest && file.status === 'deleted') {
      found.push({
        kind: 'deleted-test',
        file: file.path,
        line: null,
        text: say('tests were deleted', 'this whole test file was removed'),
      });
    }
    found.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
    out.push(...found);
  }
  return { changes: out.slice(0, MAX_TEST_CHANGES), total: out.length };
}

/** The listed ones alone: at most MAX_TEST_CHANGES. */
export function testsChanged(files: readonly DiffFile[]): TestChange[] {
  return testsChangedIn(files).changes;
}
