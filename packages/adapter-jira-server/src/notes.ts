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
import { linesOfOwnBody, wikiToText } from './text.js';

/*
 * How one of Rangefinder's notes is found among an issue's comments, and read back: a comment by our own
 * account, whose whole body is the {noformat} block the writer makes and whose last line is the marker line.
 * Shapes written from memory of REST API version 2; unverified: see docs/jira-server.md.
 */

const PAGE = 100;
const MAX_PAGES = 50;

export const noteMarkerLine = (marker: string): string => `rangefinder:${marker}`;
const ATTRIBUTION = /^Recorded by Rangefinder on behalf of (.+)\.$/;

const CommentsSchema = z.object({
  comments: z
    .array(
      z.object({
        id: z.string().regex(/^\d{1,20}$/),
        body: z.unknown().optional(),
        author: z
          .object({ name: z.string().max(300).optional(), key: z.string().max(300).optional() })
          .optional(),
      }),
    )
    .max(5000),
  total: z.number().int().min(0).optional(),
});

export interface OwnNote {
  id: string;
  lines: string[];
}

function trimEnd(lines: string[]): string[] {
  const out = [...lines];
  while (out.length > 0 && (out.at(-1) ?? '').trim() === '') out.pop();
  return out;
}

/**
 * The oldest comment on the issue that our account wrote in the shape the writer makes, with the marker
 * last. null when there is none; 'gone' when the issue is not there. `get` answers JSON, or null on 404.
 */
export async function findOwnNote(
  get: (path: string) => Promise<unknown>,
  issueKey: string,
  marker: string,
  account: string,
): Promise<OwnNote | null | 'gone'> {
  const wanted = noteMarkerLine(marker);
  let startAt = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = await get(
      `/rest/api/2/issue/${encodeURIComponent(issueKey)}/comment?startAt=${startAt}&maxResults=${PAGE}&orderBy=created`,
    );
    if (answer === null) return 'gone';
    const read = CommentsSchema.safeParse(answer);
    if (!read.success) throw new Error('Jira Server answered with comments in a shape that is not read');
    for (const comment of read.data.comments) {
      if (comment.author?.name !== account) continue;
      const lines = linesOfOwnBody(comment.body);
      if (lines && trimEnd(lines).at(-1) === wanted) return { id: comment.id, lines };
    }
    startAt += read.data.comments.length;
    if (read.data.comments.length === 0 || (read.data.total !== undefined && startAt >= read.data.total)) {
      return null;
    }
  }
  throw new Error('the issue has more comments than can be looked through');
}

/** A note as the writer left it, with the marker and the attribution taken off. Never throws on what is stored. */
export function readNote(stored: string[], marker: string): TrackerNote {
  const lines = trimEnd(stored);
  if ((lines.at(-1) ?? '').trimEnd() === noteMarkerLine(marker)) lines.pop();
  // The signature, if the note has one, is not part of its words.
  takeSignatureLine(lines);
  let by: string | null = null;
  let added = false;
  const name = (lines.at(-1) ?? '').match(ATTRIBUTION)?.[1];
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
 * What is found of the signature of every note of our own account on one issue: a comment of ours whose
 * last line is a marker's line. A comment of ours that is no longer in the shape the writer makes (edited
 * by hand in the editor) is read as edited. 'gone' when the issue is not there. Only reads.
 */
export async function verifyOwnNotes(
  get: (path: string) => Promise<unknown>,
  issueKey: string,
  account: string,
  signer: NoteSigner,
): Promise<NoteVerificationReport | 'gone'> {
  const notes: NoteVerificationReport['notes'] = [];
  let startAt = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const answer = await get(
      `/rest/api/2/issue/${encodeURIComponent(issueKey)}/comment?startAt=${startAt}&maxResults=${PAGE}&orderBy=created`,
    );
    if (answer === null) return 'gone';
    const read = CommentsSchema.safeParse(answer);
    if (!read.success) throw new Error('Jira Server answered with comments in a shape that is not read');
    for (const comment of read.data.comments) {
      if (comment.author?.name !== account) continue;
      const own = linesOfOwnBody(comment.body);
      const lines = trimEnd(own ?? wikiToText(comment.body).split('\n'));
      const said = (lines.at(-1) ?? '').trim().match(MARKER_LINE)?.[1];
      const marker = said === undefined ? undefined : NoteMarkerSchema.safeParse(said).data;
      if (marker === undefined) continue;
      // Not in the shape the writer makes: somebody has written over it.
      notes.push({
        marker,
        state: own === null ? 'edited' : signer.verify(issueKey, marker, lines),
        at: null,
      });
    }
    startAt += read.data.comments.length;
    if (read.data.comments.length === 0 || (read.data.total !== undefined && startAt >= read.data.total)) {
      return { on: issueKey, notes, personal: 0 };
    }
  }
  throw new Error('the issue has more comments than can be looked through');
}
