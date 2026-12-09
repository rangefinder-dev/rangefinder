import { describe, expect, it } from 'vitest';
import { ForecastSchema, forecast, SMALL_SAMPLE_SLICES } from './flow.js';
import { SMALL_SAMPLE_PROVED } from './release-forecast.js';

const now = new Date('2026-11-25T09:00:00.000Z');

describe('a forecast says when it rests on a small sample', () => {
  it('is a small sample with fewer slices released than the least, however many weeks', () => {
    const made = forecast({ weekly: [1, 0, 1, 0, 0, 1, 0, 1], count: 2, from: now });
    expect(made.why).toBeNull();
    expect(made.released).toBe(4);
    expect(made.smallSample).toBe(true);
    expect(ForecastSchema.safeParse(made).success).toBe(true);
  });

  it('is not one with as many as the least', () => {
    const made = forecast({ weekly: [2, 1, 2, 1, 2, 2], count: 2, from: now });
    expect(made.released).toBe(SMALL_SAMPLE_SLICES);
    expect(made.smallSample).toBe(false);
  });

  it('leaves the word out where there is no forecast: n/a already says why', () => {
    const made = forecast({ weekly: [1, 1], count: 2, from: now });
    expect(made.why).toMatch(/^n\/a/);
    expect(made.smallSample).toBeUndefined();
  });

  it('is the same least the pooled forecast of a release uses', () => {
    expect(SMALL_SAMPLE_SLICES).toBe(SMALL_SAMPLE_PROVED);
  });

  it('still reads a forecast made before the word existed', () => {
    const { smallSample: _gone, ...old } = forecast({ weekly: [2, 2, 2, 2, 2, 2], count: 1, from: now });
    expect(ForecastSchema.safeParse(old).success).toBe(true);
  });
});
