import { describe, expect, it } from 'vitest';
import { exampleHash, makeExample } from './example-hash.js';
import type { Slice } from './slice.js';
import { SpecificationSchema, SpecOperationSchema } from './specification.js';
import {
  applySpecOperation,
  exampleShapeProblems,
  newSpecification,
  notReadyWords,
  readyConditions,
  specExamples,
  specExamplesHash,
  specRevision,
} from './specification-rules.js';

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
const at = (minute: number) => new Date(Date.UTC(2026, 10, 25, 9, minute));
const ana = { actor: 'Ana Lima', now: at(0) };

/** Applies operations in turn; any refusal fails the test that asked. */
function after(...ops: Array<[unknown, { actor: string; now: Date }?]>) {
  let spec = newSpecification(slice);
  for (const [op, by] of ops) {
    const done = applySpecOperation(spec, SpecOperationSchema.parse(op), by ?? ana);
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
        { ...example, drafted: { draftedBy: 'anthropic some-model', source: 'Workshop notes' } },
        { actor: 'Ben', now: at(5) },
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

describe('the five ready conditions', () => {
  const ids = ['perspectives', 'examples', 'out-of-scope', 'open-questions', 'scenarios'];
  const ready = () =>
    after(
      [session],
      [example],
      [{ type: 'add-out-of-scope', text: 'Automatic approval of small claims', laterSlice: 'CLAIM-2' }],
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
      '2 open questions would change what gets built, and 3 other ready conditions are not met',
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
