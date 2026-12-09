import { expect, test } from 'vitest';
import { makeExample } from './example-hash.js';
import { type Plan, PlanSchema } from './plan.js';
import { checkPlanRules } from './plan-check.js';
import type { Slice } from './slice.js';

const e1 = makeExample('CLAIM-1-E1', 'a policy holder', 'they submit a claim', 'it is recorded');
const e2 = makeExample('CLAIM-1-E2', 'a claim form', 'the photo cannot be read', 'they are asked again');
const slice: Slice = {
  key: 'CLAIM-1',
  title: 'Claim for one item',
  featureKey: 'CLAIM-102',
  stage: 'ready',
  intent: 'Claim one item.',
  examples: [e1, e2],
  owningTeam: 'claims',
  updatedAt: '2026-11-22T00:00:00.000Z',
};
const plan = (change: (p: Record<string, unknown>) => void = () => {}): Plan => {
  const raw: Record<string, unknown> = {
    version: 1,
    sliceKey: 'CLAIM-1',
    approach: 'Endpoint and form.',
    examples: [
      { id: e1.id, hash: e1.hash },
      { id: e2.id, hash: e2.hash },
    ],
    tasks: [
      {
        id: 'T1',
        title: 'Endpoint',
        repo: 'insurer/claims-service',
        changes: 'c, with a contract test',
        examples: [e1.id],
        mergesDark: true,
        touches: [],
        risk: 'medium',
        riskReason: 'A new endpoint.',
      },
      {
        id: 'T2',
        title: 'Form',
        repo: 'insurer/ios-app',
        changes: 'c',
        examples: [e1.id, e2.id],
        mergesDark: true,
        touches: [],
        risk: 'low',
        riskReason: 'A form.',
      },
    ],
    // Across two repos: the interface is agreed first, and a task has a contract test against it.
    interfaces: [{ name: 'Claim status', between: ['T1', 'T2'], description: 'd' }],
    flag: { name: 'claims.submit', description: 'd' },
  };
  change(raw);
  return PlanSchema.parse(raw);
};
const codes = (p: Plan, s: Slice = slice) => checkPlanRules(s, p).findings.map((f) => f.code);
type RawTask = {
  id: string;
  examples: string[];
  touches: string[];
  mergesDark: boolean;
  repo: string;
  changes: string;
};
const tasks = (p: Record<string, unknown>) => p.tasks as RawTask[];
const taskAt = (p: Record<string, unknown>, index: number): RawTask => {
  const found = tasks(p)[index];
  if (!found) throw new Error(`the test plan has no task at ${index}`);
  return found;
};

test('a plan that covers every example, adds nothing extra and names a flag has no findings', () => {
  const result = checkPlanRules(slice, plan());
  expect(result.findings).toEqual([]);
  expect(result.routes).toEqual([
    {
      taskId: 'T1',
      risk: 'medium',
      reasons: [],
      review: 'person-reads',
      reason: 'A new endpoint.',
      mapped: false,
    },
    { taskId: 'T2', risk: 'low', reasons: [], review: 'automated-sampled', reason: 'A form.', mapped: false },
  ]);
});

test('an example no task serves is reported, naming the example', () => {
  const result = checkPlanRules(
    slice,
    plan((p) => {
      taskAt(p, 1).examples = [e1.id];
    }),
  );
  expect(result.findings).toEqual([
    {
      code: 'example_not_covered',
      severity: 'high',
      message: 'No task serves example CLAIM-1-E2 ("the photo cannot be read").',
      exampleId: e2.id,
    },
  ]);
});

test('a task that serves no example may be something nobody asked for', () => {
  const result = checkPlanRules(
    slice,
    plan((p) => {
      tasks(p).push({
        id: 'T3',
        title: 'Dashboard',
        repo: 'insurer/ios-app',
        changes: 'c',
        examples: [],
        mergesDark: true,
        touches: [],
        risk: 'medium',
        riskReason: 'A new screen.',
      } as never);
    }),
  );
  expect(result.findings).toEqual([
    {
      code: 'task_serves_no_example',
      severity: 'high',
      message: 'Task T3 ("Dashboard") serves no example. Is it something the slice asked for?',
      taskId: 'T3',
    },
  ]);
});

test('a task that points at an example the slice does not have is reported', () => {
  expect(
    codes(
      plan((p) => {
        taskAt(p, 0).examples = ['CLAIM-1-E9'];
      }),
    ),
  ).toContain('unknown_example');
});

test('a plan written against different wording of an example is stale', () => {
  const result = checkPlanRules(
    slice,
    plan((p) => {
      const first = (p.examples as Array<{ hash: string }>)[0];
      if (first) first.hash = 'ffffffffffff';
    }),
  );
  expect(result.findings).toEqual([
    {
      code: 'stale_plan',
      severity: 'high',
      message:
        'Example CLAIM-1-E1 has been reworded since this plan was written. Re-plan against the current wording.',
      exampleId: e1.id,
    },
  ]);
});

test('a plan that does not say which examples it was written against is stale by default', () => {
  expect(
    codes(
      plan((p) => {
        p.examples = [{ id: e1.id, hash: e1.hash }];
      }),
    ),
  ).toContain('stale_plan');
});

test('a plan for another slice is refused outright', () => {
  const result = checkPlanRules(
    slice,
    plan((p) => {
      p.sliceKey = 'CLAIM-2';
    }),
  );
  expect(result.findings).toEqual([
    { code: 'wrong_slice', severity: 'high', message: 'This plan is for CLAIM-2, not CLAIM-1.' },
  ]);
  expect(result.routes).toEqual([]);
});

test('something new that serves no example is flagged as possibly not asked for', () => {
  const result = checkPlanRules(
    slice,
    plan((p) => {
      p.introduces = [
        { kind: 'dependency', name: 'photo-upload-kit', why: 'upload photos', examples: [] },
        { kind: 'screen', name: 'Claim history', why: 'nice to have', examples: ['CLAIM-1-E9'] },
        { kind: 'endpoint', name: 'POST /claims', why: 'submit', examples: [e1.id] },
      ];
    }),
  );
  expect(result.findings.map((f) => [f.code, f.message])).toEqual([
    ['unrequested_addition', 'The plan introduces a dependency "photo-upload-kit" that serves no example.'],
    ['unrequested_addition', 'The plan introduces a screen "Claim history" that serves no example.'],
  ]);
});

test('no flag named means the slice cannot stay dark', () => {
  const result = checkPlanRules(
    slice,
    plan((p) => {
      p.flag = null;
    }),
  );
  expect(result.findings).toEqual([
    {
      code: 'no_flag',
      severity: 'high',
      message: 'No feature flag is named, so nothing keeps this slice dark until it is released.',
    },
  ]);
});

test('a task that cannot merge dark is called out', () => {
  expect(
    checkPlanRules(
      slice,
      plan((p) => {
        taskAt(p, 0).mergesDark = false;
      }),
    ).findings,
  ).toEqual([
    {
      code: 'not_dark',
      severity: 'medium',
      message: 'Task T1 ("Endpoint") cannot merge dark. It will be visible as soon as it deploys.',
      taskId: 'T1',
    },
  ]);
});

test('open questions are surfaced: they are decisions for the product owner before the build', () => {
  expect(
    checkPlanRules(
      slice,
      plan((p) => {
        p.openQuestions = ['Is there a claim limit?'];
      }),
    ).findings,
  ).toEqual([
    {
      code: 'open_question',
      severity: 'medium',
      message: 'Open question for the product owner: Is there a claim limit?',
    },
  ]);
});

test('duplicate task ids and interfaces between unknown tasks are reported', () => {
  expect(
    codes(
      plan((p) => {
        taskAt(p, 1).id = 'T1';
      }),
    ),
  ).toContain('duplicate_task');
  expect(
    codes(
      plan((p) => {
        p.interfaces = [{ name: 'x', between: ['T1', 'T7'], description: 'd' }];
      }),
    ),
  ).toContain('unknown_task');
});

test('a slice with no examples cannot be planned against', () => {
  const bare = { ...slice, examples: [] };
  const result = checkPlanRules(
    bare,
    plan((p) => {
      p.examples = [];
      for (const t of tasks(p)) t.examples = [];
    }),
  );
  expect(result.findings[0]).toEqual({
    code: 'slice_has_no_examples',
    severity: 'high',
    message:
      'CLAIM-1 has no agreed examples, so there is nothing to check a plan against. Specify the slice first.',
  });
});

test('risk: the tier the plan states decides the review, and what a task touches is kept beside it', () => {
  const result = checkPlanRules(
    slice,
    plan((p) => {
      taskAt(p, 0).touches = ['data', 'contract'];
      taskAt(p, 1).touches = ['ui'];
    }),
  );
  expect(result.routes).toEqual([
    {
      taskId: 'T1',
      risk: 'medium',
      reasons: ['data', 'contract'],
      review: 'person-reads',
      reason: 'A new endpoint.',
      mapped: false,
    },
    { taskId: 'T2', risk: 'low', reasons: [], review: 'automated-sampled', reason: 'A form.', mapped: false },
  ]);
});

test('findings come most severe first, then in the order the plan gives things', () => {
  const result = checkPlanRules(
    slice,
    plan((p) => {
      p.openQuestions = ['q'];
      p.flag = null;
    }),
  );
  expect(result.findings.map((f) => f.severity)).toEqual(['high', 'medium']);
});

test('text from the plan is shortened in messages, so one field cannot flood the report', () => {
  const result = checkPlanRules(
    slice,
    plan((p) => {
      p.openQuestions = ['q'.repeat(1900)];
    }),
  );
  expect(result.findings[0]?.message.length).toBeLessThan(400);
});

test('a plan written against an example the slice no longer has is stale', () => {
  const result = checkPlanRules(
    slice,
    plan((p) => {
      (p.examples as unknown[]).push({ id: 'CLAIM-1-E7', hash: 'aaaaaaaaaaaa' });
    }),
  );
  expect(result.findings.map((f) => f.code)).toEqual(['stale_plan']);
  expect(result.findings[0]?.message).toContain('CLAIM-1-E7');
});

test('an unknown example is reported once, wherever it is named', () => {
  const result = checkPlanRules(
    slice,
    plan((p) => {
      taskAt(p, 0).examples = [e1.id, 'NOPE', 'NOPE'];
      p.introduces = [{ kind: 'endpoint', name: 'POST /claims', why: 'w', examples: [e1.id, 'NOPE-2'] }];
    }),
  );
  expect(result.findings.filter((f) => f.code === 'unknown_example').map((f) => f.message)).toEqual([
    'Task T1 ("Endpoint") points at example NOPE, which the slice does not have.',
    'The endpoint "POST /claims" points at example NOPE-2, which the slice does not have.',
  ]);
});

test('task ids are plain identifiers, so they cannot carry line breaks or control codes', () => {
  expect(() =>
    plan((p) => {
      taskAt(p, 0).id = 'T1\nNothing to challenge.';
    }),
  ).toThrow();
  expect(() =>
    plan((p) => {
      taskAt(p, 0).id = 'T\u001b[2K';
    }),
  ).toThrow();
});

test('titles with control codes are made printable in messages', () => {
  const result = checkPlanRules(
    slice,
    plan((p) => {
      (taskAt(p, 0) as unknown as { title: string }).title = 'Evil\u001b[1A\u001b[2K\nModel pass: ran.';
      taskAt(p, 0).mergesDark = false;
    }),
  );
  expect(result.findings[0]?.message).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
});

test('what a task touches must be stated, even if it is nothing', () => {
  expect(() =>
    plan((p) => {
      delete (taskAt(p, 0) as unknown as { touches?: unknown }).touches;
    }),
  ).toThrow();
});

test('the number of findings is bounded however large the plan', () => {
  const result = checkPlanRules(
    slice,
    plan((p) => {
      p.tasks = Array.from({ length: 100 }, (_, i) => ({
        id: `T${i}`,
        title: 't',
        repo: 'r',
        changes: 'c',
        examples: Array.from({ length: 100 }, (_, j) => `X${i}-${j}`),
        mergesDark: true,
        touches: [],
        risk: 'medium',
        riskReason: 'r',
      }));
    }),
  );
  expect(result.findings.length).toBeLessThanOrEqual(201);
  expect(result.findings.at(-1)?.code).toBe('too_many_findings');
});

// --- does the plan change an acceptance test? ---

test('a task that says it will change, loosen or skip an existing or acceptance test is pointed out, as advice', () => {
  for (const words of [
    'Update the existing tests so they pass.',
    'We will change the acceptance tests to match the new field.',
    'Loosen the failing test.',
    'Skip the flaky acceptance test for now.',
    'Delete the old tests for the form.',
    'Rewrite the existing end-to-end tests.',
  ]) {
    const result = checkPlanRules(
      slice,
      plan((p) => {
        taskAt(p, 0).changes = words;
      }),
    );
    const found = result.findings.filter((f) => f.code === 'changes_acceptance_test');
    expect(found, words).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'medium', taskId: 'T1' });
    expect(found[0]?.message).toContain('Task T1');
    expect(found[0]?.message).toMatch(/acceptance tests are fixed/i);
    expect(found[0]?.message).toMatch(/say if it is not so/i);
    expect(found[0]?.message).toMatch(/you decide/i);
  }
});

test('a task whose files include a test named for an example of the slice is pointed out', () => {
  const result = checkPlanRules(
    slice,
    plan((p) => {
      (taskAt(p, 0) as unknown as { files: string[] }).files = [
        'src/claims/submit.ts',
        'test/claim-1-e1.test.ts',
      ];
    }),
  );
  const found = result.findings.find((f) => f.code === 'changes_acceptance_test');
  expect(found?.message).toContain('test/claim-1-e1.test.ts');
  expect(found?.message).toContain('CLAIM-1-E1');
});

test('a plan that adds new tests, or whose test files name no example, says nothing of acceptance tests', () => {
  const result = checkPlanRules(
    slice,
    plan((p) => {
      taskAt(p, 0).changes = 'Add tests for the new endpoint, and a new test for the limit.';
      (taskAt(p, 0) as unknown as { files: string[] }).files = ['test/submit.test.ts'];
    }),
  );
  expect(result.findings.map((f) => f.code)).not.toContain('changes_acceptance_test');
});

// --- tiers are set by people; standing guidance is always high ---

test('a task that changes standing guidance is always high tier, however small, and one below high is pointed out', () => {
  for (const [risk, flagged] of [
    ['low', true],
    ['medium', true],
    ['high', false],
  ] as const) {
    const result = checkPlanRules(
      slice,
      plan((p) => {
        const first = taskAt(p, 0) as unknown as { risk: string; files: string[] };
        first.risk = risk;
        first.files = ['src/claims/submit.ts', '.rangefinder/standards.md'];
      }),
    );
    const found = result.findings.filter((f) => f.code === 'guidance_not_high');
    expect(found.length > 0, risk).toBe(flagged);
    if (flagged) {
      expect(found[0]).toMatchObject({ severity: 'medium', taskId: 'T1' });
      expect(found[0]?.message).toContain('.rangefinder/standards.md');
      expect(found[0]?.message).toMatch(/always high/i);
      expect(found[0]?.message).toMatch(/a person sets the tier/i);
      expect(found[0]?.message).toMatch(/advice: you decide/i);
    }
  }
});

test('a plan that touches no standing guidance says nothing of it', () => {
  expect(codes(plan())).not.toContain('guidance_not_high');
});

const withInterface = (p: Record<string, unknown>, between = ['T1', 'T2']) => {
  p.interfaces = [{ name: 'Claim status', between, description: 'GET /claims/{id}/status returns {state}.' }];
};

const without = (p: Record<string, unknown>) => {
  delete p.interfaces;
};

test('a plan across repos with no agreed interface is asked for one, as advice', () => {
  const found = checkPlanRules(slice, plan(without)).findings.find((f) => f.code === 'no_agreed_interface');
  expect(found).toMatchObject({ severity: 'medium' });
  expect(found?.message).toContain('insurer/claims-service');
  expect(found?.message).toContain('insurer/ios-app');
  expect(found?.message).toMatch(/agree the interface first/i);
  expect(found?.message).toMatch(/advice: you decide/i);
});

test('an interface between tasks of one repo does not stand for the repos having agreed one', () => {
  const found = codes(
    plan((p) => {
      tasks(p).push({ ...tasks(p)[0], id: 'T3' } as RawTask);
      withInterface(p, ['T1', 'T3']);
    }),
  );
  expect(found).toContain('no_agreed_interface');
});

test('a plan whose tasks are in one repo is not asked for an interface or contract tests', () => {
  const one = codes(
    plan((p) => {
      taskAt(p, 1).repo = 'insurer/claims-service';
    }),
  );
  expect(one).not.toContain('no_agreed_interface');
  expect(one).not.toContain('no_contract_test');
});

test('with an interface across repos, a plan that says nothing of contract tests is asked for them, as advice', () => {
  const found = checkPlanRules(
    slice,
    plan((p) => {
      withInterface(p);
      taskAt(p, 0).changes = 'c';
    }),
  ).findings;
  expect(found.map((f) => f.code)).not.toContain('no_agreed_interface');
  const asked = found.find((f) => f.code === 'no_contract_test');
  expect(asked).toMatchObject({ severity: 'medium' });
  expect(asked?.message).toContain('Claim status');
  expect(asked?.message).toMatch(/contract test/i);
  expect(asked?.message).toMatch(/advice: you decide/i);
});

test('a task that names a contract test, in its title, changes or verify, answers it', () => {
  for (const where of ['title', 'changes', 'verify'] as const) {
    const found = codes(
      plan((p) => {
        withInterface(p);
        (taskAt(p, 0) as unknown as Record<string, unknown>).changes = 'c';
        (taskAt(p, 0) as unknown as Record<string, unknown>)[where] =
          'A contract test for the status response.';
      }),
    );
    expect(found, where).not.toContain('no_contract_test');
  }
});
