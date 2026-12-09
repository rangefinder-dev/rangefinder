import { describe, expect, it } from 'vitest';
import type { StageHistory } from './flow.js';
import { PASSED_OVER_ADVICE, PassedOverSchema, passedOverView } from './passed-over.js';
import type { Stage } from './stage.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-11-26T09:00:00.000Z');
const SINCE = new Date(NOW - 84 * DAY);
const iso = (ms: number): string => new Date(ms).toISOString();

function history(
  key: string,
  team: string | null,
  steps: Array<[Stage, number]>,
  more: Partial<StageHistory> = {},
): StageHistory {
  return {
    key,
    kind: 'slice',
    owningTeam: team,
    transitions: steps.map(([stage, at]) => ({ stage, at: iso(at) })),
    ...more,
  };
}
type Row = { key: string; title: string; stage: Stage; rank: string | null; owningTeam: string | null };
const row = (key: string, stage: Stage, rank: string | null, owningTeam: string | null = null): Row => ({
  key,
  title: `Title of ${key}`,
  stage,
  rank,
  owningTeam,
});
const list = (rows: Row[]) => rows.map((one) => ({ ...one, url: null }));

const view = (
  histories: StageHistory[],
  rows: Row[],
  team: string | null = null,
  options: { now?: number } = {},
) =>
  passedOverView({
    history: histories,
    slices: list(rows),
    team,
    now: new Date(options.now ?? NOW),
    since: SINCE,
  });

// A is ranked above B above C. B is claimed while A still waits.
const A = row('A-1', 'committed', '0|a');
const B = row('B-1', 'specifying', '0|b', 'claims');
const C = row('C-1', 'committed', '0|c');
const committedAll = (at: number): Array<[Stage, number]> => [['committed', at]];

describe('passed over', () => {
  it('lists a slice a team skipped to claim one ranked below it', () => {
    const made = view(
      [
        history('A-1', null, committedAll(NOW - 20 * DAY)),
        history('B-1', 'claims', [
          ['committed', NOW - 25 * DAY],
          ['specifying', NOW - 10 * DAY],
        ]),
      ],
      [A, B],
    );
    expect(made.why).toBeNull();
    expect(made.skipped).toHaveLength(1);
    expect(made.skipped[0]).toMatchObject({ key: 'A-1', timesPassedOver: 1, now: 'waiting' });
    expect(made.claims).toBe(1);
    expect(made.advice).toBe(PASSED_OVER_ADVICE);
    expect(PASSED_OVER_ADVICE).toMatch(/move people, not the order/);
  });

  it('does not list a slice that was not yet committed when the other was claimed', () => {
    const made = view(
      [
        history('A-1', null, committedAll(NOW - 5 * DAY)),
        history('B-1', 'claims', [
          ['committed', NOW - 25 * DAY],
          ['specifying', NOW - 10 * DAY],
        ]),
      ],
      [A, B],
    );
    expect(made.skipped).toEqual([]);
    expect(made.advice).toBeNull();
  });

  it('does not list a slice ranked below the one claimed: claiming in order passes nothing over', () => {
    const made = view(
      [
        history('C-1', null, committedAll(NOW - 20 * DAY)),
        history('B-1', 'claims', [
          ['committed', NOW - 25 * DAY],
          ['specifying', NOW - 10 * DAY],
        ]),
      ],
      [C, B],
    );
    expect(made.skipped).toEqual([]);
  });

  it('counts how many times the same slice was passed over', () => {
    const D = row('D-1', 'specifying', '0|d', 'claims');
    const made = view(
      [
        history('A-1', null, committedAll(NOW - 30 * DAY)),
        history('B-1', 'claims', [
          ['committed', NOW - 30 * DAY],
          ['specifying', NOW - 12 * DAY],
        ]),
        history('D-1', 'claims', [
          ['committed', NOW - 30 * DAY],
          ['specifying', NOW - 6 * DAY],
        ]),
      ],
      [A, B, D],
    );
    expect(made.skipped[0]).toMatchObject({ key: 'A-1', timesPassedOver: 2 });
  });

  it('says the order is not known where a rank is missing, and lists nothing', () => {
    const made = view(
      [
        history('A-1', null, committedAll(NOW - 20 * DAY)),
        history('B-1', 'claims', [
          ['committed', NOW - 25 * DAY],
          ['specifying', NOW - 10 * DAY],
        ]),
      ],
      [row('A-1', 'committed', null), B],
    );
    expect(made.skipped).toEqual([]);
    expect(made.why).toMatch(/^n\/a: .*rank/);
  });

  it('says the ranks are as they stand now, not as they stood', () => {
    const made = view([], [A]);
    expect(made.notes.join(' ')).toMatch(/as they stand now/);
  });

  it('reports how long the top Committed slice has waited, unclaimed', () => {
    const made = view(
      [
        history('A-1', null, [
          ['proposed', NOW - 40 * DAY],
          ['committed', NOW - 12 * DAY],
        ]),
      ],
      [A, C],
    );
    expect(made.top).toMatchObject({ key: 'A-1', waitingDays: 12, since: iso(NOW - 12 * DAY) });
  });

  it('says "at least" for a slice whose beginning the tracker no longer has', () => {
    const made = view([history('A-1', null, committedAll(NOW - 12 * DAY), { partial: true })], [A]);
    expect(made.top).toMatchObject({ key: 'A-1', waitingDays: 12, atLeast: true });
  });

  it('does not know how long the top has waited where its history is not held', () => {
    const made = view([], [A]);
    expect(made.top).toMatchObject({ key: 'A-1', waitingDays: null });
  });

  it('names no top slice where nothing unclaimed is in Committed', () => {
    const made = view([], [B]);
    expect(made.top).toBeNull();
  });

  describe("a team's page", () => {
    const histories = [
      history('A-1', null, committedAll(NOW - 20 * DAY)),
      history('E-1', 'other', [
        ['committed', NOW - 30 * DAY],
        ['specifying', NOW - 5 * DAY],
      ]),
      history('B-1', 'claims', [
        ['committed', NOW - 25 * DAY],
        ['specifying', NOW - 10 * DAY],
      ]),
      history('G-1', 'other', [
        ['committed', NOW - 40 * DAY],
        ['specifying', NOW - 8 * DAY],
      ]),
    ];
    const rows = [
      A,
      B,
      row('E-1', 'specifying', '0|e', 'other'),
      // Ranked above B, committed when B was claimed, and claimed by another team a few days after.
      row('G-1', 'specifying', '0|a2', 'other'),
    ];

    it('counts only its own claims', () => {
      const made = view(histories, rows, 'claims');
      expect(made.claims).toBe(1);
    });

    it("never shows another team's title: a slice since claimed by another team is only counted", () => {
      const made = view(histories, rows, 'claims');
      expect(made.skipped.map((one) => one.key)).toEqual(['A-1']);
      expect(made.claimedByOthers).toBe(1);
      const text = JSON.stringify(made);
      expect(text).not.toMatch(/G-1|Title of G-1|E-1/);
    });

    it('shows every title when every team is shown', () => {
      const made = view(histories, rows, null);
      expect(made.skipped.map((one) => one.key).sort()).toEqual(['A-1', 'G-1']);
      expect(made.claimedByOthers).toBe(0);
    });

    it('names a slice the team itself claimed later', () => {
      const made = view(
        [
          history('A-1', 'claims', [
            ['committed', NOW - 30 * DAY],
            ['specifying', NOW - 2 * DAY],
          ]),
          history('B-1', 'claims', [
            ['committed', NOW - 25 * DAY],
            ['specifying', NOW - 10 * DAY],
          ]),
        ],
        [row('A-1', 'specifying', '0|a', 'claims'), B],
        'claims',
      );
      expect(made.skipped[0]).toMatchObject({ key: 'A-1', now: 'claimed-by-this-team' });
    });
  });

  it('is never per person: no field for one, and a name is refused', () => {
    const made = view([history('A-1', null, committedAll(NOW - 5 * DAY))], [A]);
    expect(PassedOverSchema.safeParse(made).success).toBe(true);
    expect(PassedOverSchema.safeParse({ ...made, by: 'Ada' }).success).toBe(false);
  });

  it("never lists a Committed slice another team owns on this team's page, and counts it", () => {
    const other = row('A-1', 'committed', '0|a', 'sales');
    const made = view(
      [
        history('A-1', 'sales', committedAll(NOW - 20 * DAY)),
        history('B-1', 'claims', [
          ['committed', NOW - 25 * DAY],
          ['specifying', NOW - 10 * DAY],
        ]),
      ],
      [other, B],
      'claims',
    );
    expect(made.skipped).toEqual([]);
    expect(made.claimedByOthers).toBe(1);
    expect(JSON.stringify(made)).not.toContain('Title of A-1');
  });

  it('counts a slice that could not be compared for want of a rank, and says so', () => {
    const noRank = row('A-1', 'specifying', null, 'claims');
    const made = view(
      [
        history('A-1', 'claims', [
          ['committed', NOW - 30 * DAY],
          ['specifying', NOW - 2 * DAY],
        ]),
        history('B-1', 'claims', [
          ['committed', NOW - 25 * DAY],
          ['specifying', NOW - 10 * DAY],
        ]),
      ],
      [noRank, B],
      'claims',
    );
    expect(made.notes.join(' ')).toMatch(/1 slice.*no rank.*not compared/i);
  });
});
