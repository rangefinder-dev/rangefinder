import { expect, test } from 'vitest';
import { makeExample } from './example-hash.js';
import {
  type Evidence,
  EvidenceNoteSchema,
  EvidenceSchema,
  emptyEvidence,
  mergeEvidence,
  proofGrid,
  provedIn,
  type SliceEvidence,
  type SystemProof,
  withoutFuture,
  wordingStanding,
} from './proof.js';

const e1 = makeExample('CLAIM-1-E1', 'a policy holder', 'they submit a claim', 'it is recorded');
const e2 = makeExample('CLAIM-1-E2', 'a claim form', 'the photo cannot be read', 'they are asked again');
const examples = [e1, e2];
const T = (minute: number): string => new Date(Date.UTC(2026, 10, 20, 10, minute)).toISOString();

const auto = (over: Partial<Evidence> = {}): Evidence => ({
  exampleId: e1.id,
  exampleHash: e1.hash,
  result: 'passed',
  kind: 'automated',
  environment: 'pre-production',
  flag: 'on',
  at: T(0),
  commit: 'abcdef1',
  ...over,
});
const person = (over: Partial<Evidence> = {}): Evidence =>
  auto({ kind: 'person', by: 'Ana Lima', commit: undefined, ...over });
const held = (entries: Evidence[], system: SystemProof[] = []): SliceEvidence => ({
  ...emptyEvidence('CLAIM-1'),
  entries,
  system,
});
const offPass: SystemProof = {
  environment: 'pre-production',
  flag: 'off',
  result: 'passed',
  kind: 'automated',
  at: T(30),
  commit: 'abcdef1',
  tests: 400,
  failed: 0,
  skipped: 2,
};
const both = [auto(), auto({ exampleId: e2.id, exampleHash: e2.hash })];
const state = (entries: Evidence[], level: Parameters<typeof provedIn>[3] = 'targeted') =>
  proofGrid([e1], held(entries), ['pre-production'], level)[0]?.cells[0]?.state;

test("evidence says whose it is: a person's names them, a run's names nobody; an override is a person's, with its reason", () => {
  expect(EvidenceSchema.safeParse(auto()).success).toBe(true);
  expect(EvidenceSchema.safeParse(auto({ by: 'Ana' })).success).toBe(false);
  expect(EvidenceSchema.safeParse(person({ by: undefined })).success).toBe(false);
  expect(EvidenceSchema.safeParse(person()).success).toBe(true);
  expect(EvidenceSchema.safeParse({ ...auto(), extra: 1 }).success).toBe(false);
  expect(EvidenceSchema.safeParse(auto({ environment: 'Pre Production' })).success).toBe(false);
  expect(EvidenceSchema.safeParse(person({ override: true, note: 'The run is flaky today.' })).success).toBe(
    true,
  );
  expect(EvidenceSchema.safeParse(person({ override: true })).success).toBe(false);
  expect(EvidenceSchema.safeParse(auto({ override: true, note: 'x' })).success).toBe(false);
  expect(EvidenceSchema.safeParse(person({ note: 'n'.repeat(301) })).success).toBe(false);
});

test('results merge by example, environment, flag state and kind: the newest of each wins', () => {
  const first = mergeEvidence(null, 'CLAIM-1', { entries: both });
  const second = mergeEvidence(first, 'CLAIM-1', { entries: [auto({ result: 'failed', at: T(5) })] });
  expect(second.entries).toHaveLength(2);
  // The failure that took the place of a pass remembers that there was one.
  expect(second.entries.find((e) => e.exampleId === e1.id)).toMatchObject({
    result: 'failed',
    passedAt: T(0),
  });
  expect(second.history).toEqual([auto()]);
  // An older run arriving late does not displace a newer one.
  const third = mergeEvidence(second, 'CLAIM-1', { entries: [auto({ at: T(-5) })] });
  expect(third.entries.find((e) => e.exampleId === e1.id)?.result).toBe('failed');
  // Another environment, the other flag state, or a person's result, is a fact of its own.
  const fourth = mergeEvidence(third, 'CLAIM-1', {
    entries: [auto({ environment: 'test' }), auto({ flag: 'off', result: 'failed' }), person({ at: T(9) })],
  });
  expect(fourth.entries).toHaveLength(5);
  // A person's pass has not overwritten the run's failure: both are held.
  expect(
    fourth.entries
      .filter((e) => e.exampleId === e1.id && e.environment === 'pre-production' && e.flag === 'on')
      .map((e) => [e.kind, e.result]),
  ).toEqual([
    ['automated', 'failed'],
    ['person', 'passed'],
  ]);
});

test('history and runs are bounded, the oldest going first', () => {
  let evidence: SliceEvidence | null = null;
  for (let i = 0; i < 150; i += 1) {
    evidence = mergeEvidence(evidence, 'CLAIM-1', {
      entries: [auto({ at: T(i) })],
      run: {
        at: T(i),
        environment: 'test',
        flag: 'n/a',
        tests: 1,
        tagged: 1,
        untagged: 0,
        failedUntagged: 0,
        skipped: 0,
        wholeSuite: false,
        unknown: [],
        oldWording: [],
      },
    });
  }
  expect(evidence?.entries).toHaveLength(1);
  expect(evidence?.history.length).toBeLessThanOrEqual(60);
  expect(evidence?.runs.length).toBeLessThanOrEqual(10);
  expect(evidence?.runs.at(-1)?.at).toBe(T(149));
});

test('a failure newer than the pass dents it, whatever flag state the failing run gave', () => {
  expect(state([auto()])).toBe('passed');
  // The same run, failing later: failed since it passed.
  expect(
    state(
      mergeEvidence(held([auto()]), 'CLAIM-1', { entries: [auto({ result: 'failed', at: T(5) })] }).entries,
    ),
  ).toBe('failed-since-passed');
  // A later run that did not say the flag state and failed: the pass no longer stands.
  expect(state([auto(), auto({ flag: 'n/a', result: 'failed', at: T(5) })])).toBe('failed-since-passed');
  // An older failure does not dent a newer pass.
  expect(state([auto({ at: T(5) }), auto({ flag: 'n/a', result: 'failed', at: T(0) })])).toBe('passed');
  // A failure with the flag off says nothing of the example behind the flag.
  expect(state([auto(), auto({ flag: 'off', result: 'failed', at: T(5) })])).toBe('passed');
  expect(state([auto({ result: 'failed' })])).toBe('failed');
  const proved = provedIn(
    examples,
    held([...both, auto({ flag: 'n/a', result: 'failed', at: T(5) })]),
    'pre-production',
    'targeted',
  );
  expect(proved.state).toBe('not-proved');
  expect(proved.counts).toMatchObject({ passed: 1, failed: 1 });
  expect(proved.reasons.join(' ')).toMatch(/Failed since it passed.*CLAIM-1-E1/);
});

test('a run and a person that disagree are both shown, and the example is not proved', () => {
  const cell = proofGrid(
    [e1],
    held([auto({ result: 'failed', at: T(5) }), person({ at: T(9) })]),
    ['pre-production'],
    'targeted',
  )[0]?.cells[0];
  expect(cell?.state).toBe('disagree');
  expect(cell?.results.map((r) => [r.kind, r.result])).toEqual([
    ['person', 'passed'],
    ['automated', 'failed'],
  ]);
  // The other way round too: a person saw it fail after the run passed.
  expect(state([auto(), person({ result: 'failed', at: T(9) })])).toBe('disagree');
  // The failing kind passes again, by itself: proved.
  expect(state([auto({ at: T(12) }), person({ at: T(9) })])).toBe('passed');
  const proved = provedIn(
    [e1],
    held([auto({ result: 'failed', at: T(5) }), person({ at: T(9) })]),
    'pre-production',
    'targeted',
  );
  expect(proved.state).toBe('not-proved');
  expect(proved.reasons.join(' ')).toMatch(/disagree.*CLAIM-1-E1/);
});

test('a person may override a failing run, with a reason, and it is shown as an override; a later failure undoes it', () => {
  const override = person({
    at: T(9),
    override: true,
    note: 'The run fails on a stale fixture; checked by hand.',
  });
  expect(state([auto({ result: 'failed', at: T(5) }), override])).toBe('overridden');
  expect(state([auto({ result: 'failed', at: T(12) }), override])).toBe('disagree');
  const proved = provedIn(
    [e1],
    held([auto({ result: 'failed', at: T(5) }), override]),
    'pre-production',
    'targeted',
  );
  expect(proved.state).toBe('proved');
  expect(proved.counts).toMatchObject({ passed: 1, overridden: 1 });
  // An override is of a failing run: with nothing failing it is an ordinary proof.
  expect(state([override])).toBe('passed');
});

test('all-or-nothing: proved needs every example passing with the flag on, and the system passing with it off', () => {
  expect(provedIn(examples, held(both, [offPass]), 'pre-production', 'all-or-nothing').state).toBe('proved');
  const noOff = provedIn(examples, held(both), 'pre-production', 'all-or-nothing');
  expect(noOff).toMatchObject({ state: 'not-proved', flagOff: 'none' });
  expect(noOff.reasons.join(' ')).toMatch(/flag off/);
  expect(
    provedIn(examples, held(both, [{ ...offPass, result: 'failed' }]), 'pre-production', 'all-or-nothing'),
  ).toMatchObject({ state: 'not-proved', flagOff: 'failed' });
  // The run fails with the flag off and a person says it passed: they disagree, unless it is an override.
  const byHand: SystemProof = {
    environment: 'pre-production',
    flag: 'off',
    result: 'passed',
    kind: 'person',
    at: T(40),
    by: 'Ana Lima',
  };
  expect(
    provedIn(
      examples,
      held(both, [{ ...offPass, result: 'failed' }, byHand]),
      'pre-production',
      'all-or-nothing',
    ).flagOff,
  ).toBe('disagree');
  expect(
    provedIn(
      examples,
      held(both, [
        { ...offPass, result: 'failed' },
        { ...byHand, override: true, note: 'One known flake.' },
      ]),
      'pre-production',
      'all-or-nothing',
    ),
  ).toMatchObject({ state: 'proved', flagOff: 'overridden' });
  // A targeted or gradual flag is proved by its testers, with the flag on: no flag-off pass is asked for.
  expect(provedIn(examples, held(both), 'pre-production', 'targeted').state).toBe('proved');
});

test('the flag-off run is pointed out when it is of another commit than the newest flag-on run, or far smaller', () => {
  const run = {
    at: T(0),
    environment: 'pre-production',
    flag: 'on' as const,
    commit: 'abcdef1',
    tests: 420,
    tagged: 4,
    untagged: 416,
    failedUntagged: 0,
    skipped: 0,
    wholeSuite: false,
    unknown: [],
    oldWording: [],
  };
  const evidence = (system: SystemProof) => ({ ...held(both, [system]), runs: [run] });
  expect(provedIn(examples, evidence(offPass), 'pre-production', 'all-or-nothing').pointedOut).toEqual([]);
  const other = provedIn(
    examples,
    evidence({ ...offPass, commit: '9999999' }),
    'pre-production',
    'all-or-nothing',
  );
  // Pointed out, never a block.
  expect(other.state).toBe('proved');
  expect(other.pointedOut.join(' ')).toMatch(/commit 9999999.*abcdef1/);
  const small = provedIn(examples, evidence({ ...offPass, tests: 200 }), 'pre-production', 'all-or-nothing');
  expect(small.pointedOut.join(' ')).toMatch(/200 tests.*fewer than half.*420/);
});

test('with no flag at all, a pass that names no flag state proves; behind a flag it does not', () => {
  const unsaid = [auto({ flag: 'n/a' }), auto({ exampleId: e2.id, exampleHash: e2.hash, flag: 'n/a' })];
  expect(provedIn(examples, held(unsaid), 'pre-production', 'none').state).toBe('proved');
  const behind = provedIn(examples, held(unsaid, [offPass]), 'pre-production', 'all-or-nothing');
  expect(behind.state).toBe('not-proved');
  expect(behind.counts.flagUnknown).toBe(2);
  expect(state([auto({ flag: 'n/a' })])).toBe('flag-unknown');
});

test('a changed example voids its evidence: the slice is no longer proved', () => {
  const changed = [e1, makeExample(e2.id, e2.given, e2.when, 'they are asked for a clearer photo')];
  const proved = provedIn(changed, held(both, [offPass]), 'pre-production', 'all-or-nothing');
  expect(proved.state).toBe('not-proved');
  expect(proved.counts.void).toBe(1);
  expect(proved.reasons.join(' ')).toMatch(/changed/);
  const grid = proofGrid(changed, held(both), ['test', 'pre-production'], 'targeted');
  expect(grid.map((row) => row.cells.map((cell) => cell.state))).toEqual([
    ['none', 'passed'],
    ['none', 'void'],
  ]);
  // The row carries the wording's hash, for a tag to carry.
  expect(grid[0]).toMatchObject({ exampleId: e1.id, hash: e1.hash });
});

test('a run whose test is not shown to have changed with the wording does not prove until a person confirms it', () => {
  const stale = auto({ exampleHash: '000000000000' });
  // Nothing held for the example: nothing says the wording changed under the test.
  expect(wordingStanding([], e1.hash, null)).toEqual({});
  // The tag carries this wording's hash: the test says which wording it proves.
  expect(wordingStanding([stale], e1.hash, e1.hash.slice(0, 6))).toEqual({ tagged: true });
  // Evidence for other wording is held, and the tag has no hash.
  expect(wordingStanding([stale], e1.hash, null)).toEqual({ unconfirmed: true });
  // Once confirmed for this wording, later runs carry the confirmation.
  const confirmed = auto({ unconfirmed: true, confirmedBy: 'Ana Lima', confirmedAt: T(3) });
  expect(wordingStanding([stale, confirmed], e1.hash, null)).toEqual({
    unconfirmed: true,
    confirmedBy: 'Ana Lima',
    confirmedAt: T(3),
  });
  expect(wordingStanding([auto({ unconfirmed: true })], e1.hash, null)).toEqual({ unconfirmed: true });
  expect(wordingStanding([auto()], e1.hash, null)).toEqual({});

  expect(state([auto({ unconfirmed: true })])).toBe('unconfirmed');
  expect(state([confirmed])).toBe('passed');
  // A failure counts whether or not the test is confirmed: a failure sticks.
  expect(state([auto({ unconfirmed: true, result: 'failed' })])).toBe('failed');
  const proved = provedIn([e1], held([auto({ unconfirmed: true })]), 'pre-production', 'targeted');
  expect(proved.state).toBe('not-proved');
  expect(proved.counts.unconfirmed).toBe(1);
  expect(proved.reasons.join(' ')).toMatch(/not shown to have changed with the wording/);
});

test('a result dated in the future is ignored, and counted', () => {
  const now = new Date(T(60));
  const evidence = held(
    [
      auto(),
      auto({ exampleId: e2.id, exampleHash: e2.hash, at: T(64) }),
      auto({ environment: 'test', at: T(600) }),
    ],
    [{ ...offPass, at: T(900) }],
  );
  const read = withoutFuture(evidence, now);
  // Four minutes ahead is a clock that is a little out; ten hours is not.
  expect(read.evidence.entries).toHaveLength(2);
  expect(read.evidence.system).toEqual([]);
  expect(read.ignored).toBe(2);
});

test('where it cannot be known, the answer is n/a and why, never a number', () => {
  const none = provedIn([], held([]), 'pre-production', 'all-or-nothing');
  expect(none.state).toBe('n/a');
  expect(none.reasons[0]).toMatch(/no acceptance examples/);
  const unread = provedIn(examples, null, 'pre-production', 'all-or-nothing');
  expect(unread.state).toBe('not-proved');
  expect(unread.counts.none).toBe(2);
});

test('what is kept for one environment is strict about its shape and its version', () => {
  const note = {
    version: 2,
    sliceKey: 'CLAIM-1',
    environment: 'pre-production',
    entries: both,
    system: [offPass],
    history: [],
    runs: [],
  };
  expect(EvidenceNoteSchema.safeParse(note).success).toBe(true);
  expect(EvidenceNoteSchema.safeParse({ ...note, version: 3 }).success).toBe(false);
  expect(EvidenceNoteSchema.safeParse({ ...note, extra: true }).success).toBe(false);
  // Everything in a note is of the note's own environment.
  expect(EvidenceNoteSchema.safeParse({ ...note, environment: 'test' }).success).toBe(false);
});
