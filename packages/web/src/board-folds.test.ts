import { describe, expect, it } from 'vitest';
import { ALL_FOLDED, FoldsSchema, isLaneFolded, laneId, MAX_LANES, NO_FOLDS, withFold } from './board-folds';

const keys = (n: number) => Array.from({ length: n }, (_, i) => `K-${i + 1}`);

describe('which lanes are folded', () => {
  it('folds and opens one lane, leaving the others as they were', () => {
    const one = withFold(NO_FOLDS, 'K-1', true, keys(3));
    expect(one).toEqual({ all: false, except: ['K-1'] });
    expect(isLaneFolded(one, 'K-1')).toBe(true);
    expect(isLaneFolded(one, 'K-2')).toBe(false);
    expect(withFold(one, 'K-1', false, keys(3))).toEqual(NO_FOLDS);
    // Asking for what is already so changes nothing.
    expect(withFold(one, 'K-1', true, keys(3))).toBe(one);
  });

  it('after "all", keeps only the lanes opened since', () => {
    const one = withFold(ALL_FOLDED, 'K-2', false, keys(3));
    expect(one).toEqual({ all: true, except: ['K-2'] });
    expect(isLaneFolded(one, 'K-1')).toBe(true);
    expect(isLaneFolded(one, 'K-2')).toBe(false);
    // A lane that arrives later is folded like the rest.
    expect(isLaneFolded(one, 'NEW-1')).toBe(true);
  });

  it('never reopens a lane to make room: a full list is kept the other way round', () => {
    const page = keys(MAX_LANES + 100);
    const full = { all: false, except: keys(MAX_LANES) };
    const next = withFold(full, `K-${MAX_LANES + 1}`, true, page);
    expect(next.except.length).toBeLessThanOrEqual(MAX_LANES);
    expect(page.filter((key) => isLaneFolded(next, key))).toEqual(keys(MAX_LANES + 1));
  });

  it('leaves things as they are when neither way round fits, rather than losing a fold', () => {
    const page = keys(MAX_LANES * 3);
    const full = { all: false, except: keys(MAX_LANES) };
    expect(withFold(full, `K-${MAX_LANES + 1}`, true, page)).toBe(full);
  });

  it('compares a key the way it is kept, however long it is', () => {
    const long = `LONG-${'9'.repeat(400)}`;
    const one = withFold(NO_FOLDS, long, true, [long]);
    expect(one.except).toEqual([laneId(long)]);
    expect(FoldsSchema.parse(one)).toEqual(one);
    expect(isLaneFolded(one, long)).toBe(true);
    expect(withFold(one, long, false, [long])).toEqual(NO_FOLDS);
  });

  it('reads the plain list an older version kept, and falls back on its own when it is rubbish', () => {
    expect(FoldsSchema.parse(['A', 'B'])).toEqual({ all: false, except: ['A', 'B'] });
    expect(FoldsSchema.parse({ all: 'yes', except: 7 })).toEqual(NO_FOLDS);
    expect(FoldsSchema.parse(undefined)).toEqual(NO_FOLDS);
    expect(FoldsSchema.parse(keys(MAX_LANES + 1))).toEqual(NO_FOLDS);
  });
});
