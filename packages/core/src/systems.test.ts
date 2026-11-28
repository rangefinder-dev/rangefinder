import { expect, test } from 'vitest';
import {
  EnvironmentMapSchema,
  environmentMapFindings,
  environmentMapPage,
  STOOD_AGAINST_WORDS,
  stoodAgainst,
} from './systems.js';

const map = EnvironmentMapSchema.parse({
  owner: 'The technical lead',
  lastChanged: '2026-11-20',
  environments: [
    {
      name: 'test',
      talksTo: 'stand-in',
      system: 'A stand-in for billing',
      dataIdentifier: 'Prefix references with RF-TEST-',
      alwaysAvailable: true,
    },
    {
      name: 'pre-production',
      talksTo: 'real',
      system: 'The shared billing integration environment',
      dataIdentifier: 'Prefix references with RF-PRE-',
      slotOwner: 'The billing team',
      alwaysAvailable: false,
    },
  ],
});

test('an environment on the map says stand-in or real; one that is not on it, or no map at all, says not known', () => {
  expect(stoodAgainst(map, 'test')).toBe('stand-in');
  expect(stoodAgainst(map, 'pre-production')).toBe('real');
  expect(stoodAgainst(map, 'production')).toBe('not-known');
  expect(stoodAgainst(null, 'test')).toBe('not-known');
  expect(STOOD_AGAINST_WORDS).toEqual({
    'stand-in': 'against a stand-in',
    real: 'against the real system',
    'not-known': 'stand-in or real: not known',
  });
});

test('the map is strict: an unknown field, a repeated name, a blank owner and a date on a real environment are refused', () => {
  const one = { name: 'test', talksTo: 'stand-in' };
  expect(EnvironmentMapSchema.safeParse({ owner: 'A', environments: [one] }).success).toBe(true);
  expect(EnvironmentMapSchema.safeParse({ owner: ' ', environments: [one] }).success).toBe(false);
  expect(EnvironmentMapSchema.safeParse({ owner: 'A', environments: [] }).success).toBe(false);
  expect(EnvironmentMapSchema.safeParse({ owner: 'A', environments: [one, one] }).success).toBe(false);
  expect(EnvironmentMapSchema.safeParse({ owner: 'A', environments: [{ ...one, extra: 1 }] }).success).toBe(
    false,
  );
  expect(
    EnvironmentMapSchema.safeParse({ owner: 'A', environments: [{ ...one, talksTo: 'both' }] }).success,
  ).toBe(false);
  expect(
    EnvironmentMapSchema.safeParse({
      owner: 'A',
      environments: [{ name: 'production', talksTo: 'real', checkedAgainstRealOn: '2026-11-01' }],
    }).success,
  ).toBe(false);
  expect(
    EnvironmentMapSchema.safeParse({ owner: 'A', lastChanged: 'last week', environments: [one] }).success,
  ).toBe(false);
});

test('an evidence environment that is not on the map is pointed out, and so is the reverse', () => {
  expect(environmentMapFindings(map, ['test', 'pre-production', 'production'])).toEqual([
    'Evidence is reported against "production", which is not on the environment map: its evidence says "stand-in or real: not known". Add it to systems.environmentMap.environments.',
    'A stand-in environment names no date it was last checked against the real system: test.',
  ]);
  expect(environmentMapFindings(map, ['test'])).toEqual([
    'The environment map names "pre-production", which is not one evidence is reported against (release.environments): no evidence will ever say it.',
    'A stand-in environment names no date it was last checked against the real system: test.',
  ]);
  const checked = EnvironmentMapSchema.parse({
    owner: 'A',
    environments: [{ name: 'test', talksTo: 'stand-in', checkedAgainstRealOn: '2026-11-01' }],
  });
  expect(environmentMapFindings(checked, ['test'])).toEqual([]);
  // Evidence environments are not known where proof and release is off: only the map's own lines.
  expect(environmentMapFindings(checked, null)).toEqual([]);
});

test('the page says who owns the map, when the file says it was last changed, and every field of every environment, "not said" where the file is silent', () => {
  const page = environmentMapPage(map, ['test', 'pre-production', 'production']);
  expect(page.owner).toBe('The technical lead');
  expect(page.changed).toBe(
    'The config file says the map was last changed on 2026-11-20. The map is part of the config file: Rangefinder keeps no history of it.',
  );
  expect(page.environments).toEqual([
    {
      name: 'test',
      talksTo: 'A stand-in',
      system: 'A stand-in for billing',
      dataIdentifier: 'Prefix references with RF-TEST-',
      slotOwner: 'not said',
      available: 'Always available',
      standInChecked: 'No date is given for when this stand-in was last checked against the real system.',
    },
    {
      name: 'pre-production',
      talksTo: 'The real system',
      system: 'The shared billing integration environment',
      dataIdentifier: 'Prefix references with RF-PRE-',
      slotOwner: 'The billing team',
      available: 'Not always available: it has to be booked',
      standInChecked: null,
    },
  ]);
  expect(page.findings).toHaveLength(2);
  const silent = environmentMapPage(
    EnvironmentMapSchema.parse({
      owner: 'A',
      environments: [{ name: 'test', talksTo: 'stand-in', checkedAgainstRealOn: '2026-11-01' }],
    }),
    null,
  );
  expect(silent.changed).toBe(
    'The config file does not say when the map was last changed (systems.environmentMap.lastChanged). The map is part of the config file: Rangefinder keeps no history of it.',
  );
  expect(silent.environments[0]).toMatchObject({
    system: 'not said',
    dataIdentifier: 'not said',
    available: 'not said',
    standInChecked: 'Checked against the real system on 2026-11-01, as the config file says.',
  });
});
