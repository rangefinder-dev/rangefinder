import { expect, test } from 'vitest';
import {
  AuthoringRefusedError,
  checkOutcome,
  checkTitle,
  MAX_AUTHORED_TITLE_CHARS,
  TrackerAuthoringConfigSchema,
} from './tracker-authoring.js';

const code = (work: () => unknown): string => {
  try {
    work();
  } catch (error) {
    if (error instanceof AuthoringRefusedError) return error.code;
    throw error;
  }
  return 'not refused';
};

test('authoring is off unless the file says so', () => {
  expect(TrackerAuthoringConfigSchema.parse({}).enabled).toBe(false);
  expect(() => TrackerAuthoringConfigSchema.parse({ enabled: true, extra: 1 })).toThrow();
});

test('a title is trimmed, and empty, blank, long or multi-line ones are refused', () => {
  expect(checkTitle('  Pay a claim  ')).toBe('Pay a claim');
  expect(code(() => checkTitle(''))).toBe('title_empty');
  expect(code(() => checkTitle(' \t '))).toBe('title_empty');
  expect(code(() => checkTitle(undefined))).toBe('title_empty');
  expect(code(() => checkTitle('a\nb'))).toBe('title_not_one_line');
  expect(checkTitle('x'.repeat(MAX_AUTHORED_TITLE_CHARS))).toHaveLength(MAX_AUTHORED_TITLE_CHARS);
  expect(code(() => checkTitle('x'.repeat(MAX_AUTHORED_TITLE_CHARS + 1)))).toBe('title_too_long');
});

test('an outcome is one trimmed line', () => {
  expect(checkOutcome(' Claimants see status ')).toBe('Claimants see status');
  expect(code(() => checkOutcome('  '))).toBe('outcome_empty');
  expect(code(() => checkOutcome('a\nb'))).toBe('outcome_not_one_line');
});

test('a refusal says its reason in words and carries nothing from the tracker', () => {
  const error = new AuthoringRefusedError('not_allowed', 'Jira answered 403');
  expect(error.reason).toMatch(/may not/);
  expect(error.why).toBe('Jira answered 403');
});
