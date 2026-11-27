import {
  flowMeasures,
  forecast,
  historySince,
  isReleased,
  MAX_HISTORY_WEEKS,
  StageHistorySchema,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, it } from 'vitest';
import { InMemoryTracker } from './memory-tracker.js';
import { SAMPLE_TODAY, sampleData } from './sample-data.js';

const WEEK = 7 * 24 * 60 * 60 * 1000;
const now = new Date(SAMPLE_TODAY + 9 * 60 * 60 * 1000);
const since = historySince(now, 12);
const tracker = (seed = sampleData()) => new InMemoryTracker(seed, { now: () => now.getTime() });
const limits = { ready: 6, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 };

describe('the sample history', () => {
  it('gives every slice and defect of the sample a history that ends where it stands now', async () => {
    const seed = sampleData();
    const { items, notes } = await tracker(seed).stageHistory({}, { since });
    expect(notes).toEqual([]);
    for (const item of items) expect(() => StageHistorySchema.parse(item)).not.toThrow();
    const byKey = new Map(items.map((item) => [item.key, item]));
    for (const slice of seed.slices) {
      expect(byKey.get(slice.key)?.transitions.at(-1)?.stage, slice.key).toBe(slice.stage);
      // A spike or enabling work is carried as its own kind; every other is a slice.
      expect(byKey.get(slice.key)?.kind).toBe(slice.kind ?? 'slice');
    }
    for (const defect of seed.defects ?? []) {
      expect(byKey.get(defect.key)?.transitions.at(-1)?.stage, defect.key).toBe(defect.stage);
      expect(byKey.get(defect.key)?.kind).toBe('defect');
    }
    // In key order, numbers as numbers, and each key once.
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
    expect(items.findIndex((i) => i.key === 'CLAIM-2')).toBeLessThan(
      items.findIndex((i) => i.key === 'CLAIM-20'),
    );
    // Each history is in order of time, and nothing in it is after the day the sample was written.
    for (const item of items) {
      const times = item.transitions.map((one) => Date.parse(one.at));
      expect([...times].sort((a, b) => a - b)).toEqual(times);
      expect(Math.max(...times)).toBeLessThanOrEqual(SAMPLE_TODAY);
    }
  });

  it('is twelve believable weeks: enough for every measure to have a figure', async () => {
    const { items } = await tracker().stageHistory({}, { since });
    const flow = flowMeasures({ history: items, since, now, limits, countBy: 'slice', defectsRead: true });
    expect(flow.historyWeeks).toBe(12);
    expect(flow.throughput.released.weeks.every((n) => n !== null)).toBe(true);
    expect(flow.throughput.released.total).toBeGreaterThanOrEqual(12);
    expect(flow.cycleTime.committedToReleased.why).toBeNull();
    expect(flow.cycleTime.buildToTeamDone.why).toBeNull();
    expect(flow.rework.defectsRaised.total).toBeGreaterThan(0);
    expect(flow.rework.wentBackwards.count).toBeGreaterThan(0);
    expect(flow.trends.every((trend) => trend.word !== 'n/a')).toBe(true);
    const made = forecast({ weekly: flow.throughput.released.weeks as number[], count: 5, from: now });
    expect(made.why).toBeNull();
  });

  it('follows the day the demo is run on', async () => {
    const later = new Date(SAMPLE_TODAY + 10 * WEEK);
    const moved = new InMemoryTracker(sampleData(later), { now: () => later.getTime() });
    const { items } = await moved.stageHistory({}, { since: historySince(later, 12) });
    const flow = flowMeasures({
      history: items,
      since: historySince(later, 12),
      now: later,
      limits,
      countBy: 'slice',
      defectsRead: true,
    });
    expect(flow.historyWeeks).toBe(12);
    expect(flow.throughput.released.total).toBeGreaterThanOrEqual(12);
  });

  it('goes with the release sample and the grouped slice when they are asked for', async () => {
    const { items } = await tracker(
      sampleData(undefined, { release: true, groupedSlice: true }),
    ).stageHistory({}, { since });
    expect(items.find((item) => item.key === 'CLAIM-1')?.transitions.at(-1)?.stage).toBe(
      'in-release-testing',
    );
    const grouped = items.find((item) => item.key === 'CLAIM-30');
    expect(grouped?.transitions.at(-1)?.stage).toBe('ready');
    // The web story is ahead of the others: the slice started when it did.
    expect(Object.keys(grouped?.firstEntered ?? {})).toContain('in-review');
  });
});

describe('the in-memory tracker reading history', () => {
  it('gives one team its own slices and defects, and no defect that nobody owns', async () => {
    const { items } = await tracker().stageHistory({ owningTeam: 'claims' }, { since });
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((item) => item.owningTeam === 'claims')).toBe(true);
    const everyone = await tracker().stageHistory({}, { since });
    expect(everyone.items.some((item) => item.key === 'CLAIM-71' && item.owningTeam === null)).toBe(true);
  });

  it('never reads further back than the most weeks allowed, and says what it read from', async () => {
    const list = await tracker().stageHistory({}, { since: new Date(0) });
    expect(Date.parse(list.since)).toBe(historySince(now, MAX_HISTORY_WEEKS).getTime());
  });

  it('leaves out what was released before the window, and keeps what is still in flight', async () => {
    const short = await tracker().stageHistory({}, { since: historySince(now, 1) });
    const keys = short.items.map((item) => item.key);
    expect(keys).toContain('QUOTE-6');
    expect(keys).toContain('RENEW-4');
    expect(keys).not.toContain('QUOTE-1');
    for (const item of short.items) {
      const last = item.transitions.at(-1);
      const recent = item.transitions.some((one) => Date.parse(one.at) >= Date.parse(short.since));
      expect(recent || (last !== undefined && !isReleased(last.stage))).toBe(true);
    }
  });

  it('adds where a ticket stands now when that is past the last thing its history says', async () => {
    const seed = sampleData();
    const slice = seed.slices.find((one) => one.key === 'CLAIM-2');
    if (!slice) throw new Error('no CLAIM-2');
    slice.stage = 'in-build';
    slice.updatedAt = new Date(SAMPLE_TODAY + 60 * 60 * 1000).toISOString();
    const { items } = await tracker(seed).stageHistory({}, { since });
    expect(items.find((item) => item.key === 'CLAIM-2')?.transitions.at(-1)).toEqual({
      stage: 'in-build',
      at: slice.updatedAt,
    });
  });

  it('says so for a ticket with no recorded history, and marks its beginning as not known', async () => {
    const seed = sampleData();
    seed.history = [];
    const { items, notes } = await tracker(seed).stageHistory({}, { since });
    expect(items.every((item) => item.partial === true && item.transitions.length === 1)).toBe(true);
    expect(notes.join(' ')).toMatch(/no recorded history/);
  });

  it('says by its seed whether it reads defects: a seed with no list of them reads none', async () => {
    expect(tracker().readsDefects()).toBe(true);
    expect((await tracker().stageHistory({}, { since })).defectsRead).toBe(true);
    const seed = sampleData();
    seed.defects = undefined;
    seed.history = seed.history?.filter((item) => item.kind !== 'defect');
    expect(tracker(seed).readsDefects()).toBe(false);
    expect((await tracker(seed).stageHistory({}, { since })).defectsRead).toBe(false);
  });

  it('fails as a real tracker would during an outage', async () => {
    const memory = tracker();
    memory.failNextCall();
    await expect(memory.stageHistory({}, { since })).rejects.toBeInstanceOf(PortUnavailableError);
  });

  it('carries nothing but keys, kinds, teams, stages and times', async () => {
    const { items } = await tracker().stageHistory({}, { since });
    const fields = new Set(items.flatMap((item) => Object.keys(item)));
    expect([...fields].sort()).toEqual(
      ['firstEntered', 'key', 'kind', 'owningTeam', 'partial', 'transitions'].filter((f) => fields.has(f)),
    );
  });
});
