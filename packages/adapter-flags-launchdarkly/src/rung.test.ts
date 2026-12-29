import { describe, expect, it } from 'vitest';
import { rungOf } from './rung.js';

const booleans = [{ value: true }, { value: false }];

describe('the rung a flag stands on, read from its targeting', () => {
  it('is off when the flag is off, whatever it would serve', () => {
    expect(rungOf({ on: false, fallthrough: { variation: 0 } }, booleans)).toEqual({
      rung: 'off',
      audience: null,
    });
  });

  it('is everyone when the default serves the on variation', () => {
    expect(rungOf({ on: true, fallthrough: { variation: 0 }, offVariation: 1 }, booleans).rung).toBe(
      'everyone',
    );
  });

  it('is everyone for a rollout that is wholly the on variation', () => {
    const rollout = {
      variations: [
        { variation: 0, weight: 100_000 },
        { variation: 1, weight: 0 },
      ],
    };
    expect(rungOf({ on: true, fallthrough: { rollout } }, booleans).rung).toBe('everyone');
  });

  it('is a group with its share for a partial rollout', () => {
    const rollout = {
      variations: [
        { variation: 0, weight: 25_000 },
        { variation: 1, weight: 75_000 },
      ],
    };
    expect(rungOf({ on: true, fallthrough: { rollout } }, booleans)).toEqual({
      rung: 'group',
      audience: '25% of users',
    });
    const part = { variations: [{ variation: 0, weight: 12_500 }] };
    expect(rungOf({ on: true, fallthrough: { rollout: part } }, booleans).audience).toBe('12.5% of users');
  });

  it('is a group when the default serves nobody but a rule serves the on variation', () => {
    expect(
      rungOf(
        { on: true, fallthrough: { variation: 1 }, rules: [{ variation: 0 }, { variation: 1 }] },
        booleans,
      ),
    ).toEqual({ rung: 'group', audience: '1 targeting rule' });
  });

  it('is testers when only named users are served the on variation', () => {
    expect(
      rungOf(
        { on: true, fallthrough: { variation: 1 }, targets: [{ values: ['ana'], variation: 0 }] },
        booleans,
      ),
    ).toEqual({ rung: 'testers', audience: null });
  });

  it('is off when it is on but serves the off variation to everyone, and names nobody', () => {
    expect(
      rungOf({ on: true, fallthrough: { variation: 1 }, targets: [{ values: [], variation: 0 }] }, booleans)
        .rung,
    ).toBe('off');
    // A named user served the OFF variation does not make it "on for testers".
    expect(
      rungOf(
        { on: true, fallthrough: { variation: 1 }, targets: [{ values: ['ana'], variation: 1 }] },
        booleans,
      ).rung,
    ).toBe('off');
  });

  it('reads a flag of other variations as on for any that is not the off variation', () => {
    const strings = [{ value: 'old' }, { value: 'new' }];
    expect(rungOf({ on: true, fallthrough: { variation: 1 }, offVariation: 0 }, strings).rung).toBe(
      'everyone',
    );
    expect(rungOf({ on: true, fallthrough: { variation: 0 }, offVariation: 0 }, strings).rung).toBe('off');
  });
});
