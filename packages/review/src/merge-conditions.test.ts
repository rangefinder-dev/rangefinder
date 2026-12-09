import { expect, test } from 'vitest';
import { type MergeConditionsInput, mergeConditions } from './merge-conditions.js';
import type { ReviewRecord } from './record.js';

const finding = (n: number, over: Partial<ReviewRecord['findings'][number]> = {}) => ({
  id: `M${n}`,
  risk: 'medium' as const,
  layer: 2 as const,
  lens: 'correctness' as const,
  file: 'src/a.ts',
  lines: { start: 1, end: 1 },
  title: `Finding ${n}`,
  body: 'It breaks.',
  action: 'Fix it.',
  fingerprint: n.toString(16).padStart(16, '0'),
  ...over,
});
const decided = { decision: 'must-fix' as const, note: '', by: 'Sam', at: '2026-12-01T00:00:00.000Z' };
const record = (over: Partial<ReviewRecord> = {}): ReviewRecord => ({
  version: 1,
  number: 1,
  headSha: 'a'.repeat(40),
  sliceKey: 'CLAIM-1',
  modelPass: 'ran',
  findings: [],
  decisions: {},
  earlier: [],
  ...over,
});
const passed = { checks: [{ name: 'build', state: 'passed' as const }], truncated: false };
const input = (over: Partial<MergeConditionsInput> = {}): MergeConditionsInput => ({
  record: record(),
  upToDate: true,
  route: { tier: 'low', taskKey: 'CLAIM-11', reviewer: null, reviewerMissing: false, cannotTell: false },
  checks: passed,
  blockingChecks: [],
  ...over,
});
const by = (conditions: ReturnType<typeof mergeConditions>, id: string) => {
  const found = conditions.find((c) => c.id === id);
  if (!found) throw new Error(`no condition ${id}`);
  return found;
};

test('there are five conditions, always in the book order, each answered yes, no or not known with its evidence', () => {
  const conditions = mergeConditions(input());
  expect(conditions.map((c) => c.id)).toEqual([
    'build-green',
    'blocking-checks',
    'reviewed-by-tier',
    'findings-answered',
    'inside-slice',
  ]);
  for (const c of conditions) {
    expect(['yes', 'no', 'not known']).toContain(c.answer);
    expect(c.evidence.length).toBeGreaterThan(10);
    expect(c.label.length).toBeGreaterThan(5);
  }
});

test('green build: yes when every check passed, no when one failed, not known when one is still running or none could be read', () => {
  expect(by(mergeConditions(input()), 'build-green')).toMatchObject({ answer: 'yes' });
  const failed = mergeConditions(
    input({
      checks: {
        checks: [
          { name: 'build', state: 'passed' },
          { name: 'lint', state: 'failed' },
        ],
        truncated: false,
      },
    }),
  );
  expect(by(failed, 'build-green')).toMatchObject({ answer: 'no' });
  expect(by(failed, 'build-green').evidence).toContain('lint');
  const running = mergeConditions(
    input({ checks: { checks: [{ name: 'e2e', state: 'pending' }], truncated: false } }),
  );
  expect(by(running, 'build-green')).toMatchObject({ answer: 'not known' });
  const unread = mergeConditions(input({ checks: null }));
  expect(by(unread, 'build-green')).toMatchObject({ answer: 'not known' });
  expect(by(unread, 'build-green').evidence).toMatch(/could not be read/);
  const none = mergeConditions(input({ checks: { checks: [], truncated: false } }));
  expect(by(none, 'build-green')).toMatchObject({ answer: 'not known' });
});

test('green build never says yes from a cut list of checks', () => {
  const cut = mergeConditions(input({ checks: { ...passed, truncated: true } }));
  expect(by(cut, 'build-green').answer).toBe('not known');
  expect(by(cut, 'build-green').evidence).toMatch(/first/);
});

test('blocking checks: not known without a list, yes when each named check passed, no when one failed, not known when one has no result', () => {
  expect(by(mergeConditions(input()), 'blocking-checks')).toMatchObject({ answer: 'not known' });
  expect(by(mergeConditions(input()), 'blocking-checks').evidence).toContain('review.blockingChecks');
  const checks = {
    checks: [
      { name: 'build', state: 'passed' as const },
      { name: 'secrets', state: 'failed' as const },
      { name: 'style', state: 'failed' as const },
    ],
    truncated: false,
  };
  // A failing check that is not on the list does not count against this condition.
  expect(by(mergeConditions(input({ checks, blockingChecks: ['build'] })), 'blocking-checks').answer).toBe(
    'yes',
  );
  const no = by(mergeConditions(input({ checks, blockingChecks: ['Build', 'secrets'] })), 'blocking-checks');
  expect(no.answer).toBe('no');
  expect(no.evidence).toContain('secrets');
  const missing = by(
    mergeConditions(input({ checks, blockingChecks: ['build', 'sast'] })),
    'blocking-checks',
  );
  expect(missing.answer).toBe('not known');
  expect(missing.evidence).toContain('sast');
  expect(
    by(mergeConditions(input({ checks: null, blockingChecks: ['build'] })), 'blocking-checks').answer,
  ).toBe('not known');
});

test('every finding answered counts undecided findings at every risk level', () => {
  const findings = [
    finding(1, { risk: 'high', id: 'H1' }),
    finding(2, { risk: 'low', id: 'L1' }),
    finding(3, { risk: 'nit', id: 'N1' }),
  ];
  const none = mergeConditions(input({ record: record({ findings }) }));
  expect(by(none, 'findings-answered')).toMatchObject({ answer: 'no' });
  expect(by(none, 'findings-answered').evidence).toContain('3 of 3');
  const some = mergeConditions(
    input({
      record: record({ findings, decisions: { [findings[0]?.fingerprint ?? '']: decided } }),
    }),
  );
  expect(by(some, 'findings-answered').evidence).toContain('2 of 3');
  const all = mergeConditions(
    input({
      record: record({
        findings,
        decisions: Object.fromEntries(findings.map((f) => [f.fingerprint, decided])),
      }),
    }),
  );
  expect(by(all, 'findings-answered')).toMatchObject({ answer: 'yes' });
  // Marked must fix is an answer, and not a sign that it was fixed: the panel says how many still wait on a fix.
  expect(by(all, 'findings-answered').evidence).toMatch(
    /3 are marked must fix: that is an answer, not a sign they are fixed/,
  );
  const kept = { ...decided, decision: 'comment' as const, note: 'Seen.' };
  const noFix = mergeConditions(
    input({
      record: record({
        findings,
        decisions: Object.fromEntries(findings.map((f) => [f.fingerprint, kept])),
      }),
    }),
  );
  expect(by(noFix, 'findings-answered').evidence).not.toMatch(/must fix/);
});

test('with no review, or a review of an earlier version, findings and scope are not known, and nothing is guessed', () => {
  const none = mergeConditions(input({ record: null }));
  expect(by(none, 'findings-answered').answer).toBe('not known');
  expect(by(none, 'inside-slice').answer).toBe('not known');
  expect(by(none, 'reviewed-by-tier').answer).toBe('not known');
  const stale = mergeConditions(input({ record: record({ findings: [finding(1)] }), upToDate: false }));
  expect(by(stale, 'findings-answered').answer).toBe('not known');
  expect(by(stale, 'findings-answered').evidence).toMatch(/earlier version/);
});

test('a review in which the model did not run says so beside a yes', () => {
  const rules = mergeConditions(input({ record: record({ modelPass: 'skipped' }) }));
  expect(by(rules, 'findings-answered').answer).toBe('yes');
  expect(by(rules, 'findings-answered').evidence).toMatch(/model did not run/i);
});

test('inside the slice: no when a finding says work is out of scope, answered or not; yes when none does and a specification was used', () => {
  const scoped = finding(1, {
    risk: 'low',
    id: 'L1',
    outOfScope: { id: 'O1', text: 'Refunds are not part of this slice.' },
  });
  const out = mergeConditions(
    input({
      record: record({
        findings: [scoped],
        decisions: { [scoped.fingerprint]: decided },
        specification: 'used',
      }),
    }),
  );
  expect(by(out, 'inside-slice')).toMatchObject({ answer: 'no' });
  expect(by(out, 'inside-slice').evidence).toContain('O1');
  const inside = mergeConditions(input({ record: record({ specification: 'used' }) }));
  expect(by(inside, 'inside-slice').answer).toBe('yes');
  for (const modelPass of ['skipped', 'failed'] as const) {
    const noModel = mergeConditions(input({ record: record({ specification: 'used', modelPass }) }));
    expect(by(noModel, 'inside-slice').answer).toBe('not known');
    expect(by(noModel, 'inside-slice').evidence).toMatch(/model/);
  }
  const noSpec = mergeConditions(input({ record: record({ specification: 'none' }) }));
  expect(by(noSpec, 'inside-slice').answer).toBe('not known');
  expect(by(noSpec, 'inside-slice').evidence).toMatch(/specification/);
  const unsaid = mergeConditions(input({ record: record() }));
  expect(by(unsaid, 'inside-slice').answer).toBe('not known');
});

test('review by the tier: low is the automated review, current; medium and high never say yes, because who approved is not read', () => {
  expect(by(mergeConditions(input()), 'reviewed-by-tier')).toMatchObject({ answer: 'yes' });
  const rulesOnly = mergeConditions(input({ record: record({ modelPass: 'skipped' }) }));
  expect(by(rulesOnly, 'reviewed-by-tier').answer).toBe('not known');
  const medium = mergeConditions(
    input({
      route: {
        tier: 'medium',
        taskKey: 'CLAIM-11',
        reviewer: 'Sam',
        reviewerMissing: false,
        cannotTell: false,
      },
    }),
  );
  expect(by(medium, 'reviewed-by-tier').answer).toBe('not known');
  expect(by(medium, 'reviewed-by-tier').evidence).toMatch(/asked, or has reviewed|who approved/);
  const highMissing = mergeConditions(
    input({
      route: {
        tier: 'high',
        taskKey: 'CLAIM-11',
        reviewer: 'Tom (tom)',
        reviewerMissing: true,
        cannotTell: false,
      },
    }),
  );
  expect(by(highMissing, 'reviewed-by-tier')).toMatchObject({ answer: 'no' });
  const highNobody = mergeConditions(
    input({
      route: { tier: 'high', taskKey: 'CLAIM-11', reviewer: null, reviewerMissing: false, cannotTell: false },
    }),
  );
  expect(by(highNobody, 'reviewed-by-tier')).toMatchObject({ answer: 'no' });
  expect(by(highNobody, 'reviewed-by-tier').evidence).toMatch(/no reviewer/);
  const unknownTier = mergeConditions(input({ route: null }));
  expect(by(unknownTier, 'reviewed-by-tier').answer).toBe('not known');
});

test('the conditions never say a pull request may or may not merge', () => {
  const all = mergeConditions(input());
  const text = all.map((c) => `${c.label} ${c.evidence}`).join(' ');
  expect(text).not.toMatch(/\b(ready to merge|may merge|safe to merge|can merge|blocked|approves)\b/i);
});
