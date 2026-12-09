import { expect, test } from 'vitest';
import { decisionWeight, IRREVERSIBLE_KINDS } from './decision-weight.js';
import { MAX_SPEC_LINE } from './specification.js';

test('the four kinds that cannot be undone by a flag or the next slice are named', () => {
  expect(IRREVERSIBLE_KINDS).toEqual([
    'stored data',
    'a contract or interface other teams depend on',
    'an external integration that cannot be unsent',
    'a regulatory commitment',
  ]);
});

test('not asked changes nothing: the why is what the person typed', () => {
  expect(decisionWeight({ why: 'The cap is the legal limit.', undo: 'not-asked', lead: '' })).toEqual({
    ok: true,
    why: 'The cap is the legal limit.',
    advice: [],
  });
});

test('yes says so on the why line and asks for nothing more', () => {
  const said = decisionWeight({ why: 'Cheap to test.', undo: 'yes', lead: '' });
  expect(said).toEqual({
    ok: true,
    why: 'Cheap to test. A flag or the next slice can undo this.',
    advice: [],
  });
});

test('a reason with no full stop gets one before the added sentence', () => {
  const said = decisionWeight({ why: 'Audit rule', undo: 'yes', lead: '' });
  expect(said).toEqual({ ok: true, why: 'Audit rule. A flag or the next slice can undo this.', advice: [] });
});

test('no names the technical lead in the why line', () => {
  const said = decisionWeight({ why: 'Stored for seven years.', undo: 'no', lead: ' Priya Nair ' });
  expect(said).toEqual({
    ok: true,
    why: 'Stored for seven years. A flag or the next slice cannot undo this. Technical lead consulted: Priya Nair.',
    advice: [],
  });
});

test('no without a name is still recorded, and the advice says what the book asks for', () => {
  const said = decisionWeight({ why: '', undo: 'no', lead: '' });
  if (!said.ok) throw new Error(said.reason);
  expect(said.why).toBe('A flag or the next slice cannot undo this. Technical lead not named.');
  expect(said.advice.join(' ')).toContain('technical lead');
  expect(said.advice.join(' ')).toContain('a day');
});

test('a name that cannot be seen is not a name', () => {
  const said = decisionWeight({ why: 'x', undo: 'no', lead: '​⠀' });
  if (!said.ok) throw new Error(said.reason);
  expect(said.why).toContain('Technical lead not named.');
});

test('a line that would run past the limit is refused whole, not cut', () => {
  const said = decisionWeight({ why: 'a'.repeat(MAX_SPEC_LINE - 10), undo: 'no', lead: 'Priya' });
  expect(said.ok).toBe(false);
});
