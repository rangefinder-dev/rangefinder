import { expect, test } from 'vitest';
import { makeExample } from './example-hash.js';
import {
  type Evidence,
  EvidenceSchema,
  emptyEvidence,
  mergeEvidence,
  proofGrid,
  provedIn,
  type SliceEvidence,
  SliceEvidenceSchema,
} from './proof.js';

const e1 = makeExample('CLAIM-1-E1', 'a policy holder', 'they submit a claim', 'it is recorded');
const e2 = makeExample('CLAIM-1-E2', 'a claim form', 'the photo cannot be read', 'they are asked again');
const examples = [e1, e2];

const auto = (over: Partial<Evidence> = {}): Evidence => ({
  exampleId: e1.id,
  exampleHash: e1.hash,
  result: 'passed',
  kind: 'automated',
  environment: 'pre-production',
  flag: 'on',
  at: '2026-11-20T10:00:00.000Z',
  commit: 'abcdef1',
  ...over,
});
const held = (entries: Evidence[], system: SliceEvidence['system'] = []): SliceEvidence => ({
  ...emptyEvidence('CLAIM-1'),
  entries,
  system,
});
const offPass = {
  environment: 'pre-production',
  flag: 'off' as const,
  result: 'passed' as const,
  kind: 'automated' as const,
  at: '2026-11-20T11:00:00.000Z',
};

test("evidence says whose it is: a person's names them, a run's names nobody", () => {
  expect(EvidenceSchema.safeParse(auto()).success).toBe(true);
  expect(EvidenceSchema.safeParse(auto({ by: 'Ana' })).success).toBe(false);
  expect(EvidenceSchema.safeParse(auto({ kind: 'person', commit: undefined })).success).toBe(false);
  expect(EvidenceSchema.safeParse(auto({ kind: 'person', by: 'Ana', commit: undefined })).success).toBe(true);
  expect(EvidenceSchema.safeParse({ ...auto(), extra: 1 }).success).toBe(false);
  expect(EvidenceSchema.safeParse(auto({ environment: 'Pre Production' })).success).toBe(false);
});

test('runs merge by example, environment and flag: the newest wins and the older goes to history', () => {
  const first = mergeEvidence(null, 'CLAIM-1', {
    entries: [auto(), auto({ exampleId: e2.id, exampleHash: e2.hash })],
  });
  const second = mergeEvidence(first, 'CLAIM-1', {
    entries: [auto({ result: 'failed', at: '2026-11-21T10:00:00.000Z' })],
  });
  expect(second.entries).toHaveLength(2);
  expect(second.entries.find((e) => e.exampleId === e1.id)?.result).toBe('failed');
  expect(second.history).toEqual([auto()]);
  // An older run arriving late does not displace a newer one.
  const third = mergeEvidence(second, 'CLAIM-1', { entries: [auto({ at: '2026-11-19T10:00:00.000Z' })] });
  expect(third.entries.find((e) => e.exampleId === e1.id)?.result).toBe('failed');
  // Another environment, or the other flag state, is a fact of its own.
  const fourth = mergeEvidence(third, 'CLAIM-1', {
    entries: [auto({ environment: 'test' }), auto({ flag: 'off', result: 'failed' })],
  });
  expect(fourth.entries).toHaveLength(4);
  expect(SliceEvidenceSchema.safeParse(fourth).success).toBe(true);
});

test('history and runs are bounded, the oldest going first', () => {
  let evidence: SliceEvidence | null = null;
  for (let i = 0; i < 150; i += 1) {
    evidence = mergeEvidence(evidence, 'CLAIM-1', {
      entries: [auto({ at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString() })],
      run: {
        at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
        environment: 'test',
        flag: 'n/a',
        tests: 1,
        tagged: 1,
        untagged: 0,
        failedUntagged: 0,
        unknown: [],
      },
    });
  }
  expect(evidence?.entries).toHaveLength(1);
  expect(evidence?.history.length).toBeLessThanOrEqual(60);
  expect(evidence?.runs.length).toBeLessThanOrEqual(10);
  expect(evidence?.runs.at(-1)?.at).toBe(new Date(Date.UTC(2026, 0, 1, 0, 149)).toISOString());
  expect(SliceEvidenceSchema.safeParse(evidence).success).toBe(true);
});

test('the grid shows each example against each environment: passed, failed, none or void', () => {
  const grid = proofGrid(
    examples,
    held([
      auto(),
      auto({ exampleId: e2.id, exampleHash: e2.hash, result: 'failed', environment: 'test' }),
      // Recorded against other wording: the example has changed since.
      auto({ exampleId: e2.id, exampleHash: '000000000000', environment: 'pre-production' }),
    ]),
    ['test', 'pre-production'],
  );
  expect(grid.map((row) => row.cells.map((cell) => cell.state))).toEqual([
    ['none', 'passed'],
    ['failed', 'void'],
  ]);
  expect(grid[0]?.cells[1]?.shown?.commit).toBe('abcdef1');
});

test('with the flag on and off both recorded, the cell shows the flag-on proof', () => {
  const grid = proofGrid(
    [e1],
    held([auto({ flag: 'off', result: 'failed', at: '2026-11-22T10:00:00.000Z' }), auto()]),
    ['pre-production'],
  );
  expect(grid[0]?.cells[0]?.state).toBe('passed');
  expect(grid[0]?.cells[0]?.others).toHaveLength(1);
});

test('all-or-nothing: proved needs every example passing with the flag on, and the system passing with it off', () => {
  const both = [
    auto(),
    auto({ exampleId: e2.id, exampleHash: e2.hash, kind: 'person', by: 'Ana', commit: undefined }),
  ];
  expect(provedIn(examples, held(both, [offPass]), 'pre-production', 'all-or-nothing').state).toBe('proved');

  const noOff = provedIn(examples, held(both), 'pre-production', 'all-or-nothing');
  expect(noOff.state).toBe('not-proved');
  expect(noOff.reasons.join(' ')).toMatch(/flag off/);

  const failedOff = provedIn(
    examples,
    held(both, [{ ...offPass, result: 'failed' }]),
    'pre-production',
    'all-or-nothing',
  );
  expect(failedOff.state).toBe('not-proved');

  // A targeted or gradual flag is proved by its testers, with the flag on: no flag-off pass is asked for.
  expect(provedIn(examples, held(both), 'pre-production', 'targeted').state).toBe('proved');
});

test('a pass whose flag state nobody recorded does not prove an example behind a flag', () => {
  const proved = provedIn(
    examples,
    held([auto({ flag: 'n/a' }), auto({ exampleId: e2.id, exampleHash: e2.hash })], [offPass]),
    'pre-production',
    'all-or-nothing',
  );
  expect(proved.state).toBe('not-proved');
  expect(proved.counts).toEqual({ total: 2, passed: 1, failed: 0, none: 0, void: 0, flagUnknown: 1 });
  expect(proved.reasons.join(' ')).toMatch(/CLAIM-1-E1/);
});

test('a changed example voids its evidence: the slice is no longer proved', () => {
  const both = [auto(), auto({ exampleId: e2.id, exampleHash: e2.hash })];
  const changed = [e1, makeExample(e2.id, e2.given, e2.when, 'they are asked for a clearer photo')];
  const proved = provedIn(changed, held(both, [offPass]), 'pre-production', 'all-or-nothing');
  expect(proved.state).toBe('not-proved');
  expect(proved.counts.void).toBe(1);
  expect(proved.reasons.join(' ')).toMatch(/changed/);
});

test('evidence from another environment proves nothing here, and a failure is said', () => {
  const elsewhere = provedIn(examples, held([auto({ environment: 'test' })]), 'pre-production', 'targeted');
  expect(elsewhere.counts.none).toBe(2);
  const failing = provedIn(
    examples,
    held([auto({ result: 'failed' }), auto({ exampleId: e2.id, exampleHash: e2.hash, result: 'not-run' })]),
    'pre-production',
    'targeted',
  );
  expect(failing.counts).toMatchObject({ failed: 1, none: 1 });
});

test('where it cannot be known, the answer is n/a and why, never a number', () => {
  const none = provedIn([], held([]), 'pre-production', 'all-or-nothing');
  expect(none.state).toBe('n/a');
  expect(none.reasons[0]).toMatch(/no acceptance examples/);
  const unread = provedIn(examples, null, 'pre-production', 'all-or-nothing');
  expect(unread.state).toBe('not-proved');
  expect(unread.counts.none).toBe(2);
});
