import { expect, test } from 'vitest';
import { compareSliceKeys } from './slices.js';

test('keys sort by their number, not as text', () => {
  expect(['CLAIM-10', 'CLAIM-2', 'CLAIM-1', 'APP-3'].sort(compareSliceKeys)).toEqual([
    'APP-3',
    'CLAIM-1',
    'CLAIM-2',
    'CLAIM-10',
  ]);
});
