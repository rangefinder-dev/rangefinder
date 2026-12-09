import { z } from 'zod';

/**
 * The tester's exploratory time on a slice: how long a person spent exploring it by hand, beyond
 * the examples, and a line on what they looked at. A person's own word, recorded by them and shown
 * as theirs. It advises whoever decides on a release: nothing is held back, placed or counted by it.
 */

/** A week of working hours, in minutes: more than any one person records for one slice. */
export const MAX_EXPLORATORY_MINUTES = 6_000;
export const MAX_EXPLORATORY_LINE = 300;

/** One plain line: no control characters, no line breaks. */
const PLAIN_LINE = /^[^\u0000-\u001f\u007f-\u009f\u2028\u2029]*$/u;

export const ExploratoryRecordSchema = z.strictObject({
  /** Minutes spent. Zero is an answer: none was spent. */
  minutes: z.number().int().min(0).max(MAX_EXPLORATORY_MINUTES),
  /** What was looked at, in a line. May be empty. */
  line: z.string().max(MAX_EXPLORATORY_LINE).regex(PLAIN_LINE, 'must be one plain line'),
  /** Who recorded it, as they are signed in. */
  by: z.string().min(1).max(120),
  /** When, as a date and time. */
  at: z.iso.datetime(),
});
export type ExploratoryRecord = z.infer<typeof ExploratoryRecordSchema>;

/** What the note holds: read back from a comment people can edit, so strict and bounded. */
export const EXPLORATORY_VERSION = 1;
export const ExploratoryNoteSchema = ExploratoryRecordSchema.extend({
  version: z.literal(EXPLORATORY_VERSION),
  sliceKey: z.string().min(1).max(100),
});
export type ExploratoryNote = z.infer<typeof ExploratoryNoteSchema>;

/** What a person sends: the minutes and the line. Who and when are never theirs to say. */
export const ExploratoryRequestSchema = z.strictObject({
  minutes: z.number().int().min(0).max(MAX_EXPLORATORY_MINUTES),
  line: z.string().max(MAX_EXPLORATORY_LINE).regex(PLAIN_LINE, 'must be one plain line').default(''),
});
export type ExploratoryRequest = z.infer<typeof ExploratoryRequestSchema>;

/** The time as one sentence a person can read. */
export function exploratoryTimeSaid(minutes: number): string {
  if (minutes === 0) return 'none';
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const h = `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  return rest === 0 ? h : `${h} ${rest} ${rest === 1 ? 'minute' : 'minutes'}`;
}
