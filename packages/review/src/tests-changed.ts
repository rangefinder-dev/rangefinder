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
  | 'moved-test'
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
  'moved-test',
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
  /**
   * The names of the test this change is in, as far as the diff shows them: its own title and the
   * title of the block it sits in. Used to tell whether it names an example of the slice. Never
   * stored (the record keeps the four fields above) and never shown. Left out where the diff does
   * not show the test's name: nothing is guessed.
   */
  testName?: string;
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
/**
 * The same call whatever its first argument is, and when the line ends at the bracket: for a
 * modifier that switches a test off (`it.skip(TITLE, ...)`, `test.skip(true, "flaky")`, a title on
 * the next line). Group 1 is the function, 2 its modifiers, 3 what follows the bracket.
 */
const TEST_OPEN_RE =
  /^\s*(?:await\s+|return\s+)?(it|test|describe|context|suite|xit|xtest|xdescribe|xcontext|fit|fdescribe|fcontext)((?:\.\w+(?:\([^()]*\))?)*)\s*\(\s*(.?)/;
/** A title alone at the start of a line: the line after a call that broke at its bracket. */
const TITLE_LINE_RE = /^\s*(['"`])(.*?)\1/;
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

/** The name of the test a line starts, when it starts one. `next`: the line after, for a title put there. */
const titleOf = (line: string, next?: string): string | null => {
  const call = line.match(TEST_CALL_RE);
  if (call?.[4] && TEST_BASES.has(call[1] ?? '')) return call[4];
  const open = line.match(TEST_OPEN_RE);
  if (open && open[3] === '' && TEST_BASES.has(open[1] ?? '') && next !== undefined) {
    const title = next.match(TITLE_LINE_RE)?.[2];
    if (title) return title;
  }
  const def = line.match(TEST_DEF_RE);
  return def?.[1] ?? def?.[2] ?? null;
};

/** How many lines above a change are read for the name of its test, and how long a line may be to be read. */
const MAX_NAME_LOOKBACK = 40;
const MAX_NAME_LINE_CHARS = 500;
/** The most characters of test names kept on one change. */
const MAX_TEST_NAME_CHARS = 2_000;
const SUITE_BASES = new Set([
  'describe',
  'context',
  'suite',
  'xdescribe',
  'xcontext',
  'fdescribe',
  'fcontext',
]);

/**
 * The name of the test that a line of a hunk is in, and of the block around it, as far as the
 * hunk shows them: the nearest test title at or above the line (`own` stands for the line's
 * own title, where it is a removed line), and the nearest block title above it that is
 * indented less than that test. A block that has closed before the line is not one it is in, so
 * it is never named for it, and a line that is not inside the nearest test's block is in none.
 * Nothing is guessed from outside the hunk.
 */
function nameNear(lines: readonly DiffLine[], index: number, own?: string): string | undefined {
  const here = lines[index];
  const hereIndent = here ? indentOf(here.content) : 0;
  let test: { title: string; indent: number } | undefined =
    own === undefined ? undefined : { title: own, indent: hereIndent };
  let suite: string | undefined;
  // Only the lines just above are read, so that the work stays linear in the size of the diff.
  const floor = Math.max(0, index - MAX_NAME_LOOKBACK);
  for (let i = Math.min(index, lines.length - 1); i >= floor; i -= 1) {
    const line = lines[i];
    if (!line || line.type === 'del' || line.content.length > MAX_NAME_LINE_CHARS) continue;
    const call = line.content.match(TEST_CALL_RE);
    const title = call?.[4];
    if (call === null || call === undefined || title === undefined) continue;
    const indent = indentOf(line.content);
    const isSuite = SUITE_BASES.has(call[1] ?? '');
    if (test === undefined && (i === index || !isSuite)) {
      test = { title, indent };
      // A line below the test's own opening line must be inside its block to be in the test.
      if (i !== index && hereIndent <= indent) test = undefined;
      if (test === undefined) break;
      continue;
    }
    if (isSuite && indent < (test?.indent ?? hereIndent)) {
      suite = title;
      break;
    }
  }
  const name = [suite, test?.title].filter((part) => part !== undefined).join(' ');
  return name === '' ? undefined : name.slice(0, MAX_TEST_NAME_CHARS);
}

/** Every test title the diff shows in a file's removed lines, for a file removed whole. */
function removedTitles(file: DiffFile): string | undefined {
  const titles = file.hunks
    .flatMap((hunk) => hunk.lines)
    .filter((line) => line.type === 'del')
    .flatMap((line) => {
      const title = line.content.match(TEST_CALL_RE)?.[4];
      return title === undefined ? [] : [title];
    });
  return titles.length === 0 ? undefined : titles.join(' ').slice(0, MAX_TEST_NAME_CHARS);
}

type Off = { kind: 'skipped' | 'todo' | 'only'; marker: string; looks: string };

/** Whether a line starts a test that is switched off, unwritten or run alone, and by what. */
function offOf(line: string): Off | null {
  const call = line.match(TEST_OPEN_RE);
  if (!call) {
    const other = line.match(OTHER_SKIP_RE)?.[0];
    return other ? { kind: 'skipped', marker: other.trim(), looks: 'a test was switched off' } : null;
  }
  const base = call[1] ?? '';
  const modifiers = (call[2] ?? '').match(/\.\w+(?:\([^()]*\))?/g) ?? [];
  let chain = base;
  // A modifier says it whatever the first argument is: a title in a variable, a condition, nothing.
  for (const modifier of modifiers) {
    chain += modifier;
    const name = modifier.slice(1).replace(/\(.*$/, '');
    if (name === 'todo') return { kind: 'todo', marker: chain, looks: 'a test was left unwritten' };
    if (name === 'only') return { kind: 'only', marker: chain, looks: 'the rest of this file will not run' };
    if (name === 'skip') return { kind: 'skipped', marker: chain, looks: 'a test was switched off' };
    if (name === 'fixme')
      return { kind: 'skipped', marker: chain, looks: 'a test was marked as needing a fix and switched off' };
    if (name === 'skipIf' || name === 'runIf')
      return { kind: 'skipped', marker: chain, looks: 'a test may be switched off' };
    if (name === 'fails' || name === 'failing')
      return { kind: 'skipped', marker: chain, looks: 'a test is now expected to fail' };
  }
  // A bare xit( or fit( is a test only with a title, or with the line ending at the bracket:
  // `fit(X, y)` is somebody's function.
  const after = call[3] ?? '';
  if (after !== '' && !/['"`]/.test(after)) return null;
  if (base.startsWith('x')) return { kind: 'skipped', marker: `${base}(`, looks: 'a test was switched off' };
  if (base.startsWith('f'))
    return { kind: 'only', marker: `${base}(`, looks: 'the rest of this file will not run' };
  return null;
}

function switchedOff(
  file: string,
  removedHere: ReadonlySet<string>,
  pair: Pair,
  lines: readonly DiffLine[],
  out: TestChange[],
): void {
  const added = pair.add?.content ?? '';
  const removed = pair.del?.content ?? '';
  const line = pair.add?.newNumber ?? null;
  const testName = nameNear(lines, pair.index);
  const off = offOf(added);
  // Already so on the line it replaced, or the very same line removed elsewhere in the hunk:
  // reworded or moved, not newly switched off.
  if (off && offOf(removed)?.kind !== off.kind && !removedHere.has(added.trim())) {
    out.push({
      kind: off.kind,
      file,
      line,
      text: say(off.looks, `\`${quote(off.marker)}\` was added here`),
      ...(testName === undefined ? {} : { testName }),
    });
  }
  const retry = added.match(RETRY_RE)?.[0];
  if (retry && !RETRY_RE.test(removed)) {
    out.push({
      kind: 'retry-added',
      file,
      line,
      text: say('a failing test may now pass on a later try', `\`${quote(retry)}\` was added here`),
      ...(testName === undefined ? {} : { testName }),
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

function numberLoosened(
  file: string,
  pair: Pair,
  config: boolean,
  lines: readonly DiffLine[],
  out: TestChange[],
): void {
  if (!pair.del || !pair.add) return;
  const testName = config ? undefined : nameNear(lines, pair.index);
  const named = testName === undefined ? {} : { testName };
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
        ...named,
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
      ...named,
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
      ...named,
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
      ...named,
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
      ...named,
      text: say('a test was given longer to pass', `a timeout went from ${from} to ${to}`),
    });
  }
}

/** A test as the diff adds or removes it: its opening line and the lines of the same kind after it. */
const MAX_BODY_LINES = 400;
const squeeze = (text: string): string => text.replace(/\s+/g, '');

/**
 * Where the run of a test that starts at `start` ends (exclusive): the lines of the same kind,
 * added or removed, up to the next test's opening line.
 */
function runEnd(lines: readonly DiffLine[], start: number): number {
  const type = lines[start]?.type;
  let end = start + 1;
  while (
    end < lines.length &&
    end - start < MAX_BODY_LINES &&
    lines[end]?.type === type &&
    titleOf(
      lines[end]?.content ?? '',
      lines[end + 1]?.type === type ? lines[end + 1]?.content : undefined,
    ) === null
  )
    end += 1;
  return end;
}

const titleAt = (lines: readonly DiffLine[], i: number): string | null => {
  const line = lines[i];
  if (!line) return null;
  const next = lines[i + 1];
  return titleOf(line.content, next && next.type === line.type ? next.content : undefined);
};

/** The same test, word for word: its title and everything of it the diff shows, white space aside. */
const sameTestKey = (title: string, lines: readonly DiffLine[], start: number, end: number): string =>
  `${title}\u0001${squeeze(
    lines
      .slice(start, end)
      .map((line) => line.content)
      .join('\n'),
  )}`;

const indentOf = (content: string): number => content.length - content.trimStart().length;

/** A line that opens a block left open at its end: `describe.skip("x", () => {`. */
const OPENS = /(?:[{([]|=>)\s*(?:\/\/.*)?$/;
/** A line that closes one: it begins with the bracket. */
const CLOSES = /^\s*[})\]]/;

/**
 * What already switches off the block each added line sits inside, by the lines the diff shows
 * above it that the change did not add: a `describe.skip(` (or the like) that is still open.
 *
 * Open and closed go by the brackets at the ends of lines, with the indent only to tell which
 * line closes which: a line that leaves a bracket open holds everything after it, however that
 * is indented, until a line that begins with a closing bracket at its indent or before it. So a
 * test pasted under `describe.skip(...{` with its body not indented again is still inside it,
 * and a test after the block's own `});` is not. One pass over the hunk. Only what the diff
 * shows is said: a block opened above the hunk is not known.
 */
function enclosingOffs(lines: DiffHunk['lines']): Array<string | null> {
  const open: Array<{ indent: number; off: string | null; opens: boolean }> = [];
  return lines.map((line) => {
    if (line.type === 'del' || line.content.trim() === '') return null;
    const indent = indentOf(line.content);
    const closes = CLOSES.test(line.content);
    for (let top = open.at(-1); top !== undefined; top = open.at(-1)) {
      // Deeper than this line: it has ended. At this line's indent: ended unless it is a block
      // still open, which only a closing bracket ends.
      if (top.indent > indent || (top.indent === indent && (!top.opens || closes))) open.pop();
      else break;
    }
    const within = open.at(-1)?.off ?? null;
    const off = line.type === 'add' ? null : offOf(line.content);
    const opens = OPENS.test(line.content);
    open.push({
      indent,
      // Only a line that leaves its block open switches off what follows it.
      off: opens && (off?.kind === 'skipped' || off?.kind === 'todo') ? off.marker : within,
      opens,
    });
    return within;
  });
}

interface AddedTests {
  /**
   * By title and body: the files that add that very test, one entry for each time, each with
   * what already switches off the block it was added inside (null when nothing does).
   */
  same: Map<string, Array<{ file: string; off: string | null }>>;
  titles: Set<string>;
}

/** Every test the change adds, in any test file. One pass over the diff. */
function addedTests(files: readonly DiffFile[], isTestFile: (file: DiffFile) => boolean): AddedTests {
  const same = new Map<string, Array<{ file: string; off: string | null }>>();
  const titles = new Set<string>();
  for (const file of files) {
    if (!isTestFile(file)) continue;
    for (const hunk of file.hunks) {
      let offs: Array<string | null> | null = null;
      for (let i = 0; i < hunk.lines.length; i += 1) {
        if (hunk.lines[i]?.type !== 'add') continue;
        const title = titleAt(hunk.lines, i);
        if (!title) continue;
        titles.add(title);
        const end = runEnd(hunk.lines, i);
        const key = sameTestKey(title, hunk.lines, i, end);
        offs ??= enclosingOffs(hunk.lines);
        same.set(key, [...(same.get(key) ?? []), { file: file.path, off: offs[i] ?? null }]);
        i = end - 1;
      }
    }
  }
  return { same, titles };
}

/**
 * Tests and assertions that went. It is better to report a move as a possible deletion than to
 * hide a deletion, so a removed test is called moved only when the same test, title and body, is
 * added in the same change; it is then said once, as moved. Anything else removed is a deleted
 * test. Assertions removed from a test that stays are counted for that test, whatever else the
 * same part of the diff holds.
 */
function deletions(file: DiffFile, added: AddedTests, out: TestChange[]): void {
  for (const hunk of file.hunks) {
    const lines = hunk.lines;
    const near = linesNear(hunk);
    const addedHere = new Set<string>();
    for (let i = 0; i < lines.length; i += 1) {
      const title = lines[i]?.type === 'add' ? titleAt(lines, i) : null;
      if (title) addedHere.add(title);
    }
    // A test that stays: the assertions it lost and gained in this part of the diff.
    let segment = { removed: 0, added: 0, first: -1 };
    const flush = (): void => {
      if (segment.removed > segment.added && segment.first !== -1) {
        const { removed, added: gained } = segment;
        const testName = nameNear(lines, segment.first);
        out.push({
          kind: 'deleted-assertion',
          file: file.path,
          line: near[segment.first] ?? null,
          ...(testName === undefined ? {} : { testName }),
          text: say(
            'this test checks less than it did',
            `${removed} assertion${removed === 1 ? ' was' : 's were'} removed here and ${gained === 0 ? 'none' : gained} ${gained === 1 ? 'was' : 'were'} added`,
          ),
        });
      }
      segment = { removed: 0, added: 0, first: -1 };
    };
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line) continue;
      const title = titleAt(lines, i);
      if (title && line.type !== 'del') {
        // Another test begins: what was counted so far belongs to the one before.
        flush();
        continue;
      }
      if (title) {
        const end = runEnd(lines, i);
        // Only its opening line went, and a test of that name is added right here: the line was
        // edited, and the test stays.
        if (end === i + 1 && addedHere.has(title)) {
          flush();
          continue;
        }
        const key = sameTestKey(title, lines, i, end);
        const where = added.same.get(key);
        const quoted = `"${quote(title).replace(/"/g, "'")}"`;
        const to = where?.shift();
        const named = (() => {
          const testName = nameNear(lines, i, title);
          return testName === undefined ? {} : { testName };
        })();
        if (to && to.off !== null) {
          // The same test, added where it will not run: that is a test switched off.
          out.push({
            kind: 'skipped',
            file: file.path,
            line: near[i] ?? null,
            ...named,
            text: say(
              'a test was switched off',
              `${quoted} was removed here and the same test, word for word, was added in ${quote(to.file)} inside a block that is already switched off (\`${quote(to.off)}\`)`,
            ),
          });
        } else if (to) {
          out.push({
            kind: 'moved-test',
            file: file.path,
            line: near[i] ?? null,
            ...named,
            text: say(
              'a test was moved',
              `${quoted} was removed here and the same test, word for word, was added in ${quote(to.file)}`,
            ),
          });
        } else {
          out.push({
            kind: 'deleted-test',
            file: file.path,
            line: near[i] ?? null,
            ...named,
            text: say(
              'a test was deleted',
              added.titles.has(title)
                ? `${quoted} was removed and the test of that name added in this change is not the same test`
                : `${quoted} was removed and no test of that name was added`,
            ),
          });
        }
        // Its assertions went with it: said once, as the test.
        i = end - 1;
        continue;
      }
      const asserts = assertionsIn(line.content);
      if (asserts === 0) continue;
      if (line.type === 'del') {
        segment.removed += asserts;
        if (segment.first === -1) segment.first = i;
      } else if (line.type === 'add') segment.added += asserts;
    }
    flush();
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
  // Every test the change adds, in any test file: one pass, so that a moved test is known.
  const added = addedTests(files, isTestFile);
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
    if (isTest && file.status !== 'deleted') deletions(file, added, found);
    for (const hunk of file.hunks) {
      const removedHere = new Set<string>();
      for (const line of hunk.lines) if (line.type === 'del') removedHere.add(line.content.trim());
      for (const pair of pairs(hunk)) {
        if (pair.add) switchedOff(file.path, removedHere, pair, hunk.lines, found);
        numberLoosened(file.path, pair, config, hunk.lines, found);
      }
    }
    if (isTest && file.status === 'deleted') {
      const testName = removedTitles(file);
      found.push({
        kind: 'deleted-test',
        file: file.path,
        line: null,
        text: say('tests were deleted', 'this whole test file was removed'),
        ...(testName === undefined ? {} : { testName }),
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
