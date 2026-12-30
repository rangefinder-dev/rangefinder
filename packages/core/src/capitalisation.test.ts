import { describe, expect, it } from 'vitest';
import { capitalisation, capitalisationText } from './capitalisation.js';
import type { StageHistory } from './flow.js';

const item = (
  key: string,
  kind: StageHistory['kind'],
  steps: Array<[string, string]>,
  extra: Partial<StageHistory> = {},
): StageHistory =>
  ({
    key,
    kind,
    owningTeam: 'claims',
    transitions: steps.map(([stage, at]) => ({ stage, at })),
    ...extra,
  }) as StageHistory;

const FROM = new Date('2026-11-02T00:00:00.000Z');
const TO = new Date('2026-11-16T00:00:00.000Z');
const features: Record<string, string> = { 'A-1': 'A', 'A-2': 'A', 'B-1': 'B' };
const run = (history: StageHistory[]) =>
  capitalisation({ history, featureOf: (key) => features[key], from: FROM, to: TO });

describe('capitalisation by slice', () => {
  const history = [
    // 4 days in build, then proved: 4 days.
    item('A-1', 'slice', [
      ['committed', '2026-10-01T00:00:00.000Z'],
      ['in-build', '2026-11-03T00:00:00.000Z'],
      ['proved', '2026-11-07T00:00:00.000Z'],
    ]),
    // In build before the window: only the days inside count (2 to 16 Nov = 14 days).
    item('B-1', 'slice', [['in-build', '2026-10-01T00:00:00.000Z']]),
    item('D-1', 'defect', [
      ['in-build', '2026-11-10T00:00:00.000Z'],
      ['proved', '2026-11-12T00:00:00.000Z'],
    ]),
    item('T-1', 'task', [['in-build', '2026-11-03T00:00:00.000Z']]),
    item('A-2', 'slice', [['committed', '2026-11-03T00:00:00.000Z']]),
  ];

  it('counts days from Planning to In testing, within the window, and shares them out', () => {
    const r = run(history);
    expect(r.totalDays).toBe(20);
    expect(r.items.map((i) => [i.key, i.days, i.share])).toEqual([
      ['B-1', 14, 70],
      ['A-1', 4, 20],
      ['D-1', 2, 10],
    ]);
    expect(r.items.find((i) => i.key === 'A-1')?.featureKey).toBe('A');
    expect(r.kinds.map((k) => [k.kind, k.days, k.share])).toEqual([
      ['slice', 18, 90],
      ['defect', 2, 10],
    ]);
    expect(r.features.map((f) => [f.featureKey, f.days])).toEqual([
      ['B', 14],
      ['A', 4],
      [null, 2],
    ]);
  });

  it('leaves tasks out, says defects are not split by type, and gives advice and no person', () => {
    const r = run(history);
    expect(r.items.some((i) => i.key === 'T-1')).toBe(false);
    expect(r.notes.join(' ')).toContain('not split by type');
    expect(r.advice.join(' ')).toContain('does not say what may be capitalised');
    expect(JSON.stringify(r)).not.toMatch(/by:|person":/);
  });

  it('says n/a, never nought, when nothing was in progress, and is the same in any order', () => {
    const none = run([item('A-2', 'slice', [['committed', '2026-11-03T00:00:00.000Z']])]);
    expect(none.totalDays).toBeNull();
    expect(none.notes[0]).toMatch(/^n\/a/);
    expect(capitalisationText(none).join('\n')).toContain('n/a');
    expect(run([...history].reverse())).toEqual(run(history));
  });

  it('bounds the list and counts the rest', () => {
    const many = Array.from({ length: 55 }, (_, i) =>
      item(`S-${String(i).padStart(2, '0')}`, 'slice', [
        ['in-build', '2026-11-03T00:00:00.000Z'],
        ['proved', `2026-11-${String(4 + (i % 8)).padStart(2, '0')}T00:00:00.000Z`],
      ]),
    );
    const r = run(many);
    expect(r.items).toHaveLength(50);
    expect(r.itemsMore).toBe(5);
    expect(capitalisationText(r).join('\n')).toContain('and 5 more');
  });
});
