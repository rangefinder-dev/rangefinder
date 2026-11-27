import { STORED_DATA_DIR } from '@rangefinder-dev/core';
import type { DiffFile, DiffHunk } from './diff.js';
import {
  buildTestSuite,
  extractInternalMocks,
  extractTestCases,
  type TestCase,
  type TestSuite,
} from './test-matrix.js';

/**
 * The deterministic pre-scan: sorts a diff's files by how much a person's attention is worth on them,
 * and picks out the signals worth that attention, before any model is asked anything.
 *
 * Ported from code-review-lens (packages/core/diff-classifier.js): classifyFilePath, inferFlowName,
 * the extract*FromHunks functions, analyzeSpecAlignment, analyzeAttentionSignals and
 * buildLayersFromParsedDiff. Patterns and thresholds are the original's unless a comment says otherwise.
 *
 * Left out, because they need the repository or earlier findings rather than the diff: CODEOWNERS,
 * caller blast radius, reuse candidates found by searching the repo, and linking findings to files.
 */

/** Entries kept in any one list of signals. A diff can be made to produce any number of them. */
export const MAX_SIGNALS = 200;
/** Characters of one pull request line looked at for a Given/When/Then or SHALL clause. */
const MAX_CLAUSE_LINE_CHARS = 1_000;
const MAX_SCOPE_ITEMS = 50;

/**
 * The four layers a reviewer works through, most valuable first. Findings carry one of these numbers.
 * Files are sorted into groups (below) that feed layers 3 and 4.
 */
export const REVIEW_LAYERS = {
  1: 'Intent and architecture',
  2: 'Risk findings',
  3: 'Contracts and flows',
  4: 'Behavioural test matrix',
} as const;
export type ReviewLayer = keyof typeof REVIEW_LAYERS;

/** Where a file sits in the breakdown. The original calls this the file's layer. */
export type FileGroup = 'contracts' | 'flows' | 'tests' | 'config';

/** What sort of file it is, whichever group it is in. Not in the original; added for Rangefinder. */
export type FileKind =
  | 'source'
  | 'test'
  | 'contract'
  | 'config'
  | 'migration'
  | 'generated'
  | 'lockfile'
  | 'docs'
  | 'infra';

export interface FileClass {
  group: FileGroup;
  kind: FileKind;
  category: string;
  collapseDiffByDefault: boolean;
  humanFocus: string;
}

const CONTRACT_PATTERNS = [
  /openapi-spec/i,
  /\.openapi\./i,
  /schema/i,
  /contract/i,
  /models\.ts$/i,
  /member-status\.ts$/i,
  /feature-flag/i,
  /firestore\.rules$/i,
  /\.graphql$/i,
  /\.proto$/i,
  /^docs\/design\//i,
  /adr-\d+/i,
  /(^|\/)(?:SKILL|AGENTS|CLAUDE)\.md$/i,
  /\.cursorrules$/i,
  /mcp\.json$/i,
];

const TEST_PATTERNS = [
  /\.test\.[jt]sx?$/i,
  /\.spec\.[jt]sx?$/i,
  /(^|\/)test\//i,
  /(^|\/)__tests__\//i,
  // Added: the original knew JavaScript and TypeScript layouts only. These are the usual names in
  // Python, Go, the JVM and .NET, so that those tests are not reviewed as production code.
  /(^|\/)tests\//i,
  /(^|\/)test_[^/]+\.py$/i,
  /_test\.(?:py|go)$/i,
  /Tests?\.(?:java|kt|cs)$/,
];

const CONFIG_PATTERNS = [
  /package(-lock)?\.json$/i,
  /pnpm-lock\.yaml$/i,
  /tsconfig.*\.json$/i,
  /\.eslintrc/i,
  /jest\.config/i,
  /vitest\.config/i,
];

// The kinds below are additions. They never move a file between groups, except lockfiles (see below).
const LOCKFILE_RE =
  /(^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|Gemfile\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|composer\.lock|go\.sum|\.terraform\.lock\.hcl)$/i;
const GENERATED_RE =
  /(^|\/)(?:dist|generated|__generated__|node_modules|vendor)\/|\.min\.(?:js|css)$|\.generated\.[a-z0-9]+$|\.pb\.go$|_pb2\.py$|\.snap$/i;
/** The one signal for a migrations directory, shared with the plan check (`STORED_DATA_DIR` in core). */
const MIGRATION_RE = STORED_DATA_DIR;
const INFRA_RE =
  /\.tf$|\.tfvars$|\.hcl$|(^|\/)Pulumi\.|(^|\/)cdk\.json$|(^|\/)infra\/|(^|\/)Dockerfile|(^|\/)\.github\/(?:workflows|actions)\/|(^|\/)(?:docker-)?compose\.ya?ml$/i;
const DOCS_RE = /\.(?:md|mdx|rst|txt|adoc)$|(^|\/)docs?\//i;
const CONFIG_EXT_RE =
  /\.(?:json|ya?ml|toml|ini|cfg|conf|properties)$|(^|\/)\.[a-z0-9_.-]+rc$|(^|\/)\.env(?:\.|$)/i;

const normalise = (filePath: string): string => filePath.replace(/\\/g, '/');

export function classifyFilePath(filePath: string): FileClass {
  const norm = normalise(filePath);
  const lockfile = LOCKFILE_RE.test(norm);
  const base = groupOf(norm, lockfile);
  return { ...base, kind: kindOf(norm, base.group, lockfile) };
}

function groupOf(norm: string, lockfile: boolean): Omit<FileClass, 'kind'> {
  if (TEST_PATTERNS.some((re) => re.test(norm))) {
    return {
      group: 'tests',
      category: 'Unit / Integration Test',
      collapseDiffByDefault: true,
      humanFocus: 'Review Behavioural Test Matrix & assertion coverage; skip raw mock boilerplate.',
    };
  }
  // Changed: the original listed two lockfiles as config and let every other one fall through to
  // production flows. All lockfiles are config here, and checked before the contract patterns.
  if (!lockfile && CONTRACT_PATTERNS.some((re) => re.test(norm))) {
    let category = 'Contract / Schema';
    if (/docs\/design|adr-/i.test(norm)) category = 'ADR / Solution Design';
    else if (/(^|\/)(?:SKILL|AGENTS|CLAUDE)\.md$|\.cursorrules$|mcp\.json$/i.test(norm))
      category = 'AI Harness / Prompt Contract';
    else if (/openapi/i.test(norm)) category = 'OpenAPI Contract';
    else if (/feature-flag/i.test(norm)) category = 'Feature Flag Contract';
    else if (/topic|event|status|model/i.test(norm)) category = 'Domain / Event Schema';
    return {
      group: 'contracts',
      category,
      collapseDiffByDefault: false,
      humanFocus: 'High human leverage: verify state transitions, public contracts, and ADR alignment.',
    };
  }
  if (lockfile || CONFIG_PATTERNS.some((re) => re.test(norm))) {
    return {
      group: 'config',
      category: 'Config / Manifest',
      collapseDiffByDefault: true,
      humanFocus: 'Low risk unless dependencies or runtime flags change.',
    };
  }
  return {
    group: 'flows',
    category: inferFlowName(norm),
    collapseDiffByDefault: false,
    humanFocus: 'Core production flow: inspect state mutations, error handling, and side effects.',
  };
}

function kindOf(norm: string, group: FileGroup, lockfile: boolean): FileKind {
  if (lockfile) return 'lockfile';
  if (GENERATED_RE.test(norm)) return 'generated';
  if (group === 'tests') return 'test';
  if (MIGRATION_RE.test(norm)) return 'migration';
  if (group === 'contracts') return 'contract';
  if (INFRA_RE.test(norm)) return 'infra';
  if (group === 'config') return 'config';
  if (DOCS_RE.test(norm)) return 'docs';
  if (CONFIG_EXT_RE.test(norm)) return 'config';
  return 'source';
}

export function inferFlowName(filePath: string): string {
  const norm = normalise(filePath);

  // Function, route or feature module directory: src/functions/<name>/..., src/routes/<name>/...
  const fn =
    /(?:^|\/)(?:functions|routes|controllers|handlers|modules|features|commands|queries|use-cases)\/([^/]+)/i.exec(
      norm,
    );
  if (fn) return `Feature / Handler: ${fn[1]}`;

  // Monorepo service or app: services/<domain>/<service>/..., apps/<app>/..., packages/<pkg>/...
  const svc = /^(services|apps|packages)\/([^/]+)(?:\/([^/]+))?/i.exec(norm);
  if (svc) {
    const [, root, first, second] = svc;
    if (second && !['src', 'lib', 'dist', 'test', 'tests'].includes(second)) {
      return `${root}/${first}/${second}`;
    }
    return `${root}/${first}`;
  }

  const parts = norm.split('/').filter(Boolean);
  if (parts.length >= 2) return `${parts[0]}/${parts[1]}`;
  return 'Core Production Logic';
}

export interface RemovedGuard {
  path: string;
  oldLine: number | null;
  newLine: number;
  category:
    | 'auth-permission-check'
    | 'early-return-or-throw'
    | 'throw-guard'
    | 'schema-validation'
    | 'timeout-or-retry-guard';
  code: string;
}

const AUTH_RE =
  /\b(?:isAuthorized|hasPermission|hasRole|requireAuth|verifyToken|checkAuth|canAccess|isAdmin|assertAuth)\b/i;

const ADDED_IF_THROW = /\bif\s*\([^)]+\)\s*(?:\{\s*)?throw\b/;
const ADDED_THROW = /\bthrow\s+new\b/;
const SCHEMA_CALL = /\.(?:strict|safeParse|parse)\s*\(/;
const TIMEOUT_KEY = /\b(?:timeout|AbortSignal|signal|maxRetries)\s*:/;

/**
 * Guards, validation, permission checks, schema strictness or error handling that a hunk removes
 * without putting an equivalent back.
 */
export function extractRemovedGuards(filePath: string, hunks: readonly DiffHunk[]): RemovedGuard[] {
  const removed: RemovedGuard[] = [];
  for (const hunk of hunks) {
    const addedLines = hunk.lines.filter((l) => l.type === 'add').map((l) => l.content.trim());
    const addedJoined = addedLines.join('\n');
    const addedSet = new Set(addedLines);
    // Each question about what was added is asked of the whole hunk at most once, however many lines
    // were removed: asked per removed line, a large hunk costs the square of its size.
    const answers = new Map<RegExp, boolean>();
    const added = (pattern: RegExp): boolean => {
      let answer = answers.get(pattern);
      if (answer === undefined) {
        answer = pattern.test(addedJoined);
        answers.set(pattern, answer);
      }
      return answer;
    };

    for (const line of hunk.lines) {
      if (line.type !== 'del') continue;
      if (removed.length >= MAX_SIGNALS) return removed;
      const trimmed = line.content.trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
        continue;
      }

      let category: RemovedGuard['category'] | null = null;
      if (AUTH_RE.test(trimmed)) {
        if (!added(AUTH_RE)) category = 'auth-permission-check';
      } else if (/\bif\s*\([^)]+\)\s*(?:\{\s*)?(?:throw\b|return\b)/.test(trimmed)) {
        if (!addedSet.has(trimmed) && !added(ADDED_IF_THROW)) category = 'early-return-or-throw';
      } else if (/^throw\s+new\s+[A-Za-z0-9_$]+/.test(trimmed)) {
        if (!added(ADDED_THROW)) category = 'throw-guard';
      } else if (SCHEMA_CALL.test(trimmed)) {
        if (!added(SCHEMA_CALL)) category = 'schema-validation';
      } else if (TIMEOUT_KEY.test(trimmed)) {
        if (!added(TIMEOUT_KEY)) category = 'timeout-or-retry-guard';
      }

      if (category) {
        removed.push({
          path: filePath,
          oldLine: line.oldNumber,
          newLine: hunk.newStart || line.oldNumber || 0,
          category,
          code: trimmed.slice(0, 140),
        });
      }
    }
  }
  return removed;
}

export interface AddedSymbol {
  name: string;
  path: string;
  line: number | null;
}

const IGNORED_SYMBOL_NAMES = new Set([
  'main',
  'init',
  'constructor',
  'render',
  'handler',
  'index',
  'anonymous',
  'setup',
  'teardown',
  'default',
  'execute',
]);

const SYMBOL_PATTERNS = [
  /(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/,
  /(?:export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>/,
  /(?:export\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/,
  /^\s*def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/,
];

/** Functions and classes a file newly declares, so near-duplicate helpers can be spotted. */
export function extractAddedSymbols(filePath: string, hunks: readonly DiffHunk[]): AddedSymbol[] {
  const deleted = new Set<string>();
  const added: AddedSymbol[] = [];
  const seen = new Set<string>();
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      for (const re of SYMBOL_PATTERNS) {
        const name = re.exec(line.content)?.[1];
        if (!name) continue;
        if (line.type === 'del') deleted.add(name);
        else if (
          line.type === 'add' &&
          name.length >= 4 &&
          !IGNORED_SYMBOL_NAMES.has(name) &&
          !seen.has(name) &&
          added.length < MAX_SIGNALS
        ) {
          seen.add(name);
          added.push({ name: name.slice(0, 120), path: filePath, line: line.newNumber });
        }
      }
    }
  }
  return added.filter((s) => !deleted.has(s.name));
}

/**
 * The trailing `//` or `#` comment of a source line, ignoring those inside quoted strings
 * (so `"http://x" // TODO: y` yields `// TODO: y`).
 */
function findTrailingComment(line: string): string | null {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if ((ch === '/' && line[i + 1] === '/') || ch === '#') return line.slice(i);
  }
  return null;
}

export interface Shortcut {
  path: string;
  line: number | null;
  marker: 'shortcut' | 'ponytail' | 'todo' | 'fixme';
  text: string;
  /** What the shortcut is good for, as far as the comment says. */
  ceiling: string;
  /** What replaces it, and when. */
  upgrade: string;
  hasTrigger: boolean;
  /** No limit and no trigger: nothing will ever prompt anyone to come back to it. */
  rotRisk: boolean;
}

const FULL_LINE_COMMENT_RE =
  /^\s*(?:\/\/|#|\/\*+|\*)\s*(shortcut|ponytail|todo|fixme)\s*:\s*(.+?)(?:\*\/)?$/i;
const COMMENT_BODY_RE = /^(?:\/\/|#)\s*(shortcut|ponytail|todo|fixme)\s*:\s*(.+?)$/i;

/**
 * Deliberate shortcuts (`shortcut:`, `ponytail:`) and deferrals (`TODO:`, `FIXME:`) added by the diff.
 * A shortcut that states its limit and what replaces it is a recorded decision; one that does not is
 * likely to be forgotten.
 */
export function extractShortcuts(filePath: string, hunks: readonly DiffHunk[]): Shortcut[] {
  const norm = normalise(filePath);
  if (/\.(?:md|mdx|txt|rst)$/i.test(norm) || TEST_PATTERNS.some((re) => re.test(norm))) return [];

  const shortcuts: Shortcut[] = [];
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.type !== 'add') continue;
      if (shortcuts.length >= MAX_SIGNALS) return shortcuts;
      const text = line.content.trim();
      const trailing = findTrailingComment(text);
      const m = FULL_LINE_COMMENT_RE.exec(text) ?? (trailing ? COMMENT_BODY_RE.exec(trailing) : null);
      if (!m) continue;

      const marker = (m[1] ?? '').toLowerCase() as Shortcut['marker'];
      const body = (m[2] ?? '').trim();
      let ceiling = body;
      let upgrade = '';
      let hasTrigger = false;

      if (marker === 'shortcut' || marker === 'ponytail') {
        // The long dashes are part of the original's separator list: people do write them in comments.
        const split = /^([^,;—–]+?)(?:\s*(?:,|;|->|→|—|–|\bwhen\b|\buntil\b|\bbefore\b)\s*)(.+)$/i.exec(body);
        const left = split?.[1]?.trim() ?? '';
        const right = split?.[2]?.trim() ?? '';
        if (left.length >= 3 && right.length >= 3) {
          ceiling = left;
          upgrade = right;
          hasTrigger = true;
        }
      } else {
        hasTrigger = /\b(?:when|until|after|before|once|at\s+\d+|#[0-9]+|[A-Z]{2,}-\d+)\b/i.test(body);
      }

      shortcuts.push({
        path: filePath,
        line: line.newNumber,
        marker,
        text: body.slice(0, 200),
        ceiling: ceiling.slice(0, 200),
        upgrade: upgrade.slice(0, 200),
        hasTrigger,
        rotRisk: !hasTrigger,
      });
    }
  }
  return shortcuts;
}

export interface ClassifiedFile extends DiffFile, FileClass {
  testCases: TestCase[];
  internalMocks: string[];
  removedGuards: RemovedGuard[];
  addedSymbols: AddedSymbol[];
  shortcuts: Shortcut[];
}

export function classifyFile(file: DiffFile): ClassifiedFile {
  const cls = classifyFilePath(file.path);
  const entry: ClassifiedFile = {
    ...file,
    ...cls,
    testCases: [],
    internalMocks: [],
    removedGuards: [],
    addedSymbols: [],
    shortcuts: [],
  };
  // Changed: generated files and lockfiles are not scanned. Their lines are not written by anyone,
  // so a "removed guard" or a "TODO" in them is noise.
  if (cls.kind === 'generated' || cls.kind === 'lockfile') return entry;
  if (cls.group === 'tests') {
    entry.testCases = extractTestCases(file.path, file.hunks);
    entry.internalMocks = extractInternalMocks(file.hunks);
  } else {
    if (cls.group === 'flows' || cls.group === 'contracts') {
      entry.removedGuards = extractRemovedGuards(file.path, file.hunks);
      entry.addedSymbols = extractAddedSymbols(file.path, file.hunks);
    }
    entry.shortcuts = extractShortcuts(file.path, file.hunks);
  }
  return entry;
}

export interface PullRequestText {
  title: string;
  body: string;
}

export interface SpecClause {
  kind: 'BDD' | 'EARS';
  clause: string;
  covered: boolean;
  matchedTests: string[];
}

export interface NegativeSpaceViolation {
  path: string;
  matchedToken: string;
  outOfScopeItem: string;
  reason: string;
}

export interface SpecAlignment {
  outOfScope: string[];
  repoPrecedents: string[];
  negativeSpaceViolations: NegativeSpaceViolation[];
  specClauses: SpecClause[];
}

const STOP_WORDS = new Set([
  'given',
  'when',
  'then',
  'shall',
  'should',
  'while',
  'system',
  'service',
  'request',
  'response',
  'return',
  'returns',
  'with',
  'from',
  'that',
  'this',
  'into',
  'only',
]);

const cleanToken = (t: string): string =>
  t
    .toLowerCase()
    .trim()
    .replace(/^[.,:;!?'"]+|[.,:;!?'"]+$/g, '')
    .replace(/^\/+|\/+$/g, '');
const isPathLike = (t: string): boolean => t.length >= 4 && (t.includes('/') || /\.[a-z0-9]{1,5}$/i.test(t));

/**
 * Turns a path or glob from an out-of-scope line into a pattern. `**` crosses directories, `*` stays
 * inside one path segment. Changed: long tokens and tokens with many wildcards are refused, because
 * the token comes from the pull request and a pattern built from it must not be able to run for ever.
 */
function scopePattern(token: string): RegExp | null {
  if (token.length > 200 || (token.match(/\*/g)?.length ?? 0) > 4) return null;
  const literal = (text: string): string => text.replace(/[.+^${}()|[\]\\?]/g, '\\$&');
  const escaped = token
    .split('**')
    .map((part) => part.split('*').map(literal).join('[^/]*'))
    .join('.*');
  try {
    return new RegExp(`(?:^|/)${escaped}(?:/|$)`);
  } catch {
    return null;
  }
}

/**
 * Reads the pull request description for what it says is out of scope, which existing code it says it
 * mirrors, and any Given/When/Then or WHEN ... SHALL clauses; then checks the changed files against
 * the first and the changed tests against the last.
 */
export function analyzeSpecAlignment(
  files: readonly Pick<ClassifiedFile, 'path' | 'additions' | 'deletions' | 'testCases'>[],
  pullRequest: PullRequestText | null,
): SpecAlignment {
  const body = pullRequest?.body ?? '';
  const outOfScope: string[] = [];
  const repoPrecedents: string[] = [];
  const rawClauses: { kind: SpecClause['kind']; clause: string }[] = [];
  const keep = (list: string[], item: string): void => {
    if (list.length < MAX_SCOPE_ITEMS) list.push(item.slice(0, 500));
  };

  if (body.trim()) {
    let section = '';
    for (const rawLine of body.split(/\r?\n/)) {
      // Changed: a line is cut before the patterns below see it. They backtrack badly on a very long
      // line, and the description is whatever the author of the pull request typed.
      const line = rawLine.trim().slice(0, MAX_CLAUSE_LINE_CHARS);
      if (!line) continue;

      const heading = /^#{1,4}\s+(.+)$/.exec(line) ?? /^\*\*([^*]+)\*\*[:.]?$/.exec(line);
      if (heading) {
        const h = (heading[1] ?? '').toLowerCase();
        if (/out of scope|non-goals?|negative space|do not touch|untouched/i.test(h))
          section = 'out-of-scope';
        else if (/repo precedent|precedent|mirror/i.test(h)) section = 'precedent';
        else if (/acceptance|scenarios?|requirements?|behaviour|behavior|ears|bdd/i.test(h)) section = 'spec';
        else section = '';
        continue;
      }

      const inlineScope =
        /^(?:[-*]\s+)?(?:\*{1,2})?(?:out of scope|do not touch|negative space|leave untouched)(?:\*{1,2})?[:\s-]+(.+)$/i.exec(
          line,
        );
      if (inlineScope) {
        keep(outOfScope, (inlineScope[1] ?? '').trim());
        continue;
      }

      const inlinePrecedent =
        /^(?:[-*]\s+)?(?:\*{1,2})?(?:repo precedent|precedent|mirror)(?:\*{1,2})?[:\s-]+(.+)$/i.exec(line);
      if (inlinePrecedent) {
        keep(repoPrecedents, (inlinePrecedent[1] ?? '').trim());
        continue;
      }

      const bullet = /^[-*]\s+(.+)$/.exec(line) ?? /^\d+\.\s+(.+)$/.exec(line);
      const itemText = bullet ? (bullet[1] ?? '').trim() : line;

      if (section === 'out-of-scope') {
        keep(outOfScope, itemText);
        continue;
      }
      if (section === 'precedent') {
        keep(repoPrecedents, itemText);
        continue;
      }

      const unbackticked = itemText.replace(/`[^`]*`/g, '');
      const allowSpec = section === 'spec' || /^(?:given|when|while|if)\s+/i.test(unbackticked.trim());
      if (allowSpec && rawClauses.length < MAX_SCOPE_ITEMS) {
        if (/\bGiven\s+[\s\S]+\bWhen\s+[\s\S]+\bThen\s+/i.test(unbackticked)) {
          rawClauses.push({ kind: 'BDD', clause: itemText.slice(0, 220) });
        } else if (
          /\b(?:WHEN|WHILE)\s+[^.]+?\bSHALL\s+|\bIF\s+[^.]+?\bTHEN\s+[^.]+?\bSHALL\s+/i.test(unbackticked)
        ) {
          rawClauses.push({ kind: 'EARS', clause: itemText.slice(0, 220) });
        }
      }
    }
  }

  const negativeSpaceViolations: NegativeSpaceViolation[] = [];
  if (outOfScope.length > 0) {
    const rules = outOfScope.map((item) => {
      const backticks = [...item.matchAll(/`([^`]+)`/g)]
        .map((m) => cleanToken(m[1] ?? ''))
        .filter(isPathLike);
      const pathTokens = item
        .split(/[\s,;()]+/)
        .map(cleanToken)
        .filter(isPathLike);
      const tokens = [...new Set([...backticks, ...pathTokens])].slice(0, 20);
      return { item, patterns: tokens.map((token) => ({ token, re: scopePattern(token) })) };
    });
    for (const f of files) {
      if (f.additions + f.deletions === 0) continue;
      if (negativeSpaceViolations.length >= MAX_SIGNALS) break;
      const normPath = normalise(f.path).toLowerCase();
      for (const { item, patterns } of rules) {
        const matched = patterns.find((p) => p.re?.test(normPath));
        if (matched) {
          negativeSpaceViolations.push({
            path: f.path,
            matchedToken: matched.token,
            outOfScopeItem: item,
            reason: `File "${f.path}" was modified (+${f.additions}/-${f.deletions}) despite Negative Space / Out-of-Scope constraint: "${item}"`,
          });
          break;
        }
      }
    }
  }

  const allTests: { file: string; behaviour: string; text: string }[] = [];
  for (const f of files) {
    for (const tc of f.testCases) {
      if (!tc.hollow) {
        allTests.push({
          file: f.path,
          behaviour: tc.behaviour,
          text: `${tc.suite} ${tc.behaviour}`.toLowerCase(),
        });
      }
    }
  }

  const specClauses = rawClauses.map((sc): SpecClause => {
    const keywords = sc.clause
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
    const matchedTests: string[] = [];
    if (keywords.length > 0) {
      for (const t of allTests) {
        const hits = keywords.filter((kw) => t.text.includes(kw));
        if (hits.length >= Math.min(2, keywords.length)) matchedTests.push(`${t.file}: ${t.behaviour}`);
        // The original collected every match and showed three; three are all that is needed.
        if (matchedTests.length === 3) break;
      }
    }
    return { kind: sc.kind, clause: sc.clause, covered: matchedTests.length > 0, matchedTests };
  });

  return { outOfScope, repoPrecedents, negativeSpaceViolations, specClauses };
}

export interface ReuseCandidate {
  name: string;
  addedIn: string;
  existingMatches: string[];
  kind: 'duplicate-in-diff';
}

export interface StealthChange {
  path: string;
  group: FileGroup;
  category: string;
  additions: number;
  deletions: number;
  reason: string;
}

export interface AttentionSignals {
  removedGuards: RemovedGuard[];
  addedSymbols: AddedSymbol[];
  reuseCandidates: ReuseCandidate[];
  stealthChanges: StealthChange[];
  shortcuts: Shortcut[];
  specAlignment: SpecAlignment;
  /** Short prompts for the person reviewing: where to look first, and why. */
  humanFocusPrompts: string[];
}

const HIGH_BLAST_RADIUS_RE =
  /(?:^|\/)(?:auth|security|permissions?|migrations?|rbac|acl|billing|payment|webhook|middleware|firestore\.rules)/i;
const PATH_NOISE = new Set([
  'index',
  'src',
  'lib',
  'packages',
  'services',
  'apps',
  'test',
  'spec',
  'json',
  'yaml',
]);

/**
 * What deserves a person's attention across the whole diff: removed guards, new helpers that duplicate
 * each other, high-risk files the description does not mention, unbounded shortcuts, and files changed
 * against the description's own out-of-scope list.
 */
export function analyzeAttentionSignals(
  files: readonly ClassifiedFile[],
  pullRequest: PullRequestText | null,
): AttentionSignals {
  const removedGuards: RemovedGuard[] = [];
  const addedSymbols: AddedSymbol[] = [];
  const shortcuts: Shortcut[] = [];
  const symbolToFiles = new Map<string, AddedSymbol[]>();
  const room = (list: unknown[]): number => Math.max(0, MAX_SIGNALS - list.length);

  for (const f of files) {
    removedGuards.push(...f.removedGuards.slice(0, room(removedGuards)));
    shortcuts.push(...f.shortcuts.slice(0, room(shortcuts)));
    for (const sym of f.addedSymbols) {
      if (addedSymbols.length < MAX_SIGNALS) addedSymbols.push(sym);
      const where = symbolToFiles.get(sym.name) ?? [];
      where.push(sym);
      symbolToFiles.set(sym.name, where);
    }
  }

  const reuseCandidates: ReuseCandidate[] = [];
  for (const [name, locs] of symbolToFiles) {
    const first = locs[0];
    if (!first || locs.length < 2 || reuseCandidates.length >= MAX_SIGNALS) continue;
    reuseCandidates.push({
      name,
      addedIn: `${first.path}:${first.line}`,
      existingMatches: locs.slice(1, 11).map((l) => `${l.path}:${l.line}`),
      kind: 'duplicate-in-diff',
    });
  }

  const stealthChanges: StealthChange[] = [];
  const claimText = pullRequest ? `${pullRequest.title}\n${pullRequest.body}`.toLowerCase() : '';
  if (claimText.trim().length >= 12) {
    for (const f of files) {
      if (stealthChanges.length >= MAX_SIGNALS) break;
      if (f.group !== 'contracts' && !HIGH_BLAST_RADIUS_RE.test(f.path)) continue;
      if (f.additions + f.deletions === 0) continue;
      const tokens = f.path
        .toLowerCase()
        .split(/[/.\\_-]+/)
        .filter((t) => t.length >= 4 && !PATH_NOISE.has(t));
      const mentioned = tokens.length === 0 || tokens.some((tok) => claimText.includes(tok));
      if (!mentioned) {
        stealthChanges.push({
          path: f.path,
          group: f.group,
          category: f.category,
          additions: f.additions,
          deletions: f.deletions,
          reason: `High-blast-radius ${f.category || f.group} modified (+${f.additions}/-${f.deletions}) without mention in PR title/description`,
        });
      }
    }
  }

  const specAlignment = analyzeSpecAlignment(files, pullRequest);
  const rotRisk = shortcuts.filter((s) => s.rotRisk);
  const uncoveredClauses = specAlignment.specClauses.filter((c) => !c.covered);
  const firstThree = (items: string[]): string => items.slice(0, 3).join(', ');

  const humanFocusPrompts: string[] = [];
  if (specAlignment.negativeSpaceViolations.length > 0) {
    humanFocusPrompts.push(
      `Check ${specAlignment.negativeSpaceViolations.length} Negative-Space violation(s) (${firstThree(specAlignment.negativeSpaceViolations.map((v) => v.path))}) touching files marked Out-of-Scope.`,
    );
  }
  if (removedGuards.length > 0) {
    humanFocusPrompts.push(
      `Inspect ${removedGuards.length} removed guard(s) (${firstThree(removedGuards.map((g) => `${g.path}:${g.newLine}`))}) to confirm defensive checks were not silently dropped.`,
    );
  }
  if (stealthChanges.length > 0) {
    humanFocusPrompts.push(
      `Verify ${stealthChanges.length} unmentioned contract/security change(s) (${firstThree(stealthChanges.map((s) => s.path))}) not described in the PR summary.`,
    );
  }
  if (reuseCandidates.length > 0) {
    humanFocusPrompts.push(
      `Check ${reuseCandidates.length} newly added helper(s) (${firstThree(reuseCandidates.map((r) => `\`${r.name}\``))}) that overlap existing symbols.`,
    );
  }
  if (rotRisk.length > 0) {
    humanFocusPrompts.push(
      `Review ${rotRisk.length} unbounded deferral/shortcut comment(s) (${firstThree(rotRisk.map((s) => `${s.path}:${s.line}`))}) missing a ceiling and upgrade trigger.`,
    );
  }
  if (uncoveredClauses.length > 0) {
    humanFocusPrompts.push(
      `Verify ${uncoveredClauses.length} EARS/BDD acceptance clause(s) from the PR description that have no matching test in Layer 4.`,
    );
  }

  return {
    removedGuards,
    addedSymbols,
    reuseCandidates,
    stealthChanges,
    shortcuts,
    specAlignment,
    humanFocusPrompts,
  };
}

export interface ContractEntry {
  path: string;
  category: string;
  additions: number;
  deletions: number;
  summary: string;
  diffSummary: string;
  removedGuards: RemovedGuard[];
}

export interface FlowGroup {
  id: string;
  name: string;
  files: string[];
  additions: number;
  deletions: number;
  removedGuardsCount: number;
  summary: string;
}

export interface ConfigEntry {
  path: string;
  additions: number;
  deletions: number;
}

export interface DiffSize {
  files: number;
  changedLines: number;
  /** Past the point where the original's judge proposes splitting the review. */
  large: boolean;
}

/** From references/judge.md: more than 400 changed lines or more than 10 files is a lot for one review. */
export const LARGE_CHANGED_LINES = 400;
export const LARGE_FILES = 10;

export interface Classification {
  files: ClassifiedFile[];
  contracts: ContractEntry[];
  flows: FlowGroup[];
  testMatrix: TestSuite[];
  config: ConfigEntry[];
  attentionSignals: AttentionSignals;
  /** Changed source files with no changed test that looks like theirs. */
  untestedSources: string[];
  size: DiffSize;
}

function summariseContractDiff(file: ClassifiedFile): string {
  const highlights: string[] = [];
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      if (line.type === 'ctx') continue;
      const trimmed = line.content.trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*'))
        continue;
      highlights.push(`${line.type === 'add' ? '+' : '-'} ${trimmed}`);
      if (highlights.length >= 2) break;
    }
    if (highlights.length >= 2) break;
  }
  if (highlights.length > 0) return highlights.join(' ; ').slice(0, 180);
  return `+${file.additions} / -${file.deletions} lines changed in ${file.category || 'contract'}.`;
}

/** "refund-handler" for both src/refund-handler.ts and test/refund-handler.test.ts. */
function stem(filePath: string): string {
  const base = normalise(filePath).split('/').pop() ?? '';
  return base
    .replace(/\.[^.]+$/, '')
    .replace(/[._-](?:test|spec)$/i, '')
    .replace(/^test_/i, '')
    .replace(/Tests?$/, '')
    .toLowerCase();
}

/**
 * Sorts the files of a diff into the four groups, builds the behavioural test matrix, and collects the
 * attention signals. Pure: the same diff and description always give the same result.
 */
export function classifyDiff(
  diffFiles: readonly DiffFile[],
  pullRequest: PullRequestText | null = null,
): Classification {
  const files = diffFiles.map(classifyFile);
  const contracts: ContractEntry[] = [];
  const flows = new Map<string, FlowGroup>();
  const testMatrix: TestSuite[] = [];
  const config: ConfigEntry[] = [];

  for (const f of files) {
    if (f.group === 'contracts') {
      contracts.push({
        path: f.path,
        category: f.category,
        additions: f.additions,
        deletions: f.deletions,
        summary: `${f.category} (+${f.additions} / -${f.deletions})`,
        diffSummary: summariseContractDiff(f),
        removedGuards: f.removedGuards,
      });
    } else if (f.group === 'flows') {
      const group = flows.get(f.category) ?? {
        id: `flow-${flows.size + 1}`,
        name: f.category,
        files: [],
        additions: 0,
        deletions: 0,
        removedGuardsCount: 0,
        summary: '',
      };
      group.files.push(f.path);
      group.additions += f.additions;
      group.deletions += f.deletions;
      group.removedGuardsCount += f.removedGuards.length;
      group.summary = `${group.files.length} changed file(s) (+${group.additions} / -${group.deletions})`;
      flows.set(f.category, group);
    } else if (f.group === 'tests') {
      testMatrix.push(buildTestSuite(f, f.testCases, f.internalMocks));
    } else {
      config.push({ path: f.path, additions: f.additions, deletions: f.deletions });
    }
  }

  // Added: references/judge.md names "source changed with no test changed" as a trigger for the tests
  // lens, but the original's script never computed it. Pairing is by file name only, so it can miss a
  // test that covers the source under another name; it is a prompt to look, not a verdict.
  const testStems = new Set(files.filter((f) => f.group === 'tests').map((f) => stem(f.path)));
  const untestedSources = files
    .filter(
      (f) => f.kind === 'source' && f.status !== 'deleted' && f.additions > 0 && !testStems.has(stem(f.path)),
    )
    .map((f) => f.path)
    .slice(0, MAX_SIGNALS);

  const changedLines = files.reduce((sum, f) => sum + f.additions + f.deletions, 0);
  return {
    files,
    contracts,
    flows: [...flows.values()],
    testMatrix,
    config,
    attentionSignals: analyzeAttentionSignals(files, pullRequest),
    untestedSources,
    size: {
      files: files.length,
      changedLines,
      large: changedLines > LARGE_CHANGED_LINES || files.length > LARGE_FILES,
    },
  };
}
