import { expect, test } from 'vitest';
import type { Proved } from './proof.js';
import { placeInRelease, ReleaseDecisionSchema, ReleaseVersionSchema } from './release.js';

const proved = (over: Partial<Proved> = {}): Proved => ({
  environment: 'pre-production',
  state: 'proved',
  counts: { total: 2, passed: 2, failed: 0, none: 0, void: 0, flagUnknown: 0 },
  flagOff: 'passed',
  reasons: [],
  ...over,
});
const notProved = proved({
  state: 'not-proved',
  counts: { total: 2, passed: 1, failed: 0, none: 1, void: 0, flagUnknown: 0 },
  reasons: ['No passing evidence in pre-production with the flag on: CLAIM-1-E2.'],
});
const base = {
  kind: 'slice' as const,
  level: 'all-or-nothing' as const,
  dark: false,
  rung: null,
  sliceKey: null,
};

test('proved and not dark is proved and ready', () => {
  const placed = placeInRelease({ ...base, proved: proved() });
  expect(placed.group).toBe('proved');
  expect(placed.reason).toMatch(/2 of 2 examples/);
});

test('dark, flag not on, and (all-or-nothing) the system passing with it off is dark and safe', () => {
  expect(placeInRelease({ ...base, dark: true, proved: notProved }).group).toBe('dark');
  expect(placeInRelease({ ...base, dark: true, rung: 'off', proved: notProved }).group).toBe('dark');
  // A targeted flag is proved by its testers in production: no flag-off pass is asked of it.
  expect(
    placeInRelease({
      ...base,
      level: 'targeted',
      dark: true,
      proved: proved({ flagOff: 'not-needed', state: 'not-proved' }),
    }).group,
  ).toBe('dark');
});

test('everything else needs attention, and says why', () => {
  const neither = placeInRelease({ ...base, proved: notProved });
  expect(neither.group).toBe('attention');
  expect(neither.reason).toMatch(/CLAIM-1-E2/);

  const darkButOn = placeInRelease({ ...base, dark: true, rung: 'testers', proved: proved() });
  expect(darkButOn.group).toBe('attention');
  expect(darkButOn.reason).toMatch(/dark label.*on for testers/);

  const darkNoOff = placeInRelease({
    ...base,
    dark: true,
    proved: proved({ flagOff: 'none', state: 'not-proved' }),
  });
  expect(darkNoOff.group).toBe('attention');
  expect(darkNoOff.reason).toMatch(/flag off/);

  const unknown = placeInRelease({
    ...base,
    proved: proved({
      state: 'n/a',
      reasons: ['n/a: the slice has no acceptance examples, so there is nothing to prove it against.'],
    }),
  });
  expect(unknown.group).toBe('attention');
  expect(unknown.reason).toMatch(/n\/a/);

  // Proof that could not be read is not proof.
  expect(placeInRelease({ ...base, proved: null }).group).toBe('attention');
});

test('a task on its own in a release is safe only when it is dark', () => {
  const task = { ...base, kind: 'task' as const, sliceKey: 'CLAIM-1' };
  expect(placeInRelease({ ...task, dark: true, level: 'targeted', proved: null }).group).toBe('dark');
  const bare = placeInRelease({ ...task, proved: null });
  expect(bare.group).toBe('attention');
  expect(bare.reason).toMatch(/CLAIM-1/);
  expect(
    placeInRelease({ ...task, dark: true, level: 'targeted', rung: 'everyone', proved: null }).group,
  ).toBe('attention');
});

test('a version and a decision are strict about what they hold', () => {
  expect(
    ReleaseVersionSchema.safeParse({
      id: '10001',
      name: '2026.11',
      released: false,
      releaseDate: null,
      description: '',
    }).success,
  ).toBe(true);
  expect(
    ReleaseVersionSchema.safeParse({
      id: '../x',
      name: '2026.11',
      released: false,
      releaseDate: null,
      description: '',
    }).success,
  ).toBe(false);
  const decision = {
    release: '2026.11',
    versionId: '10001',
    decision: 'release',
    reason: 'Proved, and the pilot ran clean.',
    by: 'Ana Lima',
    email: 'ana@example.test',
    at: '2026-11-24T10:00:00.000Z',
    packHash: 'a'.repeat(64),
    tickets: ['CLAIM-1'],
  };
  expect(ReleaseDecisionSchema.safeParse(decision).success).toBe(true);
  expect(ReleaseDecisionSchema.safeParse({ ...decision, decision: 'approve' }).success).toBe(false);
  expect(ReleaseDecisionSchema.safeParse({ ...decision, reason: '' }).success).toBe(false);
});
