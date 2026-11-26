import { z } from 'zod';
import { type Modules, TrackerProblemSchema } from './contract.js';
import { compareRank } from './rank.js';
import { mdText } from './report.js';
import { type Feature, LinkUrlSchema } from './slice.js';
import { isInDelivery, isReleased, type Stage, stageIndex } from './stage.js';

/**
 * The roadmap (the book's chapter 5): "not a separate document. It is the ordered list and the
 * upstream board, redrawn for people who do not read boards." Three bands, drawn from the tracker
 * each time and never stored. A date appears only where something outside fixes it, or as a
 * forecast range; nothing here names a stage, a column, a person or a count of tasks.
 */

/** The most slices one band carries, and the most features. Past it the band is cut and says so. */
export const MAX_ROADMAP_ITEMS = 500;

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Title = z.string().max(300);
const Key = z.string().min(1).max(100);

export const RoadmapSliceSchema = z.strictObject({
  key: Key,
  /** Untrusted: a ticket's title. */
  title: Title,
  url: LinkUrlSchema.nullable(),
  /** The feature the slice is a version of, named beside it. Null for a slice with none. */
  feature: z.strictObject({ key: Key, title: Title }).nullable(),
  /**
   * Only in Now, and only where Reporting's forecast gave this slice one: the day half of the
   * trials had released it by, and the day 85 in a hundred had. Always shown together.
   */
  forecast: z.strictObject({ likelyBy: Day.nullable(), safelyBy: Day.nullable() }).optional(),
  /** A point outside the program that fixes a date. Nothing records one yet, so it is always absent today. */
  neededBy: z.strictObject({ name: z.string().min(1).max(200), date: Day }).optional(),
  /** Why the slice sits where it does. Nothing records one yet, so it is always absent today. */
  why: z.string().min(1).max(400).optional(),
});
export type RoadmapSlice = z.infer<typeof RoadmapSliceSchema>;

export const RoadmapFeatureSchema = z.strictObject({
  key: Key,
  title: Title,
  url: LinkUrlSchema.nullable(),
  /** The slices that exist for it and are not out: its only size. Never a guess. */
  slices: z.number().int().min(0),
  /** Its best-ranked slice. Null is a bare noun: the page points it out. */
  firstSlice: z.strictObject({ key: Key, title: Title }).nullable(),
});
export type RoadmapFeature = z.infer<typeof RoadmapFeatureSchema>;

export const RoadmapResponseSchema = z.strictObject({
  /** When this was drawn from the tracker. Nothing is kept: the next one is drawn again. */
  drawnAt: z.iso.datetime(),
  /** The team it was drawn for, or null for every team. */
  team: z.string().max(200).nullable(),
  /** `rank`: the tracker's order of priority. `key`: the tracker gave none. The note says what weakens it. */
  order: z.strictObject({ by: z.enum(['rank', 'key']), note: z.string().max(400).nullable() }),
  now: z.strictObject({
    slices: z.array(RoadmapSliceSchema).max(MAX_ROADMAP_ITEMS),
    /** Why some or all of the slices carry no dates, in one line. Null when every one has them. */
    datesNote: z.string().max(400).nullable(),
  }),
  next: z.strictObject({ slices: z.array(RoadmapSliceSchema).max(MAX_ROADMAP_ITEMS) }),
  later: z.strictObject({
    features: z.array(RoadmapFeatureSchema).max(MAX_ROADMAP_ITEMS),
    notes: z.array(z.string().max(400)).max(10),
  }),
  /** Says that needed-by points are not recorded. Null once any slice carries one. */
  neededByNote: z.string().max(400).nullable(),
  problems: z.array(TrackerProblemSchema).max(50),
});
export type RoadmapResponse = z.infer<typeof RoadmapResponseSchema>;

/** On with the boards unless `modules.roadmap` says otherwise. */
export function roadmapOn(modules: Modules): boolean {
  return modules.roadmap ?? modules.boardSummary;
}

export const ROADMAP_SHARE_LINE = 'Check with whoever owns priority before sharing.';
export const ROADMAP_BARE_NOUN =
  'Nothing goes on the roadmap as a bare noun: this feature has no first slice';
export const ROADMAP_NEEDED_BY_NOTE =
  'Needed-by points are not recorded yet, so no date here is fixed by anything outside the program.';
export const ROADMAP_NO_ORDER =
  'The tracker gave no order of priority, so this list is in the order the Upstream board falls back to, which is not an order of priority.';

/** The three bands, in the order they are read: a plain heading, and one line saying what it holds. */
export const ROADMAP_BANDS = {
  now: [
    'Now',
    'Being built now, most important first. The two dates are a range worked out from how fast work has gone out lately. They are not a promise.',
  ],
  next: ['Next', 'Agreed, and next in line when there is room, most important first. No dates.'],
  later: ['Later', 'Asked for. Nothing has been promised, and there are no dates.'],
} as const;
export const ROADMAP_EMPTY = {
  now: 'Nothing is being built now.',
  next: 'Nothing is agreed and waiting.',
  later: 'Nothing else has been asked for.',
} as const;

/** "3 slices so far", or "not sliced yet". The only size the roadmap gives a feature. */
export function roadmapSized(slices: number): string {
  return slices === 0 ? 'not sliced yet' : `${slices} ${slices === 1 ? 'slice' : 'slices'} so far`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "12 Dec", with the year only where it is not the year of `inYear`. Days are days in UTC. */
export function roadmapDay(day: string, inYear?: string): string {
  const [year, month, date] = day.slice(0, 10).split('-');
  const words = `${Number(date)} ${MONTHS[Number(month) - 1] ?? '?'}`;
  return inYear !== undefined && inYear.slice(0, 4) === year ? words : `${words} ${year}`;
}

/**
 * A forecast as words: the two dates together. Where they are the same day it says "by" once and
 * why, as Reporting does, and never prints one date twice as if it were a range. Null when there
 * is no date to give.
 */
export function roadmapRangeWords(
  forecast: { likelyBy: string | null; safelyBy: string | null } | undefined,
  drawnAt: string,
): string | null {
  if (!forecast || forecast.likelyBy === null) return null;
  const likely = roadmapDay(forecast.likelyBy, drawnAt);
  if (forecast.safelyBy === null) return `likely by ${likely}, with no safe date within two years`;
  if (forecast.safelyBy === forecast.likelyBy) {
    return `by ${likely} (the history was too regular to give a range)`;
  }
  return `likely by ${likely}, safely by ${roadmapDay(forecast.safelyBy, drawnAt)}`;
}

/** "Drawn on 26 Nov 2026 UTC. Team: claims." */
export function roadmapDrawnLine(
  roadmap: Pick<RoadmapResponse, 'drawnAt' | 'team'>,
  team = roadmap.team,
): string {
  return `Drawn on ${roadmapDay(roadmap.drawnAt)} UTC. ${team === null ? 'All teams.' : `Team: ${team}.`}`;
}

/** What a slice needs to be placed: nothing of who works on it or what its tasks are. */
export interface RoadmapSliceInput {
  key: string;
  title: string;
  stage: Stage;
  rank: string | null;
  featureKey: string | null;
  url: string | null;
}

export interface RoadmapBandsInput {
  /** The slices read for the team. Released and closed ones may be among them: they are left out. */
  slices: readonly RoadmapSliceInput[];
  featureByKey: ReadonlyMap<string, Feature>;
  /**
   * The features the tracker lists as not finished, each with how many slices it has in all (at any
   * stage, for any team). Null for a tracker that lists none: a feature with no slice is then
   * not known of.
   */
  listed: ReadonlyArray<{ feature: Feature; slices: number }> | null;
}

export interface RoadmapBands {
  order: RoadmapResponse['order'];
  now: RoadmapSlice[];
  next: RoadmapSlice[];
  later: RoadmapFeature[];
  /** Proposed slices that are under no feature of Later: their feature is already above, or they have none. */
  proposedElsewhere: number;
}

const byKey = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

/**
 * Where everything sits. Now: the slices in delivery. Next: those committed or being shaped. Each
 * in the tracker's rank across every feature. Later: the features whose open slices are all still
 * proposed, by their best-ranked slice, then those with no slice at all. A slice is in one band,
 * or counted under one feature of Later, or counted in `proposedElsewhere`: never two of these.
 */
export function roadmapBands(input: RoadmapBandsInput): RoadmapBands {
  const open = input.slices.filter((slice) => !isReleased(slice.stage));
  const ranked = open.some((slice) => slice.rank !== null);
  const inOrder = (a: RoadmapSliceInput, b: RoadmapSliceInput): number =>
    (ranked ? compareRank(a.rank, b.rank) : 0) || byKey(a.key, b.key);
  const shown = (slice: RoadmapSliceInput): RoadmapSlice => {
    const feature = slice.featureKey === null ? undefined : input.featureByKey.get(slice.featureKey);
    return {
      key: slice.key,
      title: slice.title,
      url: slice.url,
      feature:
        slice.featureKey === null
          ? null
          : { key: slice.featureKey, title: feature?.title || slice.featureKey },
    };
  };
  const from = stageIndex('being-sliced');
  const delivering = open.filter((slice) => isInDelivery(slice.stage)).sort(inOrder);
  const waiting = open
    .filter((slice) => !isInDelivery(slice.stage) && stageIndex(slice.stage) >= from)
    .sort(inOrder);
  const proposed = open.filter((slice) => stageIndex(slice.stage) < from);

  const underWay = new Set([...delivering, ...waiting].flatMap((slice) => slice.featureKey ?? []));
  const byFeature = new Map<string, RoadmapSliceInput[]>();
  let proposedElsewhere = 0;
  for (const slice of proposed) {
    if (slice.featureKey === null || underWay.has(slice.featureKey)) proposedElsewhere += 1;
    else byFeature.set(slice.featureKey, [...(byFeature.get(slice.featureKey) ?? []), slice]);
  }
  const later = [...byFeature.entries()]
    .map(([key, slices]) => ({ key, first: [...slices].sort(inOrder)[0] as RoadmapSliceInput, slices }))
    .sort((a, b) => (ranked ? compareRank(a.first.rank, b.first.rank) : 0) || byKey(a.key, b.key))
    .map(({ key, first, slices }): RoadmapFeature => {
      const feature = input.featureByKey.get(key);
      return {
        key,
        title: feature?.title || key,
        url: feature?.url ?? null,
        slices: slices.length,
        firstSlice: { key: first.key, title: first.title },
      };
    });
  // A feature with no slice at all has no rank to stand on: after the others, in key order.
  const bare = (input.listed ?? [])
    .filter(
      ({ feature, slices }) => slices === 0 && !byFeature.has(feature.key) && !underWay.has(feature.key),
    )
    .sort((a, b) => byKey(a.feature.key, b.feature.key))
    .map(
      ({ feature }): RoadmapFeature => ({
        key: feature.key,
        title: feature.title || feature.key,
        url: feature.url ?? null,
        slices: 0,
        firstSlice: null,
      }),
    );

  const unranked = [...delivering, ...waiting].filter((slice) => slice.rank === null).length;
  return {
    order: !ranked
      ? { by: 'key', note: open.length === 0 ? null : ROADMAP_NO_ORDER }
      : {
          by: 'rank',
          note:
            unranked === 0
              ? null
              : `${unranked} of these ${unranked === 1 ? 'has' : 'have'} no place in the order of priority and ${unranked === 1 ? 'comes' : 'come'} last.`,
        },
    now: delivering.map(shown),
    next: waiting.map(shown),
    later: [...later, ...bare],
    proposedElsewhere,
  };
}

/** What a copy to share may show beyond the page's own default. */
export interface RoadmapCopyOptions {
  /** Ticket keys beside each title. Off unless asked for: the roadmap is for people who do not read boards. */
  keys?: boolean;
}

/** The lines under a slice's title: its needed-by point and its why, each only when it has one. */
function sliceExtras(slice: RoadmapSlice): string[] {
  return [
    ...(slice.neededBy ? [`Needed by ${roadmapDay(slice.neededBy.date)}: ${slice.neededBy.name}`] : []),
    ...(slice.why ? [`Why here: ${slice.why}`] : []),
  ];
}

/** What stands above the bands, after the date and the line about sharing. */
function roadmapNotes(roadmap: RoadmapResponse): string[] {
  return [
    ...(roadmap.order.note === null ? [] : [roadmap.order.note]),
    ...(roadmap.neededByNote === null ? [] : [roadmap.neededByNote]),
  ];
}

/**
 * The roadmap as Markdown, to copy and share. Every piece of text from a ticket is escaped so that
 * it is only ever text, by the report's own rule. It carries no link at all.
 */
export function roadmapMarkdown(roadmap: RoadmapResponse, options: RoadmapCopyOptions = {}): string {
  const key = (value: string): string => (options.keys === true ? `${mdText(value)} ` : '');
  const out = [
    '# Roadmap',
    '',
    roadmapDrawnLine(roadmap, roadmap.team === null ? null : mdText(roadmap.team)),
    ROADMAP_SHARE_LINE,
    '',
  ];
  for (const note of roadmapNotes(roadmap)) out.push(mdText(note), '');
  if (roadmap.problems.length > 0) {
    out.push('This roadmap is incomplete:', '', ...roadmap.problems.map((p) => `- ${mdText(p.message)}`), '');
  }
  const slices = (list: readonly RoadmapSlice[]): void => {
    list.forEach((slice, at) => {
      const range = roadmapRangeWords(slice.forecast, roadmap.drawnAt);
      out.push(
        `${at + 1}. ${key(slice.key)}**${mdText(slice.title)}**${slice.feature ? ` (${mdText(slice.feature.title)})` : ''}${range === null ? '' : `: ${range}`}`,
        ...sliceExtras(slice).map((line) => `   - ${mdText(line)}`),
      );
    });
  };
  const band = (name: keyof typeof ROADMAP_BANDS, notes: readonly string[], empty: boolean): void => {
    out.push(`## ${ROADMAP_BANDS[name][0]}`, '', ROADMAP_BANDS[name][1], '');
    for (const note of notes) out.push(mdText(note), '');
    if (empty) out.push(ROADMAP_EMPTY[name], '');
  };
  band('now', roadmap.now.datesNote === null ? [] : [roadmap.now.datesNote], roadmap.now.slices.length === 0);
  slices(roadmap.now.slices);
  if (roadmap.now.slices.length > 0) out.push('');
  band('next', [], roadmap.next.slices.length === 0);
  slices(roadmap.next.slices);
  if (roadmap.next.slices.length > 0) out.push('');
  band('later', roadmap.later.notes, roadmap.later.features.length === 0);
  for (const feature of roadmap.later.features) {
    out.push(
      `- ${key(feature.key)}**${mdText(feature.title)}** (${roadmapSized(feature.slices)}). ${
        feature.firstSlice === null
          ? `${ROADMAP_BARE_NOUN}.`
          : `First slice: ${mdText(feature.firstSlice.title)}`
      }`,
    );
  }
  return `${out.join('\n').trimEnd()}\n`;
}

const xml = (text: string): string =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/** Breaks a line of words to at most `width` characters a line. A word longer than that is cut. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.replace(/\s+/g, ' ').trim().split(' ')) {
    let rest = word;
    while (Array.from(rest).length > width) {
      if (line !== '') lines.push(line);
      line = '';
      lines.push(Array.from(rest).slice(0, width).join(''));
      rest = Array.from(rest).slice(width).join('');
    }
    if (line === '') line = rest;
    else if (Array.from(line).length + 1 + Array.from(rest).length <= width) line += ` ${rest}`;
    else {
      lines.push(line);
      line = rest;
    }
  }
  if (line !== '') lines.push(line);
  return lines;
}

const SVG_WIDTH = 720;
const SVG_PAD = 28;

/**
 * The roadmap as a picture: one SVG, made from the same answer as the page, with the same words.
 * It holds only shapes and text. Nothing in it links anywhere or fetches anything, and every piece
 * of text from a ticket is escaped so that it is only ever text. Light on purpose: it is for
 * pasting into a document or a slide.
 */
export function roadmapSvg(roadmap: RoadmapResponse, options: RoadmapCopyOptions = {}): string {
  const body: string[] = [];
  let y = SVG_PAD;
  /** One paragraph: wrapped, drawn, and the pen moved below it. */
  const say = (
    text: string,
    style: { size: number; weight?: number; fill?: string; indent?: number; after?: number },
  ): void => {
    const indent = style.indent ?? 0;
    // A rough width for a proportional face: wide enough that no line runs off the picture.
    const chars = Math.max(12, Math.floor((SVG_WIDTH - 2 * SVG_PAD - indent) / (style.size * 0.56)));
    for (const line of wrap(text, chars)) {
      y += Math.round(style.size * 1.4);
      body.push(
        `<text x="${SVG_PAD + indent}" y="${y}" font-size="${style.size}" font-weight="${style.weight ?? 400}" fill="${style.fill ?? '#1c2530'}">${xml(line)}</text>`,
      );
    }
    y += style.after ?? 4;
  };
  const muted = '#51606f';
  const key = (value: string): string => (options.keys === true ? `${value} ` : '');
  const heading = (name: keyof typeof ROADMAP_BANDS, notes: readonly string[], empty: boolean): void => {
    y += 14;
    body.push(`<rect x="${SVG_PAD}" y="${y}" width="${SVG_WIDTH - 2 * SVG_PAD}" height="2" fill="#1c2530"/>`);
    y += 4;
    say(ROADMAP_BANDS[name][0], { size: 20, weight: 700 });
    say(ROADMAP_BANDS[name][1], { size: 13, fill: muted, after: 8 });
    for (const note of notes) say(note, { size: 13, fill: muted, after: 8 });
    if (empty) say(ROADMAP_EMPTY[name], { size: 14 });
  };
  const slices = (list: readonly RoadmapSlice[]): void => {
    list.forEach((slice, at) => {
      say(`${at + 1}. ${key(slice.key)}${slice.title}`, { size: 15, weight: 600, after: 0 });
      const range = roadmapRangeWords(slice.forecast, roadmap.drawnAt);
      const under = [...(slice.feature ? [slice.feature.title] : []), ...(range === null ? [] : [range])];
      if (under.length > 0) say(under.join(': '), { size: 13, fill: muted, indent: 22, after: 0 });
      for (const line of sliceExtras(slice)) say(line, { size: 13, indent: 22, after: 0 });
      y += 8;
    });
  };

  say('Roadmap', { size: 26, weight: 700, after: 2 });
  say(roadmapDrawnLine(roadmap), { size: 13, fill: muted, after: 0 });
  say(ROADMAP_SHARE_LINE, { size: 13, weight: 600, after: 6 });
  for (const note of roadmapNotes(roadmap)) say(note, { size: 13, fill: muted });
  if (roadmap.problems.length > 0) {
    say('This roadmap is incomplete:', { size: 13, weight: 600, after: 0 });
    for (const problem of roadmap.problems) say(problem.message, { size: 13, indent: 12, after: 0 });
  }
  heading(
    'now',
    roadmap.now.datesNote === null ? [] : [roadmap.now.datesNote],
    roadmap.now.slices.length === 0,
  );
  slices(roadmap.now.slices);
  heading('next', [], roadmap.next.slices.length === 0);
  slices(roadmap.next.slices);
  heading('later', roadmap.later.notes, roadmap.later.features.length === 0);
  for (const feature of roadmap.later.features) {
    say(`${key(feature.key)}${feature.title}`, { size: 15, weight: 600, after: 0 });
    say(
      feature.firstSlice === null
        ? `${roadmapSized(feature.slices)}. ${ROADMAP_BARE_NOUN}.`
        : `${roadmapSized(feature.slices)}. First slice: ${feature.firstSlice.title}`,
      { size: 13, fill: muted, indent: 22, after: 8 },
    );
  }
  const height = y + SVG_PAD;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SVG_WIDTH}" height="${height}" viewBox="0 0 ${SVG_WIDTH} ${height}" font-family="system-ui, -apple-system, 'Segoe UI', Helvetica, Arial, sans-serif" role="img" aria-label="Roadmap">`,
    `<rect width="${SVG_WIDTH}" height="${height}" fill="#ffffff"/>`,
    ...body,
    '</svg>',
    '',
  ].join('\n');
}
