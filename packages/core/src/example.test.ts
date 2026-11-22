import { expect, test } from 'vitest';
import { exampleHash, makeExample } from './example-hash.js';

test('hash is 12 hex chars and stable', () => {
  const h = exampleHash('a policy holder', 'they claim one item', 'the claim is recorded');
  expect(h).toMatch(/^[0-9a-f]{12}$/);
  expect(exampleHash('a policy holder', 'they claim one item', 'the claim is recorded')).toBe(h);
});
test('hash changes when any part changes', () => {
  const h = exampleHash('g', 'w', 't');
  expect(exampleHash('g2', 'w', 't')).not.toBe(h);
  expect(exampleHash('g', 'w2', 't')).not.toBe(h);
  expect(exampleHash('g', 'w', 't2')).not.toBe(h);
});
test('parts cannot be shifted across boundaries', () => {
  expect(exampleHash('ab', 'c', 'd')).not.toBe(exampleHash('a', 'bc', 'd'));
});
test('makeExample carries the hash of its parts', () => {
  expect(makeExample('E1', 'g', 'w', 't')).toEqual({
    id: 'E1',
    given: 'g',
    when: 'w',
    then: 't',
    hash: exampleHash('g', 'w', 't'),
  });
});
