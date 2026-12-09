import { describe, expect, test } from 'vitest';
import type { Stage } from './stage.js';
import { claimedCounts } from './upstream-claimed.js';

const slice = (stage: Stage, team: string | null) => ({ stage, owningTeam: team });

describe('claimed on the upstream board: counts, never a limit', () => {
  test('counts specifying to proved for each team, by name, no team last, and says no limit', () => {
    const claimed = claimedCounts(
      [
        slice('specifying', 'sales'),
        slice('in-build', 'claims'),
        slice('proved', 'claims'),
        slice('proved', 'claims'),
        slice('in-build', null),
        slice('deployed', 'claims'),
        slice('released', 'claims'),
        slice('committed', 'claims'),
      ],
      null,
    );
    expect(claimed).toEqual({
      count: 5,
      teams: [
        { team: 'claims', count: 3 },
        { team: 'sales', count: 1 },
        { team: null, count: 1 },
      ],
    });
  });

  test('a team’s page counts that team alone', () => {
    const claimed = claimedCounts([slice('in-build', 'claims'), slice('in-build', 'sales')], 'sales');
    expect(claimed).toEqual({ count: 1, teams: [{ team: 'sales', count: 1 }] });
  });
});
