import { expect, test } from 'vitest';
import { evidenceKinds, evidenceKindsSaid } from './evidence-kinds.js';
import { makeExample } from './example-hash.js';
import { type Evidence, emptyEvidence, proofGrid, type SliceEvidence } from './proof.js';

// Which examples have a test behind them and which only a person's check, in the environment the
// page is about. From what proofGrid already says, so the two can never disagree.

const e1 = makeExample('CLAIM-1-E1', 'a policy holder', 'they submit a claim', 'it is recorded');
const e2 = makeExample('CLAIM-1-E2', 'a claim form', 'the photo cannot be read', 'they are asked again');
const e3 = makeExample('CLAIM-1-E3', 'a late claim', 'it is submitted', 'it is refused');
const e4 = makeExample('CLAIM-1-E4', 'a claim', 'nothing is said', 'nothing is recorded');
const examples = [e1, e2, e3, e4];
const T = (minute: number): string => new Date(Date.UTC(2026, 10, 20, 10, minute)).toISOString();
const ENV = 'pre-production';

const result = (
  example: typeof e1,
  kind: 'automated' | 'person',
  over: Partial<Evidence> = {},
): Evidence => ({
  exampleId: example.id,
  exampleHash: example.hash,
  result: 'passed',
  kind,
  environment: ENV,
  flag: 'on',
  at: T(0),
  ...(kind === 'automated' ? { commit: 'abcdef1' } : { by: 'Ana Lima' }),
  ...over,
});
const held = (entries: Evidence[]): SliceEvidence => ({ ...emptyEvidence('CLAIM-1'), entries });
const kinds = (entries: Evidence[], level: 'targeted' | 'none' = 'targeted') =>
  evidenceKinds(proofGrid(examples, held(entries), [ENV], level), ENV);

test('an example with a passing test is test evidence, one with only a person is a person’s check, and the rest have neither', () => {
  expect(
    kinds([result(e1, 'automated'), result(e2, 'person'), result(e3, 'automated'), result(e3, 'person')]),
  ).toEqual({ tests: [e1.id, e3.id], personOnly: [e2.id], neither: [e4.id] });
});

test('a failing run overridden by a person is only a person’s check', () => {
  const found = kinds([
    result(e1, 'automated', { result: 'failed', at: T(0) }),
    result(e1, 'person', { at: T(5), override: true, note: 'The run was misconfigured.' }),
  ]);
  expect(found.personOnly).toEqual([e1.id]);
  expect(found.tests).toEqual([]);
});

test('a run that failed, one for the flag off, one for other wording, and one not shown to fit are not evidence', () => {
  const found = kinds([
    result(e1, 'automated', { result: 'failed' }),
    result(e2, 'automated', { flag: 'off' }),
    result(e3, 'automated', { exampleHash: 'aaaaaaaaaaaa' }),
    result(e4, 'automated', { unconfirmed: true }),
  ]);
  expect(found).toEqual({ tests: [], personOnly: [], neither: [e1.id, e2.id, e3.id, e4.id] });
});

test('with no flag at all, a run that names no flag state is evidence', () => {
  expect(kinds([result(e1, 'automated', { flag: 'n/a' })], 'none').tests).toEqual([e1.id]);
});

test('an environment the grid does not have says neither for every example', () => {
  expect(
    evidenceKinds(proofGrid(examples, held([result(e1, 'automated')]), [ENV], 'targeted'), 'live'),
  ).toEqual({
    tests: [],
    personOnly: [],
    neither: examples.map((e) => e.id),
  });
});

test('it is said in a line for each group that has any, five names at most and the rest counted, and nothing for none', () => {
  expect(
    evidenceKindsSaid({ tests: ['A-1', 'A-2'], personOnly: ['A-3'], neither: ['A-4'] }, 'pre-production'),
  ).toEqual([
    'Test evidence in pre-production: 2 examples (A-1, A-2).',
    'Only a person’s check in pre-production: 1 example (A-3).',
    'No passing evidence yet in pre-production: 1 example (A-4).',
  ]);
  const many = Array.from({ length: 8 }, (_, i) => `B-${i + 1}`);
  expect(evidenceKindsSaid({ tests: many, personOnly: [], neither: [] }, 'live')).toEqual([
    'Test evidence in live: 8 examples (B-1, B-2, B-3, B-4, B-5 and 3 more).',
  ]);
  expect(evidenceKindsSaid({ tests: [], personOnly: [], neither: [] }, 'live')).toEqual([]);
});
