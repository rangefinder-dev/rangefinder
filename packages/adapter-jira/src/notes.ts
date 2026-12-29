import {
  type FoundNote,
  MAX_NOTE_CHARS,
  MAX_NOTE_NAME_CHARS,
  NoteMarkerSchema,
  type NoteSigner,
  type NoteVerificationReport,
  PERSON_GATE_MARKER,
  type PersonGateNote,
  PortUnavailableError,
  parseStoriesLine,
  plainText,
  type StoriesLine,
  type TrackerNote,
  takeSignatureLine,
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
        author: z
          .object({ accountId: z.string().optional(), displayName: z.unknown().optional() })
          .optional(),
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
      const lines = adfToText(comment.body).split('\n');
      if (lines.at(-1) === wanted && !ofASliceByTitle(lines, issueKey))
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
 * A comment that ends with a person's marker, as a note: its text without that line, who Jira
 * says wrote it and when Jira says it was made. Null when the comment is not one.
 */
function markedNote(
  comment: { body: unknown; author?: { displayName?: unknown } | undefined; created?: unknown },
  wanted: string,
): PersonGateNote | null {
  const lines = adfToText(comment.body).split('\n');
  if (lines.at(-1) !== wanted) return null;
  const text = lines.slice(0, -1).join('\n').trim();
  if (text === '') return null;
  const name =
    typeof comment.author?.displayName === 'string' ? plainText(comment.author.displayName).trim() : '';
  const made =
    typeof comment.created === 'string' || typeof comment.created === 'number'
      ? new Date(comment.created).getTime()
      : Number.NaN;
  return {
    text: text.slice(0, MAX_NOTE_CHARS),
    author: name === '' ? null : name.slice(0, MAX_NOTE_NAME_CHARS),
    at: Number.isFinite(made) && made > 0 ? new Date(made).toISOString() : null,
  };
}

/**
 * The text of every comment on the issue, by anyone, whose last line is the marker line: oldest
 * first, without that line. For notes people write themselves. None when the issue is not there.
 */
export async function findMarkedTexts(
  get: (path: string) => Promise<unknown>,
  issueKey: string,
  marker: string,
): Promise<PersonGateNote[]> {
  const wanted = noteMarkerLine(marker);
  const comments = `/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`;
  const texts: PersonGateNote[] = [];
  let startAt = 0;
  for (let page = 0; page < MAX_COMMENT_PAGES; page += 1) {
    const body = await get(`${comments}?startAt=${startAt}&maxResults=${COMMENT_PAGE_SIZE}&orderBy=created`);
    if (body === null) return [];
    const result = parseAnswer(CommentPageSchema, body);
    for (const comment of result.comments) {
      const note = markedNote(comment, wanted);
      if (note) texts.push(note);
    }
    startAt += result.comments.length;
    if (result.comments.length === 0 || (result.total !== undefined && startAt >= result.total)) return texts;
  }
  throw new PortUnavailableError(
    'tracker',
    new Error('the Jira issue has more comments than can be looked through'),
  );
}

/**
 * Whether a note says it was written for a slice known by its title: one made while stories
 * were shown as one slice (`tracker.platformStories`), for a slice of a platform's stories. With
 * that setting off such a note is not the ticket's own: it is neither read nor written over, so
 * that switching the setting off and on again destroys nothing. A note that names the ticket
 * itself (`=KEY`), or says nothing, is the ticket's, as it always was.
 */
function ofASliceByTitle(lines: readonly string[], issueKey: string): boolean {
  // A signature line, where there is one, sits between those lines and the marker: it is not part of what they say.
  const tail = lines.slice(0, -1);
  takeSignatureLine(tail);
  const recorded = parseStoriesLine(tail.at(-2) ?? '') ?? parseStoriesLine(tail.at(-1) ?? '');
  return recorded !== null && recorded.title !== `=${issueKey}`;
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
      const lines = adfToText(comment.body).split('\n');
      const marker = wanted.get(lines.at(-1) ?? '');
      if (marker !== undefined && !found.has(marker) && !ofASliceByTitle(lines, issueKey))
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
  const { text, by } = readNoteParts(body, marker);
  return { text, by };
}

/**
 * As `readNote`, with what the note says of its slice's stories: the line the writer adds above
 * the line saying who the note was for, where stories are shown as one slice. That line is taken
 * off the words like the others, and is null for a note that has none.
 */
export function readNoteParts(
  body: unknown,
  marker: string,
): { text: string; by: string | null; recorded: StoriesLine | null } {
  const lines = adfToExactText(body).split('\n');
  // Blank lines under the marker (an edit by hand leaves them) are not part of anything.
  while (lines.length > 0 && (lines.at(-1) ?? '').trim() === '') lines.pop();
  if ((lines.at(-1) ?? '').trimEnd() === noteMarkerLine(marker)) lines.pop();
  // The signature, if the note has one, is not part of its words.
  takeSignatureLine(lines);

  let by: string | null = null;
  let added = false;
  const name = (lines.at(-1) ?? '').match(ATTRIBUTION)?.[1];
  if (name !== undefined) {
    lines.pop();
    added = true;
    // A name longer than the writer ever writes is someone's edit, and is not passed on as a name.
    if (name.length <= MAX_NOTE_NAME_CHARS) by = name;
  }
  const recorded = parseStoriesLine(lines.at(-1) ?? '');
  if (recorded !== null) {
    lines.pop();
    added = true;
  }
  if (added && lines.at(-1) === '') lines.pop();
  return { text: cut(plainText(lines.join('\n')), MAX_NOTE_CHARS), by, recorded };
}

/** The last line of one of our notes, and the marker it carries. */
const MARKER_LINE = /^rangefinder:(.+)$/;

/**
 * Every note of our own on one issue, whatever its marker and oldest first: each comment written
 * by `account` whose last line is a marker's line. A story may hold several of one kind, each
 * made for a slice of another title; which is which is for the caller, by the line each carries.
 * One pass over the issue's comments, to the end. 'gone' when the issue is not there.
 */
export async function ownNotesOn(
  get: (path: string) => Promise<unknown>,
  issueKey: string,
  account: string,
  /**
   * In the same pass: the text of every comment, by anyone, whose last line is this marker's
   * line (notes people wrote themselves), put into `into` oldest first.
   */
  marked?: { marker: string; into: PersonGateNote[] },
): Promise<FoundNote[] | 'gone'> {
  const alsoWanted = marked ? noteMarkerLine(marked.marker) : null;
  const found: FoundNote[] = [];
  const comments = `/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`;
  let startAt = 0;
  for (let page = 0; page < MAX_COMMENT_PAGES; page += 1) {
    const body = await get(`${comments}?startAt=${startAt}&maxResults=${COMMENT_PAGE_SIZE}&orderBy=created`);
    if (body === null) return 'gone';
    const result = parseAnswer(CommentPageSchema, body);
    for (const comment of result.comments) {
      if (marked && alsoWanted !== null) {
        if (adfToText(comment.body).split('\n').at(-1) === alsoWanted) {
          const note = markedNote(comment, alsoWanted);
          if (note) marked.into.push(note);
          continue;
        }
      }
      // The same two conditions as for one note, always both: our account, and a marker line last.
      if (comment.author?.accountId !== account) continue;
      const said = (adfToText(comment.body).split('\n').at(-1) ?? '').match(MARKER_LINE)?.[1];
      const marker = said === undefined ? undefined : NoteMarkerSchema.safeParse(said).data;
      if (marker === undefined) continue;
      found.push({
        on: issueKey,
        marker,
        id: comment.id,
        ...readNoteParts(comment.body, marker),
        at: writtenAt(comment),
      });
    }
    startAt += result.comments.length;
    if (result.comments.length === 0 || (result.total !== undefined && startAt >= result.total)) {
      return found;
    }
  }
  throw new PortUnavailableError(
    'tracker',
    new Error('the Jira issue has more comments than can be looked through'),
  );
}

/** Cut between characters, so the end is never half of a pair. */
function cut(value: string, max: number): string {
  if (value.length <= max) return value;
  const end = value.charCodeAt(max - 1);
  // A high surrogate left last would be half a character.
  return value.slice(0, end >= 0xd800 && end <= 0xdbff ? max - 1 : max);
}

/**
 * What is found of the signature of every note of our own on one issue, and how many comments
 * a person wrote with their own connection (a gate comment, which is never signed). One pass over
 * the comments. 'gone' when the issue is not there. Only reads: a note is never changed or hidden
 * for what this finds.
 */
export async function verifyOwnNotes(
  get: (path: string) => Promise<unknown>,
  issueKey: string,
  account: string,
  signer: NoteSigner,
): Promise<NoteVerificationReport | 'gone'> {
  const notes: NoteVerificationReport['notes'] = [];
  let personal = 0;
  const person = noteMarkerLine(PERSON_GATE_MARKER);
  const comments = `/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`;
  let startAt = 0;
  for (let page = 0; page < MAX_COMMENT_PAGES; page += 1) {
    const body = await get(`${comments}?startAt=${startAt}&maxResults=${COMMENT_PAGE_SIZE}&orderBy=created`);
    if (body === null) return 'gone';
    const result = parseAnswer(CommentPageSchema, body);
    for (const comment of result.comments) {
      const lines = adfToExactText(comment.body).split('\n');
      while (lines.length > 0 && (lines.at(-1) ?? '').trim() === '') lines.pop();
      const last = (lines.at(-1) ?? '').trim();
      if (last === person) {
        personal += 1;
        continue;
      }
      if (comment.author?.accountId !== account) continue;
      const said = last.match(MARKER_LINE)?.[1];
      const marker = said === undefined ? undefined : NoteMarkerSchema.safeParse(said).data;
      if (marker === undefined) continue;
      const at = writtenAt(comment);
      notes.push({
        marker,
        state: signer.verify(issueKey, marker, lines),
        at: at > 0 ? new Date(at).toISOString() : null,
      });
    }
    startAt += result.comments.length;
    if (result.comments.length === 0 || (result.total !== undefined && startAt >= result.total)) {
      return { on: issueKey, notes, personal };
    }
  }
  throw new PortUnavailableError(
    'tracker',
    new Error('the Jira issue has more comments than can be looked through'),
  );
}
