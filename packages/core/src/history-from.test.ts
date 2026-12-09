import { describe, expect, it } from 'vitest';
import { type FlowInput, flowMeasures, historyWindow, type StageHistory } from './flow.js';
import type { Stage } from './stage.js';

const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
const MONDAY = Date.parse('2026-11-23T00:00:00.000Z');
const iso = (ms: number): string => new Date(ms).toISOString();
const NOW = new Date(MONDAY + 2 * DAY);

describe('the day a person sets for the history to begin', () => {
  it('is the window as it was when no day is set', () => {
    const window = historyWindow(NOW, 12, null);
    expect(window.since.toISOString()).toBe(iso(MONDAY - 12 * WEEK));
    expect(window.from).toBeNull();
  });

  it('begins the window on that Monday when it is a Monday inside the window', () => {
    const window = historyWindow(NOW, 12, '2026-10-26');
    expect(window.since.toISOString()).toBe('2026-10-26T00:00:00.000Z');
    expect(window.from?.toISOString()).toBe('2026-10-26T00:00:00.000Z');
  });

  it('begins the window on the first whole week after a day in the middle of one', () => {
    const window = historyWindow(NOW, 12, '2026-10-28');
    expect(window.since.toISOString()).toBe('2026-11-02T00:00:00.000Z');
    // The day itself is still the day nothing earlier is counted from.
    expect(window.from?.toISOString()).toBe('2026-10-28T00:00:00.000Z');
  });

  it('changes nothing when the day is before the window begins', () => {
    const window = historyWindow(NOW, 12, '2026-01-05');
    expect(window.since.toISOString()).toBe(iso(MONDAY - 12 * WEEK));
  });

  it('has no whole week yet when the day is in the week now under way', () => {
    const window = historyWindow(NOW, 12, '2026-11-24');
    expect(window.wholeWeeks).toBe(0);
    expect(historyWindow(NOW, 12, '2026-11-02').wholeWeeks).toBe(3);
    expect(historyWindow(NOW, 12, null).wholeWeeks).toBe(12);
  });
});

describe('flow measures with a day to begin from', () => {
  const item = (key: string, steps: Array<[Stage, number]>): StageHistory => ({
    key,
    kind: 'slice',
    owningTeam: 'claims',
    transitions: steps.map(([stage, at]) => ({ stage, at: iso(at) })),
  });
  const slices = Array.from({ length: 6 }, (_, index) =>
    item(`S-${index}`, [
      ['committed', MONDAY - (30 - index) * DAY],
      ['planning', MONDAY - (28 - index) * DAY],
      ['in-build', MONDAY - (27 - index) * DAY],
      ['proved', MONDAY - (20 - index) * DAY],
    ]),
  );
  const input = (notBefore?: Date): FlowInput => ({
    history: slices,
    since: new Date(MONDAY - 6 * WEEK),
    now: NOW,
    limits: {},
    countBy: 'slice',
    defectsRead: true,
    ...(notBefore ? { notBefore } : {}),
  });

  it('counts a slice whose clock began before the day in cycle time when no day is set', () => {
    expect(flowMeasures(input()).cycleTime.planningToTeamDone.n).toBe(6);
  });

  it('leaves out a slice whose clock began before the day, and says how many', () => {
    // S-0 began planning 28 days before, S-1 27, S-2 26 ... the day is 26 days before: three begin before it.
    const made = flowMeasures(input(new Date(MONDAY - 26 * DAY)));
    expect(made.cycleTime.planningToTeamDone.n).toBe(4);
    const why = made.cycleTime.planningToTeamDone.why ?? '';
    expect(why).toMatch(/2 slices left out/);
    expect(why).toMatch(/reporting\.historyFrom/);
  });
});
