import { exampleHash } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { splitDescription } from './examples.js';

test('intent is the text before the first example', () => {
  const r = splitDescription(
    'S-1',
    'A customer can claim for one item.\n\nGiven a policy\nWhen they claim\nThen it is recorded',
  );
  expect(r.intent).toBe('A customer can claim for one item.');
  expect(r.examples).toEqual([
    {
      id: 'S-1-E1',
      given: 'a policy',
      when: 'they claim',
      then: 'it is recorded',
      hash: exampleHash('a policy', 'they claim', 'it is recorded'),
    },
  ]);
});
test('several examples, with And and But lines joining the part before them', () => {
  const r = splitDescription(
    'S-1',
    [
      'Scenario: happy path',
      'Given a policy',
      'And it is active',
      'When they claim',
      'Then it is recorded',
      'But no payment is made',
      '',
      'Scenario: unreadable photo',
      'GIVEN a claim form',
      'WHEN the photo cannot be read',
      'THEN they are asked again',
    ].join('\n'),
  );
  expect(r.examples.map((e) => e.id)).toEqual(['S-1-E1', 'S-1-E2']);
  expect(r.examples[0]?.given).toBe('a policy and it is active');
  expect(r.examples[0]?.then).toBe('it is recorded but no payment is made');
  expect(r.examples[1]?.when).toBe('the photo cannot be read');
  expect(r.intent).toBe('');
});
test('list markers, bold markers and trailing punctuation around keywords are ignored', () => {
  const r = splitDescription('S-1', '* **Given** a policy\n- *When:* they claim\n1. Then, it is recorded');
  expect(r.examples).toHaveLength(1);
  expect(r.examples[0]).toMatchObject({ given: 'a policy', when: 'they claim', then: 'it is recorded' });
});
test('an example missing a part is not an example; its count is reported', () => {
  const r = splitDescription('S-1', 'Given a policy\nWhen they claim\n\nGiven b\nWhen c\nThen d');
  expect(r.examples).toHaveLength(1);
  expect(r.examples[0]?.id).toBe('S-1-E1');
  expect(r.incomplete).toBe(1);
});
test('words that merely start with a keyword are not keywords', () => {
  const r = splitDescription(
    'S-1',
    'Givenchy is a brand.\nWhenever possible, reuse.\nThen again, maybe not.',
  );
  expect(r.examples).toEqual([]);
  expect(r.intent).toBe('Givenchy is a brand.\nWhenever possible, reuse.\nThen again, maybe not.');
});
test('no description at all', () => {
  expect(splitDescription('S-1', '')).toEqual({ intent: '', examples: [], incomplete: 0 });
});
test('the same wording always gets the same hash, so evidence survives a re-read', () => {
  const a = splitDescription('S-1', 'Given a\nWhen b\nThen c').examples[0]?.hash;
  const b = splitDescription('S-1', '  Given   a \nWhen b\nThen c  ').examples[0]?.hash;
  expect(a).toBe(b);
});
