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
