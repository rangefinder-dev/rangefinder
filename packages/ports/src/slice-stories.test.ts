import { describe, expect, it } from 'vitest';
import { GROUPED_TASKS_REFUSED, SliceStoriesRefusedError, TrackerNoteSchema, wasKeptAs } from './index.js';

const stories = { on: 'CLAIM-30', members: ['CLAIM-30', 'CLAIM-31'], also: [] };

describe('wasKeptAs', () => {
  it('is the key the data names when it is not the key asked for, and null when it is the same', () => {
    expect(wasKeptAs({ stories }, 'CLAIM-31', 'CLAIM-30')).toBe('CLAIM-30');
    expect(wasKeptAs({ stories }, 'CLAIM-30', 'CLAIM-30')).toBeNull();
  });

  it('goes by the note\u2019s own line when the data names no key, and failing that by the story it is on', () => {
    const recorded = { under: 'CLAIM-29', members: ['CLAIM-29', 'CLAIM-30'] };
    expect(wasKeptAs({ stories: { ...stories, recorded } }, 'CLAIM-31', null)).toBe('CLAIM-29');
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
