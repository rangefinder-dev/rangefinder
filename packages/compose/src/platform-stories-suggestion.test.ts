import { expect, test } from 'vitest';
import { platformStoriesFromTitles } from './status-map.js';

test('titles that repeat under two or more prefixes make a group; a lone prefix does not', () => {
  const got = platformStoriesFromTitles([
    '[iOS] Sign in',
    '[And] Sign in',
    '[Web] sign in',
    '[iOS] Settings',
    'No prefix here',
    '[Only] Alone',
  ]);
  expect(got.groups).toEqual([{ title: 'Sign in', prefixes: ['[And]', '[Web]', '[iOS]'] }]);
  expect(got.prefixes.map((one) => one.prefix).sort()).toEqual(['[And]', '[Web]', '[iOS]']);
  expect(got.prefixes.every((one) => one.groups === 1)).toBe(true);
});

test('with nothing to group it says so', () => {
  const got = platformStoriesFromTitles(['Plain', '[iOS] Only one']);
  expect(got.groups).toEqual([]);
  expect(got.notes.join(' ')).toContain('nothing to group');
});
