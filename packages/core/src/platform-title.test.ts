import { describe, expect, test } from 'vitest';
import { nearMissKey, platformTitle } from './platform-title.js';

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
    // "[i" ends in a letter, so it has to end at a word: "[iPad]" is not it.
    expect(platformTitle('[iPad] Polling', overlapping)).toBeNull();
  });

  describe('a prefix that ends in a letter or a digit', () => {
    const bare = [
      { platform: 'android', prefixes: ['And'] },
      { platform: 'v2', prefixes: ['v2'] },
    ];

    test.each(['Android login', 'Andrew to review', 'And1 login', 'Andé login', 'v22 login', 'And_login'])(
      'does not match %j: the title carries on with the same word',
      (title) => {
        expect(platformTitle(title, bare)).toBeNull();
      },
    );

    test.each([
      'And login',
      'AND\tlogin',
      'and - login',
      'And-login',
      'And – login',
      'And—login',
      'And: login',
      'And | login',
      'And/login',
      'And. login',
      'And .:|/ login',
    ])('matches %j: the prefix ends where a separator begins', (title) => {
      expect(platformTitle(title, bare)).toEqual({ platform: 'android', rest: 'login', groupKey: 'login' });
    });

    test('a slash or a full stop is only dropped after such a prefix', () => {
      expect(platformTitle('[iOS] .NET upgrade', platforms)?.rest).toBe('.NET upgrade');
      expect(platformTitle('[iOS] /settings page', platforms)?.rest).toBe('/settings page');
      expect(platformTitle('And', bare)).toBeNull();
      expect(platformTitle('And.', bare)).toBeNull();
    });
  });

  describe('white space and the last hyphen of a prefix', () => {
    test.each([
      'iOS - Polling',
      'iOS- Polling',
      'iOS-Polling',
      'iOS  -  Polling',
      'iOS\t- Polling',
      'ios – Polling',
      'iOS— Polling',
      'iOS: Polling',
      'iOS : Polling',
    ])('%j is read by the prefix "iOS -"', (title) => {
      expect(platformTitle(title, platforms)).toEqual({
        platform: 'ios',
        rest: 'Polling',
        groupKey: 'polling',
      });
    });

    test('white space between two words of a prefix has to be there', () => {
      const spaced = [{ platform: 'tv', prefixes: ['Apple TV -'] }];
      expect(platformTitle('Apple   TV- Polling', spaced)?.rest).toBe('Polling');
      expect(platformTitle('AppleTV - Polling', spaced)).toBeNull();
    });

    test('only a hyphen that ends the prefix stands for a dash or a colon', () => {
      const inner = [{ platform: 'x', prefixes: ['[i-OS]', 'i-OS'] }];
      expect(platformTitle('[i-OS] Polling', inner)?.rest).toBe('Polling');
      expect(platformTitle('[i:OS] Polling', inner)).toBeNull();
      expect(platformTitle('i–OS Polling', inner)).toBeNull();
      // The prefix names the punctuation it ends in: without it, "iOS" alone is not "iOS -".
      expect(platformTitle('iOS Polling', platforms)).toBeNull();
      expect(platformTitle('iOS | Polling', platforms)).toBeNull();
    });
  });

  test('invisible characters before the prefix are passed over', () => {
    for (const hidden of ['\u200b', '\ufeff', '\u200e\u200b ', ' \u2060 \u200d']) {
      expect(platformTitle(`${hidden}[iOS] Polling`, platforms)).toEqual({
        platform: 'ios',
        rest: 'Polling',
        groupKey: 'polling',
      });
    }
    // One in the middle of the prefix is a different title.
    expect(platformTitle('[i\u200bOS] Polling', platforms)).toBeNull();
  });

  test('brackets that only look like the prefix do not match', () => {
    // Full-width brackets, and a Cyrillic "О" inside real ones.
    expect(platformTitle('［iOS］ Polling', platforms)).toBeNull();
    expect(platformTitle('[iОS] Polling', platforms)).toBeNull();
  });

  test('hostile titles neither crash nor hang', () => {
    const long = `[iOS] ${'a '.repeat(500_000)}`;
    const started = Date.now();
    expect(platformTitle(long, platforms)?.platform).toBe('ios');
    expect(platformTitle(' '.repeat(1_000_000), platforms)).toBeNull();
    expect(platformTitle(`[iOS]${'-'.repeat(1_000_000)}`, platforms)).toBeNull();
    expect(platformTitle(`iOS${' '.repeat(1_000_000)}x`, platforms)).toBeNull();
    expect(platformTitle(`${'\u200b'.repeat(1_000_000)}[iOS] x`, platforms)?.rest).toBe('x');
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

describe('nearMissKey', () => {
  test('is the same for titles that differ only in letter case, punctuation, spacing or the form of a character', () => {
    const key = nearMissKey('Sign-in: retry (v2.3)');
    expect(key).toBe('signinretryv23');
    expect(nearMissKey('sign in retry v2 3')).toBe(key);
    expect(nearMissKey('SIGN IN – RETRY “V2.3”')).toBe(key);
    // Full-width letters and a ligature are the same letters written another way.
    expect(nearMissKey('Ｓｉｇｎ in retry v2.3')).toBe(key);
    expect(nearMissKey('ﬁx')).toBe(nearMissKey('FIX'));
  });

  test('differs for different words, and is empty for a title with no letters or digits', () => {
    expect(nearMissKey('Sign in retry')).not.toBe(nearMissKey('Sign in retries'));
    expect(nearMissKey('??? - !!!')).toBe('');
    expect(nearMissKey('')).toBe('');
  });

  test('a huge title neither crashes nor hangs', () => {
    const started = Date.now();
    expect(nearMissKey('a.'.repeat(500_000))).toHaveLength(500_000);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
