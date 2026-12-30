import { expect, test } from 'vitest';
import { CLOUD_PLANNER_PRESET, cloudLines, plannerLines } from './cloud-handoff.js';
import { CLOUD_SPACE_WORDS, cloudAreaProblem, planDraftBody, plannerBranch } from './cloud-spaces.js';
import { addHandoffLine, type HandoffLine, HandoffRecordSchema, withHandoffSpace } from './handoff.js';
import { type Plan, PlanSchema } from './plan.js';
import { planHash } from './plan-hash.js';

const plan = (over: Partial<Plan> = {}): Plan =>
  PlanSchema.parse({
    version: 1,
    sliceKey: 'CLAIM-2',
    approach: 'One endpoint.',
    examples: [],
    tasks: [
      {
        id: 'T1',
        title: 'Claim status endpoint',
        repo: 'insurer/claims-service',
        changes: 'Add the endpoint.',
        examples: [],
        mergesDark: true,
        touches: ['contract'],
        files: ['src/status.ts'],
        verify: 'Run the tests.',
      },
    ],
    flag: { name: 'claims.status', description: 'Hides it' },
    openQuestions: ['Who owns the copy?'],
    ...over,
  });

const at = '2026-12-30T00:00:00.000Z';
const line = (over: Partial<HandoffLine> = {}): HandoffLine => ({
  at,
  key: 'CLAIM-2',
  event: 'started',
  mode: 'cloud',
  preset: 'cloud-agents',
  branch: 'rf/CLAIM-2-x',
  session: 'sess_1',
  ...over,
});

test('the waiting state is said in the one phrase, with who approves', () => {
  expect(CLOUD_SPACE_WORDS.planning).toContain('Waiting for plan approval in cloud-agents');
  expect(CLOUD_SPACE_WORDS.planning).toContain('Rangefinder cannot');
});

test('an area is a repo name from the config: one line, at most 100 characters, and never planner', () => {
  expect(cloudAreaProblem('insurer/claims-service')).toBeNull();
  expect(cloudAreaProblem('')).not.toBeNull();
  expect(cloudAreaProblem('a\nb')).not.toBeNull();
  expect(cloudAreaProblem('x'.repeat(101))).toMatch(/at most 100/);
  expect(cloudAreaProblem('x'.repeat(100))).toBeNull();
  for (const name of ['planner', 'Planner', ' PLANNER ']) expect(cloudAreaProblem(name), name).not.toBeNull();
});

test('the plan draft text is deterministic, names the plan by its hash, and says approval is not Rangefinder’s', () => {
  const p = plan();
  const hash = planHash(p);
  const a = planDraftBody(p, hash);
  const b = planDraftBody(plan(), hash);
  expect(a.problem).toBeNull();
  expect(a.body).toBe(b.body);
  expect(a.body).toContain(`sha-256 ${hash}`);
  expect(a.body).toContain("space owner's own act");
  expect(a.body).toContain('### T1: Claim status endpoint');
  expect(a.body).toContain('Who owns the copy?');
  expect(a.body).toContain('Verify: Run the tests.');
});

test('a plan too large for cloud-agents is said, in words, and nothing is produced', () => {
  const task = (id: string) => ({
    id,
    title: 'Big',
    repo: 'insurer/claims-service',
    changes: 'x'.repeat(20_000),
    examples: [],
    mergesDark: true,
    touches: [],
  });
  const big = plan({ tasks: ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'].map(task) });
  const out = planDraftBody(big, planHash(big));
  expect(out.body).toBe('');
  expect(out.problem).toMatch(/not saved there/);
});

test('plan text with control characters in a title is one line in the draft', () => {
  const p = plan({
    tasks: [{ ...plan().tasks[0], title: 'Line\nbreak\u0007 title' } as Plan['tasks'][number]],
  });
  const out = planDraftBody(p, planHash(p));
  expect(out.body).toContain('### T1: Line break title');
});

test('a hand-off note of version 1 reads as it did; a line added to a version 2 note keeps the space and the version', () => {
  const v1 = HandoffRecordSchema.parse({ version: 1, sliceKey: 'CLAIM-2', lines: [line()] });
  expect(v1.space).toBeUndefined();
  expect(addHandoffLine(v1, 'CLAIM-2', line({ event: 'finished', commits: 1 })).version).toBe(1);
  const v2 = withHandoffSpace(v1, 'CLAIM-2', { at, id: 'abc-1', name: 'CLAIM-2' });
  expect(HandoffRecordSchema.safeParse(v2).success).toBe(true);
  expect(v2.lines).toEqual(v1.lines);
  const more = addHandoffLine(v2, 'CLAIM-2', line({ event: 'finished', commits: 1 }));
  expect(more.version).toBe(2);
  expect(more.space).toEqual(v2.space);
  expect(more.lines).toHaveLength(2);
  expect(HandoffRecordSchema.safeParse(more).success).toBe(true);
});

test('a planner line is not a hand-off line, and the other way round', () => {
  const record = HandoffRecordSchema.parse({
    version: 1,
    sliceKey: 'CLAIM-2',
    lines: [
      line(),
      line({ preset: CLOUD_PLANNER_PRESET, branch: plannerBranch('CLAIM-2'), session: 'sess_2' }),
    ],
  });
  expect(cloudLines(record).map((l) => l.session)).toEqual(['sess_1']);
  expect(plannerLines(record).map((l) => l.session)).toEqual(['sess_2']);
  expect(plannerBranch('CLAIM-2')).toBe('rf/CLAIM-2-plan-draft');
});
