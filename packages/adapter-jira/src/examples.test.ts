import { exampleHash } from '@rangefinder-dev/core';
import { describe, expect, test } from 'vitest';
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
  expect(splitDescription('S-1', '')).toEqual({
    intent: '',
    examples: [],
    incomplete: 0,
    intentLineCount: 1,
  });
});
test('the same wording always gets the same hash, so evidence survives a re-read', () => {
  const a = splitDescription('S-1', 'Given a\nWhen b\nThen c').examples[0]?.hash;
  const b = splitDescription('S-1', '  Given   a \nWhen b\nThen c  ').examples[0]?.hash;
  expect(a).toBe(b);
});

test('prose after an example is not part of its Then', () => {
  const r = splitDescription(
    'S-1',
    'Given a\nWhen b\nThen c\nNotes: ask Sam about the wiki.\nOut of scope\nRefunds.',
  );
  expect(r.examples).toHaveLength(1);
  expect(r.examples[0]?.then).toBe('c');
});
test('a note between two examples belongs to neither', () => {
  const r = splitDescription('S-1', 'Given a\nWhen b\nThen c\nSee the design.\nGiven d\nWhen e\nThen f');
  expect(r.examples.map((e) => e.then)).toEqual(['c', 'f']);
});
test('an Examples table and a Background section are not swallowed', () => {
  const r = splitDescription(
    'S-1',
    'Background:\nGiven a signed-in customer\n\nScenario Outline: sizes\nGiven a <size>\nWhen b\nThen c\nExamples:\n| size |\n| small |',
  );
  expect(r.examples.at(-1)?.then).toBe('c');
});
test('prose that happens to start with Given stays in the intent', () => {
  const r = splitDescription(
    'S-1',
    'Given the launch date, this must be small.\nIt covers one item only.\n\nGiven a policy\nWhen they claim\nThen it is recorded',
  );
  expect(r.intent).toBe('Given the launch date, this must be small.\nIt covers one item only.');
  expect(r.examples).toHaveLength(1);
  expect(r.incomplete).toBe(0);
});
test('Windows line endings are handled', () => {
  expect(splitDescription('S-1', 'Given a\r\nWhen b\r\nThen c\r\n').examples[0]?.then).toBe('c');
});

describe('where the intent ends', () => {
  const count = (text: string) => splitDescription('S-1', text).intentLineCount;
  test('with no example, every line is intent', () => {
    expect(count('One\nTwo\n\nThree')).toBe(4);
    expect(count('')).toBe(1);
    expect(count('Given the weather, we stay in\nSo it goes')).toBe(2);
  });
  test('it ends at the Given of the first whole example', () => {
    expect(count('Why\nMore why\nGiven a\nWhen b\nThen c\nNotes after')).toBe(2);
    expect(count('Given a\nWhen b\nThen c')).toBe(0);
  });
  test('a scenario heading and blank lines above the example go with it', () => {
    expect(count('Why\n\nScenario: happy\n\nGiven a\nWhen b\nThen c')).toBe(1);
  });
  test('an example that never finished does not end the intent', () => {
    expect(count('Why\nGiven a\nWhen b\nNotes\nGiven c\nWhen d\nThen e')).toBe(4);
  });
});
