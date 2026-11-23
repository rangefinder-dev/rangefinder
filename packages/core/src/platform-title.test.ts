import { describe, expect, test } from 'vitest';
import { platformTitle } from './platform-title.js';

const platforms = [
  { platform: 'ios', prefixes: ['[iOS]', '(iOS)', 'iOS -'] },
  { platform: 'android', prefixes: ['[And]', '(And)', 'AND -', 'And -'] },
];

describe('platformTitle', () => {
  test.each([
    ['[And] - Verification status polling', 'android'],
    ['[iOS] Verification status polling', 'ios'],
    ['(And) Verification status polling', 'android'],
    ['(iOS) - Verification status polling', 'ios'],
    ['AND - Verification status polling', 'android'],
    ['iOS - Verification status polling', 'ios'],
    ['iOS -Verification status polling', 'ios'],
    ['  [ios]: Verification   status polling  ', 'ios'],
    ['[AND] – — Verification status polling', 'android'],
  ])('%j is the same piece of work on %s', (title, platform) => {
    const found = platformTitle(title, platforms);
    expect(found?.platform).toBe(platform);
    expect(found?.groupKey).toBe('verification status polling');
  });

  test('the rest keeps its letter case; the group key does not', () => {
    expect(platformTitle('[iOS] - Verify  The\tStatus', platforms)).toEqual({
      platform: 'ios',
      rest: 'Verify  The\tStatus',
      groupKey: 'verify the status',
    });
  });

  test('a title with no prefix, or a prefix that is not at the start, does not match', () => {
    expect(platformTitle('Verification status polling', platforms)).toBeNull();
    expect(platformTitle('Fix [iOS] polling', platforms)).toBeNull();
    expect(platformTitle('iOS polling', platforms)).toBeNull();
    expect(platformTitle('', platforms)).toBeNull();
    expect(platformTitle('[iOS] polling', [])).toBeNull();
  });

  test('a prefix with nothing after it does not match', () => {
    expect(platformTitle('[iOS]', platforms)).toBeNull();
    expect(platformTitle('  [iOS]  -  : — ', platforms)).toBeNull();
  });

  test('the longest prefix wins, whichever platform lists it', () => {
    const overlapping = [
      { platform: 'web', prefixes: ['[i'] },
      { platform: 'ios', prefixes: ['[iOS]'] },
      { platform: 'ipad', prefixes: ['[iOS][iPad]'] },
    ];
    expect(platformTitle('[iOS] Polling', overlapping)?.platform).toBe('ios');
    expect(platformTitle('[iOS][iPad] Polling', overlapping)).toMatchObject({
      platform: 'ipad',
      rest: 'Polling',
    });
    expect(platformTitle('[iPad] Polling', overlapping)).toMatchObject({
      platform: 'web',
      rest: 'Pad] Polling',
    });
  });

  test('brackets that only look like the prefix do not match', () => {
    // Full-width brackets, and a Cyrillic "О" inside real ones.
    expect(platformTitle('［iOS］ Polling', platforms)).toBeNull();
    expect(platformTitle('[iОS] Polling', platforms)).toBeNull();
    expect(platformTitle('​[iOS] Polling', platforms)).toBeNull();
  });

  test('hostile titles neither crash nor hang', () => {
    const long = `[iOS] ${'a '.repeat(500_000)}`;
    const started = Date.now();
    expect(platformTitle(long, platforms)?.platform).toBe('ios');
    expect(platformTitle(' '.repeat(1_000_000), platforms)).toBeNull();
    expect(platformTitle(`[iOS]${'-'.repeat(1_000_000)}`, platforms)).toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);
    expect(platformTitle('[iOS] \u0000\u0007 Poll\u0001ing', platforms)).toEqual({
      platform: 'ios',
      rest: '\u0000\u0007 Poll\u0001ing',
      groupKey: '\u0000\u0007 poll\u0001ing',
    });
    // A letter whose lower case is longer than itself must not shift where the rest begins.
    expect(platformTitle('İOS] x', [{ platform: 'p', prefixes: ['i̇OS]'] }])).toBeNull();
  });
});
