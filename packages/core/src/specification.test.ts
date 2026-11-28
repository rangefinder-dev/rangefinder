import { describe, expect, it } from 'vitest';
import { exampleHash, makeExample } from './example-hash.js';
import type { Slice } from './slice.js';
import { SpecificationSchema, SpecOperationSchema } from './specification.js';
import {
  applySpecOperation,
  exampleShapeProblems,
  notReadyWords,
  readyConditions as readyConditionsOf,
  replacedBy,
  specExamples,
  specExamplesHash,
  specRevision,
  startSpecification,
} from './specification-rules.js';

/**
 * The ready conditions of a specification whose slice is shaped: these tests are about the
 * specification's own six, so the two that come from the shape are met throughout (and, with no
 * specification, not met like the rest). The shape's two have tests of their own in shape.test.ts.
 */
const SHAPED = { designNotNeeded: 'No user interface.', solutionDesignNotNeeded: 'Nothing new to build on.' };
const readyConditions = (spec: Parameters<typeof readyConditionsOf>[0]) =>
  readyConditionsOf(spec, spec === null ? null : SHAPED);

const slice: Slice = {
  key: 'CLAIM-1',
  title: 'Claim for one item',
  featureKey: null,
  stage: 'ready',
  intent: 'Claim one item.',
  intentBlocks: [],
  examples: [makeExample('CLAIM-1-E1', 'a policy holder', 'they submit a claim', 'it is recorded')],
  owningTeam: 'claims',
  updatedAt: null,
  blockers: [],
  url: null,
  rank: null,
  grouped: null,
};
/** A specification started for the slice; the sample slice can always be carried over. */
function newSpecification(of: Pick<Slice, 'key' | 'examples'>) {
  const started = startSpecification(of);
  if (!started.ok) throw new Error(started.reason);
  return started.spec;
}
const at = (minute: number) => new Date(Date.UTC(2026, 10, 25, 9, minute));
const ana = { actor: 'Ana Lima', now: at(0) };

/** Applies operations in turn; any refusal fails the test that asked. */
function after(
  ...ops: Array<[unknown, { actor: string; now: Date }?, { draftedBy: string; source: string | null }?]>
) {
  let spec = newSpecification(slice);
  for (const [op, by, drafted] of ops) {
    const done = applySpecOperation(spec, SpecOperationSchema.parse(op), by ?? ana, drafted);
    if (!done.ok) throw new Error(done.reason);
    spec = done.spec;
  }
  return spec;
}
const example = { type: 'add-example', title: 'Unreadable photo', given: 'a claim', when: 'x', then: 'y' };
const session = { type: 'start-session', business: 'Ana', technical: 'Ben', testing: 'Cy', design: null };

describe('a new specification', () => {
  it("carries the description's examples over, with their ids and their wording hashes", () => {
    const spec = newSpecification(slice);
    expect(SpecificationSchema.parse(spec)).toEqual(spec);
    expect(spec.sliceKey).toBe('CLAIM-1');
    expect(specExamples(spec)).toEqual(slice.examples);
    expect(spec.examples[0]?.origin).toEqual({ kind: 'description' });
  });

  it('numbers a new example after the highest carried over, and never reuses a removed id', () => {
    let spec = after([example]);
    expect(spec.examples.map((e) => e.id)).toEqual(['CLAIM-1-E1', 'CLAIM-1-E2']);
    spec = after([example], [{ type: 'remove-example', id: 'CLAIM-1-E2' }], [example]);
    expect(spec.examples.map((e) => e.id)).toEqual(['CLAIM-1-E1', 'CLAIM-1-E3']);
  });
});

describe('examples', () => {
  it('records who wrote one, and for a drafted one who accepted it and when', () => {
    const spec = after(
      [example],
      [
        { ...example, drafted: { gather: 'a'.repeat(32), offer: 'e0' } },
        { actor: 'Ben', now: at(5) },
        { draftedBy: 'anthropic some-model', source: 'Workshop notes' },
      ],
    );
    expect(spec.examples[1]?.origin).toEqual({ kind: 'person', by: 'Ana Lima', at: at(0).toISOString() });
    expect(spec.examples[2]?.origin).toEqual({
      kind: 'drafted',
      draftedBy: 'anthropic some-model',
      source: 'Workshop notes',
      acceptedBy: 'Ben',
      acceptedAt: at(5).toISOString(),
    });
  });

  it('hashes an example as acceptance text is hashed everywhere else, and the set changes when wording does', () => {
    const before = after([example]);
    expect(specExamples(before)[1]?.hash).toBe(exampleHash('a claim', 'x', 'y'));
    const reworded = after([example], [{ ...example, type: 'edit-example', id: 'CLAIM-1-E2', then: 'z' }]);
    expect(specExamplesHash(reworded)).not.toBe(specExamplesHash(before));
    // A title is a label, not acceptance text: changing it invalidates nothing.
    const retitled = after([example], [{ ...example, type: 'edit-example', id: 'CLAIM-1-E2', title: 'T' }]);
    expect(specExamplesHash(retitled)).toBe(specExamplesHash(before));
    expect(specRevision(retitled)).not.toBe(specRevision(before));
    expect(specExamplesHash(before)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses an edit or a removal of an example that is not there', () => {
    const spec = newSpecification(slice);
    const edit = SpecOperationSchema.parse({ ...example, type: 'edit-example', id: 'NOPE' });
    expect(applySpecOperation(spec, edit, ana)).toMatchObject({ ok: false });
    const remove = SpecOperationSchema.parse({ type: 'remove-example', id: 'NOPE' });
    expect(applySpecOperation(spec, remove, ana)).toMatchObject({ ok: false });
  });

  it('says what stops an example from being one someone could run', () => {
    const shape = (given: string, when: string, then: string) => exampleShapeProblems({ given, when, then });
    expect(shape('a policy holder', 'they submit a claim', 'the claim is in the queue')).toEqual([]);
    expect(shape('', 'x', 'y')).toEqual(['it has no Given']);
    expect(shape('a', ' ', '')).toEqual(['it has no When', 'it has no Then']);
    for (const vague of [
      'it works as expected',
      'It works.',
      'the claim is handled correctly',
      'everything behaves properly',
      'the result is as expected',
      'it should work fine',
      'no errors',
      'TBD',
    ]) {
      expect(shape('a', 'b', vague), vague).toEqual([
        'its Then does not say what would be seen ("works as expected" and the like cannot be run)',
      ]);
    }
    // Words that only look alike are left alone.
    expect(shape('a', 'b', 'the expected payout of 200 is shown on the claim')).toEqual([]);
  });
});

describe('open questions and the decision log', () => {
  it('answering a question records a decision: what, when, why and who', () => {
    const spec = after(
      [{ type: 'add-question', question: 'Is there a cap?', whoKnows: 'Head of claims', changesBuild: true }],
      [
        { type: 'answer-question', id: 'Q1', what: 'Cap at 500', why: 'Pilot risk' },
        { actor: 'Ben', now: at(9) },
      ],
    );
    expect(spec.openQuestions[0]).toMatchObject({ id: 'Q1', state: 'answered', decisionId: 'D1' });
    expect(spec.decisions).toEqual([
      { id: 'D1', what: 'Cap at 500', why: 'Pilot risk', by: 'Ben', at: at(9).toISOString(), drafted: null },
    ]);
  });

  it('refuses to answer a question twice, or one that is not there', () => {
    const spec = after(
      [{ type: 'add-question', question: 'Q?', whoKnows: 'PO', changesBuild: false }],
      [{ type: 'answer-question', id: 'Q1', what: 'Yes', why: 'Because' }],
    );
    const again = SpecOperationSchema.parse({ type: 'answer-question', id: 'Q1', what: 'No', why: 'x' });
    expect(applySpecOperation(spec, again, ana)).toMatchObject({ ok: false });
    const missing = SpecOperationSchema.parse({ type: 'answer-question', id: 'Q9', what: 'No', why: 'x' });
    expect(applySpecOperation(spec, missing, ana)).toMatchObject({ ok: false });
  });

  it('has no operation that takes several items at once, and none with an answer on a new question', () => {
    expect(SpecOperationSchema.safeParse([example, example]).success).toBe(false);
    expect(SpecOperationSchema.safeParse({ type: 'accept-all', items: [example] }).success).toBe(false);
    expect(
      SpecOperationSchema.safeParse({
        type: 'add-question',
        question: 'Q?',
        whoKnows: 'PO',
        changesBuild: true,
        answer: 'Probably yes',
      }).success,
    ).toBe(false);
  });
});

describe('a three-perspectives session', () => {
  it('records who held each view and what changed while it was open', () => {
    const spec = after(
      [{ type: 'add-question', question: 'Q?', whoKnows: 'PO', changesBuild: true }],
      [session, { actor: 'Ana Lima', now: at(10) }],
      [example],
      [{ ...example, type: 'edit-example', id: 'CLAIM-1-E1', then: 'it is queued' }],
      [{ type: 'add-out-of-scope', text: 'Automatic approval', laterSlice: 'CLAIM-2' }],
      [{ type: 'answer-question', id: 'Q1', what: 'Yes', why: 'Because' }],
      [{ type: 'end-session' }, { actor: 'Ben', now: at(40) }],
    );
    expect(spec.activeSession).toBeNull();
    expect(spec.sessions).toEqual([
      {
        startedAt: at(10).toISOString(),
        endedAt: at(40).toISOString(),
        startedBy: 'Ana Lima',
        endedBy: 'Ben',
        views: { business: 'Ana', technical: 'Ben', testing: 'Cy', design: null },
        sameReason: null,
        changes: {
          examplesAdded: 1,
          examplesChanged: 1,
          examplesRemoved: 0,
          outOfScopeAdded: 1,
          outOfScopeRemoved: 0,
          questionsRaised: 0,
          questionsAnswered: 1,
          decisions: 1,
        },
        examplesHash: specExamplesHash(spec),
      },
    ]);
  });

  it('lets one person hold two views only with a stated reason, which is kept', () => {
    const spec = newSpecification(slice);
    const alone = { ...session, technical: ' ana ' };
    expect(applySpecOperation(spec, SpecOperationSchema.parse(alone), ana)).toEqual({
      ok: false,
      reason: 'One person holds more than one view. Say why, or name someone else for each view.',
    });
    const withReason = after([{ ...alone, sameReason: 'Ben is on leave; Ana knows the service' }]);
    expect(withReason.activeSession?.sameReason).toBe('Ben is on leave; Ana knows the service');
  });

  it('is one at a time, and only an open one can be ended', () => {
    const open = after([session]);
    expect(applySpecOperation(open, SpecOperationSchema.parse(session), ana)).toMatchObject({ ok: false });
    const end = SpecOperationSchema.parse({ type: 'end-session' });
    expect(applySpecOperation(newSpecification(slice), end, ana)).toMatchObject({ ok: false });
  });
});

describe("the ready conditions: the book's five, and that the specification says why", () => {
  const ids = [
    'perspectives',
    'examples',
    'out-of-scope',
    'open-questions',
    'scenarios',
    'why',
    'design',
    'solution-design',
  ];
  const ready = () =>
    after(
      [session],
      [example],
      [
        {
          type: 'add-out-of-scope',
          text: 'Automatic approval of small claims',
          laterSlice: 'CLAIM-2',
          why: 'It needs the fraud rules, which are not agreed.',
        },
      ],
      [{ type: 'end-session' }],
      [{ type: 'declare-scenarios' }, { actor: 'Cy', now: at(50) }],
    );

  it('are each answered met or not met with a reason, for no specification at all', () => {
    const conditions = readyConditions(null);
    expect(conditions.map((c) => c.id)).toEqual(ids);
    expect(conditions.every((c) => !c.met && c.reason.length > 0)).toBe(true);
  });

  it('are all met for a slice that has been through it', () => {
    const conditions = readyConditions(ready());
    expect(conditions.map((c) => [c.id, c.met])).toEqual(ids.map((id) => [id, true]));
    expect(conditions.every((c) => c.note === undefined)).toBe(true);
    expect(notReadyWords(conditions)).toBeNull();
  });

  it('6: met when at least one line says why; a specification with no reasons at all is pointed out, and one for each line is never asked', () => {
    const sixth = (spec: ReturnType<typeof after> | null) => readyConditions(spec)[5];
    expect(sixth(null)).toEqual({
      id: 'why',
      met: false,
      reason: 'There is no specification yet, so nothing says why.',
    });
    expect(sixth(after([example], [{ type: 'add-out-of-scope', text: 'Refunds' }]))).toEqual({
      id: 'why',
      met: false,
      reason:
        'No example and no out-of-scope line says why it is there. Write down the rule, the risk, the cost or the number that at least one of them serves.',
    });
    // One line of three says why: that meets it, and the reason counts what there is.
    expect(
      sixth(after([example], [{ type: 'add-out-of-scope', text: 'Refunds', why: 'A later slice.' }])),
    ).toEqual({ id: 'why', met: true, reason: '1 of 3 lines says why it is there.' });
    expect(
      sixth(
        after(
          [{ ...example, why: 'a' }],
          [{ type: 'set-why', on: 'example', id: 'CLAIM-1-E1', why: 'b' }],
          [{ type: 'add-out-of-scope', text: 'Refunds', why: 'c' }],
        ),
      )?.reason,
    ).toBe('3 of 3 lines say why they are there.');
    // It advises like the others, and comes last among what is said on a board.
    const unmet = readyConditions(after([example]));
    expect(notReadyWords(unmet)).not.toMatch(/^No example and no out-of-scope line/);
    const onlyWhy = readyConditions(ready()).map((c) => (c.id === 'why' ? { ...c, met: false } : c));
    expect(notReadyWords(onlyWhy)).toBe('1 of 3 lines says why it is there');
  });

  it('1: no session, a session still open, and examples changed since the last one, are not met', () => {
    const first = (spec: ReturnType<typeof after>) => readyConditions(spec)[0];
    expect(first(after([example]))).toMatchObject({ met: false });
    expect(first(after([session]))).toMatchObject({
      met: false,
      reason: expect.stringMatching(/still open/),
    });
    const changedSince = after([session], [example], [{ type: 'end-session' }], [example]);
    expect(first(changedSince)).toMatchObject({
      met: false,
      reason: expect.stringMatching(/examples have changed since/),
    });
  });

  it('1: a session that changed nothing is met, and called suspicious, not a failure', () => {
    const nothing = after([example], [session], [{ type: 'end-session' }]);
    expect(readyConditions(nothing)[0]).toEqual({
      id: 'perspectives',
      met: true,
      reason: expect.stringContaining('Ana, Ben and Cy'),
      note: 'The session ended with no changes to the draft. Be suspicious: a draft nobody changed may not have been challenged.',
    });
  });

  it('2: no example, or one that could not be run, is not met and names it', () => {
    const none = after([{ type: 'remove-example', id: 'CLAIM-1-E1' }]);
    expect(readyConditions(none)[1]).toMatchObject({ met: false, reason: 'There are no examples yet.' });
    const vague = after([{ ...example, then: 'it works as expected' }]);
    expect(readyConditions(vague)[1]).toMatchObject({
      met: false,
      reason: expect.stringMatching(/^CLAIM-1-E2 could not be run as written: its Then does not say/),
    });
  });

  it('3 and 4: nothing out of scope written down; an open question that would change the build', () => {
    const spec = after(
      [{ type: 'add-question', question: 'Colour?', whoKnows: 'Design', changesBuild: false }],
      [{ type: 'add-question', question: 'Cap?', whoKnows: 'PO', changesBuild: true }],
      [{ type: 'add-question', question: 'Limit?', whoKnows: 'PO', changesBuild: true }],
    );
    const conditions = readyConditions(spec);
    expect(conditions[2]).toMatchObject({ met: false });
    expect(conditions[3]).toEqual({
      id: 'open-questions',
      met: false,
      reason: '2 open questions would change what gets built.',
    });
    expect(notReadyWords(conditions)).toBe(
      '2 open questions would change what gets built, and 4 other ready conditions are not met',
    );
    // One that would not change the build does not hold the slice back.
    const harmless = after([
      { type: 'add-question', question: 'Colour?', whoKnows: 'D', changesBuild: false },
    ]);
    expect(readyConditions(harmless)[3]).toMatchObject({ met: true });
  });

  it("5: the tester's statement lapses when the examples change after it", () => {
    const spec = ready();
    expect(spec.scenariosDrafted).toEqual({
      by: 'Cy',
      at: at(50).toISOString(),
      examplesHash: specExamplesHash(spec),
    });
    const changed = applySpecOperation(
      spec,
      SpecOperationSchema.parse({ ...example, type: 'edit-example', id: 'CLAIM-1-E2', then: 'other' }),
      ana,
    );
    if (!changed.ok) throw new Error(changed.reason);
    expect(readyConditions(changed.spec)[4]).toMatchObject({
      met: false,
      reason: expect.stringMatching(/examples have changed since/),
    });
  });
});

describe('what an operation is said to have done', () => {
  it('is one short sentence for the gate log, with untrusted words cut to a line', () => {
    const done = applySpecOperation(
      newSpecification(slice),
      SpecOperationSchema.parse({ ...example, title: `Bad line ${'x'.repeat(100)}` }),
      ana,
    );
    if (!done.ok) throw new Error(done.reason);
    expect(done.did).toMatch(/^Specification: example CLAIM-1-E2 added \("Bad line x+…"\)$/);
    expect(done.did.length).toBeLessThan(200);
    // Text that could end a line is refused where it comes in, not tidied later.
    expect(SpecOperationSchema.safeParse({ ...example, title: 'Bad\nline' }).success).toBe(false);
    expect(SpecOperationSchema.safeParse({ ...example, then: 'x'.repeat(601) }).success).toBe(false);
  });

  it('bounds the lists: one more than fits is refused, not dropped', () => {
    let spec = newSpecification(slice);
    let last: ReturnType<typeof applySpecOperation> | undefined;
    for (let i = 0; i < 60; i += 1) {
      last = applySpecOperation(spec, SpecOperationSchema.parse(example), ana);
      if (!last.ok) break;
      spec = last.spec;
    }
    expect(last).toMatchObject({ ok: false, reason: expect.stringMatching(/at most 40 examples/) });
    expect(spec.examples).toHaveLength(40);
  });
});

describe('starting a specification from the description', () => {
  const withExamples = (examples: Slice['examples']) => startSpecification({ key: 'CLAIM-1', examples });
  const ok = makeExample('CLAIM-1-E1', 'a', 'b', 'c');

  it('carries every example over exactly: the same ids and the same wording hashes', () => {
    const odd = makeExample('CLAIM-1-E2', '  two  spaces and "quotes" ', 'café 中', 'x'.repeat(600));
    const started = withExamples([ok, odd]);
    if (!started.ok) throw new Error(started.reason);
    expect(specExamples(started.spec)).toEqual([ok, odd]);
  });

  it('refuses, naming the example and what to do, when one cannot be carried over as it is', () => {
    const cases: Array<[Slice['examples'][number], RegExp]> = [
      [
        makeExample('CLAIM-1-E2', 'a', 'b', 'x'.repeat(601)),
        /^Example CLAIM-1-E2 in the ticket's description cannot be carried over as it is: its Then is longer than 600 characters\. Shorten it in the ticket/,
      ],
      [
        makeExample('CLAIM-1-E2', 'line one\nline two', 'b', 'c'),
        /its Given holds a line break or a character that is not plain text\. Put it on one line/,
      ],
      [
        makeExample('CLAIM-1-E2', 'a', 'b\u202e', 'c'),
        /its When holds a line break or a character that is not plain text/,
      ],
      [makeExample('bad id with spaces', 'a', 'b', 'c'), /its id cannot be used/],
    ];
    for (const [example, reason] of cases) {
      const started = withExamples([ok, example]);
      expect(started.ok).toBe(false);
      if (!started.ok) expect(started.reason).toMatch(reason);
    }
    const many = withExamples(
      Array.from({ length: 41 }, (_, i) => makeExample(`CLAIM-1-E${i + 1}`, 'a', 'b', 'c')),
    );
    expect(many).toEqual({
      ok: false,
      reason:
        "The ticket's description holds 41 examples, and a specification holds at most 40. Nothing was carried over: a slice with this many wants splitting, or remove some from the ticket first.",
    });
    expect(withExamples([ok, ok]).ok).toBe(false);
  });
});

describe('after review', () => {
  const question = { type: 'add-question', question: 'Cap?', whoKnows: 'PO', changesBuild: true };

  it('answering the same question again with the same words changes nothing; other words are refused', () => {
    const spec = after([question], [{ type: 'answer-question', id: 'Q1', what: 'Cap at 500', why: 'Pilot' }]);
    const again = applySpecOperation(
      spec,
      SpecOperationSchema.parse({ type: 'answer-question', id: 'Q1', what: 'Cap at 500', why: 'Pilot' }),
      ana,
    );
    expect(again).toEqual({ ok: true, spec, did: null });
    const other = SpecOperationSchema.parse({ type: 'answer-question', id: 'Q1', what: 'No cap', why: '' });
    expect(applySpecOperation(spec, other, ana)).toMatchObject({ ok: false });
  });

  it('removing an open question that would change the build leaves a line in the decision log', () => {
    const spec = after(
      [question],
      [
        { type: 'remove-question', id: 'Q1' },
        { actor: 'Ben', now: at(7) },
      ],
    );
    expect(spec.openQuestions).toEqual([]);
    expect(spec.decisions).toEqual([
      {
        id: 'D1',
        what: 'Question removed without an answer: "Cap?"',
        why: '',
        by: 'Ben',
        at: at(7).toISOString(),
        drafted: null,
      },
    ]);
    // One that would not change the build goes quietly.
    const quiet = after([{ ...question, changesBuild: false }], [{ type: 'remove-question', id: 'Q1' }]);
    expect(quiet.decisions).toEqual([]);
  });

  it('a session that raised a question, or removed an out-of-scope line, did not change nothing', () => {
    const raised = after([session], [question], [{ type: 'end-session' }]);
    expect(raised.sessions[0]?.changes).toMatchObject({ questionsRaised: 1, questionsAnswered: 0 });
    expect(readyConditions(raised)[0]?.note).toBeUndefined();
    const removed = after(
      [{ type: 'add-out-of-scope', text: 'Refunds' }],
      [session],
      [{ type: 'remove-out-of-scope', id: 'O1' }],
      [{ type: 'end-session' }],
    );
    expect(removed.sessions[0]?.changes).toMatchObject({ outOfScopeAdded: 0, outOfScopeRemoved: 1 });
    expect(readyConditions(removed)[0]?.note).toBeUndefined();
  });

  it('says so when one person is named for every view, and who recorded the session', () => {
    const alone = after(
      [
        {
          ...session,
          business: 'Ana Lima',
          technical: 'ana lima',
          testing: 'Ana Lima ',
          sameReason: 'Nobody else was in',
        },
      ],
      [example],
      [{ type: 'end-session' }],
    );
    expect(readyConditions(alone)[0]).toMatchObject({
      met: true,
      reason:
        'Ana Lima is named for every view, and recorded the session: one person went through it on 2026-11-25, not three perspectives together.',
    });
    const three = after([session], [example], [{ type: 'end-session' }, { actor: 'Ben', now: at(30) }]);
    expect(readyConditions(three)[0]?.reason).toBe(
      'Ana, Ben and Cy went through it on 2026-11-25, as recorded by Ana Lima and Ben.',
    );
  });

  it('says so when the tester’s statement is made by someone not named as the testing view', () => {
    const base: Array<[unknown, { actor: string; now: Date }?]> = [
      [session],
      [example],
      [{ type: 'add-out-of-scope', text: 'Refunds' }],
      [{ type: 'end-session' }],
    ];
    const byOther = after(...base, [{ type: 'declare-scenarios' }, { actor: 'Ana Lima', now: at(50) }]);
    expect(readyConditions(byOther)[4]).toMatchObject({
      met: true,
      reason:
        'Ana Lima said on 2026-11-25 that test scenarios are drafted from these examples. Ana Lima is not the person named as the testing view (Cy) in the last session.',
    });
    const byTester = after(...base, [{ type: 'declare-scenarios' }, { actor: 'cy', now: at(50) }]);
    expect(readyConditions(byTester)[4]?.reason).toBe(
      'cy said on 2026-11-25 that test scenarios are drafted from these examples.',
    );
  });

  it('points out more vague Thens, and does not claim that the rest can be seen', () => {
    for (const vague of [
      'the system handles it',
      'the user is happy',
      'it is successful',
      'the right thing happens',
      'everything is fine',
      'the request succeeds',
      'an appropriate message is shown',
      'the correct result is returned',
      'it does what it should',
      'the claim is validated',
    ]) {
      expect(exampleShapeProblems({ given: 'a', when: 'b', then: vague }), vague).toHaveLength(1);
    }
    expect(
      exampleShapeProblems({ given: 'a', when: 'b', then: 'the message "Photo unreadable" is shown' }),
    ).toEqual([]);
    expect(readyConditions(after())[1]?.reason).toBe(
      '1 example has a Given, a When and a Then, and no vague wording was found. Whether it is the right example, and whether its Then can really be seen, is for people to say.',
    );
  });

  it('a drafted origin comes from what the server knows, never from the operation', () => {
    const op = SpecOperationSchema.parse({ ...example, drafted: { gather: 'a'.repeat(32), offer: 'e0' } });
    const known = applySpecOperation(newSpecification(slice), op, ana, {
      draftedBy: 'some-model',
      source: 'Notes',
    });
    if (!known.ok) throw new Error(known.reason);
    expect(known.spec.examples.at(-1)?.origin).toMatchObject({
      kind: 'drafted',
      draftedBy: 'some-model',
      source: 'Notes',
      acceptedBy: 'Ana Lima',
    });
    // With nothing to tie it to, it is the person's own.
    const unknown = applySpecOperation(newSpecification(slice), op, ana);
    if (!unknown.ok) throw new Error(unknown.reason);
    expect(unknown.spec.examples.at(-1)?.origin).toEqual({
      kind: 'person',
      by: 'Ana Lima',
      at: at(0).toISOString(),
    });
    // A name for the drafter sent by the caller has no place in an operation.
    expect(
      SpecOperationSchema.safeParse({ ...example, drafted: { draftedBy: 'trust me', source: null } }).success,
    ).toBe(false);
  });
});

describe('the decision log never edits', () => {
  const question = { type: 'add-question', question: 'Cap?', whoKnows: 'PO', changesBuild: true };
  const answered = () =>
    after([question], [{ type: 'answer-question', id: 'Q1', what: 'Cap at 500', why: 'Pilot' }]);
  const apply = (spec: ReturnType<typeof answered>, op: unknown, by = { actor: 'Ben Okoro', now: at(30) }) =>
    applySpecOperation(spec, SpecOperationSchema.parse(op), by);

  it('no operation changes or removes a decision: the only way to change one is to record another in its place', () => {
    const types = SpecOperationSchema.options.map((option) => option.shape.type.value);
    expect(types.filter((type) => /decision/.test(type))).toEqual(['add-decision']);
    for (const type of ['edit-decision', 'remove-decision', 'edit-answer']) {
      expect(SpecOperationSchema.safeParse({ type, id: 'D1', what: 'x', why: '' }).success).toBe(false);
    }
  });

  it('changing an answer writes a new entry that replaces the old one; the old one is kept, word for word, and is shown as replaced', () => {
    const spec = answered();
    const old = spec.decisions[0];
    const changed = apply(spec, {
      type: 'add-decision',
      what: 'No cap',
      why: 'Pilot is over',
      replaces: 'D1',
    });
    if (!changed.ok) throw new Error(changed.reason);
    // The old entry is still there, exactly as it was written, by whoever wrote it.
    expect(changed.spec.decisions[0]).toEqual(old);
    expect(changed.spec.decisions).toHaveLength(2);
    expect(changed.spec.decisions[1]).toEqual({
      id: 'D2',
      what: 'No cap',
      why: 'Pilot is over',
      by: 'Ben Okoro',
      at: at(30).toISOString(),
      drafted: null,
      replaces: 'D1',
    });
    // The question's answer is now the new entry.
    expect(changed.spec.openQuestions[0]).toMatchObject({ state: 'answered', decisionId: 'D2' });
    expect(changed.did).toBe('Specification: decision of 2026-11-25 replaced: "No cap"');
    expect(replacedBy(changed.spec.decisions, 'D1')?.id).toBe('D2');
    expect(replacedBy(changed.spec.decisions, 'D2')).toBeNull();
    expect(SpecificationSchema.parse(changed.spec)).toEqual(changed.spec);
    // The log's order is the order things were decided in: nothing was moved.
    expect(changed.spec.decisions.map((d) => d.id)).toEqual(['D1', 'D2']);
  });

  it('a decision recorded on its own is replaced the same way, and a replacement can itself be replaced', () => {
    const spec = after([{ type: 'add-decision', what: 'Weekly', why: '' }]);
    const second = apply(spec, { type: 'add-decision', what: 'Daily', why: '', replaces: 'D1' });
    if (!second.ok) throw new Error(second.reason);
    const third = apply(second.spec, { type: 'add-decision', what: 'Hourly', why: '', replaces: 'D2' });
    if (!third.ok) throw new Error(third.reason);
    expect(third.spec.decisions.map((d) => [d.id, d.what, d.replaces ?? null])).toEqual([
      ['D1', 'Weekly', null],
      ['D2', 'Daily', 'D1'],
      ['D3', 'Hourly', 'D2'],
    ]);
  });

  it('a decision that is not there, or has already been replaced, is not replaced; the same replacement sent twice is one entry', () => {
    const spec = answered();
    expect(apply(spec, { type: 'add-decision', what: 'No cap', why: '', replaces: 'D9' })).toEqual({
      ok: false,
      reason: 'That decision is no longer in the log.',
    });
    const changed = apply(spec, { type: 'add-decision', what: 'No cap', why: '', replaces: 'D1' });
    if (!changed.ok) throw new Error(changed.reason);
    // A lost reply, sent again: the act already done.
    expect(apply(changed.spec, { type: 'add-decision', what: 'No cap', why: '', replaces: 'D1' })).toEqual({
      ok: true,
      spec: changed.spec,
      did: null,
    });
    // Someone else's replacement, made from a page that still showed D1 as standing.
    expect(
      apply(changed.spec, { type: 'add-decision', what: 'Cap at 900', why: '', replaces: 'D1' }),
    ).toEqual({
      ok: false,
      reason: 'That decision has already been replaced. Replace the one that stands in its place.',
    });
    expect(changed.spec.decisions).toHaveLength(2);
  });

  it('answering an answered question again is still refused: an answer is changed by replacing its decision, in sight of it', () => {
    const spec = answered();
    expect(apply(spec, { type: 'answer-question', id: 'Q1', what: 'No cap', why: '' })).toMatchObject({
      ok: false,
    });
    expect(spec.decisions).toHaveLength(1);
  });

  it('a full decision log lets nothing go, replaced or standing: one more is refused, in words, and the log is as it was', () => {
    let spec = after([{ type: 'add-decision', what: 'First', why: '' }]);
    // Each replaces the one before: fifty-nine replaced entries and one that stands.
    for (let i = 1; i < 60; i += 1) {
      const done = apply(spec, { type: 'add-decision', what: `Take ${i}`, why: '', replaces: `D${i}` });
      if (!done.ok) throw new Error(done.reason);
      spec = done.spec;
    }
    expect(spec.decisions).toHaveLength(60);
    for (const op of [
      { type: 'add-decision', what: 'One more', why: '' },
      { type: 'add-decision', what: 'One more', why: '', replaces: 'D60' },
    ]) {
      expect(apply(spec, op)).toEqual({ ok: false, reason: 'The decision log holds at most 60 decisions.' });
    }
    expect(spec.decisions.map((d) => d.id)).toEqual(Array.from({ length: 60 }, (_, i) => `D${i + 1}`));
  });

  it('a specification kept before decisions could be replaced reads as it did, with nothing added to it', () => {
    const spec = answered();
    expect(spec.decisions[0]).not.toHaveProperty('replaces');
    expect(JSON.parse(JSON.stringify(SpecificationSchema.parse(spec)))).toEqual(
      JSON.parse(JSON.stringify(spec)),
    );
  });
});

describe('a why on a line', () => {
  const WHY = 'The regulator fines a claim paid without a readable receipt.';
  const scope = { type: 'add-out-of-scope', text: 'Automatic approval' };

  it('is kept on an example and on an out-of-scope line, by the person who wrote it', () => {
    const spec = after([{ ...example, why: WHY }], [{ ...scope, why: 'It needs the fraud rules first.' }]);
    expect(spec.examples.at(-1)?.why).toBe(WHY);
    expect(spec.outOfScope[0]?.why).toBe('It needs the fraud rules first.');
    expect(SpecificationSchema.parse(spec)).toEqual(spec);
  });

  it('is optional: a line without one has no such field at all', () => {
    const spec = after([example], [scope]);
    expect(spec.examples.every((e) => !('why' in e))).toBe(true);
    expect(spec.outOfScope.every((o) => !('why' in o))).toBe(true);
    // A blank why is no why.
    const blank = after([{ ...example, why: '   ' }], [{ ...scope, why: '' }]);
    expect(blank).toEqual(spec);
  });

  it('can be written, changed and taken away later, and each is said for the gate log', () => {
    let spec = after([example], [scope]);
    const act = (op: unknown) => {
      const done = applySpecOperation(spec, SpecOperationSchema.parse(op), ana);
      if (!done.ok) throw new Error(done.reason);
      spec = done.spec;
      return done.did;
    };
    expect(act({ type: 'set-why', on: 'example', id: 'CLAIM-1-E2', why: WHY })).toBe(
      'Specification: why written for example CLAIM-1-E2',
    );
    expect(spec.examples[1]?.why).toBe(WHY);
    expect(act({ type: 'set-why', on: 'example', id: 'CLAIM-1-E2', why: 'Another reason.' })).toBe(
      'Specification: why changed for example CLAIM-1-E2',
    );
    // The same why sent again is the act already done.
    expect(act({ type: 'set-why', on: 'example', id: 'CLAIM-1-E2', why: ' Another reason. ' })).toBeNull();
    expect(act({ type: 'set-why', on: 'out-of-scope', id: 'O1', why: 'Later.' })).toBe(
      'Specification: why written for the out-of-scope line "Automatic approval"',
    );
    expect(spec.outOfScope[0]?.why).toBe('Later.');
    expect(act({ type: 'set-why', on: 'example', id: 'CLAIM-1-E2', why: '' })).toBe(
      'Specification: why removed from example CLAIM-1-E2',
    );
    expect('why' in (spec.examples[1] ?? {})).toBe(false);
    expect(act({ type: 'set-why', on: 'out-of-scope', id: 'O1', why: ' ' })).toBe(
      'Specification: why removed from the out-of-scope line "Automatic approval"',
    );
    expect(spec).toEqual(after([example], [scope]));
  });

  it('is refused for a line that is not there, and when it is not one plain line of at most 300 characters', () => {
    const spec = after([example]);
    const gone = applySpecOperation(
      spec,
      SpecOperationSchema.parse({ type: 'set-why', on: 'example', id: 'CLAIM-1-E9', why: WHY }),
      ana,
    );
    expect(gone).toEqual({ ok: false, reason: 'That example is no longer in the specification.' });
    const noLine = applySpecOperation(
      spec,
      SpecOperationSchema.parse({ type: 'set-why', on: 'out-of-scope', id: 'O4', why: WHY }),
      ana,
    );
    expect(noLine).toEqual({
      ok: false,
      reason: 'That out-of-scope line is no longer in the specification.',
    });
    const op = (why: string) =>
      SpecOperationSchema.safeParse({ type: 'set-why', on: 'example', id: 'X-E1', why });
    expect(op('a'.repeat(300)).success).toBe(true);
    expect(op('a'.repeat(301)).success).toBe(false);
    expect(op('two\nlines').success).toBe(false);
    expect(SpecOperationSchema.safeParse({ ...example, why: 'a'.repeat(301) }).success).toBe(false);
  });

  it('does not change the wording hash: what is recorded against the example stays current', () => {
    const tester = { actor: 'Cy', now: at(5) };
    const base = after(
      [example],
      [session],
      [{ type: 'end-session' }, { actor: 'Ana Lima', now: at(3) }],
      [{ type: 'declare-scenarios' }, tester],
    );
    const withWhy = applySpecOperation(
      base,
      SpecOperationSchema.parse({ type: 'set-why', on: 'example', id: 'CLAIM-1-E2', why: WHY }),
      { actor: 'Ana Lima', now: at(9) },
    );
    if (!withWhy.ok) throw new Error(withWhy.reason);
    expect(specExamples(withWhy.spec)).toEqual(specExamples(base));
    expect(specExamples(withWhy.spec)[1]?.hash).toBe(exampleHash('a claim', 'x', 'y'));
    expect(specExamplesHash(withWhy.spec)).toBe(specExamplesHash(base));
    // The session and the tester's statement spoke for the wording, and still do.
    const met = (spec: typeof base) =>
      readyConditions(spec)
        .filter((c) => c.id === 'perspectives' || c.id === 'scenarios')
        .map((c) => c.met);
    expect(met(base)).toEqual([true, true]);
    expect(met(withWhy.spec)).toEqual([true, true]);
    // It is another specification all the same: a change made against the old one is refused.
    expect(specRevision(withWhy.spec)).not.toBe(specRevision(base));
  });

  it('stays with its example when the example is edited, unless the edit says otherwise', () => {
    const spec = after([{ ...example, why: WHY }]);
    const edit = (more: Record<string, unknown>) => {
      const done = applySpecOperation(
        spec,
        SpecOperationSchema.parse({
          type: 'edit-example',
          id: 'CLAIM-1-E2',
          given: 'g',
          when: 'w',
          then: 't',
          ...more,
        }),
        ana,
      );
      if (!done.ok) throw new Error(done.reason);
      return done.spec.examples[1];
    };
    // An older page sends no why: the one kept is not lost.
    expect(edit({})?.why).toBe(WHY);
    expect(edit({ why: 'New reason.' })?.why).toBe('New reason.');
    expect('why' in (edit({ why: '' }) ?? {})).toBe(false);
  });

  it('a specification with no why is version 1, exactly as before; with one it is version 2, and 1 again when the last is taken away', () => {
    const plain = after([example], [scope]);
    expect(plain.version).toBe(1);
    expect(JSON.stringify(plain)).not.toContain('why":"');
    const withWhy = after([example], [scope], [{ type: 'set-why', on: 'out-of-scope', id: 'O1', why: WHY }]);
    expect(withWhy.version).toBe(2);
    const without = after(
      [example],
      [scope],
      [{ type: 'set-why', on: 'out-of-scope', id: 'O1', why: WHY }],
      [{ type: 'set-why', on: 'out-of-scope', id: 'O1', why: '' }],
    );
    expect(without).toEqual(plain);
    // What an earlier version kept reads as it did, character for character.
    const earlier = JSON.parse(JSON.stringify(plain));
    expect(SpecificationSchema.parse(earlier)).toEqual(plain);
    expect(specRevision(SpecificationSchema.parse(earlier))).toBe(specRevision(plain));
    // A version this one does not know is still not read.
    expect(SpecificationSchema.safeParse({ ...earlier, version: 4 }).success).toBe(false);
  });
});

describe('health signals: what healthy looks like once the slice is released', () => {
  const example = { type: 'add-example', given: 'a claim', when: 'it is sent', then: 'it is listed' };
  const signal = {
    type: 'add-health-signal',
    healthy: 'Fewer than 1 in 100 claims fail to save',
    where: 'https://dash.example.com/claims',
    tell: 'The claims on-call',
  };

  it('a signal says what healthy looks like and where to look, and optionally who is told; the act is in the gate log words', () => {
    const start = after([example]);
    const done = applySpecOperation(start, SpecOperationSchema.parse(signal), ana);
    if (!done.ok) throw new Error(done.reason);
    expect(done.spec.healthSignals).toEqual([
      {
        id: 'H1',
        healthy: 'Fewer than 1 in 100 claims fail to save',
        where: 'https://dash.example.com/claims',
        tell: 'The claims on-call',
        by: 'Ana Lima',
        at: at(0).toISOString(),
      },
    ]);
    expect(done.did).toBe('Specification: health signal added ("Fewer than 1 in 100 claims fail to save")');
    const named = after([example], [{ ...signal, where: 'The claims dashboard', tell: '' }]);
    expect(named.healthSignals?.[0]?.where).toBe('The claims dashboard');
    expect('tell' in (named.healthSignals?.[0] ?? {})).toBe(false);
  });

  it('where to look is a name or an https link: any other link is refused, and so is a blank or invisible line', () => {
    const start = after([example]);
    const tried = (over: object) => {
      const op = SpecOperationSchema.safeParse({ ...signal, ...over });
      if (!op.success) return 'not-sent';
      const done = applySpecOperation(start, op.data, ana);
      return done.ok ? 'ok' : done.reason;
    };
    expect(tried({ where: 'http://dash.example.com' })).toBe(
      'Where to look is a name or a link that starts with https://. Nothing was kept.',
    );
    expect(tried({ where: 'javascript:alert(1)' })).toContain('https://');
    expect(tried({ where: 'ftp://files.example.com/x' })).toContain('https://');
    expect(tried({ where: 'https://' })).toContain('https://');
    expect(tried({ where: 'Grafana: claims board' })).toBe('ok');
    expect(tried({ where: '   ' })).not.toBe('ok');
    expect(tried({ healthy: 'ㅤ' })).toBe('Say what healthy looks like. Nothing was kept.');
    expect(tried({ healthy: '' })).not.toBe('ok');
  });

  it('holds at most five: a sixth is refused, never dropped', () => {
    const five = after([example], [signal], [signal], [signal], [signal], [signal]);
    expect(five.healthSignals).toHaveLength(5);
    const sixth = applySpecOperation(five, SpecOperationSchema.parse(signal), ana);
    expect(sixth).toEqual({
      ok: false,
      reason: 'A specification holds at most 5 health signals. Remove one to add another.',
    });
  });

  it('removing one leaves the others, an id is not given twice while any is left, and one that is gone is said to be', () => {
    const three = after(
      [example],
      [signal],
      [{ ...signal, healthy: 'Second' }],
      [{ ...signal, healthy: 'Third' }],
    );
    const removed = applySpecOperation(
      three,
      SpecOperationSchema.parse({ type: 'remove-health-signal', id: 'H2' }),
      ana,
    );
    if (!removed.ok) throw new Error(removed.reason);
    expect(removed.spec.healthSignals?.map((s) => s.id)).toEqual(['H1', 'H3']);
    expect(removed.did).toBe('Specification: health signal removed ("Second")');
    const more = applySpecOperation(removed.spec, SpecOperationSchema.parse(signal), ana);
    if (!more.ok) throw new Error(more.reason);
    expect(more.spec.healthSignals?.map((s) => s.id)).toEqual(['H1', 'H3', 'H4']);
    expect(
      applySpecOperation(
        more.spec,
        SpecOperationSchema.parse({ type: 'remove-health-signal', id: 'H2' }),
        ana,
      ),
    ).toEqual({ ok: false, reason: 'That health signal is no longer in the specification.' });
  });

  it('a specification that never held a signal is exactly what it was (version 1, or 2 with a why); from its first signal on it is version 3, and stays so when the last is removed, because it keeps the highest id it gave', () => {
    const plain = after([example]);
    expect(plain.version).toBe(1);
    expect('healthSignals' in plain).toBe(false);
    expect('healthSignal' in plain.counters).toBe(false);
    const withSignal = after([example], [signal]);
    expect(withSignal.version).toBe(3);
    expect(withSignal.counters.healthSignal).toBe(1);
    const without = after([example], [signal], [{ type: 'remove-health-signal', id: 'H1' }]);
    expect('healthSignals' in without).toBe(false);
    expect(without.counters.healthSignal).toBe(1);
    // The mark is a field an older Rangefinder does not know: the note says it is a newer one's.
    expect(without.version).toBe(3);
    const why = { type: 'set-why', on: 'example', id: 'CLAIM-1-E1', why: 'A rule.' };
    expect(after([example], [signal], [why]).version).toBe(3);
    expect(after([example], [why]).version).toBe(2);
    // A version this one does not know is still not read.
    expect(SpecificationSchema.safeParse({ ...JSON.parse(JSON.stringify(plain)), version: 4 }).success).toBe(
      false,
    );
  });

  it('an id is never given twice in one specification: not after the highest is removed, and not after every signal is', () => {
    const removeAll = after(
      [example],
      [signal],
      [signal],
      [{ type: 'remove-health-signal', id: 'H2' }],
      [signal],
    );
    // H2 was the highest and was removed: the next is H3, never H2 again.
    expect(removeAll.healthSignals?.map((s) => s.id)).toEqual(['H1', 'H3']);
    const again = after([example], [signal], [{ type: 'remove-health-signal', id: 'H1' }], [signal]);
    expect(again.healthSignals?.map((s) => s.id)).toEqual(['H2']);
    // Five at once is still the most, however high the ids have gone.
    const high = after(
      [example],
      [signal],
      [{ type: 'remove-health-signal', id: 'H1' }],
      [signal],
      [signal],
      [signal],
      [signal],
      [signal],
    );
    expect(high.healthSignals?.map((s) => s.id)).toEqual(['H2', 'H3', 'H4', 'H5', 'H6']);
  });

  it('a note kept before the mark existed has none: it is worked out from the ids it holds, and from how many the log says were ever added', () => {
    const held = after([example], [signal], [signal], [signal], [{ type: 'remove-health-signal', id: 'H3' }]);
    const { healthSignal: _mark, ...counters } = held.counters;
    const before = SpecificationSchema.parse(JSON.parse(JSON.stringify({ ...held, counters })));
    expect('healthSignal' in before.counters).toBe(false);
    const add = SpecOperationSchema.parse(signal);
    // From the ids held alone: H3, which was given before. The log knows better.
    const byIds = applySpecOperation(before, add, ana);
    if (!byIds.ok) throw new Error(byIds.reason);
    expect(byIds.spec.healthSignals?.at(-1)?.id).toBe('H3');
    const byLog = applySpecOperation(before, add, ana, null, { healthSignalsEverAdded: 3 });
    if (!byLog.ok) throw new Error(byLog.reason);
    expect(byLog.spec.healthSignals?.at(-1)?.id).toBe('H4');
    expect(byLog.spec.counters.healthSignal).toBe(4);
  });

  it("a signal changes no example: the examples hash, and so a session and the tester's statement, stand", () => {
    const before = after([example]);
    const withSignal = after([example], [signal]);
    expect(specExamplesHash(withSignal)).toBe(specExamplesHash(before));
  });
});
