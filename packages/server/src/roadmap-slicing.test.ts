import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  ROADMAP_NEEDED_BY_NOTE,
  type RoadmapResponse,
  RoadmapResponseSchema,
  roadmapMarkdown,
  roadmapSvg,
  SliceCardNoteSchema,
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

test('a needed-by date earlier than a Now slice’s likely date is pointed out in plain words, in the API, the Markdown and the picture', async () => {
  const dated = await setup({}, { reporting: true }).roadmap();
  const late = dated.now.slices.find((slice) => slice.forecast?.likelyBy);
  const fine = dated.now.slices.find((slice) => slice.forecast?.likelyBy && slice.key !== late?.key);
  if (!late?.forecast?.likelyBy || !fine?.forecast?.likelyBy)
    throw new Error('the sample forecasts two slices');
  const dayBefore = (day: string) =>
    new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const { roadmap, app } = setup(
    {
      [late.key]: { neededBy: { name: 'Pilot start', date: dayBefore(late.forecast.likelyBy) } },
      // Needed on the very day it is likely: not earlier, so nothing is said.
      [fine.key]: { neededBy: { name: 'Public launch', date: fine.forecast.likelyBy } },
    },
    { reporting: true },
  );
  const drawn = await roadmap();
  const said = drawn.now.slices.find((slice) => slice.key === late.key)?.neededByLate;
  expect(said).toMatch(
    /^needed by \d{1,2} [A-Z][a-z]{2}( \d{4})? for Pilot start; likely by \d{1,2} [A-Z][a-z]{2}( \d{4})?$/,
  );
  expect(drawn.now.slices.find((slice) => slice.key === fine.key)?.neededByLate).toBeUndefined();
  expect(roadmapMarkdown(drawn)).toContain(`Later than needed: ${said}`);
  expect(roadmapSvg(drawn)).toContain('Later than needed: needed by');
  // The Upstream board says the same of the same slice, in the same words, and names nobody.
  const cards = (await (await app.request(`/api/slice-cards?keys=${late.key},${fine.key}`)).json()) as {
    late: Record<string, string>;
  };
  expect(cards.late).toEqual({ [late.key]: said });
  expect(JSON.stringify(cards)).not.toContain('Dana');
  // So does the slice's own page.
  const page = (await (await app.request(`/api/slices/${late.key}/card`)).json()) as { late: string };
  expect(page.late).toBe(said);
  // Next has no dates, so nothing is said of a slice there.
  expect(drawn.next.slices.every((slice) => slice.neededByLate === undefined)).toBe(true);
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
