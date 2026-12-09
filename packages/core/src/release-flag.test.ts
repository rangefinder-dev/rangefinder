import { expect, test } from 'vitest';
import type { FlagStep } from './flags.js';
import {
  effectiveFlag,
  offersReleasedByRelease,
  RELEASE_FLAG_NOTE_MARKER,
  ReleaseFlagRecordSchema,
  releaseFlagStageMismatch,
  releaseIsOut,
} from './release-flag.js';

const step = (rung: FlagStep['rung']): FlagStep => ({
  rung,
  audience: null,
  at: '2026-12-08T10:00:00.000Z',
  by: 'Ana Lima',
  note: '',
  rehearsed: null,
  rehearsalNote: '',
  advice: [],
  reason: null,
});

test('the release flag is a note kind of its own, and its record names the release', () => {
  expect(RELEASE_FLAG_NOTE_MARKER).toBe('release-flag');
  expect(
    ReleaseFlagRecordSchema.safeParse({ version: 1, releaseKey: 'REL-1', steps: [step('group')], dropped: 0 })
      .success,
  ).toBe(true);
  // A slice's record is not a release's: it names a slice.
  expect(ReleaseFlagRecordSchema.safeParse({ version: 1, sliceKey: 'CLAIM-1', steps: [] }).success).toBe(
    false,
  );
});

test('a slice held by a release is held against the release flag, never its own', () => {
  expect(effectiveFlag({ slice: step('everyone'), release: { state: null } })).toEqual({
    state: null,
    of: 'release',
  });
  expect(effectiveFlag({ slice: step('off'), release: { state: step('group') } }).state?.rung).toBe('group');
  expect(effectiveFlag({ slice: step('everyone'), release: null })).toEqual({
    state: step('everyone'),
    of: 'slice',
  });
});

test('Released means any rung customers see: a group or everyone, not testers', () => {
  expect(releaseIsOut(step('testers'))).toBe(false);
  expect(releaseIsOut(step('group'))).toBe(true);
  expect(releaseIsOut(step('everyone'))).toBe(true);
  expect(releaseIsOut(null)).toBe(false);
});

test('status against the release flag points out a disagreement in plain words, and moves nothing', () => {
  expect(releaseFlagStageMismatch('proved', step('group'), 'Claims pilot')).toBe(
    'The flag of Claims pilot is recorded as on for a group, but the stage is not Released.',
  );
  expect(releaseFlagStageMismatch('released', step('testers'), 'Claims pilot')).toBe(
    'The stage is Released, but the flag of Claims pilot is recorded as on for testers.',
  );
  expect(releaseFlagStageMismatch('released', step('everyone'), 'Claims pilot')).toBeNull();
  expect(releaseFlagStageMismatch('proved', null, 'Claims pilot')).toBeNull();
});

test('the move to Released is offered once customers can see the release, and only an offer', () => {
  expect(offersReleasedByRelease('proved', step('group'))).toBe(true);
  expect(offersReleasedByRelease('proved', step('testers'))).toBe(false);
  expect(offersReleasedByRelease('released', step('everyone'))).toBe(false);
  expect(offersReleasedByRelease('proved', null)).toBe(false);
});
