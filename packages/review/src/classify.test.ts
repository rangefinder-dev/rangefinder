import { expect, test } from 'vitest';
import {
  analyzeSpecAlignment,
  classifyDiff,
  classifyFilePath,
  extractRemovedGuards,
  extractShortcuts,
  inferFlowName,
  MAX_SIGNALS,
} from './classify.js';
import type { DiffHunk } from './diff.js';
import { parseUnifiedDiff } from './diff.js';
import {
  ATTENTION_DIFF,
  DUPLICATE_HELPER_DIFF,
  GIT_DIFF,
  SHORTCUTS_DIFF,
  SHORTCUTS_PR,
} from './fixtures/diffs.js';

const addLines = (...texts: string[]): DiffHunk[] => [
  {
    header: '@@ -0,0 +1 @@',
    context: '',
    oldStart: 0,
    newStart: 1,
    lines: texts.map((content, i) => ({ type: 'add', content, oldNumber: null, newNumber: i + 1 })),
  },
];

test("the original's three path cases land in the same groups", () => {
  expect(
    classifyFilePath(
      'services/loyalty/member-services/src/functions/close-account/close-account.openapi-spec.ts',
    ).group,
  ).toBe('contracts');
  expect(
    classifyFilePath('services/loyalty/member-services/test/functions/onboard/service-handler.test.ts').group,
  ).toBe('tests');
  expect(
    classifyFilePath('services/loyalty/member-services/src/functions/close-account/service-handler.ts').group,
  ).toBe('flows');
  expect(classifyFilePath('.agents/skills/crv-code-review/SKILL.md')).toMatchObject({
    group: 'contracts',
    category: 'AI Harness / Prompt Contract',
  });
});

test.each([
  ['src/claims/submit.ts', 'source', 'flows'],
  ['src\\claims\\submit.ts', 'source', 'flows'],
  ['src/claims/submit.test.ts', 'test', 'tests'],
  ['src/claims/submit.spec.tsx', 'test', 'tests'],
  ['src/__tests__/submit.ts', 'test', 'tests'],
  ['tests/test_claims.py', 'test', 'tests'],
  ['pkg/claims/submit_test.go', 'test', 'tests'],
  ['src/test/java/ClaimTest.java', 'test', 'tests'],
  ['api/claims.openapi.yaml', 'contract', 'contracts'],
  ['proto/claims.proto', 'contract', 'contracts'],
  ['src/schema/claim.ts', 'contract', 'contracts'],
  ['docs/design/adr-012-claims.md', 'contract', 'contracts'],
  ['AGENTS.md', 'contract', 'contracts'],
  ['package.json', 'config', 'config'],
  ['tsconfig.base.json', 'config', 'config'],
  ['config/settings.yaml', 'config', 'flows'],
  ['.env.example', 'config', 'flows'],
  ['db/migrations/0042_add_claims.sql', 'migration', 'flows'],
  ['db/migrations/0043_claim_schema.sql', 'migration', 'contracts'],
  ['dist/bundle.js', 'generated', 'flows'],
  ['web/app.min.js', 'generated', 'flows'],
  ['src/gen/claims.pb.go', 'generated', 'flows'],
  ['package-lock.json', 'lockfile', 'config'],
  ['pnpm-lock.yaml', 'lockfile', 'config'],
  ['yarn.lock', 'lockfile', 'config'],
  ['services/api/go.sum', 'lockfile', 'config'],
  ['README.md', 'docs', 'flows'],
  ['docs/guide/setup.rst', 'docs', 'flows'],
  ['infra/main.tf', 'infra', 'flows'],
  ['Dockerfile', 'infra', 'flows'],
  ['.github/workflows/ci.yml', 'infra', 'flows'],
])('%s is kind %s in group %s', (path, kind, group) => {
  expect(classifyFilePath(path)).toMatchObject({ kind, group });
});

test('contract categories follow the original', () => {
  expect(classifyFilePath('api/claims.openapi.yaml').category).toBe('OpenAPI Contract');
  expect(classifyFilePath('src/feature-flags.ts').category).toBe('Feature Flag Contract');
  expect(classifyFilePath('src/events/claim-event-schema.ts').category).toBe('Domain / Event Schema');
  expect(classifyFilePath('docs/design/claims.md').category).toBe('ADR / Solution Design');
  expect(classifyFilePath('src/claim.graphql').category).toBe('Contract / Schema');
});

test('flow names follow the original', () => {
  expect(inferFlowName('packages/checkout/src/controllers/refund/handler.ts')).toBe(
    'Feature / Handler: refund',
  );
  expect(inferFlowName('apps/web-portal/src/checkout.ts')).toBe('apps/web-portal');
  expect(inferFlowName('services/loyalty/member-services/src/x.ts')).toBe('services/loyalty/member-services');
  expect(inferFlowName('src/auth/login.ts')).toBe('src/auth');
  expect(inferFlowName('main.ts')).toBe('Core Production Logic');
});

test('attention signals: removed guards, a duplicated helper and a stealth change', () => {
  const c = classifyDiff(parseUnifiedDiff(ATTENTION_DIFF), {
    title: 'feat(billing): update refund and invoice handlers',
    body: 'Updates refund-handler and invoice-handler formatting.',
  });
  const s = c.attentionSignals;
  expect(s.removedGuards.map((g) => g.category)).toEqual(['auth-permission-check', 'schema-validation']);
  expect(s.removedGuards[0]).toMatchObject({
    path: 'services/billing/src/refund-handler.ts',
    oldLine: 10,
    newLine: 10,
  });
  expect(s.reuseCandidates).toEqual([
    {
      name: 'formatRefundCurrency',
      addedIn: 'services/billing/src/refund-handler.ts:13',
      existingMatches: ['services/billing/src/invoice-handler.ts:1'],
      kind: 'duplicate-in-diff',
    },
  ]);
  expect(s.stealthChanges.map((x) => x.path)).toEqual(['services/auth/src/permissions.ts']);
  expect(s.humanFocusPrompts.join('\n')).toMatch(/2 removed guard\(s\)/);
  expect(s.humanFocusPrompts.join('\n')).toMatch(/1 unmentioned contract\/security change/);
  expect(c.flows.map((f) => [f.name, f.files.length, f.removedGuardsCount])).toEqual([
    ['services/billing', 2, 2],
    ['services/auth', 1, 0],
  ]);
  expect(c.testMatrix).toHaveLength(1);
});

test('a guard that is moved, not removed, is not reported', () => {
  const c = classifyDiff(
    parseUnifiedDiff(
      [
        'diff --git a/src/a.ts b/src/a.ts',
        '@@ -1,3 +1,3 @@',
        '-  if (!isAuthorized(user)) throw new Error("no");',
        '+  if (!isAuthorized(user, scope)) throw new Error("no");',
        '-  // if (x) return;',
      ].join('\n'),
    ),
  );
  expect(c.attentionSignals.removedGuards).toEqual([]);
});

test('with no description there is nothing to call a stealth change', () => {
  expect(classifyDiff(parseUnifiedDiff(ATTENTION_DIFF)).attentionSignals.stealthChanges).toEqual([]);
});

test('shortcuts: a bounded shortcut is a decision, an open TODO is rot risk', () => {
  const c = classifyDiff(parseUnifiedDiff(SHORTCUTS_DIFF), SHORTCUTS_PR);
  const shortcuts = c.attentionSignals.shortcuts;
  expect(shortcuts).toHaveLength(2);
  expect(shortcuts.find((s) => s.marker === 'shortcut')).toMatchObject({
    hasTrigger: true,
    rotRisk: false,
    line: 3,
  });
  expect(shortcuts.find((s) => s.marker === 'todo')).toMatchObject({ hasTrigger: false, rotRisk: true });
});

test('M1: hyphenated ceilings are bounded shortcuts', () => {
  const [a, b] = extractShortcuts(
    'src/cache.ts',
    addLines(
      '// shortcut: in-memory map for <1000 users, migrate to Redis',
      '// shortcut: single-node scheduler, move to a queue when we add a second worker',
    ),
  );
  expect(a).toMatchObject({
    hasTrigger: true,
    rotRisk: false,
    ceiling: 'in-memory map for <1000 users',
    upgrade: 'migrate to Redis',
  });
  expect(b).toMatchObject({ hasTrigger: true, ceiling: 'single-node scheduler' });
});

test('M1: trailing comments after a quoted string are found; markers inside strings are not', () => {
  const found = extractShortcuts(
    'src/a.ts',
    addLines('const s = "a"; // TODO: remove', "const t = 'b'; // shortcut: 100 rows, switch to paging"),
  );
  expect(found.map((s) => s.marker)).toEqual(['todo', 'shortcut']);
  expect(found[1]?.hasTrigger).toBe(true);
  expect(extractShortcuts('src/a.ts', addLines('const s = "// TODO: not a comment";'))).toEqual([]);
});

test('shortcuts in docs and tests are not collected', () => {
  expect(extractShortcuts('README.md', addLines('// TODO: later'))).toEqual([]);
  expect(extractShortcuts('src/a.test.ts', addLines('// TODO: later'))).toEqual([]);
});

test('spec alignment: out-of-scope, precedents and clauses from the description', () => {
  const spec = classifyDiff(parseUnifiedDiff(SHORTCUTS_DIFF), SHORTCUTS_PR).attentionSignals.specAlignment;
  expect(spec.outOfScope).toHaveLength(1);
  expect(spec.negativeSpaceViolations.map((v) => v.path)).toEqual(['packages/legacy-auth/src/session.ts']);
  expect(spec.repoPrecedents).toHaveLength(1);
  expect(spec.specClauses.map((c) => [c.kind, c.covered])).toEqual([
    ['EARS', true],
    ['BDD', false],
  ]);
});

const changed = (path: string) => ({ path, additions: 1, deletions: 0, testCases: [] });

test('M3: * and ** globs in out-of-scope rules flag matching files', () => {
  const spec = analyzeSpecAlignment(
    [changed('src/auth.ts'), changed('packages/billing/migrations/001.sql'), changed('src/ok/readme.txt')],
    { title: '', body: '## Out of scope\n- Do not touch `src/*.ts`\n- Leave `packages/*/migrations` alone' },
  );
  expect(spec.negativeSpaceViolations.map((v) => v.path).sort()).toEqual([
    'packages/billing/migrations/001.sql',
    'src/auth.ts',
  ]);
});

test('M3: plain lines under Out of scope and Repo precedent are recorded', () => {
  const spec = analyzeSpecAlignment([changed('src/payments/charge.ts')], {
    title: '',
    body: '## Out of scope\nDo not modify src/payments/charge.ts in this PR.\n\n## Repo precedent\nMirror src/orders/create.ts for the handler shape.\n',
  });
  expect(spec.outOfScope).toHaveLength(1);
  expect(spec.repoPrecedents).toHaveLength(1);
  expect(spec.negativeSpaceViolations[0]?.path).toBe('src/payments/charge.ts');
});

test('a hostile description cannot make the scan run away or throw', () => {
  const body = [
    '## Out of scope',
    `- \`${'**a'.repeat(200)}\``,
    `- \`${'*/'.repeat(50)}x.ts\``,
    '- `src/(((.ts` and `[z-a].ts`',
    '## Acceptance',
    `- Given ${'Given When '.repeat(3_000)}`,
    `- WHEN ${'x SHALL IF '.repeat(3_000)}`,
  ].join('\n');
  const files = Array.from({ length: 500 }, (_, i) => changed(`src/${'a/'.repeat(100)}f${i}.ts`));
  const started = performance.now();
  const spec = analyzeSpecAlignment(files, { title: '', body });
  expect(performance.now() - started).toBeLessThan(5_000);
  expect(spec.negativeSpaceViolations).toEqual([]);
});

test('signal lists are bounded however many the diff produces', () => {
  const lines = Array.from({ length: 2_000 }, (_, i) => `+// TODO: thing ${i}`).join('\n');
  const guards = Array.from({ length: 2_000 }, (_, i) => `-  if (!ok${i}) return;`).join('\n');
  const c = classifyDiff(
    parseUnifiedDiff(`diff --git a/src/a.ts b/src/a.ts\n@@ -1,2000 +1,2000 @@\n${guards}\n${lines}`),
  );
  expect(c.attentionSignals.shortcuts).toHaveLength(MAX_SIGNALS);
  expect(c.attentionSignals.removedGuards).toHaveLength(MAX_SIGNALS);
});

test('generated files and lockfiles are not scanned for signals', () => {
  const c = classifyDiff(
    parseUnifiedDiff(
      [
        'diff --git a/dist/app.js b/dist/app.js',
        '@@ -1,2 +1,2 @@',
        '-if (!isAuthorized(u)) throw new Error("x");',
        '+// TODO: nothing',
        '+export function generatedHelper() {}',
      ].join('\n'),
    ),
  );
  expect(c.attentionSignals).toMatchObject({ removedGuards: [], shortcuts: [], addedSymbols: [] });
});

test('source changed with no changed test of the same name is listed; paired source is not', () => {
  const c = classifyDiff(parseUnifiedDiff(GIT_DIFF));
  expect(c.untestedSources).toEqual(['src/claims/new-name.ts']);
  expect(classifyDiff(parseUnifiedDiff(DUPLICATE_HELPER_DIFF)).untestedSources).toEqual([
    'src/a.ts',
    'src/b.ts',
  ]);
});

test('size: a change past the thresholds is marked large', () => {
  expect(classifyDiff(parseUnifiedDiff(GIT_DIFF)).size).toEqual({ files: 5, changedLines: 15, large: false });
  const eleven = Array.from(
    { length: 11 },
    (_, i) => `diff --git a/f${i}.ts b/f${i}.ts\n@@ -1 +1 @@\n+x`,
  ).join('\n');
  expect(classifyDiff(parseUnifiedDiff(eleven)).size.large).toBe(true);
  const long = `diff --git a/f.ts b/f.ts\n@@ -1 +1,401 @@\n${'+x\n'.repeat(401)}`;
  expect(classifyDiff(parseUnifiedDiff(long)).size.large).toBe(true);
});

test('a huge hunk of removed guards is scanned in time proportional to its size', () => {
  // The worst case: every removed guard has its equivalent only at the very end of what was added.
  const n = 20_000;
  const lines = [
    ...Array.from({ length: n }, (_, i) => ({
      type: 'del' as const,
      content: `  if (!ok${i}) return fail(${i});`,
    })),
    ...Array.from({ length: n }, (_, i) => ({
      type: 'add' as const,
      content: `  const value${i} = compute(${i});`,
    })),
    { type: 'add' as const, content: '  if (!ok) throw new Error("no");' },
  ];
  const hunk = { header: '', context: '', oldStart: 1, newStart: 1, lines } as unknown as DiffHunk;
  const started = performance.now();
  const removed = extractRemovedGuards('src/a.ts', [hunk]);
  expect(performance.now() - started).toBeLessThan(1_500);
  expect(removed).toEqual([]);
});
