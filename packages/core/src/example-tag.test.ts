import { expect, test } from 'vitest';
import { namesExampleId, unknownExampleTags } from './example-tag.js';

test('an example id is named only as a whole token, whatever the letter case', () => {
  expect(namesExampleId('[CLAIM-1-E1] records the claim', 'claim-1-e1')).toBe(true);
  expect(namesExampleId('records CLAIM-1-E12', 'CLAIM-1-E1')).toBe(false);
  expect(namesExampleId('XCLAIM-1-E1 thing', 'CLAIM-1-E1')).toBe(false);
  expect(namesExampleId('suite > claim-1-e1: ok', 'CLAIM-1-E1')).toBe(true);
  expect(namesExampleId('anything', '')).toBe(false);
});

test('a tag shaped like one of the slice\'s examples that is not one is reported, once', () => {
  expect(
    unknownExampleTags('[CLAIM-1-E1] a [CLAIM-1-E9] b claim-1-e9 CLAIM-12-E1', 'CLAIM-1', ['CLAIM-1-E1']),
  ).toEqual(['CLAIM-1-E9']);
  expect(unknownExampleTags('the CLAIM-1 slice itself', 'CLAIM-1', [])).toEqual([]);
});
