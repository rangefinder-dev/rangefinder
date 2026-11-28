import { expect, test } from 'vitest';
import {
  applyFlagNameAct,
  FlagNameActSchema,
  FlagNameNoteSchema,
  flagNameNoteLines,
  sliceFlagName,
} from './flag-name.js';

test('the slice’s one flag name is the approved plan’s where it gives one, else what a person recorded, else none; a plan that is not approved names nothing', () => {
  expect(sliceFlagName({ plan: { name: 'claims.photo-upload', approved: true }, recorded: null })).toEqual({
    name: 'claims.photo-upload',
    from: 'approved-plan',
    pointedOut: [],
  });
  expect(sliceFlagName({ plan: null, recorded: { name: 'claims-photo-upload', by: 'Raj Patel' } })).toEqual({
    name: 'claims-photo-upload',
    from: 'person',
    pointedOut: [],
  });
  expect(sliceFlagName({ plan: null, recorded: null })).toEqual({ name: null, from: null, pointedOut: [] });
  expect(sliceFlagName({ plan: { name: 'x.y', approved: false }, recorded: null })).toEqual({
    name: null,
    from: null,
    pointedOut: [
      'The plan kept on the slice names the flag x.y, and that plan is not approved, so it is not taken as the slice’s flag name.',
    ],
  });
});

test('two different names for one slice are pointed out, and the approved plan’s is the one shown', () => {
  expect(
    sliceFlagName({
      plan: { name: 'claims.photo-upload', approved: true },
      recorded: { name: 'photoUpload', by: 'Raj Patel' },
    }),
  ).toEqual({
    name: 'claims.photo-upload',
    from: 'approved-plan',
    pointedOut: [
      'Two names for one flag: the approved plan names it claims.photo-upload, and Raj Patel recorded it as photoUpload. A slice has one flag, under one name everywhere.',
    ],
  });
  // The same name twice is one name.
  expect(
    sliceFlagName({ plan: { name: 'a.b', approved: true }, recorded: { name: 'a.b', by: 'Raj Patel' } })
      .pointedOut,
  ).toEqual([]);
});

test('a person records the name as a small note; recording another keeps the earlier one, and a blank name is refused', () => {
  const act = (name: string) => FlagNameActSchema.parse({ name });
  const first = applyFlagNameAct(null, 'CLAIM-1', act('claims-photo-upload'), {
    by: 'Raj Patel',
    at: '2026-11-20T09:00:00.000Z',
  });
  if (!first.ok) throw new Error(first.reason);
  expect(first.note).toEqual({
    version: 1,
    sliceKey: 'CLAIM-1',
    name: 'claims-photo-upload',
    by: 'Raj Patel',
    at: '2026-11-20T09:00:00.000Z',
  });
  expect(
    applyFlagNameAct(first.note, 'CLAIM-1', act('claims-photo-upload'), {
      by: 'A',
      at: '2026-11-21T09:00:00.000Z',
    }),
  ).toEqual({
    ok: false,
    reason: 'That changes nothing: the note already says so.',
  });
  const second = applyFlagNameAct(first.note, 'CLAIM-1', act('claims.photo-upload'), {
    by: 'Ana Lima',
    at: '2026-11-21T09:00:00.000Z',
  });
  if (!second.ok) throw new Error(second.reason);
  expect(second.note.earlier).toEqual([
    {
      name: 'claims-photo-upload',
      by: 'Raj Patel',
      at: '2026-11-20T09:00:00.000Z',
      until: '2026-11-21T09:00:00.000Z',
    },
  ]);
  expect(FlagNameNoteSchema.safeParse(second.note).success).toBe(true);
  expect(flagNameNoteLines(second.note)).toEqual({
    summary:
      'The flag of CLAIM-1 is named claims.photo-upload. Kept by Rangefinder: change it there, not here.',
    more: [
      'Recorded by Ana Lima on 2026-11-21.',
      'Earlier names, newest first:',
      '- claims-photo-upload, until 2026-11-21 (recorded by Raj Patel on 2026-11-20)',
    ],
  });
  expect(FlagNameActSchema.safeParse({ name: ' ​' }).success).toBe(false);
  expect(FlagNameActSchema.safeParse({ name: 'a\nb' }).success).toBe(false);
  expect(FlagNameActSchema.safeParse({ name: 'x'.repeat(121) }).success).toBe(false);
});
