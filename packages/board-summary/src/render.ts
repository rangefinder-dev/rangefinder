import { safeText } from './safe-text.js';
import {
  type BlockedBy,
  type BoardSummary,
  type PullRequestRef,
  plural,
  progressLabel,
  stageLabel,
} from './summarise.js';

/** After this many items a section says how many more there are, and stops. */
const MAX_ITEMS = 5;
const MAX_KEY = 40;
const MAX_TITLE = 80;
const MAX_BLOCKER_TITLE = 60;
const MAX_REPO = 60;
/** How many blockers, or pull requests, one line names before it counts the rest. */
const MAX_NAMED = 2;
const MAX_LINE = 240;

export interface RenderBoardSummaryOptions {
  format: 'text' | 'markdown';
}

/**
 * A short chat message for the stand-up: the headline, then at most five short sections (limits,
 * blocked, stuck, closest to done, status against evidence). No tables, because chat tools draw
 * them badly or not at all.
 *
 * Everything that came from the tracker or from source control goes through `safeText`, and every
 * line is cut to a fixed length, so the message is at most 1 + 6 x (2 + MAX_ITEMS + 1) lines
 * however large the board is.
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

  // A summary that crossed a boundary before these fields existed has no list: nothing to show.
  const blocked = summary.blocked ?? [];
  section(
    'Blocked',
    blocked.slice(0, MAX_ITEMS).map((slice) => {
      const shown = slice.blockers.slice(0, MAX_NAMED).map((blocker) => inTheWay(slice.key, blocker));
      const more = slice.blockers.length + (slice.blockersMore ?? 0) - shown.length;
      if (more > 0) shown.push(`and ${more} more`);
      return `${named(slice)} (${stageLabel(slice.stage)}): ${shown.join('; ')}`;
    }),
    blocked.length + (summary.blockedMore ?? 0),
  );

  section(
    `Not updated in ${plural(summary.staleAfterDays, 'day')} or more`,
    summary.stuck
      .slice(0, MAX_ITEMS)
      .map(
        (slice) => `${named(slice)} (${stageLabel(slice.stage)}, ${plural(slice.daysSinceUpdate, 'day')})`,
      ),
    summary.stuck.length,
  );

  const hygiene = summary.sliceHygiene ?? [];
  section(
    'Worth a look',
    hygiene.slice(0, MAX_ITEMS).map((one) => {
      const name = `${safeText(one.key, MAX_KEY)} (In build)`;
      if (one.kind === 'all-merged') {
        return `${name}: all ${one.changes} ${one.changes === 1 ? 'change is' : 'changes are'} merged, and it is still in build. Can the owner walk the tester through it?`;
      }
      const since =
        one.daysSinceUpdate === undefined
          ? ''
          : `; its ticket was last updated ${one.daysSinceUpdate === 0 ? 'today' : `${plural(one.daysSinceUpdate, 'day')} ago`}, which is not when review was asked for`;
      return `${name}: ${plural(one.changes, 'change')} waiting for review${since}. Who picks it up?`;
    }),
    hygiene.length,
  );

  section(
    'Closest to done',
    summary.nearlyDone
      .slice(0, MAX_ITEMS)
      .map((slice) => `${named(slice)} (${stageLabel(slice.stage)}, ${progressLabel(slice.progress)})`),
    summary.nearlyDone.length,
  );

  // Absent means source control was not looked at, so there is nothing to say either way. Looked
  // at and clear is also left unsaid here: a chat message every morning should not carry a line
  // that says nothing. The summary itself keeps the difference.
  const disagrees = summary.statusDisagrees ?? [];
  section(
    'Status disagrees with the evidence',
    disagrees.slice(0, MAX_ITEMS).map((task) => {
      const one = task.pullRequests.length === 1;
      return `${safeText(task.taskKey, MAX_KEY)} is ${stageLabel(task.stage)}, but its pull request${one ? '' : 's'} ${pullRequests(task.pullRequests)} ${one ? 'is' : 'are'} merged`;
    }),
    disagrees.length,
  );

  // As above: absent, or looked at and clear, is left unsaid in a message.
  const flags = summary.flagDisagrees ?? [];
  section(
    'Status disagrees with the flag',
    flags.slice(0, MAX_ITEMS).map((slice) => `${named(slice)}: ${safeText(slice.message, 300)}`),
    flags.length,
  );

  return lines.join('\n');
}

function named(work: { key: string; title: string; defect?: { urgent: boolean } | undefined }): string {
  const title = safeText(work.title, MAX_TITLE);
  // A defect says that it is one, and when it is to be fixed first: its key alone does not.
  const kind = work.defect ? (work.defect.urgent ? 'Urgent defect ' : 'Defect ') : '';
  const key = `${kind}${safeText(work.key, MAX_KEY)}`;
  return title ? `${key} ${title}` : key;
}

/** What is in the way, and of what: the slice itself, or one of its tasks by key. */
function inTheWay(sliceKey: string, blocker: BlockedBy): string {
  const title = safeText(blocker.title, MAX_BLOCKER_TITLE);
  const of = blocker.on === sliceKey ? '' : `its task ${safeText(blocker.on, MAX_KEY)}`;
  if (blocker.key === null) {
    // A flag with no ticket: the tracker's own words are all there is.
    const reason = title || 'blocked, no reason given';
    return of ? `${of}: ${reason}` : reason;
  }
  const ticket = title ? `${safeText(blocker.key, MAX_KEY)} ${title}` : safeText(blocker.key, MAX_KEY);
  return of ? `${of} is blocked by ${ticket}` : `blocked by ${ticket}`;
}

function pullRequests(all: readonly PullRequestRef[]): string {
  const names = all.slice(0, MAX_NAMED).map((pr) => `${safeText(pr.repo, MAX_REPO)} #${pr.number}`);
  const more = all.length - names.length;
  if (more > 0) return `${names.join(', ')} and ${more} more`;
  return names.join(' and ');
}

const line = (text: string): string => safeText(text, MAX_LINE);
