import type { Deps } from '@rangefinder-dev/compose';
import {
  addOccurrence,
  brief,
  countOccurrences,
  MAX_TOIL_READ,
  mondayOf,
  type OccurrenceAct,
  occurrenceLines,
  TOIL_OCCURRENCES_MARKER,
  type ToilItem,
  type ToilOccurrencesNote,
  ToilOccurrencesNoteSchema,
  type ToilPage,
  type ToilWeek,
  toilPerWeek,
  type User,
} from '@rangefinder-dev/core';
import { oneAtATime, readStructuredNote, structuredNoteText } from '@rangefinder-dev/ports';
import { actorName, ITEM_KEY, OperateItemError } from './incidents.js';

/*
 * The toil list (the book's chapter 13). A toil item is a ticket of the tracker, recognised by
 * `tracker.toil`. How often it has happened is kept in a note on that ticket (`toil-occurrences`),
 * readable there: each "happened again" is one person's act and adds one dated line. Who added
 * it is kept in the note, and is never shown on the Toil page or counted in the report.
 */

type ToilDeps = Pick<Deps, 'tracker' | 'trackerWriter' | 'clock' | 'config'>;

export const OCCURRENCES_UNREADABLE =
  'There is a note of occurrences on the ticket that Rangefinder could not read: it was written by a newer version, it is damaged, or it names another toil item. It is not taken for empty and is never written over: nothing can be recorded here until it is repaired or removed there, in the tracker.';
const NOT_KEPT =
  'The record could not be kept: something else was writing the same note on the ticket at the same time. Nothing can be assumed to be recorded: try again.';
const READS_AT_ONCE = 4;
const DAY_MS = 24 * 60 * 60 * 1000;

interface KeptOccurrences {
  state: 'none' | 'kept' | 'unreadable';
  note: ToilOccurrencesNote | null;
}

/** The note of a toil item's occurrences: one listing of the ticket's comments. */
async function readOccurrences(deps: Pick<Deps, 'tracker'>, key: string): Promise<KeptOccurrences> {
  const held = (await deps.tracker.getItemNote?.(key, TOIL_OCCURRENCES_MARKER)) ?? null;
  if (!held) return { state: 'none', note: null };
  const read = ToilOccurrencesNoteSchema.safeParse(readStructuredNote(held.text));
  if (!read.success || read.data.item !== key) return { state: 'unreadable', note: null };
  return { state: 'kept', note: read.data };
}

const canRecord = (deps: ToilDeps): boolean =>
  deps.trackerWriter?.upsertItemNote !== undefined && deps.tracker.getItemNote !== undefined;

/** How a toil item is recognised here, in words for whoever is about to make one. */
function howRecognised(config: Deps['config']): string {
  const tracker = config.tracker;
  if (tracker.kind !== 'jira' || !tracker.toil) return 'as the tracker is set up to recognise one';
  const { issueType, label } = tracker.toil;
  const ways = [
    ...(issueType !== undefined ? [`of the issue type "${brief(issueType, 60)}"`] : []),
    ...(label !== undefined ? [`with the label "${brief(label, 60)}"`] : []),
  ];
  return ways.join(', or ');
}

/**
 * The toil items of the team shown (and those no team owns), most recently changed first, with
 * the occurrences of at most MAX_TOIL_READ of them: one reading of the list, and one listing of
 * comments for each item looked at. `notLookedAt` says how many were not.
 */
async function readToil(
  deps: Pick<Deps, 'tracker'>,
  team: string | null,
): Promise<{
  looked: Array<{ item: ToilItem; kept: KeptOccurrences }>;
  notLookedAt: number;
  problems: string[];
} | null> {
  if (!deps.tracker.listToil) return null;
  const list = await deps.tracker.listToil(team === null ? {} : { owningTeam: team });
  // The most recently changed first: an item that happened again lately has changed lately.
  const recent = [...list.items].sort(
    (a, b) =>
      (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') ||
      a.key.localeCompare(b.key, 'en', { numeric: true }),
  );
  const chosen = recent.slice(0, MAX_TOIL_READ);
  const looked: Array<{ item: ToilItem; kept: KeptOccurrences }> = [];
  for (let at = 0; at < chosen.length; at += READS_AT_ONCE) {
    const batch = chosen.slice(at, at + READS_AT_ONCE);
    const kept = await Promise.all(batch.map((item) => readOccurrences(deps, item.key)));
    batch.forEach((item, index) => {
      looked.push({ item, kept: kept[index] ?? { state: 'none', note: null } });
    });
  }
  return {
    looked,
    notLookedAt: recent.length - chosen.length,
    problems: list.problems.map((problem) => brief(problem.message, 400)).slice(0, 5),
  };
}

const notLookedAtSaid = (count: number): string =>
  `${count} toil ${count === 1 ? 'item was' : 'items were'} not looked at: the occurrences of the ${MAX_TOIL_READ} most recently changed are read.`;

/** The Toil page for one team, or for all. Rejects with OperateItemError where the tracker recognises no toil item. */
export async function toilPage(deps: ToilDeps, team: string | null): Promise<ToilPage> {
  const read = await readToil(deps, team);
  if (read === null) throw new OperateItemError('toil_item_not_found', 404);
  const now = deps.clock.now();
  const items = read.looked
    .map(({ item, kept }) => ({
      key: item.key,
      title: brief(item.title, 300) || '(no title)',
      url: item.url,
      team: item.owningTeam,
      last30: countOccurrences(kept.note, now.getTime(), 30),
      last90: countOccurrences(kept.note, now.getTime(), 90),
      lastAt: kept.note?.occurrences.at(-1)?.at ?? null,
      unreadable: kept.state === 'unreadable',
    }))
    // The most often lately first; then the most often over the longer window; then by key.
    .sort(
      (a, b) =>
        b.last30.count - a.last30.count ||
        b.last90.count - a.last90.count ||
        a.key.localeCompare(b.key, 'en', { numeric: true }),
    );
  const notes = [...read.problems];
  if (read.notLookedAt > 0) notes.push(notLookedAtSaid(read.notLookedAt));
  if (!canRecord(deps)) {
    notes.push(
      'Nothing can be recorded from here: writing to the tracker is not switched on (tracker.writes.enabled).',
    );
  }
  return {
    asOf: now.toISOString(),
    team: team === null ? null : team.slice(0, 200),
    windows: [30, 90],
    items,
    notLookedAt: read.notLookedAt,
    canRecord: canRecord(deps),
    create: {
      how: `Rangefinder does not create toil items: make one in the tracker, ${howRecognised(deps.config)}, and it is listed here. The text below is a start for it.`,
      text: [
        'Toil: (what is done by hand, in a line)',
        'How often it happens:',
        'How long it takes each time:',
        'What would remove it:',
      ].join('\n'),
    },
    notes: notes.slice(0, 10),
  };
}

/** One person's explicit act: the toil item happened again. One dated line is added to its note. */
export async function recordOccurrence(
  deps: ToilDeps,
  user: User,
  key: string,
  act: OccurrenceAct,
  team: string | null,
): Promise<ToilPage> {
  const item = ITEM_KEY.test(key) ? ((await deps.tracker.getToilItem?.(key.toUpperCase())) ?? null) : null;
  if (!item) throw new OperateItemError('toil_item_not_found', 404);
  const writer = deps.trackerWriter;
  if (!writer?.upsertItemNote || !deps.tracker.getItemNote) throw new OperateItemError('writes_off', 409);
  const write = writer.upsertItemNote.bind(writer);
  await oneAtATime(`${TOIL_OCCURRENCES_MARKER}\u0001${item.key}`, async () => {
    deps.tracker.forgetNotes?.();
    const kept = await readOccurrences(deps, item.key);
    if (kept.state === 'unreadable') {
      throw new OperateItemError('note_unreadable', 409, OCCURRENCES_UNREADABLE);
    }
    const at = deps.clock.now().toISOString();
    const before = (kept.note?.earlier ?? 0) + (kept.note?.occurrences.length ?? 0);
    const done = addOccurrence(kept.note, item.key, act, { by: actorName(user), email: user.email, at });
    if (!done.ok) throw new OperateItemError('occurrence_refused', 400, done.reason);
    const words = occurrenceLines(done.note);
    const written = await write(item.key, {
      marker: TOIL_OCCURRENCES_MARKER,
      text: structuredNoteText(words.summary, done.note, words.more),
      actor: user,
    });
    deps.tracker.forget?.();
    if (written === null) throw new OperateItemError('toil_item_not_found', 404);
    const back = await readOccurrences(deps, item.key);
    // What the ticket now holds must hold this act: one more than before, this one among them.
    const after = (back.note?.earlier ?? 0) + (back.note?.occurrences.length ?? 0);
    if (
      back.state !== 'kept' ||
      after <= before ||
      !back.note?.occurrences.some((one) => one.at === at && one.email === user.email)
    ) {
      throw new OperateItemError('not_kept', 502, NOT_KEPT);
    }
  });
  return toilPage(deps, team);
}

/**
 * For the report: how many times toil happened again in each week the period touches, for the
 * team shown. Counts only: no person and no item. Undefined where the tracker recognises no
 * toil item. Reads what the Toil page reads, under the same bound, and says its cut.
 */
export async function toilByWeek(
  deps: Pick<Deps, 'tracker'>,
  team: string | null,
  period: { since: Date; until: Date },
): Promise<{ weeks: ToilWeek[]; notes: string[] } | undefined> {
  const read = await readToil(deps, team);
  if (read === null) return undefined;
  const weeks: string[] = [];
  const until = period.until.getTime();
  for (
    let start = mondayOf(period.since.getTime());
    start < until && weeks.length < 60;
    start += 7 * DAY_MS
  ) {
    weeks.push(new Date(start).toISOString().slice(0, 10));
  }
  const kept = read.looked.flatMap(({ kept: one }) => (one.note ? [one.note] : []));
  const unreadable = read.looked.filter(({ kept: one }) => one.state === 'unreadable').length;
  // Occurrences no longer kept one by one cannot be placed in a week: said, where a week could miss some.
  const first = Date.parse(`${weeks[0] ?? ''}T00:00:00.000Z`);
  const mayMiss = kept.filter(
    (note) => note.earlier > 0 && Date.parse(note.occurrences[0]?.at ?? '') >= first,
  ).length;
  return {
    weeks: toilPerWeek(kept, weeks),
    notes: [
      'How many times a toil item was recorded as having happened again, in each week of the period, by when it was recorded; a week still under way is counted as it stands now. A count: no person and no item is named.',
      ...(read.notLookedAt > 0 ? [notLookedAtSaid(read.notLookedAt)] : []),
      ...(unreadable > 0
        ? [
            `${unreadable} toil ${unreadable === 1 ? 'item has' : 'items have'} a note of occurrences that could not be read, and ${unreadable === 1 ? 'is' : 'are'} not counted.`,
          ]
        : []),
      ...(mayMiss > 0
        ? [
            `${mayMiss} toil ${mayMiss === 1 ? 'item has' : 'items have'} happened more often than a note keeps one by one, so these counts may be low.`,
          ]
        : []),
      ...read.problems,
    ].slice(0, 10),
  };
}
