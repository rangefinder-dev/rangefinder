import { describe, expect, it } from 'vitest';
import {
  GROUPED_TASKS_REFUSED,
  recordedFor,
  SliceStoriesRefusedError,
  TrackerNoteSchema,
  wasKeptAs,
} from './index.js';

const stories = { on: 'CLAIM-30', members: ['CLAIM-30', 'CLAIM-31'], also: [] };

describe('recordedFor', () => {
  it('holds for the key asked about, with or without stories', () => {
    expect(recordedFor({ text: '', by: null }, 'CLAIM-1', 'CLAIM-1')).toBe(true);
    expect(recordedFor({ text: '', by: null, stories }, 'CLAIM-31', 'CLAIM-31')).toBe(true);
  });

  it('holds for a key that is one of the stories of the slice the note was read for', () => {
    expect(recordedFor({ text: '', by: null, stories }, 'CLAIM-31', 'CLAIM-30')).toBe(true);
  });

  it('never holds for a key that is no story of the slice', () => {
    expect(recordedFor({ text: '', by: null, stories }, 'CLAIM-31', 'CLAIM-99')).toBe(false);
    expect(recordedFor({ text: '', by: null }, 'CLAIM-31', 'CLAIM-30')).toBe(false);
    expect(recordedFor(null, 'CLAIM-31', 'CLAIM-30')).toBe(false);
  });
});

describe('wasKeptAs', () => {
  it('is the key the data records when it is another story of the slice, and null when it is the same', () => {
    expect(wasKeptAs({ stories }, 'CLAIM-31', 'CLAIM-30')).toBe('CLAIM-30');
    expect(wasKeptAs({ stories }, 'CLAIM-30', 'CLAIM-30')).toBeNull();
  });

  it('goes by the story the note is on when the data records no key', () => {
    expect(wasKeptAs({ stories }, 'CLAIM-31', null)).toBe('CLAIM-30');
    expect(wasKeptAs({ stories: { ...stories, on: 'CLAIM-31' } }, 'CLAIM-31', null)).toBeNull();
    expect(wasKeptAs({}, 'CLAIM-31', null)).toBeNull();
  });
});

describe('a note with its stories', () => {
  it('is a note, and one without them still is', () => {
    expect(TrackerNoteSchema.safeParse({ text: 'x', by: null }).success).toBe(true);
    expect(TrackerNoteSchema.safeParse({ text: 'x', by: null, stories }).success).toBe(true);
    expect(TrackerNoteSchema.safeParse({ text: 'x', by: null, stories: { on: 'CLAIM-30' } }).success).toBe(
      false,
    );
  });
});

describe('SliceStoriesRefusedError', () => {
  it('carries a word and a fixed phrase, and never what the tracker said', () => {
    const error = new SliceStoriesRefusedError('grouped_tasks');
    expect(error.code).toBe('grouped_tasks');
    expect(error.reason).toBe(GROUPED_TASKS_REFUSED);
    expect(error.reason).toMatch(/can still be kept, checked and approved/);
    expect(new SliceStoriesRefusedError('grouping_changed', 'CLAIM-29').reason).toMatch(/CLAIM-29/);
    expect(new SliceStoriesRefusedError('grouping_changed', '<b>x</b>').reason).not.toMatch(/</);
  });
});
