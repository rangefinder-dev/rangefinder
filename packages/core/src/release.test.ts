import { expect, test } from 'vitest';
import type { Proved } from './proof.js';
import {
  placeInRelease,
  RELEASE_GROUP_WORDS,
  ReleaseDecisionSchema,
  ReleaseVersionSchema,
} from './release.js';

const proved = (over: Partial<Proved> = {}): Proved => ({
  environment: 'pre-production',
  state: 'proved',
  counts: { total: 2, passed: 2, overridden: 0, failed: 0, none: 0, void: 0, flagUnknown: 0, unconfirmed: 0 },
  flagOff: 'passed',
  reasons: [],
  pointedOut: [],
  ...over,
});
const notProved = proved({
  state: 'not-proved',
  counts: { total: 2, passed: 1, overridden: 0, failed: 0, none: 1, void: 0, flagUnknown: 0, unconfirmed: 0 },
  reasons: ['No passing evidence in pre-production with the flag on: CLAIM-1-E2.'],
});
const base = {
  kind: 'slice' as const,
  level: 'all-or-nothing' as const,
  dark: false,
  rung: null,
  sliceKey: null,
  merged: { state: 'merged' as const, why: '' },
};

test('proved and not dark is proved and ready', () => {
  const placed = placeInRelease({ ...base, proved: proved() });
  expect(placed.group).toBe('proved');
  expect(placed.reason).toMatch(/2 of 2 examples/);
});

test('dark and safe: the label, a flag that is not on for customers, and what the flag level asks besides', () => {
  // All-or-nothing: the system passing with the flag off, by a run or by a person's override.
  expect(placeInRelease({ ...base, dark: true, proved: notProved }).group).toBe('dark');
  expect(
    placeInRelease({ ...base, dark: true, rung: 'off', proved: proved({ flagOff: 'overridden' }) }).group,
  ).toBe('dark');
  // Targeted or gradual: a RECORDED flag state, off or on for testers only.
  const targeted = {
    ...base,
    level: 'targeted' as const,
    dark: true,
    proved: proved({ flagOff: 'not-needed', state: 'not-proved' }),
  };
  expect(placeInRelease({ ...targeted, rung: 'off' }).group).toBe('dark');
  expect(placeInRelease({ ...targeted, rung: 'testers' }).group).toBe('dark');
  const unrecorded = placeInRelease(targeted);
  expect(unrecorded.group).toBe('attention');
  expect(unrecorded.reason).toMatch(/dark label.*flag.*not recorded/);
  expect(placeInRelease({ ...targeted, level: 'gradual', rung: 'group' }).group).toBe('attention');
  // With no flag at all there is nothing to keep it inactive.
  const none = placeInRelease({ ...targeted, level: 'none' });
  expect(none.group).toBe('attention');
  expect(none.reason).toMatch(/no flag/);
});

test('work that is not merged needs attention whatever else is true, and merge state that is not known is said', () => {
  const open = placeInRelease({
    ...base,
    proved: proved(),
    merged: { state: 'open', why: 'insurer/ios-app #17 is open' },
  });
  expect(open.group).toBe('attention');
  expect(open.reason).toMatch(/^Not merged: insurer\/ios-app #17 is open\./);
  const dark = placeInRelease({
    ...base,
    dark: true,
    proved: proved(),
    merged: { state: 'open', why: 'insurer/ios-app #17 is open' },
  });
  expect(dark.group).toBe('attention');
  const unknown = placeInRelease({
    ...base,
    proved: proved(),
    merged: { state: 'unknown', why: 'no pull request mentions it' },
  });
  expect(unknown.group).toBe('proved');
  expect(unknown.reason).toMatch(/Whether it is merged is not known: no pull request mentions it\./);
});

test('everything else needs attention, and says why', () => {
  const neither = placeInRelease({ ...base, proved: notProved });
  expect(neither.group).toBe('attention');
  expect(neither.reason).toMatch(/CLAIM-1-E2/);

  const darkButOn = placeInRelease({ ...base, dark: true, rung: 'everyone', proved: proved() });
  expect(darkButOn.group).toBe('attention');
  expect(darkButOn.reason).toMatch(/dark label.*on for everyone/);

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
  expect(placeInRelease({ ...task, dark: true, level: 'targeted', rung: 'off', proved: null }).group).toBe(
    'dark',
  );
  expect(placeInRelease({ ...task, dark: true, level: 'targeted', proved: null }).group).toBe('attention');
  const bare = placeInRelease({ ...task, proved: null });
  expect(bare.group).toBe('attention');
  expect(bare.reason).toMatch(/CLAIM-1/);
  expect(
    placeInRelease({ ...task, dark: true, level: 'targeted', rung: 'everyone', proved: null }).group,
  ).toBe('attention');
});

test('the third group is named for what it holds', () => {
  expect(RELEASE_GROUP_WORDS).toEqual({
    proved: 'Proved and ready',
    dark: 'Dark and safe to ship',
    attention: 'Needs attention',
  });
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
