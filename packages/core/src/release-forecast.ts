import { z } from 'zod';
import { FORECAST_HORIZON_WEEKS, forecast, SMALL_SAMPLE_SLICES } from './flow.js';
import { roadmapRangeWords } from './roadmap.js';
import { type NeededByState, neededByAgainstForecast } from './slicing.js';
import { isTeamDone, type Stage } from './stage.js';

/**
 * A release's needed-by point and its forecast. The needed-by point belongs to the RELEASE: a
 * slice takes its own from the release that holds it. The forecast counts the release's slices
 * that are not yet proved against the weekly proved rate of the teams that own them, pooled, and
 * says whose rate it is and how little it rests on. It never decides: where the release is late
 * it names what could be done as a question for the sponsor, and moves nothing.
 */

/** A needed-by point as a slice is held against it: its name, its day and where it came from. */
export interface NeededByPoint {
  name: string;
  date: string;
  /** `release`: from the release that holds the slice. `card`: from the slice's own card. */
  source: 'release' | 'card';
}

/**
 * The needed-by point a slice is held against. A release's is used wherever the slice has one;
 * otherwise the slice's own card, as before. Where the card's is EARLIER than its release's, that
 * is said as an exception ("earlier than its release"): advice only, and the release's date is
 * the one used. A card's that is not earlier says nothing: the card still shows it as written.
 */
export function neededByOfSlice(input: {
  card: { name: string; date: string } | null;
  release: { release: string; name: string; date: string } | null;
}): { effective: NeededByPoint | null; exception: string | null } {
  const { card, release } = input;
  if (release === null) {
    return { effective: card === null ? null : { ...card, source: 'card' }, exception: null };
  }
  const effective: NeededByPoint = { name: release.name, date: release.date, source: 'release' };
  if (card !== null && card.date < release.date) {
    return {
      effective,
      exception: `Earlier than its release: the slice card says needed by ${card.date} for ${card.name}, and the release ${release.name} is needed by ${release.date}. The release\u2019s date is the one used; this is for people to settle.`,
    };
  }
  return { effective, exception: null };
}

/** Fewer proved slices than this in the weeks read, and a rate rests on a small sample. */
export const SMALL_SAMPLE_PROVED = SMALL_SAMPLE_SLICES;

export interface ReleaseForecastInput {
  releaseName: string;
  /** The release's needed-by day, or null. */
  neededBy: string | null;
  /** Each slice the release holds: where it stands, and the team that owns it. */
  slices: ReadonlyArray<{ stage: Stage; team: string | null }>;
  /** Each owning team's slices proved in each whole week of its history, oldest first. */
  weekly: ReadonlyArray<{ team: string; weeks: readonly number[] }>;
  now: Date;
}

export interface ReleaseForecastRead {
  total: number;
  /** Slices not yet proved. */
  remaining: number;
  /** The teams whose rates are pooled, by name. */
  whose: string[];
  /** Slices with no owning team: no rate is counted for them. */
  unowned: number;
  /** How many slices the pooled weeks hold: what the rate is made of. */
  provedInWindow: number;
  weeksOfHistory: number;
  smallSample: boolean;
  /** The range for the last slice to be proved. Null with nothing left, or no forecast. */
  range: { likelyBy: string; safelyBy: string | null } | null;
  /** The whole sentence, made from what was read. */
  words: string;
  /** The needed-by point held against the range, in the existing words. Null when nothing is to be pointed out. */
  against: { state: NeededByState; words: string } | null;
  /** For the sponsor, when the release is late, at risk or past its date. */
  question: string | null;
}

export const SPONSOR_QUESTION =
  'Is it worth moving the date, taking something out of this release, or putting more capacity on it? That is for the sponsor to decide; nothing here moves or decides it.';

const noun = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
const listOf = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** The weekly series of several teams added together, week by week from the latest back. */
function pooled(series: ReadonlyArray<readonly number[]>): number[] {
  const length = Math.max(0, ...series.map((one) => one.length));
  return Array.from({ length }, (_, back) =>
    series.reduce((sum, one) => sum + (one[one.length - length + back] ?? 0), 0),
  );
}

export function releaseForecast(input: ReleaseForecastInput): ReleaseForecastRead {
  const { slices } = input;
  const open = slices.filter((slice) => !isTeamDone(slice.stage));
  const owners = [...new Set(open.flatMap((slice) => (slice.team === null ? [] : [slice.team])))].sort();
  const unowned = open.filter((slice) => slice.team === null).length;
  const rates = input.weekly.filter((one) => owners.includes(one.team));
  const weekly = pooled(rates.map((one) => one.weeks));
  const provedInWindow = weekly.reduce((sum, n) => sum + n, 0);
  const smallSample = provedInWindow < SMALL_SAMPLE_PROVED;
  const base = {
    total: slices.length,
    remaining: open.length,
    whose: rates.map((one) => one.team).sort(),
    unowned,
    provedInWindow,
    weeksOfHistory: weekly.length,
    smallSample,
  };
  const today = input.now.toISOString().slice(0, 10);
  const point = input.neededBy === null ? null : { name: input.releaseName, date: input.neededBy };

  if (open.length === 0) {
    return {
      ...base,
      range: null,
      words: `Every slice of this release (${slices.length}) is proved: there is nothing left to forecast.`,
      against: null,
      question: null,
    };
  }
  const why = (reason: string): ReleaseForecastRead => {
    const against = point === null ? null : neededByAgainstForecast(point, null, today);
    return {
      ...base,
      range: null,
      words: `No forecast: ${reason}`,
      against,
      question: against === null ? null : SPONSOR_QUESTION,
    };
  };
  if (owners.length === 0) {
    return why(
      `${noun(open.length, 'slice')} not yet proved ${open.length === 1 ? 'has' : 'have'} no owning team, so there is no rate to count against.`,
    );
  }
  const made = forecast({
    weekly,
    count: open.length,
    from: input.now,
    horizonWeeks: FORECAST_HORIZON_WEEKS,
  });
  if (made.why !== null) {
    return why(made.why.replace(/^n\/a:\s*/, '').replace(/^(\w)/, (c) => c.toLowerCase()));
  }
  const last = made.items.at(-1);
  const range = last && last.p50 !== null ? { likelyBy: last.p50, safelyBy: last.p85 } : null;
  const teams = `${listOf(base.whose)} ${base.whose.length === 1 ? 'team' : 'teams'}`;
  const sample = `${noun(provedInWindow, 'slice')} proved in ${noun(weekly.length, 'week')}${smallSample ? '; small sample' : ''}`;
  const said =
    range === null
      ? `no date is likely within two years at this rate`
      : (roadmapRangeWords(range, input.now.toISOString()) ?? '');
  const own =
    unowned > 0
      ? ` ${noun(unowned, 'slice')} ${unowned === 1 ? 'has' : 'have'} no owning team: no rate is counted for ${unowned === 1 ? 'it' : 'them'}.`
      : '';
  const words = `Forecast from the pooled weekly proved rate of the ${teams} (${sample}) to prove the last ${open.length} of ${slices.length} slices: ${said}.${own}`;
  const against = point === null ? null : neededByAgainstForecast(point, range, today);
  return {
    ...base,
    range,
    words,
    against,
    question: against === null ? null : SPONSOR_QUESTION,
  };
}

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** A release's forecast as a page shows it: the sentence, and what it was made from. */
export const ReleaseForecastShownSchema = z.strictObject({
  total: z.number().int().min(0),
  remaining: z.number().int().min(0),
  whose: z.array(z.string().min(1).max(200)).max(50),
  unowned: z.number().int().min(0),
  provedInWindow: z.number().int().min(0),
  weeksOfHistory: z.number().int().min(0),
  smallSample: z.boolean(),
  range: z.strictObject({ likelyBy: Day, safelyBy: Day.nullable() }).nullable(),
  words: z.string().min(1).max(800),
  against: z
    .strictObject({
      state: z.enum(['late', 'at-risk', 'passed', 'not-compared']),
      words: z.string().min(1).max(400),
    })
    .nullable(),
  question: z.string().min(1).max(400).nullable(),
});
export type ReleaseForecastShown = z.infer<typeof ReleaseForecastShownSchema>;
