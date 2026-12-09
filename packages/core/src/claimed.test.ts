import { describe, expect, test } from 'vitest';
import { claimedByTeam, claimedWords, SELECTED_SUGGESTED, selectedState } from './claimed.js';
import type { Stage } from './stage.js';

const slice = (stage: Stage, team: string | null) => ({ stage, owningTeam: team });
const NONE = { claimedLimit: {}, upstreamLimit: null };

describe('claimed, team by team', () => {
  test('counts what is claimed, Specifying to Proved, never committed or what is deployed or out, and gives each team its own row', () => {
    const claimed = claimedByTeam(
      [
        slice('specifying', 'claims'),
        slice('planning', 'claims'),
        slice('in-build', 'claims'),
        slice('in-testing', 'sales'),
        slice('proved', 'sales'),
        slice('deployed', 'sales'),
        slice('released', 'sales'),
        slice('committed', 'sales'),
      ],
      { claimedLimit: { claims: 3, sales: 2 }, upstreamLimit: null },
      null,
    );
    expect(claimed.teams).toEqual([
      { team: 'claims', count: 3, limit: 3, state: 'at' },
      { team: 'sales', count: 2, limit: 2, state: 'at' },
    ]);
    expect(claimed.total).toEqual({ count: 5, limit: 5, state: 'at', source: 'teams', teamsWithoutLimit: 0 });
  });

  test('the board’s limit is the sum of the teams’ limits, a team with a limit and nothing claimed included', () => {
    const claimed = claimedByTeam(
      [slice('in-build', 'claims'), slice('in-build', 'claims'), slice('in-build', 'claims')],
      { claimedLimit: { claims: 2, sales: 2 }, upstreamLimit: null },
      null,
    );
    expect(claimed.teams.map((t) => [t.team, t.count, t.limit, t.state])).toEqual([
      ['claims', 3, 2, 'over'],
      ['sales', 0, 2, 'under'],
    ]);
    expect(claimed.total).toMatchObject({ count: 3, limit: 4, state: 'under', source: 'teams' });
  });

  test('a team with claimed work and no limit has no limit shown, and the board gives no sum it cannot stand behind', () => {
    const claimed = claimedByTeam(
      [slice('in-build', 'claims'), slice('in-build', 'sales'), slice('in-build', null)],
      { claimedLimit: { claims: 1 }, upstreamLimit: null },
      null,
    );
    expect(claimed.teams).toEqual([
      { team: 'claims', count: 1, limit: 1, state: 'at' },
      { team: 'sales', count: 1, limit: null, state: null },
      { team: null, count: 1, limit: null, state: null },
    ]);
    expect(claimed.total).toEqual({
      count: 3,
      limit: null,
      state: null,
      source: 'teams',
      teamsWithoutLimit: 2,
    });
  });

  test('with only board.upstreamLimit set it is read as the board’s total, and no team has a limit of its own', () => {
    const claimed = claimedByTeam(
      [slice('in-build', 'claims'), slice('in-testing', 'sales')],
      { claimedLimit: {}, upstreamLimit: 2 },
      null,
    );
    expect(claimed.teams.every((t) => t.limit === null && t.state === null)).toBe(true);
    expect(claimed.total).toMatchObject({ count: 2, limit: 2, state: 'at', source: 'upstreamLimit' });
  });

  test('per-team limits win where both are set; neither set is no limit', () => {
    const both = claimedByTeam(
      [slice('in-build', 'claims')],
      { claimedLimit: { claims: 2 }, upstreamLimit: 9 },
      null,
    );
    expect(both.total).toMatchObject({ limit: 2, source: 'teams' });
    const none = claimedByTeam([slice('in-build', 'claims')], NONE, null);
    expect(none.total).toMatchObject({ limit: null, state: null, source: 'none' });
  });

  test('one team’s page holds that team’s row alone, and its total is its own', () => {
    const claimed = claimedByTeam(
      [slice('in-build', 'claims')],
      { claimedLimit: { claims: 1, sales: 2 }, upstreamLimit: null },
      'claims',
    );
    expect(claimed.teams).toEqual([{ team: 'claims', count: 1, limit: 1, state: 'at' }]);
    expect(claimed.total).toMatchObject({ count: 1, limit: 1, state: 'at', source: 'teams' });
  });

  test('given the slices of several teams and one team to show, only that team is counted and listed (the filter is pinned)', () => {
    const claimed = claimedByTeam(
      [
        slice('in-build', 'claims'),
        slice('in-build', 'sales'),
        slice('in-review', 'sales'),
        slice('in-build', null),
      ],
      { claimedLimit: { claims: 2, sales: 1 }, upstreamLimit: null },
      'sales',
    );
    expect(claimed.teams).toEqual([{ team: 'sales', count: 2, limit: 1, state: 'over' }]);
    expect(claimed.total).toMatchObject({ count: 2, limit: 1, state: 'over', source: 'teams' });
  });

  test('on one team’s page where only board.upstreamLimit is set, the total is the whole board’s count, with the team’s own beside it, and says so', () => {
    const slices = [slice('in-build', 'claims'), slice('in-build', 'sales'), slice('in-review', 'sales')];
    const claimed = claimedByTeam(slices, { claimedLimit: {}, upstreamLimit: 4 }, 'sales', slices);
    expect(claimed.teams).toEqual([{ team: 'sales', count: 2, limit: null, state: null }]);
    expect(claimed.total).toMatchObject({
      count: 3,
      limit: 4,
      state: 'under',
      source: 'upstreamLimit',
      thisTeam: 2,
    });
    expect(claimedWords(claimed)).toBe(
      '3 of 4 slices claimed across the whole board, 2 of them by this team. The 4 is one limit for the whole board (board.upstreamLimit), not for this team.',
    );
    // Without the board's slices the team's page still never passes its own count off as the board's.
    const alone = claimedByTeam(slices.slice(1), { claimedLimit: {}, upstreamLimit: 4 }, 'sales');
    expect(alone.total.thisTeam).toBeUndefined();
  });

  test('says its total in words, and that the limit is a sum', () => {
    const claimed = claimedByTeam(
      [slice('in-build', 'claims')],
      { claimedLimit: { claims: 1, sales: 2 }, upstreamLimit: null },
      null,
    );
    expect(claimedWords(claimed)).toBe(
      '1 of 3 slices claimed. The 3 is the sum of the teams’ limits (claims 1, sales 2).',
    );
    const single = claimedByTeam([slice('in-build', 'claims')], { claimedLimit: {}, upstreamLimit: 2 }, null);
    expect(claimedWords(single)).toBe(
      '1 of 2 slices claimed. The 2 is one limit for the whole board (board.upstreamLimit): no team has a limit of its own.',
    );
    const open = claimedByTeam([slice('in-build', 'claims')], NONE, null);
    expect(claimedWords(open)).toBe('1 slice claimed. No limit is set.');
  });
});

describe('the limit on features in Selected', () => {
  test('is the book’s two until one is set, and says so', () => {
    expect(selectedState(1, null)).toEqual({
      count: 1,
      limit: SELECTED_SUGGESTED,
      suggested: true,
      state: 'under',
    });
    expect(selectedState(2, null).state).toBe('at');
    expect(selectedState(3, null).state).toBe('over');
    expect(selectedState(3, 4)).toEqual({ count: 3, limit: 4, suggested: false, state: 'under' });
  });
});
