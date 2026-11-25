import { expect, test } from 'vitest';
import { matchExampleTag, namesExampleId, shortHash, unknownExampleTags } from './example-tag.js';

test('an example id is named only as a whole token, whatever the letter case', () => {
  expect(namesExampleId('[CLAIM-1-E1] records the claim', 'claim-1-e1')).toBe(true);
  expect(namesExampleId('records CLAIM-1-E12', 'CLAIM-1-E1')).toBe(false);
  expect(namesExampleId('XCLAIM-1-E1 thing', 'CLAIM-1-E1')).toBe(false);
  expect(namesExampleId('MY_CLAIM-1-E1 thing', 'CLAIM-1-E1')).toBe(false);
  expect(namesExampleId('suite > claim-1-e1: ok', 'CLAIM-1-E1')).toBe(true);
  expect(namesExampleId('anything', '')).toBe(false);
});

test('the underscore form is the same id, for languages whose names cannot hold a hyphen', () => {
  for (const text of [
    'CLAIM_1_E2',
    'claim_1_e2_records_the_claim',
    'ClaimTest.CLAIM_1_E2_recordsTheClaim',
    'Claim_1_E2()',
  ]) {
    expect(namesExampleId(text, 'CLAIM-1-E2'), text).toBe(true);
  }
  // Never a longer key or a longer id by accident.
  for (const text of [
    'CLAIM_1_E21',
    'XCLAIM_1_E2',
    'MY_CLAIM_1_E2',
    'CLAIM_1_E2x',
    'CLAIM_11_E2',
    'test_CLAIM_1_E2',
  ]) {
    expect(namesExampleId(text, 'CLAIM-1-E2'), text).toBe(false);
  }
});

test('a tag may carry the short hash of the wording it proves, in either form', () => {
  expect(shortHash('8b78ae0123ff')).toBe('8b78ae');
  expect(matchExampleTag('[CLAIM-1-E1] a', 'CLAIM-1-E1')).toEqual({ hash: null });
  expect(matchExampleTag('[CLAIM-1-E1@8B78AE] a', 'CLAIM-1-E1')).toEqual({ hash: '8b78ae' });
  expect(matchExampleTag('CLAIM_1_E1_8b78ae_records', 'CLAIM-1-E1')).toEqual({ hash: '8b78ae' });
  expect(matchExampleTag('CLAIM_1_E1_records', 'CLAIM-1-E1')).toEqual({ hash: null });
  // Not six hexadecimal characters: not a hash, and with the at sign not a tag of this example at all.
  expect(matchExampleTag('[CLAIM-1-E1@zzz] a', 'CLAIM-1-E1')).toBeNull();
  expect(matchExampleTag('[CLAIM-1-E1@8b78ae0] a', 'CLAIM-1-E1')).toBeNull();
  expect(matchExampleTag('nothing here', 'CLAIM-1-E1')).toBeNull();
  // Named twice, once with a hash: the hash is what the test says of itself.
  expect(matchExampleTag('CLAIM-1-E1 and [CLAIM-1-E1@8b78ae]', 'CLAIM-1-E1')).toEqual({ hash: '8b78ae' });
});

test("a tag shaped like one of the slice's examples that is not one is reported, once, in either form", () => {
  expect(
    unknownExampleTags('[CLAIM-1-E1] a [CLAIM-1-E9] b claim_1_e9 CLAIM-12-E1 CLAIM_1_E7_abcdef', 'CLAIM-1', [
      'CLAIM-1-E1',
    ]),
  ).toEqual(['CLAIM-1-E9', 'CLAIM-1-E7']);
  expect(
    unknownExampleTags('the CLAIM-1 slice itself, and [CLAIM-1-E1@8b78ae]', 'CLAIM-1', ['CLAIM-1-E1']),
  ).toEqual([]);
  expect(unknownExampleTags('<script>CLAIM-1-<b>', 'CLAIM-1', [])).toEqual([]);
});
