import { describe, expect, it } from 'vitest';
import {
  CHECKPOINT_QUESTIONS,
  CheckpointSchema,
  checkpointMarkdown,
  checkpointRows,
  checkpointView,
} from './checkpoint.js';
import type { StageHistory } from './flow.js';
import type { Stage } from './stage.js';

const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
/** A Monday, 00:00 UTC: the week under way. */
const MONDAY = Date.parse('2026-11-23T00:00:00.000Z');
const NOW = new Date(MONDAY + 2 * DAY);
const iso = (ms: number): string => new Date(ms).toISOString();
const day = (ms: number): string => iso(ms).slice(0, 10);

function item(key: string, steps: Array<[Stage, number]>, more: Partial<StageHistory> = {}): StageHistory {
  return {
    key,
    kind: 'slice',
    owningTeam: 'claims',
    transitions: steps.map(([stage, at]) => ({ stage, at: iso(at) })),
    ...more,
  };
}
/** A slice that was planned, built and proved, `days` from planning to proved, proved at `at`. */
const proved = (key: string, at: number, days = 4, more: Partial<StageHistory> = {}) =>
  item(
    key,
    [
      ['committed', at - (days + 2) * DAY],
      ['planning', at - days * DAY],
      ['in-build', at - (days - 1) * DAY],
      ['proved', at],
    ],
    more,
  );
/** `count` slices proved in the week that starts `weeksBack` weeks before the week under way. */
const inWeek = (prefix: string, weeksBack: number, count: number, days = 4): StageHistory[] =>
  Array.from({ length: count }, (_, i) =>
    proved(`${prefix}-${weeksBack}-${i}`, MONDAY - weeksBack * WEEK + (i + 1) * DAY + 1000, days),
  );

/** Twelve whole weeks: two slices proved each week of the six before the adoption, three each week of the six after. */
const twelve = (): StageHistory[] => [
  ...Array.from({ length: 6 }, (_, i) => inWeek('B', 12 - i, 2, 6)).flat(),
  ...Array.from({ length: 6 }, (_, i) => inWeek('A', 6 - i, 3, 3)).flat(),
];
const READ_SINCE = new Date(MONDAY - 26 * WEEK);

const make = (history: StageHistory[], more: Partial<Parameters<typeof checkpointView>[0]> = {}) =>
  checkpointView({
    history,
    adoption: day(MONDAY - 6 * WEEK),
    now: NOW,
    limits: {},
    countBy: 'slice',
    defectsRead: true,
    readSince: READ_SINCE,
    ...more,
  });

describe('the six-week checkpoint', () => {
  it('sets the six weeks from the adoption date beside the six before, in whole weeks', () => {
    const made = make(twelve());
    expect(made.first).toBe(day(MONDAY - 6 * WEEK));
    expect(made.after.since).toBe(iso(MONDAY - 6 * WEEK));
    expect(made.after.until).toBe(iso(MONDAY));
    expect(made.before.since).toBe(iso(MONDAY - 12 * WEEK));
    expect(made.before.until).toBe(iso(MONDAY - 6 * WEEK));
    expect(made.after.why).toBeNull();
    expect(made.before.why).toBeNull();
  });

  it('counts the slices that reached proved in each six weeks', () => {
    const made = make(twelve());
    expect(made.before.figures?.throughput.total).toBe(12);
    expect(made.after.figures?.throughput.total).toBe(18);
  });

  it('gives cycle time, planning to proved, as a median and an 85th percentile with its count', () => {
    const made = make(twelve());
    expect(made.before.figures?.cycleTime).toMatchObject({ n: 12, median: 6, p85: 6, why: null });
    expect(made.after.figures?.cycleTime).toMatchObject({ n: 18, median: 3, p85: 3, why: null });
  });

  it('begins the six weeks at the first Monday on or after an adoption date in the middle of a week', () => {
    const made = make(twelve(), { adoption: day(MONDAY - 6 * WEEK + 2 * DAY) });
    // Wednesday: the first whole week after it starts the Monday after.
    expect(made.first).toBe(day(MONDAY - 5 * WEEK));
    expect(made.after.why).toMatch(/end on /);
  });

  it('is n/a for the six weeks after where they have not finished, and says when they end', () => {
    const made = make(twelve(), { adoption: day(MONDAY - 3 * WEEK) });
    expect(made.after.figures).toBeNull();
    expect(made.after.why).toBe(
      `n/a: the six weeks from ${day(MONDAY - 3 * WEEK)} end on ${day(MONDAY + 3 * WEEK - 1)}, and 3 of the 6 whole weeks have passed. Run it again then.`,
    );
    expect(made.before.figures).not.toBeNull();
  });

  it('is n/a for the six weeks before where the history does not reach back so far, and says how far it reaches', () => {
    const made = make(twelve(), { readSince: new Date(MONDAY - 8 * WEEK) });
    expect(made.before.figures).toBeNull();
    expect(made.before.why).toMatch(/^n\/a: the history is read from /);
    expect(made.after.figures).not.toBeNull();
  });

  it('is n/a for the six weeks before where the history is set to begin later', () => {
    const made = make(twelve(), { historyFrom: new Date(MONDAY - 8 * WEEK) });
    expect(made.before.figures).toBeNull();
    expect(made.before.why).toMatch(/reporting\.historyFrom/);
    expect(made.after.figures).not.toBeNull();
  });

  it('says n/a for a cycle time resting on too few slices, never nought', () => {
    const made = make([...inWeek('A', 2, 2)]);
    expect(made.after.figures?.cycleTime.median).toBeNull();
    expect(made.after.figures?.cycleTime.why).toMatch(/^n\/a: 2 slices/);
  });

  it('counts the weeks a column ended over its limit, where the limit counts slices', () => {
    const crowded = [
      item('W-1', [['in-build', MONDAY - 5 * WEEK + DAY]]),
      item('W-2', [['in-build', MONDAY - 5 * WEEK + DAY]]),
    ];
    const made = make([...twelve(), ...crowded], { limits: { 'in-build': 2 } });
    // Both stand in build from the second week of the six on; with the next week's first slice, three stand over the limit of two at the end of weeks two to five.
    expect(made.after.figures?.wipOverLimit).toMatchObject({ weeks: 4, of: 6, why: null });
    expect(made.before.figures?.wipOverLimit).toMatchObject({ weeks: 0, of: 6, why: null });
  });

  it('is n/a for work in progress over a limit where the limit counts tasks, with the reason', () => {
    const made = make(twelve(), { limits: { 'in-build': 2 }, countBy: 'task' });
    expect(made.after.figures?.wipOverLimit.weeks).toBeNull();
    expect(made.after.figures?.wipOverLimit.why).toMatch(/counts tasks/);
  });

  it('is n/a for work in progress over a limit where no column has a limit', () => {
    const made = make(twelve());
    expect(made.after.figures?.wipOverLimit.why).toMatch(/no column has a limit/);
  });

  it('counts rework: slices that went back, slices reopened, and defects raised', () => {
    const back = item('R-1', [
      ['in-build', MONDAY - 4 * WEEK],
      ['in-testing', MONDAY - 4 * WEEK + DAY],
      ['in-build', MONDAY - 4 * WEEK + 2 * DAY],
    ]);
    const defect = item('D-1', [['specifying', MONDAY - 3 * WEEK]], { kind: 'defect' });
    const made = make([...twelve(), back, defect]);
    expect(made.after.figures?.rework.wentBack.count).toBe(1);
    expect(made.after.figures?.defectsRaised.total).toBe(1);
    expect(made.before.figures?.defectsRaised.total).toBe(0);
  });

  it('says defects raised are not known where the tracker reads none, and never nought', () => {
    const made = make(twelve(), { defectsRead: false });
    expect(made.after.figures?.defectsRaised.total).toBeNull();
    expect(made.after.figures?.defectsRaised.why).toMatch(/reads no defects/);
    expect(made.after.figures?.unplanned.share).toBeNull();
    expect(made.after.figures?.unplanned.why).toMatch(/reads no defects/);
  });

  it('gives defects after release as n/a, and says why', () => {
    const made = make(twelve());
    expect(made.after.figures?.defectsAfterRelease.why).toMatch(
      /^n\/a: the tracker does not say where a defect was found/,
    );
  });

  it('gives the unplanned share as defects against all that reached proved, where there are enough', () => {
    const defects = Array.from({ length: 6 }, (_, i) =>
      item(
        `D-${i}`,
        [
          ['specifying', MONDAY - 4 * WEEK + i * DAY],
          ['proved', MONDAY - 4 * WEEK + i * DAY + 1000],
        ],
        {
          kind: 'defect',
        },
      ),
    );
    const made = make([...twelve(), ...defects]);
    // 18 slices and 6 defects proved in the six weeks: a quarter.
    expect(made.after.figures?.unplanned).toMatchObject({ defects: 6, of: 24, share: 0.25 });
    expect(made.before.figures?.unplanned).toMatchObject({ defects: 0, of: 12, share: 0 });
  });

  it('asks the four questions of the checkpoint as prompts for people, never scored', () => {
    const made = make(twelve());
    expect(made.questions).toEqual([...CHECKPOINT_QUESTIONS]);
    expect(CHECKPOINT_QUESTIONS).toHaveLength(4);
    expect(CHECKPOINT_QUESTIONS.join(' ')).toMatch(/tickets clearer/);
    expect(CHECKPOINT_QUESTIONS.join(' ')).toMatch(/assembling a deployment/);
    expect(CHECKPOINT_QUESTIONS.join(' ')).toMatch(/time to finish/);
    expect(CHECKPOINT_QUESTIONS.join(' ')).toMatch(/anything worse/i);
    expect(JSON.stringify(made)).not.toMatch(/score|rating|better than|worse than the/i);
  });

  it('is never per person: the shape has no field for one', () => {
    const made = make(twelve());
    expect(CheckpointSchema.safeParse(made).success).toBe(true);
    expect(CheckpointSchema.safeParse({ ...made, who: 'Ada' }).success).toBe(false);
    expect(JSON.stringify(made)).not.toMatch(/assignee|author|person"/i);
  });

  it('is Markdown a person can paste: both columns, n/a where unknown, and the four questions', () => {
    const text = checkpointMarkdown(make(twelve(), { now: new Date(MONDAY - 3 * WEEK + 2 * DAY) }), 'claims');
    expect(text).toMatch(/^# Six-week checkpoint for claims: from /);
    expect(text).toMatch(/\| Slices reaching proved \| 12 \| n\/a/);
    expect(text).toMatch(/Are tickets clearer/);
    expect(text).toMatch(/never per person/);
  });

  it('gives the rows of the table and each reason once, for the page and the Markdown alike', () => {
    const { rows, whys } = checkpointRows(make(twelve(), { now: new Date(MONDAY - 3 * WEEK + 2 * DAY) }));
    expect(rows[0]).toEqual({ name: 'Slices reaching proved', before: '12', after: 'n/a' });
    expect(rows.map((one) => one.name)).toContain('Defects found after release');
    expect(whys.filter((why) => why.startsWith('n/a: the six weeks from'))).toHaveLength(1);
    expect(new Set(whys).size).toBe(whys.length);
  });
});
