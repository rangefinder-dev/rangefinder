import { describe, expect, it } from 'vitest';
import type { StageHistory } from './flow.js';
import { FortnightSchema, fortnightView, LONGEST_SHOWN, MAX_DEMO_LINES } from './fortnight.js';
import type { Stage } from './stage.js';

const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
/** A Monday, 00:00 UTC: the week under way. The fortnight is the two whole weeks before it. */
const MONDAY = Date.parse('2026-11-23T00:00:00.000Z');
const START = MONDAY - 2 * WEEK;
const iso = (ms: number): string => new Date(ms).toISOString();

function item(key: string, steps: Array<[Stage, number]>, more: Partial<StageHistory> = {}): StageHistory {
  return {
    key,
    kind: 'slice',
    owningTeam: 'claims',
    transitions: steps.map(([stage, at]) => ({ stage, at: iso(at) })),
    ...more,
  };
}

/** A slice that went committed, planning, build, testing, proved, each stage the given days. */
const provedAt = (key: string, proved: number, days = [1, 2, 1], more: Partial<StageHistory> = {}) =>
  item(
    key,
    [
      ['committed', proved - (days[0] + days[1] + days[2] + 3) * DAY],
      ['planning', proved - (days[0] + days[1] + days[2]) * DAY],
      ['in-build', proved - (days[1] + days[2]) * DAY],
      ['in-testing', proved - days[2] * DAY],
      ['proved', proved],
    ],
    more,
  );

const titles = new Map<string, { title: string; url: string | null }>();
const view = (history: StageHistory[], more: { defectsRead?: boolean; titles?: typeof titles } = {}) =>
  fortnightView({
    history,
    now: new Date(MONDAY + 3 * DAY),
    titles: more.titles ?? titles,
    defectsRead: more.defectsRead ?? true,
    reading: { weeks: 12, tickets: history.length },
  });

describe('the fortnight', () => {
  it('is the two whole weeks before the week under way, Monday to Sunday in UTC', () => {
    const made = view([]);
    expect(made.since).toBe(iso(START));
    expect(made.until).toBe(iso(MONDAY));
  });

  it('lists the slices and defects proved in it, and not those proved before or after', () => {
    const made = view([
      provedAt('S-1', START + 2 * DAY),
      provedAt('S-2', MONDAY - DAY),
      provedAt('S-3', START - DAY),
      provedAt('S-4', MONDAY + DAY),
      item(
        'D-1',
        [
          ['specifying', START],
          ['in-build', START + DAY],
          ['proved', START + 3 * DAY],
        ],
        {
          kind: 'defect',
        },
      ),
    ]);
    expect(made.proved.lines.map((one) => one.key)).toEqual(['S-1', 'D-1', 'S-2']);
    expect(made.proved.slices).toBe(2);
    expect(made.proved.defects).toBe(1);
    expect(made.proved.notShown).toBe(0);
  });

  it('does not count a ticket created already proved: it has no entry to count', () => {
    const made = view([item('S-1', [['proved', START + DAY]])]);
    expect(made.proved.lines).toEqual([]);
  });

  it('names a title only where one is known, and says how many are known by key alone', () => {
    const known = new Map([['S-1', { title: 'Quote a policy', url: 'https://jira.example/browse/S-1' }]]);
    const made = view([provedAt('S-1', START + DAY), provedAt('S-2', START + 2 * DAY)], { titles: known });
    expect(made.proved.lines[0]).toMatchObject({ key: 'S-1', title: 'Quote a policy' });
    expect(made.proved.lines[1]).toMatchObject({ key: 'S-2', title: null });
    expect(made.proved.untitled).toBe(1);
  });

  it('reads nothing before the day a person set for the history to begin', () => {
    const made = fortnightView({
      history: [provedAt('S-1', START + DAY), provedAt('S-2', START + 6 * DAY, [1, 1, 1])],
      now: new Date(MONDAY + 3 * DAY),
      titles,
      defectsRead: true,
      reading: { weeks: 12, tickets: 2 },
      notBefore: new Date(START + 3 * DAY),
    });
    // S-1 was proved before the day: it is not in the list. S-2 began after it.
    expect(made.proved.lines.map((one) => one.key)).toEqual(['S-2']);
    expect(made.notes.join(' ')).toMatch(/begins before/);
  });

  it('says defects are not known where the tracker reads none, never nought', () => {
    const made = view([provedAt('S-1', START + DAY)], { defectsRead: false });
    expect(made.proved.defects).toBeNull();
    expect(made.notes.join(' ')).toMatch(/reads no defects/);
  });

  it('cuts the list at the most it shows and says how many are not shown', () => {
    const many = Array.from({ length: MAX_DEMO_LINES + 5 }, (_, i) =>
      provedAt(`S-${String(i).padStart(3, '0')}`, START + DAY + i * 1000),
    );
    const made = view(many);
    expect(made.proved.lines).toHaveLength(MAX_DEMO_LINES);
    expect(made.proved.notShown).toBe(5);
    expect(made.proved.slices).toBe(MAX_DEMO_LINES + 5);
  });

  it('gives the five longest from planning to proved, with the time in each stage', () => {
    const slow = [
      provedAt('S-1', START + 10 * DAY, [1, 1, 1]),
      provedAt('S-2', START + 10 * DAY, [3, 8, 2]),
      provedAt('S-3', START + 10 * DAY, [2, 2, 2]),
      provedAt('S-4', START + 10 * DAY, [1, 9, 1]),
      provedAt('S-5', START + 10 * DAY, [5, 5, 5]),
      provedAt('S-6', START + 10 * DAY, [1, 1, 2]),
      provedAt('S-7', START + 10 * DAY, [6, 1, 1]),
    ];
    const made = view(slow);
    expect(made.longest.lines).toHaveLength(LONGEST_SHOWN);
    expect(made.longest.lines.map((one) => one.key)).toEqual(['S-5', 'S-2', 'S-4', 'S-7', 'S-3']);
    expect(made.longest.lines[0]).toMatchObject({ key: 'S-5', days: 15 });
    expect(made.longest.lines[1]?.stages).toEqual([
      { stage: 'ready', days: 3 },
      { stage: 'in-build', days: 8 },
      { stage: 'in-testing', days: 2 },
    ]);
    // What is cut is counted.
    expect(made.longest.notShown).toBe(2);
  });

  it('starts the clock at in build for a slice with no entry into planning, and says so', () => {
    const made = view([
      item('S-1', [
        ['committed', START],
        ['in-build', START + DAY],
        ['proved', START + 4 * DAY],
      ]),
    ]);
    expect(made.longest.lines[0]).toMatchObject({ key: 'S-1', days: 3, fromBuild: true });
  });

  it('leaves out a slice whose beginning the tracker no longer has, and counts it', () => {
    const made = view([provedAt('S-1', START + 5 * DAY, [1, 1, 1], { partial: true })]);
    expect(made.longest.lines).toEqual([]);
    expect(made.longest.leftOut).toBe(1);
    expect(made.proved.lines.map((one) => one.key)).toEqual(['S-1']);
  });

  it('ranks the stages by the days that stays ended in the fortnight spent in them', () => {
    const made = view([
      provedAt('S-1', START + 10 * DAY, [1, 6, 1]),
      provedAt('S-2', START + 11 * DAY, [1, 4, 1]),
    ]);
    expect(made.waited.stages[0]).toMatchObject({
      stage: 'in-build',
      stays: 2,
      totalDays: 10,
      medianDays: 5,
      longestDays: 6,
    });
    expect(made.waited.stages.map((one) => one.stage)).toEqual(['in-build', 'ready', 'in-testing']);
  });

  it('counts a stay in the fortnight only where it ended in it', () => {
    const made = view([provedAt('S-1', START - 2 * DAY, [1, 6, 1])]);
    expect(made.waited.stages).toEqual([]);
  });

  it('counts rework in the fortnight: moves back, slices moved back, and slices reopened', () => {
    const made = view([
      item('S-1', [
        ['in-build', START - DAY],
        ['in-testing', START + DAY],
        ['in-build', START + 2 * DAY],
        ['in-testing', START + 3 * DAY],
        ['planning', START + 4 * DAY],
      ]),
      item('S-2', [
        ['released', START - 5 * DAY],
        ['in-build', START + 5 * DAY],
      ]),
      item('S-3', [
        ['in-build', START + DAY],
        ['in-testing', START + 2 * DAY],
      ]),
    ]);
    expect(made.rework.moves).toBe(3);
    expect(made.rework.slices).toBe(2);
    expect(made.rework.reopened).toBe(1);
  });

  it('does not count a move that was only another story joining the slice', () => {
    const made = view([
      {
        ...item('S-1', [['in-testing', START - DAY]]),
        transitions: [
          { stage: 'in-testing', at: iso(START - DAY) },
          { stage: 'in-build', at: iso(START + DAY), joined: true as const },
        ],
      },
    ]);
    expect(made.rework.moves).toBe(0);
  });

  it('counts defects raised in the fortnight, or says n/a where the tracker reads none', () => {
    const defect = item('D-1', [['specifying', START + DAY]], { kind: 'defect' });
    expect(view([defect]).rework.defectsRaised).toBe(1);
    expect(view([defect], { defectsRead: false }).rework.defectsRaised).toBeNull();
  });

  it('says what was read: the weeks, the tickets and the bound', () => {
    const made = view([provedAt('S-1', START + DAY)]);
    expect(made.notes.join(' ')).toMatch(/12 whole weeks/);
    expect(made.notes.join(' ')).toMatch(/1 ticket/);
    expect(made.notes.join(' ')).toMatch(/2,000/);
  });

  it('is never per person: the shape has no field for one, and a name cannot be carried in', () => {
    const made = view([provedAt('S-1', START + DAY)]);
    expect(FortnightSchema.safeParse(made).success).toBe(true);
    expect(FortnightSchema.safeParse({ ...made, assignee: 'Ada' }).success).toBe(false);
    expect(JSON.stringify(made)).not.toMatch(/assignee|author|person/i);
  });

  it('gives the same answer whatever order the history arrives in', () => {
    const list = [provedAt('S-1', START + DAY), provedAt('S-2', START + 2 * DAY, [4, 4, 4])];
    expect(view([...list].reverse())).toEqual(view(list));
  });

  it('leaves tasks, spikes and enabling work out of the lists, as every count of slices does', () => {
    const made = view([
      provedAt('T-1', START + DAY, [1, 1, 1], { kind: 'task' }),
      provedAt('SP-1', START + DAY, [1, 1, 1], { kind: 'spike' }),
      provedAt('S-1', START + DAY),
    ]);
    expect(made.proved.lines.map((one) => one.key)).toEqual(['S-1']);
  });
});
