import { describe, expect, it } from 'vitest';
import {
  type FlagServiceView,
  FlagServiceViewSchema,
  flagGoneInService,
  flagServiceAdvice,
  flagServiceLine,
  serviceStands,
} from './flag-service.js';

const base = { service: 'LaunchDarkly', environment: 'production' };

describe('what to point out between the record and the flag service', () => {
  it('says nothing where they agree, or where there is nothing to compare', () => {
    expect(
      flagServiceAdvice({ ...base, recorded: { rung: 'everyone' }, existence: 'there', rung: 'everyone' }),
    ).toEqual([]);
    expect(flagServiceAdvice({ ...base, recorded: null, existence: 'there', rung: 'off' })).toEqual([]);
    expect(
      flagServiceAdvice({ ...base, recorded: { rung: 'group' }, existence: 'there', rung: null }),
    ).toEqual([]);
    expect(
      flagServiceAdvice({ ...base, recorded: { rung: 'off' }, existence: 'removed', rung: null }),
    ).toEqual([]);
  });

  it('names both where they differ, and changes nothing', () => {
    const [line] = flagServiceAdvice({
      ...base,
      recorded: { rung: 'testers' },
      existence: 'there',
      rung: 'everyone',
    });
    expect(line).toBe(
      'The ladder records the flag as on for testers, and LaunchDarkly shows it as on for everyone in production. Whichever is behind is for its owner to put right: nothing is changed.',
    );
  });

  it('says the record is behind where nothing is recorded and the flag is on', () => {
    const [line] = flagServiceAdvice({ ...base, recorded: null, existence: 'there', rung: 'group' });
    expect(line).toContain('no step is recorded on this slice. The record is behind.');
  });

  it('points out a flag that is removed, archived or not there while the ladder says it is on', () => {
    for (const existence of ['removed', 'archived'] as const) {
      expect(
        flagServiceAdvice({ ...base, recorded: { rung: 'everyone' }, existence, rung: null })[0],
      ).toContain(`was ${existence}, but the ladder still records it as on for everyone`);
    }
    expect(
      flagServiceAdvice({ ...base, recorded: { rung: 'group' }, existence: 'not-found', rung: null })[0],
    ).toContain('has no flag by this name, though the ladder records it as on for a group');
  });
});

describe('the words shown beside the record', () => {
  const view = (over: Partial<FlagServiceView>): FlagServiceView =>
    FlagServiceViewSchema.parse({
      service: 'LaunchDarkly',
      flagKey: 'claims.photo',
      status: 'read',
      existence: 'there',
      environment: 'production',
      rung: 'group',
      audience: '25% of users',
      environments: [{ name: 'production', on: true }],
      changedAt: '2026-12-01T10:00:00.000Z',
      advice: [],
      ...over,
    });

  it('says where it was read from and what it says', () => {
    expect(flagServiceLine(view({}))).toBe(
      'Read from LaunchDarkly: on for a group (25% of users) in production, last changed 2026-12-01.',
    );
    expect(serviceStands(view({ rung: null }))).toBe('not known');
  });

  it('says what it could not do, and that the flag is gone', () => {
    expect(flagServiceLine(view({ status: 'no-name', existence: null }))).toContain('was not asked');
    expect(flagServiceLine(view({ status: 'unavailable', existence: null }))).toContain('could not be asked');
    expect(flagServiceLine(view({ existence: 'removed', rung: null }))).toBe(
      'Read from LaunchDarkly: the flag was removed on 2026-12-01.',
    );
    expect(flagServiceLine(view({ existence: 'not-found', rung: null, changedAt: null }))).toContain(
      'no flag by this name',
    );
    expect(flagGoneInService(view({ existence: 'archived' }))).toBe(true);
    expect(flagGoneInService(view({ existence: 'not-found' }))).toBe(false);
    expect(flagGoneInService(undefined)).toBe(false);
  });
});
