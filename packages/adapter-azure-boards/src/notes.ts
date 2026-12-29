import {
  MAX_NOTE_CHARS,
  MAX_NOTE_NAME_CHARS,
  NoteMarkerSchema,
  type NoteSigner,
  type NoteVerificationReport,
  plainText,
  type TrackerNote,
  takeSignatureLine,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { htmlToText, linesOfOwnHtml } from './html.js';

/*
 * How one of Rangefinder's notes is found among a work item's comments, and read back. Shared by the
 * writer (which replaces the note) and the reader, so that the two can never disagree about which
 * comment the note is. A note is a comment of our own account whose last line is the marker line and
 * whose whole body is the plain-text blocks the writer makes: any other comment is never read as ours.
 *
 * The shapes here are written from memory of the Azure DevOps comments API (7.1-preview.4) and have not
 * been checked against a real organisation: see docs/azure-boards.md.
 */

const PAGE = 200;
const MAX_PAGES = 50;

export const noteMarkerLine = (marker: string): string => `rangefinder:${marker}`;
const ATTRIBUTION = /^Recorded by Rangefinder on behalf of (.+)\.$/;

const CommentsSchema = z.object({
  comments: z
    .array(
      z.object({
        id: z.number().int().min(1),
        text: z.unknown().optional(),
        createdBy: z
          .object({ id: z.string().max(200).optional() })
          .partial()
          .optional(),
        createdDate: z.unknown().optional(),
        modifiedDate: z.unknown().optional(),
        isDeleted: z.unknown().optional(),
      }),
    )
    .max(5000),
  continuationToken: z.string().max(2000).nullish(),
});

export interface OwnNote {
  id: number;
  lines: string[];
  at: number;
}

const timeOf = (value: unknown): number => {
  const at = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(at) && at > 0 ? at : 0;
};

/**
 * The oldest comment on the work item that our account wrote, in the shape the writer makes, and whose
 * last line is the marker line. null when there is none; 'gone' when the work item is not there.
 * `get` answers the address with JSON, or null when it is not found.
 */
export async function findOwnNote(
  get: (path: string) => Promise<unknown>,
  commentsPath: string,
  marker: string,
  account: string,
): Promise<OwnNote | null | 'gone'> {
  const wanted = noteMarkerLine(marker);
  let token: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = await get(
      `${commentsPath}&$top=${PAGE}${token === null ? '' : `&continuationToken=${encodeURIComponent(token)}`}`,
    );
    if (answer === null) return 'gone';
    const read = CommentsSchema.safeParse(answer);
    if (!read.success) throw new Error('Azure DevOps answered with comments in a shape that is not read');
    const mine: OwnNote[] = [];
    for (const comment of read.data.comments) {
      if (comment.isDeleted === true || comment.createdBy?.id !== account) continue;
      const lines = typeof comment.text === 'string' ? linesOfOwnHtml(comment.text) : null;
      if (lines && trimEnd(lines).at(-1) === wanted) {
        mine.push({ id: comment.id, lines, at: timeOf(comment.modifiedDate) || timeOf(comment.createdDate) });
      }
    }
    // Oldest by when it was first written; the lowest id is the first made.
    if (mine.length > 0) return [...mine].sort((a, b) => a.id - b.id)[0] ?? null;
    token = read.data.continuationToken ?? null;
    if (!token) return null;
  }
  throw new Error('the work item has more comments than can be looked through');
}

function trimEnd(lines: string[]): string[] {
  const out = [...lines];
  while (out.length > 0 && (out.at(-1) ?? '').trim() === '') out.pop();
  return out;
}

/** A note as the writer left it, with the marker and the attribution taken off. Never throws on what is stored. */
export function readNote(stored: string[], marker: string): TrackerNote {
  const lines = trimEnd(stored);
  if ((lines.at(-1) ?? '').trimEnd() === noteMarkerLine(marker)) lines.pop();
  // The signature, if the note has one, is not part of its words.
  takeSignatureLine(lines);
  let by: string | null = null;
  const name = (lines.at(-1) ?? '').match(ATTRIBUTION)?.[1];
  let added = false;
  if (name !== undefined) {
    lines.pop();
    added = true;
    if (name.length <= MAX_NOTE_NAME_CHARS) by = name;
  }
  if (added && lines.at(-1) === '') lines.pop();
  return { text: plainText(lines.join('\n')).slice(0, MAX_NOTE_CHARS), by };
}

const MARKER_LINE = /^rangefinder:(.+)$/;

/**
 * What is found of the signature of every note of our own account on one work item: a comment of ours
 * whose last line is a marker's line. One that is no longer in the shape the writer makes (it was edited
 * in the comment editor, which rewrites the markup) is read as edited. 'gone' when the work item is not
 * there. Only reads.
 */
export async function verifyOwnNotes(
  get: (path: string) => Promise<unknown>,
  commentsPath: string,
  workItem: string,
  account: string,
  signer: NoteSigner,
): Promise<NoteVerificationReport | 'gone'> {
  const notes: NoteVerificationReport['notes'] = [];
  let token: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = await get(
      `${commentsPath}&$top=${PAGE}${token === null ? '' : `&continuationToken=${encodeURIComponent(token)}`}`,
    );
    if (answer === null) return 'gone';
    const read = CommentsSchema.safeParse(answer);
    if (!read.success) throw new Error('Azure DevOps answered with comments in a shape that is not read');
    for (const comment of read.data.comments) {
      if (comment.isDeleted === true || comment.createdBy?.id !== account) continue;
      if (typeof comment.text !== 'string') continue;
      const own = linesOfOwnHtml(comment.text);
      const lines = trimEnd(own ?? htmlToText(comment.text).split('\n'));
      const said = (lines.at(-1) ?? '').trim().match(MARKER_LINE)?.[1];
      const marker = said === undefined ? undefined : NoteMarkerSchema.safeParse(said).data;
      if (marker === undefined) continue;
      const at = timeOf(comment.modifiedDate) || timeOf(comment.createdDate);
      notes.push({
        marker,
        state: own === null ? 'edited' : signer.verify(workItem, marker, lines),
        at: at > 0 ? new Date(at).toISOString() : null,
      });
    }
    token = read.data.continuationToken ?? null;
    if (!token) return { on: workItem, notes, personal: 0 };
  }
  throw new Error('the work item has more comments than can be looked through');
}
