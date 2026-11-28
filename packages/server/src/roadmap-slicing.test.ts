import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  neededByAgainstForecast,
  ROADMAP_NEEDED_BY_NOTE,
  type RoadmapResponse,
  RoadmapResponseSchema,
  type RoadmapSlice,
  roadmapDatesWords,
  roadmapMarkdown,
  roadmapSvg,
  SliceCardNoteSchema,
  SliceCardResponseSchema,
  SliceCardsResponseSchema,
  sliceCardNoteLines,
} from '@rangefinder-dev/core';
import { structuredNoteText, type Tracker } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

const noteText = (held: unknown): string => {
  const note = SliceCardNoteSchema.parse(held);
  const words = sliceCardNoteLines(note);
  return structuredNoteText(words.summary, note, words.more);
};

/** The roadmap of the sample, with slice cards of the test's own beside what the sample holds. */
function setup(
  cards: Record<string, Record<string, unknown>>,
  options: { reporting?: boolean; tracker?: (tracker: Tracker) => Tracker } = {},
) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, reporting: options.reporting === true },
  });
  let deps: Deps = compose(config, {});
  const inner = deps.tracker;
  const card = (key: string) =>
    cards[key]
      ? {
          text: noteText({
            version: 1,
            sliceKey: key,
            by: 'Dana Secret',
            at: '2026-11-20T09:00:00.000Z',
            ...cards[key],
          }),
          by: 'Rangefinder',
        }
      : null;
  const asked: string[] = [];
  const tracker = new Proxy(inner, {
    get(target, name) {
      if (name === 'getNote') {
        return async (key: string, marker: string) =>
          marker === 'slice-card' ? card(key) : target.getNote(key, marker);
      }
      if (name === 'getNotes') {
        return async (key: string, markers: readonly string[]) => {
          asked.push(key);
          const held = await target.getNotes?.(
            key,
            markers.filter((marker) => marker !== 'slice-card'),
          );
          return { ...held, ...(markers.includes('slice-card') ? { 'slice-card': card(key) } : {}) };
        };
      }
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  deps = { ...deps, tracker: options.tracker ? options.tracker(tracker) : tracker };
  const app = createApp(deps, { logError: () => undefined });
  const roadmap = async (query = ''): Promise<RoadmapResponse> => {
    const res = await app.request(`/api/roadmap${query}`);
    expect(res.status).toBe(200);
    return RoadmapResponseSchema.parse(await res.json());
  };
  return { app, deps, roadmap, asked };
}
const shown = (drawn: RoadmapResponse) => [...drawn.now.slices, ...drawn.next.slices];
const PILOT = { name: 'Pilot start', date: '2027-03-01' };

test('with no needed-by point recorded the roadmap says so, as before', async () => {
  const drawn = await setup({ 'CLAIM-3': { tier: 'must-have' } }).roadmap();
  expect(drawn.neededByNote).toBe(ROADMAP_NEEDED_BY_NOTE);
  expect(shown(drawn).every((slice) => slice.neededBy === undefined)).toBe(true);
});

test('a slice in Now or Next carries the needed-by point of its slice card; the line saying none is recorded goes; nobody is named', async () => {
  // Two slices of one team, so that the team's own roadmap shows them too.
  const blank = await setup({}).roadmap('?team=claims');
  const [first] = blank.now.slices;
  const [waiting] = blank.next.slices;
  if (!first || !waiting) throw new Error('the sample has slices of claims in Now and Next');
  const { roadmap, app } = setup({
    [first.key]: { tier: 'must-have', neededBy: PILOT },
    [waiting.key]: { neededBy: { name: 'Renewal season', date: '2027-06-01' } },
  });
  const drawn = await roadmap();
  expect(drawn.neededByNote).toBeNull();
  expect(drawn.now.slices.find((slice) => slice.key === first.key)?.neededBy).toEqual(PILOT);
  expect(drawn.next.slices.find((slice) => slice.key === waiting.key)?.neededBy).toEqual({
    name: 'Renewal season',
    date: '2027-06-01',
  });
  expect(shown(drawn).filter((slice) => slice.neededBy !== undefined)).toHaveLength(2);
  expect(JSON.stringify(drawn)).not.toMatch(/Dana|must-have/);
  const markdown = await (await app.request('/api/roadmap.md')).text();
  expect(markdown).toContain('Needed by 1 Mar 2027: Pilot start');
  expect(markdown).not.toContain(ROADMAP_NEEDED_BY_NOTE);
  expect(roadmapSvg(drawn)).toContain('Needed by 1 Jun 2027: Renewal season');
  // The same for one team.
  expect((await roadmap('?team=claims')).neededByNote).toBeNull();
});

test('each ticket’s notes are read once for the why and the card together, and for at most 30 slices; the rest are counted', async () => {
  const { roadmap, asked } = setup({});
  const drawn = await roadmap();
  expect(asked).toEqual(
    shown(drawn)
      .map((slice) => slice.key)
      .slice(0, 30),
  );
  expect(new Set(asked).size).toBe(asked.length);
  expect(drawn.problems.some((problem) => problem.code === 'notes_not_read')).toBe(false);
});

test('on a team’s roadmap a needed-by point is held against that slice’s own range: late, at risk, past, or not to be compared; the Upstream board says the same', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const dated = await setup({}, { reporting: true }).roadmap('?team=claims');
  const [first, second] = dated.now.slices.filter((slice) => slice.forecast?.likelyBy);
  const waiting = dated.next.slices[0];
  if (!first?.forecast?.likelyBy || !second?.forecast?.likelyBy || !waiting)
    throw new Error('the sample forecasts two slices of claims and has one waiting');
  const dayBefore = (day: string) =>
    new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const cards = {
    [first.key]: { neededBy: { name: 'Pilot start', date: dayBefore(first.forecast.likelyBy) } },
    // Needed on the very day it is likely: not late, and not safe unless both dates are that day.
    [second.key]: { neededBy: { name: 'Public launch', date: second.forecast.likelyBy } },
    // Not being built yet, so there is no forecast to hold it against.
    [waiting.key]: { neededBy: { name: 'Renewal season', date: '2099-06-01' } },
  };
  const { roadmap, app } = setup(cards, { reporting: true });
  const drawn = await roadmap('?team=claims');
  const saidOf = (key: string) =>
    [...drawn.now.slices, ...drawn.next.slices].find((slice) => slice.key === key)?.neededBySaid;
  // Exactly what the rule gives for the range the row itself shows.
  expect(saidOf(first.key)).toBe(
    neededByAgainstForecast(cards[first.key]?.neededBy as never, first.forecast, today)?.words,
  );
  expect(saidOf(first.key)).toMatch(/^late: needed by .+ for Pilot start; likely by .+$/);
  expect(saidOf(second.key)).toBe(
    neededByAgainstForecast(cards[second.key]?.neededBy as never, second.forecast, today)?.words,
  );
  if (second.forecast.safelyBy !== second.forecast.likelyBy) expect(saidOf(second.key)).toMatch(/^at risk: /);
  expect(saidOf(waiting.key)).toBe(
    'needed by 1 Jun 2099 for Renewal season; there is no forecast to compare it with',
  );
  const markdown = roadmapMarkdown(drawn);
  expect(markdown).toContain(`Late: ${(saidOf(first.key) ?? '').slice('late: '.length)}`);
  expect(markdown).toContain(
    'Needed by 1 Jun 2099 for Renewal season; there is no forecast to compare it with',
  );
  expect(roadmapSvg(drawn)).toContain('Late: needed by');
  expect(markdown).not.toContain('Later than needed');

  // The Upstream board, for the same team: the same words, which slices to look at, and nobody named.
  const board = SliceCardsResponseSchema.parse(
    await (
      await app.request(`/api/slice-cards?keys=${first.key},${second.key},${waiting.key}&team=claims`)
    ).json(),
  );
  expect(board.neededBySaid[first.key]).toBe(saidOf(first.key));
  expect(board.neededBySaid[second.key]).toBe(saidOf(second.key));
  expect(board.neededBySaid[waiting.key]).toBe(saidOf(waiting.key));
  expect(board.atRisk).toContain(first.key);
  expect(board.atRisk).not.toContain(waiting.key);
  expect(JSON.stringify(board)).not.toContain('Dana');
});

test('the slice’s page and the roadmap of every team hold a needed-by point against the slice’s own team’s forecast, and say whose it is: never one answer there and another on the team’s roadmap', async () => {
  const today = new Date().toISOString().slice(0, 10);
  const dated = await setup({}, { reporting: true }).roadmap('?team=claims');
  const first = dated.now.slices.find((slice) => slice.forecast?.likelyBy);
  if (!first?.forecast?.likelyBy) throw new Error('the sample forecasts a slice of claims');
  // Needed on the day the team's own forecast says is safe: on the team's roadmap nothing is said.
  const safe = first.forecast.safelyBy ?? first.forecast.likelyBy;
  const { roadmap, app } = setup(
    { [first.key]: { neededBy: { name: 'Pilot start', date: safe } } },
    { reporting: true },
  );
  const team = await roadmap('?team=claims');
  const expected =
    neededByAgainstForecast({ name: 'Pilot start', date: safe }, first.forecast, today, 'claims')?.words ??
    null;
  expect(team.now.slices.find((slice) => slice.key === first.key)?.neededBySaid ?? null).toBe(
    neededByAgainstForecast({ name: 'Pilot start', date: safe }, first.forecast, today)?.words ?? null,
  );
  // Every team together is forecast apart, with other dates: the comparison is still the team's own.
  const every = await roadmap();
  expect(every.now.slices.find((slice) => slice.key === first.key)?.neededBySaid ?? null).toBe(expected);
  const page = SliceCardResponseSchema.parse(
    await (await app.request(`/api/slices/${first.key}/card`)).json(),
  );
  expect(page.neededBySaid).toBe(expected);
  const board = SliceCardsResponseSchema.parse(
    await (await app.request(`/api/slice-cards?keys=${first.key}`)).json(),
  );
  expect(board.neededBySaid[first.key] ?? null).toBe(expected);

  // And one needed before the team's likely date is late in all four places, in the team's words.
  const dayBefore = new Date(Date.parse(`${first.forecast.likelyBy}T00:00:00Z`) - 86_400_000)
    .toISOString()
    .slice(0, 10);
  const late = setup(
    { [first.key]: { neededBy: { name: 'Pilot start', date: dayBefore } } },
    { reporting: true },
  );
  const words = neededByAgainstForecast(
    { name: 'Pilot start', date: dayBefore },
    first.forecast,
    today,
    'claims',
  )?.words;
  expect(words).toMatch(/^late: .+ \(the claims team’s forecast\)$/);
  expect((await late.roadmap()).now.slices.find((slice) => slice.key === first.key)?.neededBySaid).toBe(
    words,
  );
  const latePage = SliceCardResponseSchema.parse(
    await (await late.app.request(`/api/slices/${first.key}/card`)).json(),
  );
  expect(latePage.neededBySaid).toBe(words);
});

test('with Reporting off a needed-by point is said with its date and that it cannot be compared; one already past says so', async () => {
  const blank = await setup({}).roadmap();
  const first = blank.now.slices[0];
  const second = blank.now.slices[1];
  if (!first || !second) throw new Error('the sample has two slices in Now');
  const { roadmap } = setup({
    [first.key]: { neededBy: { name: 'Pilot start', date: '2099-03-01' } },
    [second.key]: { neededBy: { name: 'Public launch', date: '2020-01-01' } },
  });
  const drawn = await roadmap();
  expect(drawn.now.slices.find((slice) => slice.key === first.key)?.neededBySaid).toBe(
    'needed by 1 Mar 2099 for Pilot start; there is no forecast to compare it with',
  );
  expect(drawn.now.slices.find((slice) => slice.key === second.key)?.neededBySaid).toBe(
    'needed by 1 Jan 2020 for Public launch, which has passed',
  );
});

test('a card that cannot be read, or a tracker that fails on it, leaves the needed-by point out and the roadmap still draws', async () => {
  const failing = setup(
    {},
    {
      tracker: (tracker) =>
        new Proxy(tracker, {
          get(target, name) {
            if (name === 'getNotes') return undefined;
            if (name === 'getNote') {
              return async (key: string, marker: string) => {
                if (marker === 'slice-card') return { text: 'Typed over.\n{"version":9}', by: 'x' };
                return target.getNote(key, marker);
              };
            }
            const value = Reflect.get(target, name, target) as unknown;
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }),
    },
  );
  const drawn = await failing.roadmap();
  expect(drawn.now.slices.length).toBeGreaterThan(3);
  expect(drawn.neededByNote).toBe(ROADMAP_NEEDED_BY_NOTE);
  // The why of the sample is still there: one note that does not read costs the other nothing.
  expect(shown(drawn).some((slice) => slice.why !== undefined)).toBe(true);
});

test('on the roadmap of every team a Now row has one forecast, the slice’s own team’s, and says whose: the range and the needed-by line never disagree', async () => {
  const claims = await setup({}, { reporting: true }).roadmap('?team=claims');
  const first = claims.now.slices.find((slice) => slice.forecast?.likelyBy);
  if (!first?.forecast?.likelyBy) throw new Error('the sample forecasts a slice of claims');
  const safe = first.forecast.safelyBy ?? first.forecast.likelyBy;
  const { roadmap, app } = setup(
    { [first.key]: { neededBy: { name: 'Pilot start', date: first.forecast.likelyBy } } },
    { reporting: true },
  );
  const every = await roadmap();
  const row = every.now.slices.find((slice) => slice.key === first.key);
  // The range the row shows is the team's own, as on the team's roadmap, and is named.
  expect(row?.forecast).toEqual(first.forecast);
  expect(row?.forecastOf).toBe('claims');
  expect(roadmapDatesWords(row as RoadmapSlice, every.drawnAt)).toMatch(/ \(the claims team’s forecast\)$/);
  // Every date the needed-by line names is one the row's own range holds.
  if (safe !== first.forecast.likelyBy) expect(row?.neededBySaid).toMatch(/^at risk: /);
  // Every forecast on the page of every team says whose it is; a team's own page says nothing more.
  for (const slice of every.now.slices) {
    if (slice.forecast) expect(slice.forecastOf === null || typeof slice.forecastOf === 'string').toBe(true);
  }
  expect(claims.now.slices.every((slice) => slice.forecastOf === undefined)).toBe(true);
  const markdown = await (await app.request('/api/roadmap.md')).text();
  expect(markdown).toMatch(/the claims team’s forecast/);
});
