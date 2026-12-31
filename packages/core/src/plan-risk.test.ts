import { expect, test } from 'vitest';
import { makeExample } from './example-hash.js';
import { type Plan, PlanSchema, RISK_TIERS, taskTier, tierSaid } from './plan.js';
import { checkPlanRules, storedDataFiles } from './plan-check.js';
import { planHash } from './plan-hash.js';
import type { Slice } from './slice.js';

const e1 = makeExample('CLAIM-1-E1', 'a policy holder', 'they submit a claim', 'it is recorded');
const slice: Slice = {
  key: 'CLAIM-1',
  title: 'Claim for one item',
  featureKey: null,
  stage: 'ready',
  intent: 'Claim one item.',
  examples: [e1],
  owningTeam: 'claims',
  updatedAt: null,
};
type Raw = Record<string, unknown>;
const task = (id: string, over: Raw = {}): Raw => ({
  id,
  title: `Task ${id}`,
  repo: 'insurer/claims-service',
  changes: 'c',
  examples: [e1.id],
  mergesDark: true,
  touches: [],
  risk: 'medium',
  riskReason: 'A new endpoint other teams will call.',
  storedData: { changes: false },
  ...over,
});
const plan = (tasks: Raw[]): Plan =>
  PlanSchema.parse({
    version: 1,
    sliceKey: 'CLAIM-1',
    approach: 'a',
    examples: [{ id: e1.id, hash: e1.hash }],
    tasks,
    flag: { name: 'claims.submit', description: 'd' },
  });
const found = (p: Plan) => checkPlanRules(slice, p).findings;
const codes = (p: Plan) => found(p).map((f) => f.code);
/** A task as a plan held it before tiers: no tier, no reason, nothing of stored data. */
const before = (id: string, touches: string[]): Raw => {
  const { risk: _r, riskReason: _w, storedData: _s, ...old } = task(id, { touches });
  return old;
};

test('there are exactly three tiers, and a task says one with a reason in a line', () => {
  expect(RISK_TIERS).toEqual(['low', 'medium', 'high']);
  const p = plan([
    task('T1', { risk: 'high', riskReason: 'Moves money.' }),
    task('T2'),
    task('T3', { risk: 'low', riskReason: 'Copy only.' }),
  ]);
  expect(found(p)).toEqual([]);
  expect(checkPlanRules(slice, p).routes).toEqual([
    {
      taskId: 'T1',
      risk: 'high',
      reasons: [],
      review: 'named-reviewer',
      reason: 'Moves money.',
      mapped: false,
    },
    {
      taskId: 'T2',
      risk: 'medium',
      reasons: [],
      review: 'person-reads',
      reason: 'A new endpoint other teams will call.',
      mapped: false,
    },
    {
      taskId: 'T3',
      risk: 'low',
      reasons: [],
      review: 'automated-sampled',
      reason: 'Copy only.',
      mapped: false,
    },
  ]);
  expect(() => plan([task('T1', { risk: 'critical' })])).toThrow();
  expect(() => plan([task('T1', { riskReason: 'x'.repeat(301) })])).toThrow();
});

test('a plan written before tiers still reads, with the hash it had', () => {
  const old = plan([before('T1', ['data', 'contract']), before('T2', ['ui'])]);
  expect(old.tasks.every((t) => !('risk' in t) && !('riskReason' in t) && !('storedData' in t))).toBe(true);
  // Nothing is filled in, so the plan is what it was and an approval of it still names it.
  expect(planHash(old)).toBe(planHash(PlanSchema.parse(JSON.parse(JSON.stringify(old)))));
  expect(JSON.stringify(old)).not.toMatch(/risk|storedData/);
});

test('its tier is mapped by one rule, shown as mapped, and no reason is made up', () => {
  // The rule: what was high before (it touches a contract, stored data, security or money) is
  // high; everything else, which only the driver reviewed before, is low.
  const old = plan([before('T1', ['data', 'contract']), before('T2', ['ui']), before('T3', ['money'])]);
  expect(old.tasks.map((t) => taskTier(t))).toEqual([
    { tier: 'high', reason: null, mapped: true, from: ['data', 'contract'] },
    { tier: 'low', reason: null, mapped: true, from: [] },
    { tier: 'high', reason: null, mapped: true, from: ['money'] },
  ]);
  expect(checkPlanRules(slice, old).routes).toEqual([
    {
      taskId: 'T1',
      risk: 'high',
      reasons: ['data', 'contract'],
      review: 'named-reviewer',
      reason: null,
      mapped: true,
    },
    { taskId: 'T2', risk: 'low', reasons: [], review: 'automated-sampled', reason: null, mapped: true },
    { taskId: 'T3', risk: 'high', reasons: ['money'], review: 'named-reviewer', reason: null, mapped: true },
  ]);
  expect(tierSaid(taskTier(old.tasks[0] as Plan['tasks'][number]))).toBe(
    'high (the plan gives no tier: read from what it says it touches, data and contract)',
  );
  expect(tierSaid(taskTier(old.tasks[1] as Plan['tasks'][number]))).toBe(
    'low (the plan gives no tier: read as low because it says it touches nothing risky)',
  );
  expect(tierSaid({ tier: 'medium', reason: 'Why.', mapped: false, from: [] })).toBe('medium');
});

test('the check points out a task with no tier, saying what it was read as', () => {
  const p = plan([before('T1', ['data']), task('T2')]);
  expect(found(p).filter((f) => f.code === 'no_risk_tier')).toEqual([
    {
      code: 'no_risk_tier',
      severity: 'medium',
      taskId: 'T1',
      message:
        'Task T1 ("Task T1") gives no risk tier. It is read as high, from what it says it touches (data). Say low, medium or high, and why.',
    },
  ]);
});

test('and a task with a tier and no reason: a reason nobody can see is no reason', () => {
  for (const riskReason of [undefined, '', '   ', '\u3164', '\u2800\u034f']) {
    const p = plan([task('T1', { risk: 'high', riskReason }), task('T2')]);
    expect(found(p).filter((f) => f.taskId === 'T1')).toEqual([
      {
        code: 'no_risk_reason',
        severity: 'medium',
        taskId: 'T1',
        message: 'Task T1 ("Task T1") says its risk is high and gives no reason. Say why in a line.',
      },
    ]);
    expect(checkPlanRules(slice, p).routes[0]).toMatchObject({ risk: 'high', reason: null, mapped: false });
  }
});

test('a low tier is questioned, as advice, on a task that looks like it changes stored data, touches authentication, payments or permissions, or deletes data: and it says why it looks so', () => {
  const low = { risk: 'low', riskReason: 'Small.' };
  const cases: Array<[Raw, string]> = [
    [
      { storedData: { changes: true, what: 'A new column.', rollback: 'Drop it.' } },
      'changes stored data (because its "storedData" says so)',
    ],
    [{ touches: ['data'] }, 'changes stored data (because it says it touches data)'],
    [
      { files: ['db/migrations/0042_claims.sql'], storedData: { changes: true, rollback: 'Drop it.' } },
      'changes stored data (because its "storedData" says so)',
    ],
    [
      { touches: ['security'] },
      'touches authentication or permissions (because it says it touches security)',
    ],
    [
      { changes: 'Checks the permission of the caller before the claim is read.' },
      'touches authentication or permissions (because of the word "permission")',
    ],
    [
      { title: 'Sign-in with a one-time password' },
      'touches authentication or permissions (because of the word "Sign-in")',
    ],
    [
      { files: ['src/auth/session.ts'] },
      'touches authentication or permissions (because it names the file src/auth/session.ts)',
    ],
    [{ touches: ['money'] }, 'touches payments (because it says it touches money)'],
    [
      { changes: 'Sends the refund to the payment provider.' },
      'touches payments (because of the word "refund")',
    ],
    [
      { files: ['src/billing/invoice.ts'] },
      'touches payments (because it names the file src/billing/invoice.ts)',
    ],
    [
      { changes: 'Deletes claims older than seven years.' },
      'deletes data (because of the words "Deletes claims older than")',
    ],
    [
      { changes: 'Purges the records of closed accounts.' },
      'deletes data (because of the words "Purges the records")',
    ],
    [{ changes: 'Drops the column nobody reads.' }, 'deletes data (because of the words "Drops the column")'],
  ];
  for (const [over, why] of cases) {
    const p = plan([task('T1', { ...low, ...over }), task('T2')]);
    const said = found(p).filter((f) => f.code === 'low_risk_questioned');
    expect(said, why).toHaveLength(1);
    expect(said[0]).toMatchObject({ severity: 'medium', taskId: 'T1' });
    expect(said[0]?.message).toBe(
      `Task T1 ("${String(over.title ?? 'Task T1')}") says its risk is low, and it looks like it ${why}. Low means the automated review with a person sampling. Its reason: "Small." Say if it is not so. This is advice: you decide.`,
    );
  }
  // The same task at medium or high is not questioned, and neither is a plain low task.
  for (const risk of ['medium', 'high']) {
    expect(codes(plan([task('T1', { risk, touches: ['money'] }), task('T2')]))).not.toContain(
      'low_risk_questioned',
    );
  }
  expect(codes(plan([task('T1', low), task('T2')]))).toEqual([]);
});

test('what only looks like it by a part of a word, or in documentation, is not pointed out', () => {
  const low = { risk: 'low', riskReason: 'Small.' };
  const quiet: Raw[] = [
    // "authors" is not authentication.
    { files: ['src/authors/list.ts'], changes: 'Lists the authors of a claim note.' },
    // An import is not data.
    { changes: 'Deletes the unused import.' },
    { changes: 'Removes the dead code and erases the old comment.' },
    // Documentation about migrations is not a migration.
    { files: ['docs/migrations/README.md'] },
    { files: ['docs/auth/overview.md', 'README.md'] },
    // Words that only contain the signal words.
    { changes: 'Adds a signing-off line and a carded layout for discards.' },
    { files: ['src/authority/map.ts', 'src/paymentsummary.ts', 'src/security-notes.md'] },
  ];
  for (const over of quiet) {
    expect(codes(plan([task('T1', { ...low, ...over }), task('T2')])), JSON.stringify(over)).toEqual([]);
  }
  expect(
    storedDataFiles(['docs/migrations/README.md', 'doc/migrations/0001.sql', 'migrations/notes.md']),
  ).toEqual([]);
});

test('a plan where every task is low is pointed out, stated or mapped', () => {
  const low = { risk: 'low', riskReason: 'Small.' };
  expect(found(plan([task('T1', low), task('T2', low)])).at(-1)).toEqual({
    code: 'all_low_risk',
    severity: 'medium',
    message:
      'Every task in this plan is low risk, so no person is asked to read any of it: the automated review, with a person sampling. Is that right for the whole slice?',
  });
  expect(codes(plan([before('T1', []), before('T2', ['ui'])]))).toContain('all_low_risk');
  expect(codes(plan([task('T1', low), task('T2')]))).not.toContain('all_low_risk');
  expect(codes(plan([]))).not.toContain('all_low_risk');
});

test('files that look like a change to stored data are found by the signals the review already uses', () => {
  expect(
    storedDataFiles([
      'db/migrations/0042_add_claims.sql',
      'migration/V3__claims.sql',
      'alembic/versions/1a2b.py',
      'flyway/V1.sql',
      'prisma/schema.prisma',
      'db/schema.rb',
      'src/claims/handler.ts',
      'src/schema-form/Field.tsx',
      'docs/migrations.md',
    ]),
  ).toEqual([
    'db/migrations/0042_add_claims.sql',
    'migration/V3__claims.sql',
    'alembic/versions/1a2b.py',
    'flyway/V1.sql',
    'prisma/schema.prisma',
    'db/schema.rb',
  ]);
});

test('a task whose files look like a change to stored data and that does not say so is pointed out', () => {
  const files = ['db/migrations/0042_add_claims.sql', 'src/claims/handler.ts'];
  for (const storedData of [undefined, { changes: false }]) {
    const p = plan([task('T1', { files, storedData }), task('T2')]);
    expect(found(p).filter((f) => f.code === 'stored_data_not_said')).toEqual([
      {
        code: 'stored_data_not_said',
        severity: 'medium',
        taskId: 'T1',
        message:
          'Task T1 ("Task T1") looks like it changes stored data, because it names the file db/migrations/0042_add_claims.sql, and it does not say so. Say what changes and how it is rolled back, or say that it does not change stored data.',
      },
    ]);
  }
  const said = plan([
    task('T1', {
      files,
      storedData: { changes: true, what: 'A claims table.', rollback: 'Drop the table.' },
    }),
    task('T2'),
  ]);
  expect(codes(said)).toEqual([]);
});

test('a task that changes stored data says how it is rolled back, or that is pointed out', () => {
  for (const rollback of [undefined, ' ', '\u3164']) {
    const p = plan([
      task('T1', { storedData: { changes: true, what: 'A claims table.', rollback } }),
      task('T2'),
    ]);
    expect(found(p)).toEqual([
      {
        code: 'stored_data_no_rollback',
        severity: 'medium',
        taskId: 'T1',
        message: 'Task T1 ("Task T1") changes stored data and does not say how the change is rolled back.',
      },
    ]);
  }
});

test('a task that names many files may be too large to review in one sitting: advice, with the count, and nothing at the limit', () => {
  const files = (n: number) => Array.from({ length: n }, (_, i) => `src/claims/part${i}.ts`);
  expect(codes(plan([task('T1', { files: files(15) })]))).not.toContain('task_too_large');
  const big = found(plan([task('T1', { files: files(16) })])).find((f) => f.code === 'task_too_large');
  expect(big).toMatchObject({ severity: 'medium', taskId: 'T1' });
  expect(big?.message).toContain('names 16 files');
  expect(big?.message).toContain('This is advice: you decide.');
});
