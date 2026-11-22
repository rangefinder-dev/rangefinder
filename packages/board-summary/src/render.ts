import { safeText } from './safe-text.js';
import { type BoardSummary, plural, progressLabel, stageLabel } from './summarise.js';

/** After this many items a section says how many more there are, and stops. */
const MAX_ITEMS = 5;
const MAX_KEY = 40;
const MAX_TITLE = 80;
const MAX_LINE = 240;

export interface RenderBoardSummaryOptions {
  format: 'text' | 'markdown';
}

/**
 * A short chat message for the stand-up: the headline, then at most three short sections
 * (limits, stuck, closest to done). No tables, because chat tools draw them badly or not at all.
 *
 * Everything that came from the tracker goes through `safeText`, and every line is cut to a fixed
 * length, so the message is at most 1 + 3 x (2 + MAX_ITEMS + 1) lines however large the board is.
 */
export function renderBoardSummary(summary: BoardSummary, options: RenderBoardSummaryOptions): string {
  const markdown = options.format === 'markdown';
  const lines: string[] = [line(summary.headline)];

  const section = (title: string, items: readonly string[], total: number): void => {
    if (total === 0) return;
    lines.push('', markdown ? `**${title}**` : `${title}:`);
    for (const item of items) lines.push(line(`- ${item}`));
    if (total > items.length) lines.push(`- and ${total - items.length} more`);
  };

  // The sentences are written by this package, but the summary may have crossed a boundary since.
  const reasons = summary.startNothingNewReasons;
  section('Start nothing new', reasons.slice(0, MAX_ITEMS), reasons.length);

  section(
    `Not updated in ${plural(summary.staleAfterDays, 'day')} or more`,
    summary.stuck
      .slice(0, MAX_ITEMS)
      .map(
        (slice) => `${named(slice)} (${stageLabel(slice.stage)}, ${plural(slice.daysSinceUpdate, 'day')})`,
      ),
    summary.stuck.length,
  );

  section(
    'Closest to done',
    summary.nearlyDone
      .slice(0, MAX_ITEMS)
      .map((slice) => `${named(slice)} (${stageLabel(slice.stage)}, ${progressLabel(slice.progress)})`),
    summary.nearlyDone.length,
  );

  return lines.join('\n');
}

function named(slice: { key: string; title: string }): string {
  const title = safeText(slice.title, MAX_TITLE);
  return title ? `${safeText(slice.key, MAX_KEY)} ${title}` : safeText(slice.key, MAX_KEY);
}

const line = (text: string): string => safeText(text, MAX_LINE);
