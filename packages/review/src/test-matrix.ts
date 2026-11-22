import type { DiffHunk } from './diff.js';

/**
 * Layer 4, the behavioural test matrix: what the changed tests say they check, and whether they could
 * fail. A reviewer reads the matrix instead of the test code.
 *
 * Ported from code-review-lens: extractTestCasesFromHunks, extractInternalMocksFromHunks and the test
 * part of buildLayersFromParsedDiff (packages/core/diff-classifier.js), hardRuleFindings
 * (packages/core/ci.js) and matchScenarioCoverage (packages/core/scenarios.js). Patterns are unchanged
 * unless a comment says otherwise. Like the original it only understands describe/it/test and
 * expect/assert; tests in other styles are listed with no cases, never flagged.
 */

export const MAX_TEST_CASES_PER_FILE = 500;
export const MAX_REPORTED = 50;
const MAX_NAME_CHARS = 300;

export interface TestCase {
  suite: string;
  behaviour: string;
  line: number | null;
  assertions: number;
  mockAssertions: number;
  tautologyAssertions: number;
  verifiedTargets: string[];
  /** No assertion at all. */
  hollow: boolean;
  /** Every assertion only checks that a mock was called. */
  mockOnly: boolean;
  /** Every assertion compares a literal with itself. */
  tautology: boolean;
  /** Mocks a module of its own code base and asserts on the mock. */
  internalMock: boolean;
  internalMockPaths: string[];
}

export type TestCaseStatus = 'hollow' | 'tautology' | 'internal-mock' | 'flawed-spec' | 'solid';

export interface TestMatrixCase {
  behaviour: string;
  line: number | null;
  assertions: number;
  hollow: boolean;
  mockOnly: boolean;
  tautology: boolean;
  internalMock: boolean;
  targets: string[];
  status: TestCaseStatus;
  note: string;
}

export interface TestSuite {
  file: string;
  suite: string;
  changedLines: number;
  totalCases: number;
  assertionsCount: number;
  internalMocks: string[];
  status: 'gap' | 'warning' | 'solid';
  cases: TestMatrixCase[];
}

const INTERNAL_MOCK_RE =
  /\b(?:jest|vi|sinon)\.(?:mock|doMock)\s*\(\s*(['"`])(\.\.?\/[^'"`]+)\1|\bmock\.module\s*\(\s*(['"`])(\.\.?\/[^'"`]+)\3/g;

const LITERAL_TAUTOLOGY_RE =
  /\bexpect\s*\(\s*(true|false|null|undefined|\d+|'[^']*'|"[^"]*")\s*\)\s*\.\s*(?:toBe|toEqual|toStrictEqual|toBeTruthy|toBeFalsy)\s*\(\s*\1?\s*\)|\bassert(?:\.strictEqual|\.equal)?\s*\(\s*(true|false|\d+|'[^']*'|"[^"]*")\s*(?:,\s*\2)?\s*\)/;

/** Relative modules a test file mocks (jest.mock('./x'), vi.mock('../y'), mock.module('./z')). */
export function extractInternalMocks(hunks: readonly DiffHunk[]): string[] {
  const mocks: string[] = [];
  const seen = new Set<string>();
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.type === 'del') continue;
      for (const match of line.content.matchAll(INTERNAL_MOCK_RE)) {
        const path = match[2] ?? match[4];
        if (path && !seen.has(path) && mocks.length < MAX_REPORTED) {
          seen.add(path);
          mocks.push(path.slice(0, MAX_NAME_CHARS));
        }
      }
    }
  }
  return mocks;
}

type Counting = Pick<
  TestCase,
  'suite' | 'behaviour' | 'line' | 'assertions' | 'mockAssertions' | 'tautologyAssertions' | 'verifiedTargets'
>;

/** The test cases visible in a test file's hunks, with their assertion counts and flags. */
export function extractTestCases(filePath: string, hunks: readonly DiffHunk[]): TestCase[] {
  const cases: Counting[] = [];
  let suite = '';
  let current: Counting | null = null;
  const internalMocks = extractInternalMocks(hunks);

  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.type === 'del') continue;
      const text = line.content;

      const describe = /\bdescribe\s*\(\s*(['"`])([\s\S]*?)\1/.exec(text);
      if (describe?.[2] !== undefined) suite = describe[2].slice(0, MAX_NAME_CHARS);

      const it = /\b(?:it|test)\s*\(\s*(['"`])([\s\S]*?)\1/.exec(text);
      if (it?.[2] !== undefined) {
        if (current) cases.push(current);
        // Past the cap further cases are not collected; the lines still count towards nothing.
        current =
          cases.length >= MAX_TEST_CASES_PER_FILE
            ? null
            : {
                suite: suite || inferSuiteFromPath(filePath),
                behaviour: it[2].slice(0, MAX_NAME_CHARS),
                line: line.newNumber,
                assertions: 0,
                mockAssertions: 0,
                tautologyAssertions: 0,
                verifiedTargets: [],
              };
      }

      if (!current) continue;
      const asserts = text.match(/\b(?:expect|assert(?:\.[a-zA-Z]+)?)\s*\(/g);
      if (asserts) current.assertions += asserts.length;
      if (/\btoHaveBeenCalled|\btoHaveBeenCalledWith/.test(text)) current.mockAssertions += 1;
      if (LITERAL_TAUTOLOGY_RE.test(text)) current.tautologyAssertions += 1;
      const target = /\b(?:expect|assert)\s*\(\s*([a-zA-Z0-9_.]+)\s*\)/.exec(text)?.[1];
      if (target && !current.verifiedTargets.includes(target) && current.verifiedTargets.length < 20) {
        current.verifiedTargets.push(target.slice(0, MAX_NAME_CHARS));
      }
    }
  }
  if (current) cases.push(current);

  return cases.map((c) => {
    const hollow = c.assertions === 0;
    const mockOnly = c.assertions > 0 && c.mockAssertions === c.assertions;
    const tautology = c.assertions > 0 && c.tautologyAssertions === c.assertions;
    const internalMock = internalMocks.length > 0 && (mockOnly || c.mockAssertions > 0);
    return {
      ...c,
      hollow,
      mockOnly,
      tautology,
      internalMock,
      internalMockPaths: internalMock ? internalMocks : [],
    };
  });
}

export function inferSuiteFromPath(filePath: string): string {
  return filePath
    .replace(/^.*\/test\/functions\//, '')
    .replace(/\.test\.[jt]sx?$/, '')
    .slice(0, MAX_NAME_CHARS);
}

/** One row of the matrix for a changed test file. */
export function buildTestSuite(
  file: { path: string; additions: number; deletions: number },
  cases: readonly TestCase[],
  internalMocks: readonly string[],
): TestSuite {
  const mapped = cases.map((c): TestMatrixCase => {
    const status: TestCaseStatus = c.hollow
      ? 'hollow'
      : c.tautology
        ? 'tautology'
        : c.internalMock
          ? 'internal-mock'
          : c.mockOnly
            ? 'flawed-spec'
            : 'solid';
    const note = c.hollow
      ? 'Zero assertions detected in test body'
      : c.tautology
        ? 'Oracle tautology: asserts literal constant rather than computed behaviour'
        : c.internalMock
          ? `Mocks internal relative seam (${c.internalMockPaths.join(', ')})`
          : c.mockOnly
            ? `Mock-only assertions (${c.verifiedTargets.join(', ') || 'spies'})`
            : c.verifiedTargets.length
              ? `Targets: ${c.verifiedTargets.join(', ')}`
              : '';
    return {
      behaviour: c.behaviour,
      line: c.line,
      assertions: c.assertions,
      hollow: c.hollow,
      mockOnly: c.mockOnly,
      tautology: c.tautology,
      internalMock: c.internalMock,
      targets: c.verifiedTargets,
      status,
      note,
    };
  });
  const hasHollow = mapped.some((c) => c.hollow || c.tautology);
  const hasMockOnly = mapped.some((c) => c.mockOnly || c.internalMock);
  return {
    file: file.path,
    suite: cases[0]?.suite || inferSuiteFromPath(file.path),
    changedLines: file.additions + file.deletions,
    totalCases: mapped.length,
    assertionsCount: mapped.reduce((sum, c) => sum + c.assertions, 0),
    internalMocks: [...internalMocks],
    // The original also downgrades a suite that has findings linked to it; findings do not exist yet here.
    status: hasHollow ? 'gap' : hasMockOnly ? 'warning' : 'solid',
    cases: mapped,
  };
}

export interface HardRuleFinding {
  rule: 'hollow-test';
  file: string;
  line: number | null;
  detail: string;
}

/**
 * The rules that need no model and no judgement. Today: a test with no assertion. These are the only
 * things a team might choose to fail a check on; this package only reports them.
 */
export function hardRuleFindings(testMatrix: readonly TestSuite[]): HardRuleFinding[] {
  const out: HardRuleFinding[] = [];
  for (const suite of testMatrix) {
    for (const c of suite.cases) {
      if (c.hollow) {
        out.push({ rule: 'hollow-test', file: suite.file, line: c.line, detail: c.behaviour.slice(0, 120) });
      }
    }
  }
  return out;
}

export interface ExampleCoverage {
  total: number;
  /** Example ids named by at least one changed test that has an assertion. */
  covered: string[];
  uncovered: { id: string; reason: 'no-test' | 'hollow-only' }[];
  /** How many changed tests name each example. */
  testCounts: Record<string, number>;
}

/**
 * Which of a slice's acceptance examples the changed tests name.
 *
 * A test links to an example by carrying the example's id in its name or its suite's name, for
 * instance `it('[CLAIM-1-E1] records the claim')`. An example counts as covered when a test that names
 * it has at least one assertion.
 *
 * Adapted from matchScenarioCoverage. The original recognised one tag grammar (STORY-12-SC-3) and so
 * could also list tags that matched no known scenario; here ids are whatever the tracker holds, so the
 * id is matched literally (ignoring case, and not inside a longer id) and unknown tags cannot be told
 * apart from ordinary words.
 *
 * Only tests changed in this diff are seen. A slice built over several tasks will look partly uncovered
 * in each one; that is expected, and the reason this is reported and never enforced.
 */
export function matchExampleCoverage(
  exampleIds: readonly string[],
  testMatrix: readonly TestSuite[],
): ExampleCoverage {
  const ids = [...new Set(exampleIds.filter((id) => id.trim() !== ''))].slice(0, 500);
  const found = new Map<string, boolean[]>();
  const needles = ids.map((id) => ({ id, lower: id.toLowerCase() }));
  for (const suite of testMatrix) {
    for (const c of suite.cases) {
      const text = `${suite.suite} ${c.behaviour}`.toLowerCase();
      for (const { id, lower } of needles) {
        if (!namesId(text, lower)) continue;
        const hits = found.get(id) ?? [];
        hits.push(c.hollow);
        found.set(id, hits);
      }
    }
  }
  const covered: string[] = [];
  const uncovered: ExampleCoverage['uncovered'] = [];
  const testCounts: Record<string, number> = {};
  for (const id of ids) {
    const hits = found.get(id) ?? [];
    testCounts[id] = hits.length;
    if (hits.some((hollow) => !hollow)) covered.push(id);
    else uncovered.push({ id, reason: hits.length ? 'hollow-only' : 'no-test' });
  }
  return { total: ids.length, covered, uncovered, testCounts };
}

/** True when `text` holds `id` as a whole token: "E1" must not match inside "E12" or "CLAIM-1-E1". */
function namesId(text: string, id: string): boolean {
  for (let at = text.indexOf(id); at !== -1; at = text.indexOf(id, at + 1)) {
    const before = text[at - 1];
    const after = text[at + id.length];
    const joined = (ch: string | undefined) => ch !== undefined && /[a-z0-9_-]/.test(ch);
    if (!joined(before) && !joined(after)) return true;
  }
  return false;
}
