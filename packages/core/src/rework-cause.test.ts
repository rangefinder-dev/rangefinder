import { expect, test } from 'vitest';
import {
  countReworkCauses,
  isReworkWaste,
  REWORK_CAUSES,
  ReworkCauseRequestSchema,
  readReworkCause,
  reworkCauseLine,
} from './rework-cause.js';

test("the causes are the book's five, and only learning is not waste", () => {
  expect([...REWORK_CAUSES]).toEqual([
    'a-guess',
    'a-decision-reopened',
    'found-late',
    'parts-did-not-fit',
    'something-learned',
  ]);
  expect(REWORK_CAUSES.filter((cause) => !isReworkWaste(cause))).toEqual(['something-learned']);
});

test('a request is one cause from the list, and nothing else: no text of its own, no person', () => {
  expect(ReworkCauseRequestSchema.safeParse({ cause: 'found-late' }).success).toBe(true);
  expect(ReworkCauseRequestSchema.safeParse({ cause: 'because' }).success).toBe(false);
  expect(ReworkCauseRequestSchema.safeParse({ cause: 'found-late', by: 'Ana' }).success).toBe(false);
  expect(ReworkCauseRequestSchema.safeParse({}).success).toBe(false);
});

test('the line of the log names the cause, reads back, and nothing else reads as one', () => {
  for (const cause of REWORK_CAUSES) expect(readReworkCause(reworkCauseLine(cause))).toBe(cause);
  expect(readReworkCause('Rework cause: A hunch')).toBeNull();
  expect(readReworkCause('Slice card written: must have')).toBeNull();
});

test('counting gives every cause, in order, and counts what was recorded', () => {
  const counted = countReworkCauses([
    reworkCauseLine('found-late'),
    reworkCauseLine('found-late'),
    reworkCauseLine('something-learned'),
    'Something else',
  ]);
  expect(counted.map((one) => one.count)).toEqual([0, 0, 2, 0, 1]);
  expect(counted.map((one) => one.waste)).toEqual([true, true, true, true, false]);
});
