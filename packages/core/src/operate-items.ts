import { z } from 'zod';
import { isLinkUrl, LinkUrlSchema } from './slice.js';
import { StageSchema } from './stage.js';
import { hasVisibleCharacter } from './visible.js';

/**
 * What an incident left behind, and how often a toil item has happened: two notes, each on the
 * tracker's own ticket for the incident or the toil item, readable there. Schemas and pure rules
 * only, so a browser can load this.
 *
 * Both are lists that are only added to. Nothing in either is ever replaced or edited: an entry
 * recorded stays as it was recorded.
 */

/** The note on an incident's ticket that says what it left behind. */
export const LEFT_BEHIND_MARKER = 'incident-left-behind';
/** The note on a toil item's ticket that holds its occurrences. */
export const TOIL_OCCURRENCES_MARKER = 'toil-occurrences';

/** The most things one incident's note holds. One more is refused, never dropped. */
export const MAX_LEFT_BEHIND = 20;
export const MAX_ALERT_NAME = 200;
export const MAX_NOTHING_REASON = 500;
/** How many occurrences a toil item's note keeps one by one: older ones are counted, not listed. */
export const MAX_OCCURRENCES = 120;
export const MAX_OCCURRENCE_NOTE = 200;

const ITEM_KEY = /^[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,12}$/;
const KeySchema = z.string().regex(ITEM_KEY);
const Who = { by: z.string().min(1).max(200), email: z.string().min(1).max(254), at: z.iso.datetime() };

export const LEFT_BEHIND_KINDS = ['test', 'alert', 'instruction', 'toil', 'slice', 'nothing'] as const;
export type LeftBehindKind = (typeof LEFT_BEHIND_KINDS)[number];

/** One thing an incident left behind, with who recorded it and when. */
export const LeftBehindEntrySchema = z.strictObject({
  kind: z.enum(LEFT_BEHIND_KINDS),
  /** A link (a test, a changed instruction), a name (an alert), a key (a toil item, a slice) or the reason (nothing). */
  value: z.string().min(1).max(2100),
  ...Who,
});
export type LeftBehindEntry = z.infer<typeof LeftBehindEntrySchema>;

export const LeftBehindNoteSchema = z.strictObject({
  v: z.literal(1),
  incident: KeySchema,
  entries: z.array(LeftBehindEntrySchema).max(MAX_LEFT_BEHIND),
});
export type LeftBehindNote = z.infer<typeof LeftBehindNoteSchema>;

/** What a person sends to record one thing. */
export const LeftBehindActSchema = z.strictObject({
  kind: z.enum(LEFT_BEHIND_KINDS),
  value: z.string().max(2100),
});
export type LeftBehindAct = z.infer<typeof LeftBehindActSchema>;

const KIND_SAID: Record<LeftBehindKind, string> = {
  test: 'A test',
  alert: 'An alert',
  instruction: 'A changed instruction',
  toil: 'A toil item',
  slice: 'A slice',
  nothing: 'Nothing, because',
};
/** A kind as a page and the note say it. */
export const leftBehindSaid = (kind: LeftBehindKind): string => KIND_SAID[kind];

type Stamp = { by: string; email: string; at: string };
type Done<T> = { ok: true; note: T } | { ok: false; reason: string };

/**
 * The note with one more thing recorded. Refused, with the reason and nothing kept, for a value
 * that is not what its kind takes, for the same thing twice, and past the most the note holds.
 * Throws for a note that names another incident: the caller must never have got this far.
 */
export function addLeftBehind(
  held: LeftBehindNote | null,
  incident: string,
  act: LeftBehindAct,
  stamp: Stamp,
): Done<LeftBehindNote> {
  if (held !== null && held.incident !== incident) throw new Error('the note is of another incident');
  const value = act.value.trim();
  const refuse = (reason: string): Done<LeftBehindNote> => ({ ok: false, reason });
  if (act.kind === 'test' || act.kind === 'instruction') {
    if (!LinkUrlSchema.safeParse(value).success || !isLinkUrl(value)) {
      return refuse('A link must be a whole address that starts with https://. Nothing was recorded.');
    }
  } else if (act.kind === 'alert') {
    if (!hasVisibleCharacter(value)) {
      return refuse('The name of the alert must hold something that can be seen. Nothing was recorded.');
    }
    if (value.length > MAX_ALERT_NAME) {
      return refuse(`The name of an alert is at most ${MAX_ALERT_NAME} characters. Nothing was recorded.`);
    }
  } else if (act.kind === 'toil' || act.kind === 'slice') {
    if (!ITEM_KEY.test(value)) {
      return refuse(
        `${act.kind === 'toil' ? 'A toil item' : 'A slice'} is named by its key, such as CLAIM-12. Nothing was recorded.`,
      );
    }
  } else {
    if (!hasVisibleCharacter(value)) {
      return refuse('The reason must hold something that can be seen. Nothing was recorded.');
    }
    if (value.length > MAX_NOTHING_REASON) {
      return refuse(`The reason is at most ${MAX_NOTHING_REASON} characters. Nothing was recorded.`);
    }
  }
  const kept = act.kind === 'toil' || act.kind === 'slice' ? value.toUpperCase() : value;
  if ((act.kind === 'toil' || act.kind === 'slice') && kept === incident.toUpperCase()) {
    return refuse(
      'An incident cannot be what it left behind itself: name another ticket. Nothing was recorded.',
    );
  }
  const entries = held?.entries ?? [];
  if (entries.some((entry) => entry.kind === act.kind && entry.value === kept)) {
    return refuse('That is already recorded on this incident. Nothing was recorded again.');
  }
  if (entries.length >= MAX_LEFT_BEHIND) {
    return refuse(
      `This incident already has ${MAX_LEFT_BEHIND} things recorded, and no more are kept. Nothing was recorded.`,
    );
  }
  return {
    ok: true,
    note: { v: 1, incident, entries: [...entries, { kind: act.kind, value: kept, ...stamp }] },
  };
}

const day = (at: string): string => at.slice(0, 10);
const things = (n: number): string => `${n} ${n === 1 ? 'thing' : 'things'}`;

/** The note as a person reads it on the ticket: a line that says what it is, and one for each thing. */
export function leftBehindLines(note: LeftBehindNote): { summary: string; more: string[] } {
  return {
    summary: `What incident ${note.incident} left behind: ${things(note.entries.length)} recorded.`,
    more: note.entries.map(
      (entry) => `- ${KIND_SAID[entry.kind]}: ${entry.value} (recorded by ${entry.by} on ${day(entry.at)})`,
    ),
  };
}

/** One time a toil item happened again: when it was recorded, by whom, and what happened where that was said. */
export const ToilOccurrenceSchema = z.strictObject({
  at: z.iso.datetime(),
  note: z.string().min(1).max(MAX_OCCURRENCE_NOTE).optional(),
  by: Who.by,
  email: Who.email,
});
export type ToilOccurrence = z.infer<typeof ToilOccurrenceSchema>;

export const ToilOccurrencesNoteSchema = z.strictObject({
  v: z.literal(1),
  item: KeySchema,
  /** How many older occurrences are no longer kept one by one. */
  earlier: z.number().int().min(0),
  /** Oldest first. */
  occurrences: z.array(ToilOccurrenceSchema).max(MAX_OCCURRENCES),
});
export type ToilOccurrencesNote = z.infer<typeof ToilOccurrencesNoteSchema>;

export const OccurrenceActSchema = z.strictObject({
  /** What happened, in a line. Optional. */
  note: z.string().max(2000).optional(),
});
export type OccurrenceAct = z.infer<typeof OccurrenceActSchema>;

/** The note with one more dated line. Past MAX_OCCURRENCES the oldest is counted in `earlier` and let go. */
export function addOccurrence(
  held: ToilOccurrencesNote | null,
  item: string,
  act: OccurrenceAct,
  stamp: Stamp,
): Done<ToilOccurrencesNote> {
  if (held !== null && held.item !== item) throw new Error('the note is of another toil item');
  const said = (act.note ?? '').trim();
  if (said.length > MAX_OCCURRENCE_NOTE) {
    return {
      ok: false,
      reason: `What happened is at most ${MAX_OCCURRENCE_NOTE} characters. Nothing was recorded.`,
    };
  }
  const one: ToilOccurrence = {
    at: stamp.at,
    ...(hasVisibleCharacter(said) ? { note: said } : {}),
    by: stamp.by,
    email: stamp.email,
  };
  const all = [...(held?.occurrences ?? []), one].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const over = Math.max(0, all.length - MAX_OCCURRENCES);
  return {
    ok: true,
    note: { v: 1, item, earlier: (held?.earlier ?? 0) + over, occurrences: all.slice(over) },
  };
}

/** How many lines of occurrences the note says in words: the newest. All that are kept are in its data. */
const MAX_OCCURRENCE_LINES = 20;

/** The note as a person reads it on the ticket: how often in all, and the newest occurrences, newest first. */
export function occurrenceLines(note: ToilOccurrencesNote): { summary: string; more: string[] } {
  const total = note.earlier + note.occurrences.length;
  const newest = note.occurrences.slice(-MAX_OCCURRENCE_LINES).reverse();
  const older = total - newest.length;
  return {
    summary: `Toil item ${note.item} has happened ${total} ${total === 1 ? 'time' : 'times'} since it was first recorded here.`,
    more: [
      ...newest.map((one) => `- ${day(one.at)}: ${one.note ?? 'happened again'} (recorded by ${one.by})`),
      ...(older > 0 ? [`And ${older} earlier.`] : []),
    ],
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How many times it happened in the `days` up to `now`, by the moment each was recorded. One
 * dated after `now` is not counted. `atLeast`: older occurrences are no longer kept one by one
 * and every one kept is inside the window, so some of those not kept may belong in it too.
 */
export function countOccurrences(
  note: ToilOccurrencesNote | null,
  now: number,
  days: number,
): { count: number; atLeast: boolean } {
  if (note === null) return { count: 0, atLeast: false };
  const since = now - days * DAY_MS;
  const within = (one: ToilOccurrence): boolean => {
    const at = Date.parse(one.at);
    return at >= since && at <= now;
  };
  const count = note.occurrences.filter(within).length;
  const oldest = note.occurrences[0];
  return {
    count,
    atLeast: note.earlier > 0 && oldest !== undefined && Date.parse(oldest.at) >= since,
  };
}

/** The occurrences in each week named by the day it starts (UTC, seven days): counts, and nothing of who. */
export function toilPerWeek(
  notes: readonly ToilOccurrencesNote[],
  weeks: readonly string[],
): Array<{ week: string; count: number }> {
  const times = notes.flatMap((note) => note.occurrences.map((one) => Date.parse(one.at)));
  return weeks.map((week) => {
    const from = Date.parse(`${week}T00:00:00.000Z`);
    return { week, count: times.filter((at) => at >= from && at < from + 7 * DAY_MS).length };
  });
}

/** An incident's page: what the tracker says of it, and what it left behind. Read-only apart from that note. */
export const IncidentPageSchema = z.object({
  /** When this was read. */
  asOf: z.iso.datetime(),
  incident: z.object({
    key: z.string().min(1).max(100),
    title: z.string().max(1000),
    url: LinkUrlSchema.nullable(),
    stage: StageSchema.nullable(),
    open: z.boolean(),
    openedAt: z.iso.datetime().nullable(),
    closedAt: z.iso.datetime().nullable(),
  }),
  leftBehind: z.object({
    /** `unreadable`: a note is there that this version cannot read. It is never taken for none. */
    state: z.enum(['none', 'kept', 'unreadable']),
    /** Each thing with who recorded it and when: the note's author, and no other person. */
    entries: z
      .array(
        z.object({
          kind: z.enum(LEFT_BEHIND_KINDS),
          value: z.string().min(1).max(2100),
          by: z.string().min(1).max(200),
          at: z.iso.datetime(),
        }),
      )
      .max(MAX_LEFT_BEHIND),
  }),
  /** Whether a thing can be recorded from here: writing to the tracker is on. */
  canRecord: z.boolean(),
  notes: z.array(z.string().max(600)).max(10).default([]),
});
export type IncidentPage = z.infer<typeof IncidentPageSchema>;

/** How many closed incidents one walk reads the note of: the oldest closed first. */
export const MAX_WALK_INCIDENTS = 20;
export const MAX_WALK_INCIDENTS_LISTED = 10;

/**
 * For the walk of the board: the incidents closed in the last `days` days that left nothing
 * recorded, oldest closed first. Advice: nothing is moved or reopened by it. No person is in it.
 */
export const BoardIncidentsSchema = z.object({
  /** How far back a closed incident is looked at. */
  days: z.number().int().min(1),
  /** How many of those looked at have nothing recorded, or a note that cannot be read. */
  count: z.number().int().min(0),
  listed: z
    .array(
      z.object({
        key: z.string().min(1).max(100),
        title: z.string().max(300),
        closedAt: z.iso.datetime().nullable(),
        /** True when a note is there and cannot be read: not known to have left anything. */
        unreadable: z.boolean(),
      }),
    )
    .max(MAX_WALK_INCIDENTS_LISTED),
  /** Counted and not listed. */
  more: z.number().int().min(0),
  /** Closed incidents whose note was not read: past the most one walk reads, or after a reading failed. */
  notLookedAt: z.number().int().min(0),
  notes: z.array(z.string().max(600)).max(8).default([]),
});
export type BoardIncidents = z.infer<typeof BoardIncidentsSchema>;

/** How many toil items one view reads the occurrences of: the most recently changed first. */
export const MAX_TOIL_READ = 40;
/** The windows the Toil page counts over, in days. */
export const TOIL_WINDOWS = [30, 90] as const;

const Counted = z.object({
  count: z.number().int().min(0),
  /** True when some occurrences are no longer kept one by one and may belong in the window too. */
  atLeast: z.boolean(),
});

/**
 * The Toil page: the toil items by how often each happened in the last 30 and 90 days, the most
 * first. Counts by the moment each occurrence was recorded, up to `asOf`. It names no person:
 * who recorded an occurrence is kept in the note on the ticket and is not here.
 */
export const ToilPageSchema = z.object({
  /** When this was read: the counts are up to this moment. */
  asOf: z.iso.datetime(),
  team: z.string().max(200).nullable(),
  windows: z.tuple([z.literal(30), z.literal(90)]),
  items: z
    .array(
      z.object({
        key: z.string().min(1).max(100),
        title: z.string().max(300),
        url: LinkUrlSchema.nullable(),
        /** The team that owns it. Null when none does. */
        team: z.string().max(200).nullable(),
        last30: Counted,
        last90: Counted,
        /** When it last happened, as recorded. Null when it never has. */
        lastAt: z.iso.datetime().nullable(),
        /** True when its note of occurrences is there and cannot be read: its counts are not known. */
        unreadable: z.boolean(),
      }),
    )
    .max(MAX_TOIL_READ),
  /** Toil items whose occurrences were not read: past the most one view reads. */
  notLookedAt: z.number().int().min(0),
  /** Whether "happened again" can be recorded from here: writing to the tracker is on. */
  canRecord: z.boolean(),
  /** How a new toil item is made: text to copy. Rangefinder creates none. */
  create: z.object({ how: z.string().min(1).max(600), text: z.string().min(1).max(1000) }),
  notes: z.array(z.string().max(600)).max(10).default([]),
});
export type ToilPage = z.infer<typeof ToilPageSchema>;

/** Toil occurrences in a week: the Monday it starts on (UTC), and how many. No name and no item. */
export const ToilWeekSchema = z.strictObject({
  week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  count: z.number().int().min(0),
});
export type ToilWeek = z.infer<typeof ToilWeekSchema>;
