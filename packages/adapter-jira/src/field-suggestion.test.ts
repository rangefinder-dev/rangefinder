import { describe, expect, it } from 'vitest';
import { suggestFields } from './field-suggestion.js';

const f = (id: string, name: string, type = 'string') => ({ id, name, schema: { type } });

describe('suggestFields', () => {
  it('names the fields that are called what Rangefinder reads, ignoring case', () => {
    const got = suggestFields([
      f('customfield_10001', 'Team', 'any'),
      f('customfield_10021', 'Flagged', 'array'),
      f('customfield_10030', 'Slice Owner'),
      f('summary', 'Summary'),
    ]);
    expect(got.owningTeam).toEqual([{ id: 'customfield_10001', name: 'Team' }]);
    expect(got.flagged).toEqual([{ id: 'customfield_10021', name: 'Flagged' }]);
    expect(got.sliceOwner).toEqual([{ id: 'customfield_10030', name: 'Slice Owner' }]);
  });

  it('lists every candidate when several fit, and a slice owner only where the field is text', () => {
    const got = suggestFields([
      f('customfield_1', 'Team'),
      f('customfield_2', 'Owning team'),
      f('customfield_3', 'Owner', 'user'),
    ]);
    expect(got.owningTeam.map((one) => one.id)).toEqual(['customfield_1', 'customfield_2']);
    expect(got.sliceOwner).toEqual([]);
  });

  it('passes over what is not a field, and an answer that is not a list', () => {
    expect(suggestFields({ nope: true })).toEqual({ owningTeam: [], flagged: [], sliceOwner: [] });
    expect(suggestFields([null, 3, { id: 'bad id', name: 'Team' }]).owningTeam).toEqual([]);
  });
});
