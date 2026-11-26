import type { NoteStories } from './slice-stories.js';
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

const oneLine = (text: string): string =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);

/**
 * The note's text. Every character a tracker's writer would tidy away is written as a JSON
 * escape, so that what is read back is what was kept. Throws StructuredNoteTooLongError when it
 * would not fit.
 */
export function structuredNoteText(summary: string, value: Record<string, unknown>): string {
  const data = JSON.stringify(value).replace(
    /[\u007f-\u009f\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
  const text = `${oneLine(summary) || 'A record.'}\n${STRUCTURED_NOTE_LINE}\n${data}`;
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
