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

/**
 * A call to a test function: at the start of a statement, with a string title. So a ".skip(" in a
 * string or a comment is not one, and neither is a method that happens to be called "fit"
 * (`model.fit(data)`, `clf.fit(X, y)`). Group 1 is the function, 2 its modifiers, 4 the title.
 */
const TEST_CALL_RE =
  /^\s*(?:await\s+|return\s+)?(it|test|describe|context|suite|xit|xtest|xdescribe|xcontext|fit|fdescribe|fcontext)((?:\.\w+(?:\([^()]*\))?)*)\s*\(\s*(['"`])(.*?)\3/;
/** A test switched off in another language's way: only at the start of a line. */
const OTHER_SKIP_RE =
  /^\s*(?:@pytest\.mark\.(?:skip|skipif|xfail)\b|@unittest\.skip\w*|t\.Skip(?:f|Now)?\(|@Ignore\b|@Disabled\b|\[Ignore\b|#\[ignore\])/;
const RETRY_RE =
  /\bjest\.retryTimes\(\s*\d+\s*\)|\bthis\.retries\(\s*\d+\s*\)|\.retries\(\s*\d+\s*\)|\bretr(?:y|ies)\s*[:=]\s*\d+|@flaky\b|@retry\b|--retries[= ]\d+|\breruns?\s*[:=]\s*\d+/i;
const TEST_DEF_RE = /^\s*(?:async\s+)?def\s+(test_\w+)\s*\(|^\s*func\s+(Test\w+)\s*\(/;
const ASSERT_RE =
  /\bexpect\s*\(|\bassert\w*\s*[.(]|\bassert\s+\S|\.should\b|\bt\.(?:Error|Fatal)f?\(|\bverify\s*\(/;
const ASSERT_ALL_RE = new RegExp(ASSERT_RE.source, 'g');
/** How many assertions a line holds: two joined on one line are two. */
const assertionsIn = (line: string): number => line.match(ASSERT_ALL_RE)?.length ?? 0;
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

/**
 * For each line of a hunk, a line of the new file to hang something removed on: the next one the
 * hunk shows, else the one before. Worked out once for the hunk, in one pass each way.
 */
function linesNear(hunk: DiffHunk): Array<number | null> {
  const near: Array<number | null> = new Array(hunk.lines.length).fill(null);
  let next: number | null = null;
  for (let i = hunk.lines.length - 1; i >= 0; i -= 1) {
    const n = hunk.lines[i]?.newNumber;
    if (typeof n === 'number') next = n;
    near[i] = next;
  }
  let before: number | null = hunk.newStart > 0 ? hunk.newStart : null;
  for (let i = 0; i < hunk.lines.length; i += 1) {
    const n = hunk.lines[i]?.newNumber;
    if (typeof n === 'number') before = n;
    else if (near[i] === null) near[i] = before;
  }
  return near;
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

const TEST_BASES = new Set(['it', 'test', 'xit', 'xtest', 'fit']);

/** The name of the test a line starts, when it starts one. */
const titleOf = (line: string): string | null => {
  const call = line.match(TEST_CALL_RE);
  if (call?.[4] && TEST_BASES.has(call[1] ?? '')) return call[4];
  const def = line.match(TEST_DEF_RE);
  return def?.[1] ?? def?.[2] ?? null;
};

type Off = { kind: 'skipped' | 'todo' | 'only'; marker: string; looks: string };

/** Whether a line starts a test that is switched off, unwritten or run alone, and by what. */
function offOf(line: string): Off | null {
  const call = line.match(TEST_CALL_RE);
  if (!call) {
    const other = line.match(OTHER_SKIP_RE)?.[0];
    return other ? { kind: 'skipped', marker: other.trim(), looks: 'a test was switched off' } : null;
  }
  const base = call[1] ?? '';
  const modifiers = (call[2] ?? '').match(/\.\w+(?:\([^()]*\))?/g) ?? [];
  let chain = base;
  for (const modifier of modifiers) {
    chain += modifier;
    const name = modifier.slice(1).replace(/\(.*$/, '');
    if (name === 'todo') return { kind: 'todo', marker: chain, looks: 'a test was left unwritten' };
    if (name === 'only') return { kind: 'only', marker: chain, looks: 'the rest of this file will not run' };
    if (name === 'skip') return { kind: 'skipped', marker: chain, looks: 'a test was switched off' };
    if (name === 'skipIf' || name === 'runIf')
      return { kind: 'skipped', marker: chain, looks: 'a test may be switched off' };
    if (name === 'fails' || name === 'failing')
      return { kind: 'skipped', marker: chain, looks: 'a test is now expected to fail' };
  }
  if (base.startsWith('x')) return { kind: 'skipped', marker: `${base}(`, looks: 'a test was switched off' };
  if (base.startsWith('f') && base !== 'fit')
    return { kind: 'only', marker: `${base}(`, looks: 'the rest of this file will not run' };
  if (base === 'fit') return { kind: 'only', marker: 'fit(', looks: 'the rest of this file will not run' };
  return null;
}

function switchedOff(file: string, removedHere: ReadonlySet<string>, pair: Pair, out: TestChange[]): void {
  const added = pair.add?.content ?? '';
  const removed = pair.del?.content ?? '';
  const line = pair.add?.newNumber ?? null;
  const off = offOf(added);
  // Already so on the line it replaced, or the very same line removed elsewhere in the hunk:
  // reworded or moved, not newly switched off.
  if (off && offOf(removed)?.kind !== off.kind && !removedHere.has(added.trim())) {
    out.push({ kind: off.kind, file, line, text: say(off.looks, `\`${quote(off.marker)}\` was added here`) });
  }
  const retry = added.match(RETRY_RE)?.[0];
  if (retry && !RETRY_RE.test(removed)) {
    out.push({
      kind: 'retry-added',
      file,
      line,
      text: say('a failing test may now pass on a later try', `\`${quote(retry)}\` was added here`),
    });
  }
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

/**
 * Tests and assertions that went. `addedAnywhere`: the names of every test the change adds, in
 * any file: a test whose name is added elsewhere was moved, not deleted. A removed name with a
 * new name added in the same part of the diff was renamed. Neither is pointed out.
 */
function deletions(file: DiffFile, addedAnywhere: ReadonlySet<string>, out: TestChange[]): void {
  const removedInFile = new Set<string>();
  for (const hunk of file.hunks)
    for (const line of hunk.lines) {
      const title = line.type === 'del' ? titleOf(line.content) : null;
      if (title) removedInFile.add(title);
    }
  for (const hunk of file.hunks) {
    const near = linesNear(hunk);
    const gone: Array<{ title: string; index: number }> = [];
    let renamedTo = 0;
    let movedOut = false;
    let removed = 0;
    let added = 0;
    let firstRemoved = -1;
    hunk.lines.forEach((line, index) => {
      if (line.type === 'ctx') return;
      const title = titleOf(line.content);
      const asserts = assertionsIn(line.content);
      if (line.type === 'del') {
        if (title) {
          if (addedAnywhere.has(title)) movedOut = true;
          else gone.push({ title, index });
        }
        if (asserts > 0) {
          removed += asserts;
          if (firstRemoved === -1) firstRemoved = index;
        }
      } else {
        // A name the file did not have before, added where one went: a rename.
        if (title && !removedInFile.has(title)) renamedTo += 1;
        added += asserts;
      }
    });
    const deleted = gone.slice(Math.min(renamedTo, gone.length));
    for (const { title, index } of deleted) {
      out.push({
        kind: 'deleted-test',
        file: file.path,
        line: near[index] ?? null,
        text: say(
          'a test was deleted',
          `"${quote(title).replace(/"/g, "'")}" was removed and no test of that name was added`,
        ),
      });
    }
    // A deleted test takes its assertions with it, and a moved one carries them elsewhere: that
    // is said once, as the test, or not at all.
    if (deleted.length === 0 && !movedOut && removed > added && firstRemoved !== -1) {
      out.push({
        kind: 'deleted-assertion',
        file: file.path,
        line: near[firstRemoved] ?? null,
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
    line: first ? (linesNear(first)[0] ?? null) : null,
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
  const isTestFile = (file: DiffFile): boolean =>
    !file.binary && !SNAPSHOT_RE.test(file.path) && classifyFilePath(file.path).group === 'tests';
  // Every test name the change adds, in any test file: one pass, so that a moved test is known.
  const addedAnywhere = new Set<string>();
  for (const file of files) {
    if (!isTestFile(file)) continue;
    for (const hunk of file.hunks)
      for (const line of hunk.lines) {
        const title = line.type === 'add' ? titleOf(line.content) : null;
        if (title) addedAnywhere.add(title);
      }
  }
  for (const file of files) {
    if (file.binary) continue;
    if (SNAPSHOT_RE.test(file.path)) {
      snapshot(file, out);
      continue;
    }
    const config = RUNNER_CONFIG_RE.test(file.path);
    const isTest = isTestFile(file);
    if (!config && !isTest) continue;
    const found: TestChange[] = [];
    if (isTest && file.status !== 'deleted') deletions(file, addedAnywhere, found);
    for (const hunk of file.hunks) {
      const removedHere = new Set<string>();
      for (const line of hunk.lines) if (line.type === 'del') removedHere.add(line.content.trim());
      for (const pair of pairs(hunk)) {
        if (pair.add) switchedOff(file.path, removedHere, pair, found);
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
