import { ConfigError, type Deps } from '@rangefinder-dev/compose';
import {
  asLine,
  ROADMAP_BARE_NOUN,
  ROADMAP_EMPTY,
  ROADMAP_HEADINGS,
  ROADMAP_SHARE_LINE,
  type RoadmapBandName,
  type RoadmapResponse,
  type RoadmapSlice,
  roadmapBandNotes,
  roadmapBandSays,
  roadmapDatesWords,
  roadmapDay,
  roadmapDrawnLine,
  roadmapFeatureSized,
  roadmapMarkdown,
  roadmapOn,
  roadmapProgressWords,
} from '@rangefinder-dev/core';
import { buildRoadmap, Reporting } from '@rangefinder-dev/server';
import type { Lines } from './plan-commands.js';

type RoadmapDeps = Pick<Deps, 'tracker' | 'config' | 'clock'> &
  Pick<Partial<Deps>, 'releases' | 'flags' | 'deployments'>;

/** One line of text from a ticket: nothing that could move the cursor or start a new line. */
const line = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').trim();

/**
 * The roadmap in plain words, for a terminal: no marks, no ticket keys, no stage names. Only a
 * slice with a place in the tracker's order is numbered.
 */
export function formatRoadmap(roadmap: RoadmapResponse): string[] {
  const out = ['Roadmap', line(roadmapDrawnLine(roadmap)), ROADMAP_SHARE_LINE, ''];
  for (const note of [roadmap.order.note, roadmap.neededByNote]) if (note !== null) out.push(note);
  const band = (name: RoadmapBandName, empty: boolean): void => {
    out.push(
      '',
      ROADMAP_HEADINGS[name].toUpperCase(),
      roadmapBandSays(roadmap, name),
      ...roadmapBandNotes(roadmap, name).map(line),
    );
    if (empty) out.push(ROADMAP_EMPTY[name]);
  };
  const slices = (list: readonly RoadmapSlice[]): void => {
    let place = 0;
    for (const slice of list) {
      if (slice.ranked) place += 1;
      const dates = roadmapDatesWords(slice, roadmap.drawnAt);
      out.push(
        `  ${slice.ranked ? `${place}.` : '- '} ${line(slice.title)}${slice.feature ? ` (${line(slice.feature.title)})` : ''}${dates === null ? '' : `: ${line(dates)}`}`,
      );
      const progress = slice.ofFeature ? roadmapProgressWords(slice.ofFeature) : null;
      if (progress !== null) out.push(`     ${progress}`);
      if (slice.neededBy) {
        out.push(`     Needed by ${roadmapDay(slice.neededBy.date)}: ${line(slice.neededBy.name)}`);
      }
      if (slice.neededBySaid) out.push(`     ${line(asLine(slice.neededBySaid))}`);
      if (slice.why) out.push(`     Why here: ${line(slice.why)}`);
    }
  };
  band('now', roadmap.now.slices.length === 0);
  slices(roadmap.now.slices);
  band('next', roadmap.next.slices.length === 0);
  slices(roadmap.next.slices);
  band('later', roadmap.later.slices.length === 0 && roadmap.later.features.length === 0);
  slices(roadmap.later.slices);
  for (const feature of roadmap.later.features) {
    out.push(
      `  ${line(feature.title)} (${roadmapFeatureSized(feature)}). ${
        feature.firstSlice === null
          ? `${ROADMAP_BARE_NOUN}.`
          : `First slice: ${line(feature.firstSlice.title)}`
      }`,
    );
  }
  return out;
}

/**
 * The roadmap, printed: in plain words, as the Markdown the app copies, or as the API's own
 * answer. Reads only. One command reads once, so nothing of Reporting's is held between runs.
 */
export async function roadmapCommand(
  deps: RoadmapDeps,
  options: { team: string | null; markdown: boolean; json: boolean },
): Promise<Lines> {
  if (!roadmapOn(deps.config.modules)) {
    throw new ConfigError(
      'The roadmap is switched off here: set modules.roadmap to true in the config (docs/roadmap.md).',
    );
  }
  const err: string[] = [];
  const logError = (error: unknown): void => {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : '';
    err.push(`Warning: a reading failed${cause ? `: ${cause}` : ''}.`);
  };
  const roadmap = await buildRoadmap(deps, options.team, {
    reporting: deps.config.modules.reporting === true ? new Reporting({ keptMs: 0, logError }) : null,
    logError,
  });
  err.push(...roadmap.problems.map((problem) => `Warning: ${problem.message}`));
  if (options.json) return { out: [JSON.stringify(roadmap, null, 2)], err };
  if (options.markdown) return { out: roadmapMarkdown(roadmap).trimEnd().split('\n'), err };
  return { out: formatRoadmap(roadmap), err };
}
