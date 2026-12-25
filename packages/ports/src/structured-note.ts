import type { NoteStories } from './slice-stories.js';
import { currentTenantId, DEFAULT_TENANT_ID } from './tenant-scope.js';
import { MAX_NOTE_CHARS } from './tracker-writer.js';

/**
 * A note that holds data: a line of words for whoever reads the ticket, a line that asks them to
 * leave it alone, and one last line of JSON that Rangefinder reads back. It is how state that
 * belongs with a slice is kept in the tracker and nowhere else.
 *
 * Who wrote a note is the tracker adapter's to check (`Tracker.getNote` answers only with notes
 * the writer wrote). What the data must look like is the caller's: what is read back here is
 * `unknown`, and is to be put through a schema before it is believed.
 */

export const STRUCTURED_NOTE_LINE =
  'Kept by Rangefinder. It reads the next line, so please leave it as it is.';

/** The note would not fit in one comment. It is refused whole: half of a record would mislead. */
export class StructuredNoteTooLongError extends Error {
  constructor() {
    super('That is too much to keep in one note on the ticket');
    this.name = 'StructuredNoteTooLongError';
  }
}

const oneLine = (text: string, max = 300): string =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

/**
 * The note's text. Every character a tracker's writer would tidy away is written as a JSON
 * escape, so that what is read back is what was kept. Throws StructuredNoteTooLongError when it
 * would not fit.
 */
export function structuredNoteText(
  summary: string,
  value: Record<string, unknown>,
  /** More lines for whoever reads the ticket, under the first: each made one plain line. Nothing reads them back. */
  more: readonly string[] = [],
): string {
  const data = JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
  const lines = more.map((line) => oneLine(line, 600)).filter((line) => line !== '' && !line.startsWith('{'));
  const text = [oneLine(summary) || 'A record.', ...lines, STRUCTURED_NOTE_LINE, data].join('\n');
  if (text.length > MAX_NOTE_CHARS) throw new StructuredNoteTooLongError();
  return text;
}

/**
 * The data of a note: its last line, when that is one JSON object. Null for anything else: a note
 * someone has edited into something else holds no data, and that is not a failure.
 */
export function readStructuredNote(text: string): Record<string, unknown> | null {
  const last = text.trimEnd().split('\n').at(-1)?.trim() ?? '';
  if (!last.startsWith('{')) return null;
  try {
    const value: unknown = JSON.parse(last);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** The fixed words for a note that is there and cannot be read. */
export const NOTE_UNREADABLE =
  'There is a note on the ticket that Rangefinder could not read: it was written by a newer version, or it is damaged. Nothing was written, so that it is not overwritten.';

/**
 * A note is there and does not hold what this version reads: a newer version wrote it, or someone
 * has edited it. It is never treated as empty, and never written over.
 */
export class NoteUnreadableError extends Error {
  /**
   * `story`: the ticket the note is on, when it is known: the message then names it and says
   * what to do there.
   */
  constructor(
    readonly marker: string,
    readonly story?: string | undefined,
  ) {
    super(noteUnreadableOn(story));
    this.name = 'NoteUnreadableError';
  }
}

/** The fixed words for a note that cannot be read, naming the ticket it is on when that is known. */
export function noteUnreadableOn(story: string | undefined): string {
  return story !== undefined && /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(story)
    ? `${NOTE_UNREADABLE} The note is on ${story}: repair it or remove it there, in the tracker, and then do this again.`
    : NOTE_UNREADABLE;
}

/**
 * A note is there that reads as a whole note of its kind and names another slice. It is not
 * damaged and not of a newer version: it is somebody else's record, and is never written over.
 * It is a kind of NoteUnreadableError so that whatever refuses to write over the one refuses to
 * write over the other; its words are its own.
 */
export class NoteOfAnotherError extends NoteUnreadableError {
  constructor(
    marker: string,
    story: string | undefined,
    readonly key: string,
  ) {
    super(marker, story);
    // Never written over, like a note that cannot be read; but it is not damaged, and is not said to be.
    this.message = noteOfAnother(story, key);
    this.name = 'NoteOfAnotherError';
  }
}

/** What was written did not stay written: something else wrote the note at the same moment, every time it was tried. */
export class NoteNotKeptError extends Error {
  constructor() {
    super(
      'The record could not be kept: something else was writing the same note on the ticket at the same time, each time it was tried. Nothing can be assumed to be recorded: try again.',
    );
    this.name = 'NoteNotKeptError';
  }
}

/** Reads one note of a slice. The part of a tracker a reader of notes needs. */
export interface NoteReader {
  /** Drops what was read of notes a moment ago, where the reader holds any: see `Tracker.forgetNotes`. */
  forgetNotes?(): void;
  getNote(sliceKey: string, marker: string): Promise<ReadNote | null>;
  getNotes?(sliceKey: string, markers: readonly string[]): Promise<Record<string, ReadNote | null>>;
}

/** A note as a reader gives it. `stories` only for a slice shown from several stories. */
export interface ReadNote {
  text: string;
  by: string | null;
  stories?: NoteStories | undefined;
}

/** Several notes of one slice, in one reading of the ticket where the tracker can do that. */
export async function readNotes(
  reader: NoteReader,
  sliceKey: string,
  markers: readonly string[],
): Promise<Record<string, ReadNote | null>> {
  if (reader.getNotes) return reader.getNotes(sliceKey, markers);
  const found: Record<string, ReadNote | null> = {};
  for (const marker of markers) found[marker] = await reader.getNote(sliceKey, marker);
  return found;
}

/**
 * A reader that reads each slice's ticket once for all of `markers`, however many of them are then
 * asked for, for as long as it is held. Made per request and thrown away: it must never outlive a
 * write, since what it holds is then out of date.
 */
export function notesOnce(reader: NoteReader, markers: readonly string[]): NoteReader {
  const read = new Map<string, Promise<Record<string, ReadNote | null>>>();
  const known = new Set(markers);
  return {
    async getNote(sliceKey, marker) {
      if (!known.has(marker)) return reader.getNote(sliceKey, marker);
      let all = read.get(sliceKey);
      if (!all) {
        all = readNotes(reader, sliceKey, markers);
        read.set(sliceKey, all);
        // A failed reading is not kept: the next asker tries again.
        all.catch(() => read.delete(sliceKey));
      }
      return (await all)[marker] ?? null;
    },
  };
}

const chains = new Map<string, Promise<unknown>>();

/**
 * Runs `work` after any other work under the same name in this process has finished: one writer
 * at a time for one note. It orders nothing across processes: that is what reading back is for.
 */
export function oneAtATime<T>(name: string, work: () => Promise<T>): Promise<T> {
  // A slice key is only unique inside one tenant's tracker: another tenant's writer must neither
  // wait for this one nor be ordered by it. The default tenant's names are as they always were.
  const tenant = currentTenantId();
  if (tenant !== DEFAULT_TENANT_ID) name = `${tenant}\u0002${name}`;
  const before = chains.get(name) ?? Promise.resolve();
  const mine = before.then(work, work);
  const settled = mine.then(
    () => undefined,
    () => undefined,
  );
  chains.set(name, settled);
  void settled.then(() => {
    if (chains.get(name) === settled) chains.delete(name);
  });
  return mine;
}

export interface KeepOptions {
  /** How many times to merge and write before giving up. */
  attempts?: number;
  /**
   * After a write that read back whole, wait this long and read once more: another process may
   * have read before this write and written after it. 0 reads back once only.
   */
  settleMs?: number;
  /** How long to wait. Tests pass their own. */
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Keeps a change to a note without losing it silently. Each attempt reads the note, merges the
 * change into what is there, writes, and reads back; when the change is not in what came back
 * (someone else wrote in between), it merges and writes again. Answers with what was kept, null
 * when the slice is not there, and rejects with NoteNotKeptError when it never stayed.
 */
export async function keepVerified<T>(steps: {
  /** What the note holds now. Throws NoteUnreadableError for a note that cannot be read. */
  read(): Promise<T | null>;
  /** The note with this change merged in, written. False when the slice is not there. */
  write(held: T | null): Promise<boolean>;
  /** Whether what was read back holds the change. */
  holds(back: T | null): boolean;
  options?: KeepOptions | undefined;
}): Promise<T | null> {
  const attempts = steps.options?.attempts ?? 4;
  const settleMs = steps.options?.settleMs ?? 0;
  const sleep =
    steps.options?.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (!(await steps.write(await steps.read()))) return null;
    let back = await steps.read();
    if (!steps.holds(back)) continue;
    if (settleMs > 0) {
      await sleep(settleMs);
      back = await steps.read();
      if (!steps.holds(back)) continue;
    }
    return back;
  }
  throw new NoteNotKeptError();
}

/**
 * Every counted note of one kind that a reader was answered with: the one written last first,
 * then the others a slice shown from several stories holds on its other stories. A kind that is
 * a list (a log, results, steps) is the union of them all. `on` is the story each is on, when the
 * tracker says.
 */
export function everyNote(note: ReadNote | null | undefined): Array<{
  on: string | undefined;
  /** What the tracker knows the note by, where it says: for sparing one that could not be read. */
  id: string | undefined;
  text: string;
  by: string | null;
  at: string | null;
  part: string | undefined;
}> {
  if (note === null || note === undefined) return [];
  return [
    {
      on: note.stories?.on,
      id: note.stories?.id,
      text: note.text,
      by: note.by,
      at: note.stories?.at ?? null,
      part: note.stories?.recorded?.part,
    },
    ...(note.stories?.others ?? []).map((other) => ({ ...other, id: other.id, part: other.part })),
  ];
}

/**
 * For a kind that is one thing at a time, where a tracker keeps a slice's notes on stories: the
 * newest note of the kind that reads (by `ok`), answered as the note, and the notes that do not
 * read, by story and id, for a page to name and a write to spare. With every note unreadable
 * the note is null and `damaged` holds them all. For a tracker that says nothing of stories the
 * note is handed back as it is: there is one note, and what it holds is the kind's to judge.
 */
export function newestReadable<T extends ReadNote>(
  note: T | null | undefined,
  ok: (text: string) => boolean,
): { note: T | null; damaged: Array<{ on: string; id: string }> } {
  if (note === null || note === undefined) return { note: null, damaged: [] };
  const every = everyNote(note);
  const stories = note.stories;
  if (stories === undefined || every.some((one) => one.on === undefined || one.id === undefined)) {
    return { note, damaged: [] };
  }
  const damaged: Array<{ on: string; id: string }> = [];
  const good = every.filter((one) => {
    if (ok(one.text)) return true;
    damaged.push({ on: one.on as string, id: one.id as string });
    return false;
  });
  const [first, ...rest] = good;
  if (!first) return { note: null, damaged };
  if (damaged.length === 0) return { note, damaged };
  const line = stories.recorded;
  return {
    note: {
      ...note,
      text: first.text,
      by: first.by,
      stories: {
        ...stories,
        on: first.on as string,
        id: first.id as string,
        at: first.at,
        // What the line of the note first found said is not this note's: only what is known of this one is kept.
        ...(line
          ? {
              recorded: {
                title: line.title,
                under: line.under,
                members: line.members,
                ...(first.part !== undefined ? { part: first.part } : {}),
              },
            }
          : {}),
        also: [...new Set(rest.map((one) => one.on as string).filter((on) => on !== first.on))],
        others: rest.map((one) => ({
          on: one.on as string,
          id: one.id as string,
          text: one.text,
          by: one.by,
          at: one.at,
          ...(one.part !== undefined ? { part: one.part } : {}),
        })),
      },
    } as T,
    damaged,
  };
}

/** One of several notes of a kind that could not be read, by the story it is on. */
export interface DamagedNote {
  on: string;
  id: string | undefined;
}

const A_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

/** The fixed words for a note that reads as a whole note of its kind, of another slice. */
export function noteOfAnother(story: string | undefined, key: string): string {
  const where = story !== undefined && A_KEY.test(story) ? story : 'The ticket';
  const named = A_KEY.test(key) ? key : 'another slice';
  return `${where} holds a note of this kind that is not this slice\u2019s: it names ${named}. It is not counted, it is not written over, and nothing was written. If it was copied there by mistake, remove it from ${where === 'The ticket' ? 'the ticket' : where} in the tracker.`;
}
