import {
  MAX_NOTE_CHARS,
  MAX_NOTE_NAME_CHARS,
  PortUnavailableError,
  plainText,
  type TrackerNote,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { adfToExactText, adfToText } from './adf.js';
import { parseAnswer } from './http.js';

/*
 * How one of Rangefinder's notes is found among a Jira issue's comments, and read back. Shared by the
 * writer (which replaces the note) and the reader, so that the two can never disagree about which
 * comment the note is.
 *
 * The shapes here are written from memory of Jira Cloud's REST API v3. They have NOT been checked
 * against a real Jira site. See "Not yet proved" in docs/jira.md.
 */

/** A comment id is a number. It is checked before it is placed in an address. */
export const COMMENT_ID = /^\d{1,20}$/;
const COMMENT_PAGE_SIZE = 100;
/** Jira's page limit is far below this; anything larger is not a response we should try to hold. */
const MAX_PAGE = 5000;
/** 5,000 comments on one ticket. Past that we stop looking and say so: what we have not seen we do not guess. */
const MAX_COMMENT_PAGES = 50;

/** The last line of a note. Plain words, so it is harmless to a reader and can be found again. */
export const noteMarkerLine = (marker: string): string => `rangefinder:${marker}`;

/** The line above the marker, as `noteAttribution` writes it, with the name it carries. */
const ATTRIBUTION = /^Recorded by Rangefinder on behalf of (.+)\.$/;

const CommentPageSchema = z.object({
  comments: z
    .array(
      z.object({
        id: z.string().regex(COMMENT_ID),
        body: z.unknown(),
        author: z.object({ accountId: z.string().optional() }).optional(),
        // When it was last written, as Jira says it. Only ever compared, between our own notes.
        updated: z.unknown().optional(),
        created: z.unknown().optional(),
      }),
    )
    .max(MAX_PAGE),
  total: z.number().int().min(0).optional(),
});
const MyselfSchema = z.object({ accountId: z.string().min(1).max(200) });

/** The account id in the answer to GET /rest/api/3/myself. */
export const accountOf = (myself: unknown): string => parseAnswer(MyselfSchema, myself).accountId;

export interface OwnNote {
  id: string;
  /** The comment's body as Jira holds it. */
  body: unknown;
  /**
   * When Jira says the comment was last written, in milliseconds, and 0 when it does not say or
   * what it says is no time: a note with no time is taken for the oldest.
   */
  at: number;
}

/** A comment's time of last writing: when it was updated, failing that when it was made. */
function writtenAt(comment: { updated?: unknown; created?: unknown }): number {
  for (const said of [comment.updated, comment.created]) {
    const at = typeof said === 'string' ? Date.parse(said) : typeof said === 'number' ? said : Number.NaN;
    if (Number.isFinite(at) && at > 0) return at;
  }
  return 0;
}

/**
 * The oldest comment on the issue that was written by `account` and whose last line is the marker
 * line; null when there is none; 'gone' when the issue is not there (or went away while we looked).
 *
 * `get` makes one GET request for a path and resolves to null on a 404. Nothing else is asked for.
 * An issue with more comments than can be looked through rejects with PortUnavailableError.
 */
export async function findOwnNote(
  get: (path: string) => Promise<unknown>,
  issueKey: string,
  marker: string,
  account: string,
): Promise<OwnNote | null | 'gone'> {
  const wanted = noteMarkerLine(marker);
  const comments = `/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`;
  let startAt = 0;
  for (let page = 0; page < MAX_COMMENT_PAGES; page += 1) {
    const body = await get(`${comments}?startAt=${startAt}&maxResults=${COMMENT_PAGE_SIZE}&orderBy=created`);
    if (body === null) return 'gone';
    const result = parseAnswer(CommentPageSchema, body);
    for (const comment of result.comments) {
      // Other people's comments are untrusted: a strange one is simply not ours, and theirs is never read further.
      // Both conditions, always: the marker alone is text anybody can type, and their comment is not our note.
      if (comment.author?.accountId !== account) continue;
      if (adfToText(comment.body).split('\n').at(-1) === wanted)
        return { id: comment.id, body: comment.body, at: writtenAt(comment) };
    }
    startAt += result.comments.length;
    if (result.comments.length === 0 || (result.total !== undefined && startAt >= result.total)) return null;
  }
  // The note may be further on. Better to say we could not look than to answer for what we did not see.
  throw new PortUnavailableError(
    'tracker',
    new Error('the Jira issue has more comments than can be looked through'),
  );
}

/**
 * As `findOwnNote`, for several markers in one pass over the issue's comments: the oldest own
 * comment for each marker, and nothing for a marker with none. It stops as soon as every marker
 * has been found. 'gone' when the issue is not there.
 */
export async function findOwnNotes(
  get: (path: string) => Promise<unknown>,
  issueKey: string,
  markers: readonly string[],
  account: string,
): Promise<Map<string, OwnNote> | 'gone'> {
  const wanted = new Map(markers.map((marker) => [noteMarkerLine(marker), marker]));
  const found = new Map<string, OwnNote>();
  const comments = `/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`;
  let startAt = 0;
  for (let page = 0; page < MAX_COMMENT_PAGES; page += 1) {
    const body = await get(`${comments}?startAt=${startAt}&maxResults=${COMMENT_PAGE_SIZE}&orderBy=created`);
    if (body === null) return 'gone';
    const result = parseAnswer(CommentPageSchema, body);
    for (const comment of result.comments) {
      // The same two conditions as for one note, always both: our account, and the marker line last.
      if (comment.author?.accountId !== account) continue;
      const marker = wanted.get(adfToText(comment.body).split('\n').at(-1) ?? '');
      if (marker !== undefined && !found.has(marker))
        found.set(marker, { id: comment.id, body: comment.body, at: writtenAt(comment) });
    }
    if (found.size === wanted.size) return found;
    startAt += result.comments.length;
    if (result.comments.length === 0 || (result.total !== undefined && startAt >= result.total)) return found;
  }
  throw new PortUnavailableError(
    'tracker',
    new Error('the Jira issue has more comments than can be looked through'),
  );
}

/**
 * A found note's words and who it was recorded for. Exactly what the writer added is taken off the
 * end, and no more: the marker line, the line saying who it was for, and the one blank line above
 * that. So words that themselves end with a line looking like either come back whole.
 *
 * Never throws on what is stored: a note someone has since edited by hand is read as it now stands,
 * tidied as the writer tidies, and cut to the length a note may have.
 */
export function readNote(body: unknown, marker: string): TrackerNote {
  const lines = adfToExactText(body).split('\n');
  // Blank lines under the marker (an edit by hand leaves them) are not part of anything.
  while (lines.length > 0 && (lines.at(-1) ?? '').trim() === '') lines.pop();
  if ((lines.at(-1) ?? '').trimEnd() === noteMarkerLine(marker)) lines.pop();

  let by: string | null = null;
  const name = (lines.at(-1) ?? '').match(ATTRIBUTION)?.[1];
  if (name !== undefined) {
    lines.pop();
    // A name longer than the writer ever writes is someone's edit, and is not passed on as a name.
    if (name.length <= MAX_NOTE_NAME_CHARS) by = name;
    if (lines.at(-1) === '') lines.pop();
  }
  return { text: cut(plainText(lines.join('\n')), MAX_NOTE_CHARS), by };
}

/** Cut between characters, so the end is never half of a pair. */
function cut(value: string, max: number): string {
  if (value.length <= max) return value;
  const end = value.charCodeAt(max - 1);
  // A high surrogate left last would be half a character.
  return value.slice(0, end >= 0xd800 && end <= 0xdbff ? max - 1 : max);
}

/** How many stories' comments are listed at once for one slice shown from several stories. */
const STORIES_AT_A_TIME = 4;

/**
 * The notes of a slice shown from several stories: each story's own note for each marker (as
 * `findOwnNotes` finds it on one issue), and of those the one written last. Two written at the
 * same moment, or with no time, are told apart by the order of `stories`, the first winning: so
 * the answer never depends on which listing came back first. `stories` is the slice's own, the
 * one it is shown under first; no other issue is ever looked at. A story that has gone since the
 * stories were read holds nothing.
 */
export async function findStoriesNotes(
  get: (path: string) => Promise<unknown>,
  stories: readonly string[],
  markers: readonly string[],
  account: string,
): Promise<Map<string, { on: string; note: OwnNote; also: string[] }>> {
  const each: Array<Map<string, OwnNote> | 'gone'> = [];
  for (let at = 0; at < stories.length; at += STORIES_AT_A_TIME) {
    const batch = stories.slice(at, at + STORIES_AT_A_TIME);
    each.push(...(await Promise.all(batch.map((story) => findOwnNotes(get, story, markers, account)))));
  }
  const chosen = new Map<string, { on: string; note: OwnNote; also: string[] }>();
  for (const marker of markers) {
    const holders: Array<{ on: string; note: OwnNote }> = [];
    stories.forEach((story, index) => {
      const found = each[index];
      const note = found === undefined || found === 'gone' ? undefined : found.get(marker);
      if (note) holders.push({ on: story, note });
    });
    // The first of the latest: `holders` is in the order of the stories, so a tie goes to the earlier.
    let best: { on: string; note: OwnNote } | undefined;
    for (const holder of holders) if (best === undefined || holder.note.at > best.note.at) best = holder;
    if (best === undefined) continue;
    const winner = best;
    chosen.set(marker, {
      ...winner,
      also: holders.filter((holder) => holder.on !== winner.on).map((holder) => holder.on),
    });
  }
  return chosen;
}
