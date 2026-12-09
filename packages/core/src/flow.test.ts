import { describe, expect, it } from 'vitest';
import {
  DORA_MEASURES,
  distribution,
  doraMeasures,
  FlowMeasuresSchema,
  flowMeasures,
  forecast,
  historySince,
  MIN_CYCLE_ITEMS,
  MIN_FORECAST_WEEKS,
  MIN_TREND_WEEKS,
  median,
  mulberry32,
  percentile,
  type StageHistory,
  StageHistorySchema,
  trendWord,
  weekStart,
} from './flow.js';
import { STAGES, type Stage } from './stage.js';

const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
/** A Monday, 00:00 UTC. */
const MONDAY = Date.parse('2026-11-23T00:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();

const limits = { ready: 6, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 };

function item(key: string, steps: Array<[Stage, number]>, more: Partial<StageHistory> = {}): StageHistory {
  return {
    key,
    kind: 'slice',
    owningTeam: 'claims',
    transitions: steps.map(([stage, at]) => ({ stage, at: iso(at) })),
    ...more,
  };
}

const measure = (history: StageHistory[], now = MONDAY, weeks = 12, defectsRead = true) =>
  flowMeasures({
    defectsRead,
    history,
    since: historySince(new Date(now), weeks),
    now: new Date(now),
    limits,
    countBy: 'slice',
  });

/** A slice that went through every stage, a day in each, and was released at `released`. */
const releasedAt = (key: string, released: number): StageHistory =>
  item(key, [
    ['committed', released - 6 * DAY],
    ['planning', released - 5 * DAY],
    ['in-build', released - 4 * DAY],
    ['in-testing', released - 2 * DAY],
    ['proved', released - DAY],
    ['released', released],
  ]);

describe('weeks', () => {
  it('start on Monday at 00:00 UTC, whatever the time of day', () => {
    expect(weekStart(MONDAY)).toBe(MONDAY);
    expect(weekStart(MONDAY + 1)).toBe(MONDAY);
    expect(weekStart(MONDAY - 1)).toBe(MONDAY - WEEK);
    expect(weekStart(MONDAY + WEEK - 1)).toBe(MONDAY);
  });

  it('are the same week for the same instant however its offset is written', () => {
    // 23:30 on Sunday in New York is already Monday in UTC: the instant decides, not the wall clock.
    const instant = Date.parse('2026-11-22T23:30:00-05:00');
    expect(weekStart(instant)).toBe(MONDAY);
    expect(instant).toBe(Date.parse('2026-11-23T04:30:00Z'));
  });

  it('are seven days long across a clock change, since UTC has none', () => {
    // The last Sunday of March and the first of November: clocks change in many places, never in UTC.
    for (const day of ['2026-03-29T12:00:00Z', '2026-11-01T12:00:00Z', '2026-10-04T12:00:00Z']) {
      const start = weekStart(Date.parse(day));
      expect(new Date(start).getUTCDay()).toBe(1);
      expect(weekStart(start + WEEK) - start).toBe(WEEK);
    }
  });

  it('always answer a Monday at or before the instant, less than a week back', () => {
    const random = mulberry32(7);
    for (let i = 0; i < 500; i += 1) {
      const at = Math.floor(random() * 4e12) - 1e12;
      const start = weekStart(at);
      expect(new Date(start).getUTCDay()).toBe(1);
      expect(Math.abs(start % DAY)).toBe(0);
      expect(start).toBeLessThanOrEqual(at);
      expect(at - start).toBeLessThan(WEEK);
    }
  });

  it('gives a window that starts the stated number of whole weeks before this week', () => {
    expect(historySince(new Date(MONDAY + 3 * DAY), 12).getTime()).toBe(MONDAY - 12 * WEEK);
    // Never more than the most, never less than one.
    expect(historySince(new Date(MONDAY), 500).getTime()).toBe(MONDAY - 26 * WEEK);
    expect(historySince(new Date(MONDAY), 0).getTime()).toBe(MONDAY - WEEK);
  });
});

describe('percentile and median', () => {
  it('have no answer for nothing', () => {
    expect(percentile([], 85)).toBeNull();
    expect(median([])).toBeNull();
  });

  it('answer the one value there is', () => {
    expect(percentile([4], 85)).toBe(4);
    expect(median([4])).toBe(4);
  });

  it('handle ties', () => {
    expect(percentile([2, 2, 2, 2], 85)).toBe(2);
    expect(median([2, 2, 2, 2])).toBe(2);
  });

  it('use the nearest rank for the percentile and the middle for the median', () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 85)).toBe(9);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(median([3, 1, 2])).toBe(2);
  });

  it('ignore what is not a finite number', () => {
    expect(percentile([1, Number.NaN, Number.POSITIVE_INFINITY, 3], 50)).toBe(1);
  });

  it('hold their properties for any list', () => {
    const random = mulberry32(11);
    for (let run = 0; run < 300; run += 1) {
      const values = Array.from({ length: 1 + Math.floor(random() * 40) }, () => Math.floor(random() * 50));
      const shuffled = [...values].sort(() => random() - 0.5);
      const p85 = percentile(values, 85) as number;
      const mid = median(values) as number;
      // One of the values themselves, between the least and the greatest, and never below the median.
      expect(values).toContain(p85);
      expect(p85).toBeGreaterThanOrEqual(Math.min(...values));
      expect(p85).toBeLessThanOrEqual(Math.max(...values));
      expect(p85).toBeGreaterThanOrEqual(mid);
      // The order they arrive in changes nothing.
      expect(percentile(shuffled, 85)).toBe(p85);
      expect(median(shuffled)).toBe(mid);
      // At least 85 in a hundred are at or below it.
      expect(values.filter((v) => v <= p85).length / values.length).toBeGreaterThanOrEqual(0.85);
      // A larger share never gives a smaller answer.
      expect(percentile(values, 95) as number).toBeGreaterThanOrEqual(p85);
    }
  });

  it('say n/a, with the reason and the count, under the minimum', () => {
    const nouns = ['slice released', 'slices released'] as const;
    const few = distribution([1, 2, 3], MIN_CYCLE_ITEMS, nouns);
    expect(few).toMatchObject({ n: 3, median: null, p85: null });
    expect(few.why).toBe('n/a: 3 slices released in the window, and at least 5 are needed.');
    // One of something is one of it.
    expect(distribution([1], MIN_CYCLE_ITEMS, nouns).why).toBe(
      'n/a: 1 slice released in the window, and at least 5 are needed.',
    );
    const enough = distribution([1, 2, 3, 4, 10], MIN_CYCLE_ITEMS, nouns);
    expect(enough).toEqual({ n: 5, median: 3, p85: 10, why: null, leftOut: null });
  });
});

describe('trend words', () => {
  it('are rising or falling only past a quarter and the least change', () => {
    expect(trendWord(8, 10, 2)).toBe('rising');
    expect(trendWord(8, 9, 2)).toBe('steady');
    expect(trendWord(100, 110, 2)).toBe('steady');
    expect(trendWord(100, 125, 2)).toBe('rising');
    expect(trendWord(10, 7, 2)).toBe('falling');
    expect(trendWord(0, 1, 2)).toBe('steady');
    expect(trendWord(0, 2, 2)).toBe('rising');
    expect(trendWord(5, 5, 2)).toBe('steady');
  });

  it('are opposite when the two halves are swapped', () => {
    const random = mulberry32(3);
    const opposite = { rising: 'falling', falling: 'rising', steady: 'steady' } as const;
    for (let i = 0; i < 300; i += 1) {
      const a = Math.floor(random() * 30);
      const b = Math.floor(random() * 30);
      const word = trendWord(a, b, 2);
      // Falling is judged against the larger, earlier figure, so a swap can only soften it to steady.
      if (word === 'rising') expect(['falling', 'steady']).toContain(trendWord(b, a, 2));
      if (word === 'steady' && a === b) expect(trendWord(b, a, 2)).toBe(opposite[word]);
    }
  });
});

describe('the measures', () => {
  it('say n/a for everything, with the reason, when there is no history at all', () => {
    const flow = measure([]);
    expect(flow.zone).toBe('UTC');
    expect(flow.weeks).toHaveLength(12);
    expect(flow.historyWeeks).toBe(0);
    expect(flow.throughput.released.weeks.every((n) => n === null)).toBe(true);
    expect(flow.throughput.released.why).toMatch(/^n\/a: /);
    expect(flow.cycleTime.committedToReleased).toMatchObject({ n: 0, median: null, p85: null });
    expect(flow.cycleTime.committedToReleased.why).toMatch(/^n\/a: /);
    expect(flow.rework.wentBackwards.share).toBeNull();
    expect(flow.trends.every((trend) => trend.word === 'n/a' && trend.why !== null)).toBe(true);
    // Never a zero standing in for "not known".
    expect(JSON.stringify(flow.throughput)).not.toContain('"total":0');
    expect(() => FlowMeasuresSchema.parse(flow)).not.toThrow();
  });

  it('count a release in the week it happened, and a zero only where the history reaches', () => {
    const flow = measure([
      releasedAt('A-1', MONDAY - 3 * WEEK + DAY),
      releasedAt('A-2', MONDAY - 3 * WEEK + 2 * DAY),
      releasedAt('A-3', MONDAY - WEEK + DAY),
    ]);
    const { weeks } = flow.throughput.released;
    // Three weeks back, two; then a week with none, which is a real nought; then one.
    expect(weeks.slice(-3)).toEqual([2, 0, 1]);
    // Before the first thing the history knows, nothing is known: not nought.
    expect(weeks.slice(0, 8).every((n) => n === null)).toBe(true);
    expect(flow.throughput.released.total).toBe(3);
    expect(flow.throughput.teamDone.total).toBe(3);
    expect(flow.historyWeeks).toBe(4);
  });

  it("counts the team's throughput as what reached proved: slices, and tasks apart where the history has them", () => {
    const task = (key: string, at: number): StageHistory =>
      item(
        key,
        [
          ['in-build', at - 2 * DAY],
          ['proved', at],
        ],
        { kind: 'task' },
      );
    const slices = [releasedAt('A-1', MONDAY - WEEK + 3 * DAY)];
    const without = measure(slices);
    expect(without.throughput.teamDone.weeks.at(-1)).toBe(1);
    expect(without.throughput.tasksTeamDone.total).toBeNull();
    expect(without.throughput.tasksTeamDone.why).toBe(
      'n/a: the history read holds no tasks, so tasks reaching proved cannot be counted.',
    );
    const withTasks = measure([
      ...slices,
      task('T-1', MONDAY - WEEK + DAY),
      task('T-2', MONDAY - WEEK + 2 * DAY),
    ]);
    expect(withTasks.throughput.tasksTeamDone.weeks.at(-1)).toBe(2);
    // A task is never counted as a slice, as work in progress against a slice's column, or in cycle time.
    expect(withTasks.throughput.teamDone.weeks.at(-1)).toBe(1);
    expect(withTasks.throughput.released.total).toBe(1);
    expect(withTasks.wip).toEqual(without.wip);
    expect(withTasks.cycleTime).toEqual(without.cycleTime);
    expect(withTasks.ageing).toEqual(without.ageing);
  });

  it('does not count what happened in the week still under way, or before the window', () => {
    const flow = measure(
      [
        releasedAt('A-1', MONDAY + DAY),
        releasedAt('A-2', MONDAY - 13 * WEEK),
        releasedAt('A-3', MONDAY - WEEK),
      ],
      MONDAY + 2 * DAY,
    );
    expect(flow.throughput.released.total).toBe(1);
  });

  it("measures cycle time from committed to released, and the team's own from planning to proved", () => {
    const history = [1, 2, 3, 4, 5].map((n) => releasedAt(`A-${n}`, MONDAY - n * WEEK + DAY));
    const flow = measure(history);
    expect(flow.cycleTime.committedToReleased).toEqual({ n: 5, median: 6, p85: 6, why: null, leftOut: null });
    // The clock starts when it enters planning and stops when it enters proved: not at in build.
    expect(flow.cycleTime.planningToTeamDone).toEqual({ n: 5, median: 4, p85: 4, why: null, leftOut: null });
  });

  it('starts the clock of an older history, which has no entry into planning, when the slice entered in build, and says how many', () => {
    const released = MONDAY - WEEK;
    // The tracker had no Planning: the slice went from committed straight into build, three days before proved.
    const older = item('A-9', [
      ['committed', released - 6 * DAY],
      ['in-build', released - 4 * DAY],
      ['proved', released - DAY],
      ['released', released],
    ]);
    const flow = measure([older, ...[1, 2, 3, 4, 5].map((n) => releasedAt(`A-${n}`, released - n * DAY))]);
    // Five clocks of four days, from planning, and one of three, from in build.
    expect(flow.cycleTime.planningToTeamDone).toEqual({
      n: 6,
      median: 4,
      p85: 4,
      why: null,
      leftOut:
        '1 slice has no entry into planning: its clock starts when it entered in build, so it is not counted from planning.',
    });
    // Nothing is said when every clock starts at planning.
    expect(
      measure([1, 2, 3, 4, 5].map((n) => releasedAt(`B-${n}`, released - n * DAY))).cycleTime
        .planningToTeamDone.leftOut,
    ).toBeNull();
  });

  it('takes an entry into ready, the name planning had, as an entry into planning', () => {
    const released = MONDAY - WEEK;
    const stored = (key: string, offset: number) =>
      item(key, [
        ['committed', released - offset - 6 * DAY],
        ['ready', released - offset - 5 * DAY],
        ['in-build', released - offset - 4 * DAY],
        ['proved', released - offset - DAY],
        ['released', released - offset],
      ]);
    const flow = measure([1, 2, 3, 4, 5].map((n) => stored(`A-${n}`, n * DAY)));
    expect(flow.cycleTime.planningToTeamDone).toEqual({ n: 5, median: 4, p85: 4, why: null, leftOut: null });
  });

  it('leaves out of cycle time a slice that never entered the stage the clock starts at, and says how many', () => {
    const released = MONDAY - WEEK;
    // Never in committed, in planning or in build: from being shaped straight to testing, and out.
    const skipper = item('A-9', [
      ['being-sliced', released - 10 * DAY],
      ['in-testing', released - 3 * DAY],
      ['released', released],
    ]);
    const flow = measure([skipper, ...[1, 2, 3, 4, 5].map((n) => releasedAt(`A-${n}`, released - n * DAY))]);
    expect(flow.cycleTime.committedToReleased.n).toBe(5);
    expect(flow.cycleTime.committedToReleased.leftOut).toBe(
      '1 slice left out: its history shows no entry into committed, so there is nowhere to start its clock.',
    );
    expect(flow.cycleTime.planningToTeamDone.n).toBe(5);
    expect(flow.cycleTime.planningToTeamDone.leftOut).toBe(
      '1 slice left out: its history shows no entry into planning or in build, so there is nowhere to start its clock.',
    );
    // It was still released, and its history shows the entry: it is in the throughput.
    expect(flow.throughput.released.total).toBe(6);
  });

  it('does not count as released, or as done, a ticket created already there: its history shows no entry', () => {
    const flow = measure([
      item('A-1', [['released', MONDAY - WEEK + DAY]]),
      item('A-2', [['proved', MONDAY - WEEK + DAY]]),
      releasedAt('A-3', MONDAY - WEEK + 2 * DAY),
    ]);
    expect(flow.throughput.released.total).toBe(1);
    expect(flow.throughput.released.leftOut).toBe(1);
    expect(flow.throughput.teamDone.total).toBe(1);
    expect(flow.throughput.teamDone.leftOut).toBe(2);
  });

  it('says n/a for defects, never nought, where the tracker reads none', () => {
    const flow = measure([releasedAt('A-1', MONDAY - WEEK)], MONDAY, 12, false);
    const why = 'n/a: this tracker reads no defects.';
    expect(flow.rework.defectsRaised).toEqual({
      weeks: flow.weeks.map(() => null),
      total: null,
      why,
      leftOut: 0,
    });
    const trend = flow.trends.find((one) => one.id === 'defects-raised');
    expect(trend).toMatchObject({ word: 'n/a', earlier: null, later: null, why });
    expect(JSON.stringify(flow.rework.defectsRaised)).not.toContain('"total":0');
  });

  it('keeps the ageing clock running through blocked time, and shows the blocked days where they are known', () => {
    const blocked = item('B-1', [['in-build', MONDAY - 10 * DAY]], {
      blocked: [
        { from: iso(MONDAY - 8 * DAY), to: iso(MONDAY - 6 * DAY) },
        // Still blocked now.
        { from: iso(MONDAY - DAY), to: null },
      ],
    });
    const flow = measure([blocked, item('B-2', [['in-build', MONDAY - 4 * DAY]])]);
    expect(flow.ageing.items.map((one) => [one.key, one.days, one.blockedDays])).toEqual([
      ['B-1', 10, 3],
      // Its history does not say whether it was blocked: not known, which is not nought.
      ['B-2', 4, null],
    ]);
  });

  it('does not call it rework when a later story joins a slice shown from several', () => {
    const grouped = item('G-1', [
      ['in-build', MONDAY - 30 * DAY],
      ['released', MONDAY - 20 * DAY],
    ]);
    // A second story is raised after the first was released: the slice as shown steps back.
    grouped.transitions.push({ stage: 'ready', at: iso(MONDAY - 10 * DAY), joined: true });
    const flow = measure([grouped, releasedAt('A-2', MONDAY - 9 * DAY)]);
    expect(flow.rework.reopened.count).toBe(0);
    expect(flow.rework.wentBackwards.count).toBe(0);
    expect(flow.rework.storiesJoined).toBe(1);
    const real = measure([
      item('G-2', [
        ['in-build', MONDAY - 30 * DAY],
        ['released', MONDAY - 20 * DAY],
        ['ready', MONDAY - 10 * DAY],
      ]),
    ]);
    expect(real.rework.reopened.count).toBe(1);
    expect(real.rework.storiesJoined).toBe(0);
  });

  it('counts a slice that went backwards once, and measures it from its first start to its first release', () => {
    const released = MONDAY - WEEK;
    const back = item('A-7', [
      ['committed', released - 20 * DAY],
      ['in-build', released - 18 * DAY],
      ['in-review', released - 15 * DAY],
      ['in-build', released - 14 * DAY],
      ['in-review', released - 12 * DAY],
      ['released', released],
    ]);
    const others = [1, 2, 3, 4].map((n) => releasedAt(`A-${n}`, released - n * DAY));
    const flow = measure([back, ...others]);
    expect(flow.rework.wentBackwards).toMatchObject({ count: 1, of: 5, share: 0.2, why: null });
    expect(flow.cycleTime.committedToReleased.p85).toBe(20);
  });

  it('does not call a move back among stages before build a step backwards', () => {
    const flow = measure([
      item('A-1', [
        ['committed', MONDAY - 20 * DAY],
        ['being-sliced', MONDAY - 18 * DAY],
        ['in-build', MONDAY - 10 * DAY],
      ]),
    ]);
    expect(flow.rework.wentBackwards.count).toBe(0);
  });

  it('counts a slice reopened after it was released', () => {
    const flow = measure([
      item('A-1', [
        ['in-build', MONDAY - 30 * DAY],
        ['released', MONDAY - 20 * DAY],
        ['in-build', MONDAY - 10 * DAY],
      ]),
      releasedAt('A-2', MONDAY - 9 * DAY),
    ]);
    expect(flow.rework.reopened).toMatchObject({ count: 1, of: 2 });
    // Its first release is the one that counts as a release: a second is not delivered twice.
    expect(flow.throughput.released.total).toBe(2);
  });

  it('counts defects in the week they were raised, and says why "after release" is n/a', () => {
    const defect = (key: string, at: number): StageHistory =>
      item(key, [['backlog', at]], { kind: 'defect' });
    const flow = measure([
      defect('D-1', MONDAY - 2 * WEEK + DAY),
      defect('D-2', MONDAY - 2 * WEEK + 2 * DAY),
    ]);
    expect(flow.rework.defectsRaised.weeks.slice(-2)).toEqual([2, 0]);
    expect(flow.rework.defectsAfterRelease.why).toMatch(/^n\/a: .*does not say/);
    // A defect is never a slice released: where the history reaches, that is a real nought.
    expect(flow.throughput.released.total).toBe(0);
  });

  it('gives work in progress at the end of each week, against the limit only when the limit counts slices', () => {
    const history = [
      item('A-1', [
        ['in-build', MONDAY - 3 * WEEK + DAY],
        ['in-review', MONDAY - WEEK + DAY],
      ]),
      item('A-2', [['in-build', MONDAY - 2 * WEEK + DAY]]),
    ];
    const flow = measure(history);
    const build = flow.wip.columns.find((column) => column.stage === 'in-build');
    expect(build?.weeks.slice(-3)).toEqual([1, 2, 1]);
    expect(build).toMatchObject({ limit: 4, comparable: true, why: null });
    const byTask = flowMeasures({
      history,
      since: historySince(new Date(MONDAY), 12),
      now: new Date(MONDAY),
      limits,
      countBy: 'task',
      defectsRead: true,
    });
    const column = byTask.wip.columns.find((one) => one.stage === 'in-build');
    expect(column?.comparable).toBe(false);
    expect(column?.why).toMatch(/counts tasks/);
  });

  it('ages what is in flight now against the 85th percentile for its stage', () => {
    const done = [1, 2, 3, 4, 5].map((n) => releasedAt(`A-${n}`, MONDAY - n * WEEK + DAY));
    const flow = measure([
      ...done,
      item('B-1', [
        ['planning', MONDAY - 30 * DAY],
        ['in-build', MONDAY - 9 * DAY],
      ]),
      item('B-2', [['in-testing', MONDAY - DAY / 2]]),
      item('B-3', [['committed', MONDAY - 40 * DAY]]),
    ]);
    // Not started is not in flight, so it has no age here.
    expect(flow.ageing.items.map((one) => one.key)).toEqual(['B-1', 'B-2']);
    expect(flow.ageing.items[0]).toMatchObject({
      stage: 'in-build',
      days: 9,
      p85: 2,
      over: true,
      blockedDays: null,
    });
    expect(flow.ageing.items[1]).toMatchObject({ stage: 'in-testing', days: 0.5, p85: 1, over: false });
    expect(flow.ageing.over).toBe(1);
  });

  it('counts, times and ages what is in Specifying, which has no limit', () => {
    // Five slices that were specified for two days each, a week apart, then built and proved.
    const done = [1, 2, 3, 4, 5].map((n) =>
      item(`A-${n}`, [
        ['specifying', MONDAY - n * WEEK - 4 * DAY],
        ['planning', MONDAY - n * WEEK - 2 * DAY],
        ['in-build', MONDAY - n * WEEK - DAY],
        ['proved', MONDAY - n * WEEK],
      ]),
    );
    const flow = measure([...done, item('B-1', [['specifying', MONDAY - 6 * DAY]])]);
    const column = flow.wip.columns.find((one) => one.stage === 'specifying');
    expect(column).toMatchObject({ limit: null, comparable: false, why: 'This column has no limit.' });
    // At the end of the last week B-1 was in it; the finished ones had left it.
    expect(column?.weeks.at(-1)).toBe(1);
    // Finished stays there are counted, so the one in flight is aged against them.
    expect(flow.ageing.stages.find((one) => one.stage === 'specifying')?.stay.median).toBe(2);
    expect(flow.ageing.items[0]).toMatchObject({
      key: 'B-1',
      stage: 'specifying',
      days: 6,
      p85: 2,
      over: true,
    });
  });

  it('says n/a for the comparison when too few have passed through the stage', () => {
    const flow = measure([item('B-1', [['in-build', MONDAY - 9 * DAY]])]);
    expect(flow.ageing.items[0]).toMatchObject({ days: 9, p85: null, over: null });
  });

  it('starts a slice shown from several stories when its first story started', () => {
    const released = MONDAY - WEEK;
    const grouped = item(
      'G-1',
      // The slice as shown: it stands where its least advanced story stands.
      [
        ['committed', released - 30 * DAY],
        ['in-build', released - 10 * DAY],
        ['released', released],
      ],
      {
        firstEntered: {
          committed: iso(released - 30 * DAY),
          planning: iso(released - 28 * DAY),
          'in-build': iso(released - 25 * DAY),
        },
      },
    );
    const flow = measure([grouped, ...[1, 2, 3, 4].map((n) => releasedAt(`A-${n}`, released - n * DAY))]);
    expect(flow.cycleTime.committedToReleased.p85).toBe(30);
    // From the first story entering planning (28 days before), to the slice as shown being released.
    expect(flow.cycleTime.planningToTeamDone.p85).toBe(28);
  });

  it('leaves out of cycle time a slice whose beginning the tracker no longer has, and says how many', () => {
    const flow = measure([
      item(
        'A-1',
        [
          ['in-build', MONDAY - 3 * WEEK],
          ['released', MONDAY - WEEK],
        ],
        { partial: true },
      ),
    ]);
    expect(flow.cycleTime.committedToReleased.n).toBe(0);
    expect(flow.cycleTime.committedToReleased.why).toMatch(
      /1 slice left out: the tracker no longer has its beginning/,
    );
  });

  it('never names a person: nothing in the measures but keys, stages, numbers and fixed words', () => {
    const flow = measure([releasedAt('A-1', MONDAY - WEEK), item('B-1', [['in-build', MONDAY - 9 * DAY]])]);
    const allowed = new Set(['key', 'kind', 'stage', 'days', 'p85', 'over', 'blockedDays']);
    for (const one of flow.ageing.items)
      for (const field of Object.keys(one)) expect(allowed).toContain(field);
    expect(JSON.stringify(flow)).not.toMatch(/claims|assignee|author|person|owner/i);
  });

  it('gives trend words by rule, with the figures they rest on', () => {
    const history: StageHistory[] = [];
    // One a week for the first four weeks of eight, three a week for the last four.
    for (let week = 8; week >= 1; week -= 1) {
      for (let n = 0; n < (week > 4 ? 1 : 3); n += 1) {
        history.push(releasedAt(`A-${week}-${n}`, MONDAY - week * WEEK + DAY + n));
      }
    }
    const flow = measure(history);
    const released = flow.trends.find((trend) => trend.id === 'released');
    expect(released).toMatchObject({ word: 'rising', earlier: 4, later: 12, why: null });
    expect(flow.trends.map((trend) => trend.id)).toEqual([
      'team-done',
      'released',
      'work-in-progress',
      'ageing',
      'cycle-time',
      'defects-raised',
      'went-backwards',
    ]);
  });

  it('says n/a for a trend with fewer weeks of history than it needs', () => {
    const flow = measure([releasedAt('A-1', MONDAY - 3 * WEEK)]);
    const released = flow.trends.find((trend) => trend.id === 'released');
    expect(released?.word).toBe('n/a');
    expect(released?.why).toBe(
      `n/a: ${flow.historyWeeks} whole weeks of history, and at least ${MIN_TREND_WEEKS} are needed.`,
    );
  });

  it('is the same for the same history, in any order, and survives any history at all', () => {
    const random = mulberry32(99);
    for (let run = 0; run < 60; run += 1) {
      const history: StageHistory[] = [];
      const count = Math.floor(random() * 25);
      for (let n = 0; n < count; n += 1) {
        let at = MONDAY - Math.floor(random() * 15 * WEEK);
        const steps: Array<[Stage, number]> = [];
        const length = 1 + Math.floor(random() * 8);
        for (let step = 0; step < length; step += 1) {
          // Any stage after any other: skipping, going back and standing still are all in here.
          steps.push([STAGES[Math.floor(random() * STAGES.length)] as Stage, at]);
          at += Math.floor(random() * 6 * DAY);
        }
        history.push(item(`R-${n}`, steps, { kind: random() < 0.2 ? 'defect' : 'slice' }));
      }
      const flow = measure(history);
      expect(() => FlowMeasuresSchema.parse(flow)).not.toThrow();
      expect(measure([...history].reverse())).toEqual(flow);
      // Every weekly figure is a whole number of things, or not known.
      for (const n of flow.throughput.released.weeks) expect(n === null || Number.isInteger(n)).toBe(true);
      const total = flow.throughput.released.total;
      if (total !== null) {
        expect(total).toBe(flow.throughput.released.weeks.reduce<number>((sum, n) => sum + (n ?? 0), 0));
        expect(total).toBeLessThanOrEqual(history.filter((one) => one.kind === 'slice').length);
      }
      const { committedToReleased } = flow.cycleTime;
      if (committedToReleased.median !== null) {
        expect(committedToReleased.n).toBeGreaterThanOrEqual(MIN_CYCLE_ITEMS);
        expect(committedToReleased.median).toBeGreaterThanOrEqual(0);
        expect(committedToReleased.p85 as number).toBeGreaterThanOrEqual(committedToReleased.median);
      }
    }
  });

  it('reads a history only in the shape it knows', () => {
    expect(() => StageHistorySchema.parse(item('A-1', [['ready', MONDAY]]))).not.toThrow();
    expect(() =>
      StageHistorySchema.parse({ ...item('A-1', [['ready', MONDAY]]), assignee: 'someone' }),
    ).toThrow();
  });
});

describe('the forecast', () => {
  const weekly = [2, 1, 3, 0, 2, 2, 1, 3];
  const from = new Date(MONDAY + 2 * DAY);

  it('is a range, never a single date, and the same every time', () => {
    const first = forecast({ weekly, count: 5, from });
    const second = forecast({ weekly, count: 5, from });
    expect(second).toEqual(first);
    expect(first.why).toBeNull();
    expect(first.weeksOfHistory).toBe(8);
    expect(first.items).toHaveLength(5);
    for (const one of first.items) {
      expect(one.p50).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(one.p85).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect((one.p85 as string) >= (one.p50 as string)).toBe(true);
      // The end of a week (a Sunday), never before the week after this one.
      expect(new Date(`${one.p50}T00:00:00Z`).getUTCDay()).toBe(0);
      expect((one.p50 as string) >= '2026-12-06').toBe(true);
    }
  });

  it('never puts a later slice before an earlier one', () => {
    const random = mulberry32(5);
    for (let run = 0; run < 40; run += 1) {
      const history = Array.from({ length: 6 + Math.floor(random() * 20) }, () => Math.floor(random() * 4));
      const made = forecast({ weekly: history, count: 12, from, seed: run });
      if (made.why !== null) {
        expect(history.every((n) => n === 0)).toBe(true);
        continue;
      }
      for (let i = 1; i < made.items.length; i += 1) {
        const before = made.items[i - 1];
        const here = made.items[i];
        if (before?.p50 && here?.p50) expect(here.p50 >= before.p50).toBe(true);
        if (before?.p85 && here?.p85) expect(here.p85 >= before.p85).toBe(true);
        if (before?.p85 === null) expect(here?.p85).toBeNull();
      }
    }
  });

  it('changes with the seed only within the same history, and a steady rate gives the plain answer', () => {
    // Exactly one a week: the third slice is done at the end of the third week from next Monday.
    const made = forecast({ weekly: [1, 1, 1, 1, 1, 1], count: 3, from });
    expect(made.items.map((one) => [one.p50, one.p85])).toEqual([
      ['2026-12-06', '2026-12-06'],
      ['2026-12-13', '2026-12-13'],
      ['2026-12-20', '2026-12-20'],
    ]);
  });

  it('says n/a under the least history it needs', () => {
    const made = forecast({ weekly: [2, 2, 2], count: 3, from });
    expect(made.items).toEqual([]);
    expect(made.why).toBe(
      `n/a: 3 whole weeks of history, and at least ${MIN_FORECAST_WEEKS} are needed for a forecast.`,
    );
  });

  it('says n/a when nothing was released in the weeks it has', () => {
    const made = forecast({ weekly: [0, 0, 0, 0, 0, 0], count: 3, from });
    expect(made.items).toEqual([]);
    expect(made.why).toMatch(/^n\/a: nothing was released/);
  });

  it('gives no date past its horizon', () => {
    const made = forecast({ weekly: [0, 0, 0, 0, 0, 1], count: 20, from, horizonWeeks: 10 });
    expect(made.items.at(-1)).toMatchObject({ p50: null, p85: null });
    expect(made.items.at(-1)?.why).toMatch(/more than 10 weeks/);
  });

  it('survives nonsense: nothing asked for, and figures that are not counts', () => {
    expect(forecast({ weekly, count: 0, from }).items).toEqual([]);
    expect(forecast({ weekly: [Number.NaN, -1, 2.5, 1, 1, 1], count: 2, from }).why).toMatch(/^n\/a/);
  });
});

describe('the DORA measures', () => {
  it('are the five, in two groups, and all n/a with what would be needed when there are no deployments', () => {
    const measures = doraMeasures(null, { since: new Date(MONDAY - 12 * WEEK), until: new Date(MONDAY) });
    expect(DORA_MEASURES.map((one) => [one.id, one.group])).toEqual([
      ['change-lead-time', 'throughput'],
      ['deployment-frequency', 'throughput'],
      ['failed-deployment-recovery-time', 'throughput'],
      ['change-fail-rate', 'instability'],
      ['deployment-rework-rate', 'instability'],
    ]);
    expect(measures).toHaveLength(5);
    for (const one of measures) {
      expect(one.value).toBeNull();
      expect(one.why).toMatch(/^n\/a: needs /);
      // What stands beside it is named as what it is, never under the DORA name.
      expect(one.beside).not.toMatch(/deployment frequency|change lead time|change fail rate/i);
    }
  });

  it('are worked out from deployments when there are some, each only where its inputs exist', () => {
    const at = (days: number): string => iso(MONDAY - days * DAY);
    const deployments = [1, 2, 3, 4, 5, 6].map((n) => ({
      id: `d${n}`,
      at: at(n),
      failed: n === 2,
      restoredAt: n === 2 ? iso(MONDAY - 2 * DAY + 3 * 60 * 60 * 1000) : null,
      rework: n === 3,
      changeStartedAt: [at(n + 2)],
    }));
    const measures = doraMeasures(deployments, {
      since: new Date(MONDAY - 2 * WEEK),
      until: new Date(MONDAY),
    });
    const by = Object.fromEntries(measures.map((one) => [one.id, one]));
    expect(by['change-lead-time']).toMatchObject({ value: 2, unit: 'days (median)', n: 6, why: null });
    expect(by['deployment-frequency']).toMatchObject({ value: 3, unit: 'a week', n: 6 });
    // One failure is too few to speak of a typical recovery.
    expect(by['failed-deployment-recovery-time']?.value).toBeNull();
    expect(by['change-fail-rate']).toMatchObject({ value: 17, unit: '%', n: 6 });
    expect(by['deployment-rework-rate']).toMatchObject({ value: 17, unit: '%', n: 6 });
    // Where a deployment does not say whether it failed, the rate is not guessed.
    const unknown = doraMeasures(
      deployments.map((one) => ({ ...one, failed: null })),
      { since: new Date(MONDAY - 2 * WEEK), until: new Date(MONDAY) },
    );
    expect(unknown.find((one) => one.id === 'change-fail-rate')?.why).toMatch(/^n\/a: /);
  });
});

describe('spikes and enabling work in the measures', () => {
  const done = (key: string, at: number, kind: StageHistory['kind']) =>
    item(
      key,
      [
        ['in-build', at - 2 * DAY],
        ['proved', at],
        ['released', at + DAY / 2],
      ],
      { kind },
    );
  const last = MONDAY - WEEK + 3 * DAY;

  it('are counted apart from slices in throughput: a series of their own, and never a slice reaching ready for release or released', () => {
    const slices = [releasedAt('A-1', last)];
    const flow = measure([
      ...slices,
      done('S-1', last, 'spike'),
      done('E-1', last, 'enabling'),
      done('E-2', last - WEEK, 'enabling'),
    ]);
    expect(flow.throughput.teamDone.weeks.at(-1)).toBe(1);
    expect(flow.throughput.released.weeks.at(-1)).toBe(1);
    expect(flow.throughput.otherWorkTeamDone?.weeks.slice(-2)).toEqual([1, 2]);
    expect(flow.throughput.otherWorkTeamDone?.total).toBe(3);
    // And they are in no cycle time of slices: one slice finished, and that is what the reason counts.
    expect(flow.cycleTime.planningToTeamDone.n).toBe(1);
    expect(FlowMeasuresSchema.parse(flow)).toEqual(flow);
  });

  it('with none in the history the measures are exactly what they were: no such series at all', () => {
    const flow = measure([releasedAt('A-1', last)]);
    expect(flow.throughput).not.toHaveProperty('otherWorkTeamDone');
    expect(Object.keys(flow.throughput)).toEqual(['teamDone', 'tasksTeamDone', 'released']);
  });

  it('count as work in progress and age in their column like any work, and say what they are', () => {
    const flow = measure([
      item('S-9', [['in-build', MONDAY - 3 * DAY]], { kind: 'spike' }),
      item('A-9', [['in-build', MONDAY - 2 * DAY]]),
    ]);
    expect(flow.ageing.items.map((one) => [one.key, one.kind])).toEqual([
      ['S-9', 'spike'],
      ['A-9', 'slice'],
    ]);
  });
});

describe('the slice measures: committed to proved, proved to released, and the stock between', () => {
  const MIN = MIN_CYCLE_ITEMS;
  /** `n` slices committed, proved two days later, and released three days after that. */
  const through = (n: number) =>
    Array.from({ length: n }, (_, i) => {
      const proved = MONDAY - (10 + i) * DAY;
      return item(`CLAIM-${i + 1}`, [
        ['committed', proved - 2 * DAY],
        ['planning', proved - 1.5 * DAY],
        ['in-build', proved - DAY],
        ['proved', proved],
        ['released', proved + 3 * DAY],
      ]);
    });

  it('counts the days from committed to proved, and from proved to released, apart', () => {
    const flow = measure(through(MIN));
    expect(flow.sliceMeasures?.committedToProved).toMatchObject({ n: MIN, median: 2, p85: 2, why: null });
    expect(flow.sliceMeasures?.provedToReleased).toMatchObject({ n: MIN, median: 3, p85: 3, why: null });
  });

  it('counts the stock between: slices proved, or deployed, and not yet released, at the end of each week and now', () => {
    const waiting = [
      item('CLAIM-70', [
        ['committed', MONDAY - 20 * DAY],
        ['proved', MONDAY - 9 * DAY],
      ]),
      item('CLAIM-71', [
        ['committed', MONDAY - 20 * DAY],
        ['proved', MONDAY - 8 * DAY],
        ['deployed', MONDAY - 2 * DAY],
      ]),
      ...through(1),
    ];
    const flow = measure(waiting);
    expect(flow.sliceMeasures?.stockBetween.now).toBe(2);
    // The last whole week ended with those two waiting.
    expect(flow.sliceMeasures?.stockBetween.weeks.at(-1)).toBe(2);
  });

  it('says plainly when there are too few to measure, and counts no person', () => {
    const flow = measure(through(1));
    expect(flow.sliceMeasures?.committedToProved.median).toBeNull();
    expect(flow.sliceMeasures?.committedToProved.why).toMatch(/^n\/a: /);
    expect(JSON.stringify(flow.sliceMeasures)).not.toMatch(/by|person|who/i);
  });

  it('is optional on what was kept before it, so older reports still read', () => {
    const { sliceMeasures: _gone, ...older } = measure(through(MIN));
    expect(FlowMeasuresSchema.safeParse(older).success).toBe(true);
  });
});
