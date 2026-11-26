import { type NoteStories, SliceStoriesRefusedError } from './slice-stories.js';
import { type ReadNote, readStructuredNote } from './structured-note.js';

/*
 * Which notes are a slice's, where a tracker shows several stories as one slice. Shared by every
 * tracker adapter that does, so that they cannot disagree. Nothing here asks anything of a
 * tracker: it is given what was found on each story.
 *
 * The rule, in one line: a note counts for a slice only if it was made for it. Every note written
 * for such a slice says, in a line of its own, the key the slice was shown under and every story
 * it was shown from at that moment; reading goes by that line, never by where a note happens to be.
 */

const KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const PREFIX = 'rangefinder-stories: ';
const MAX_MEMBERS = 100;

/** What a note says of the slice it was written for. */
export interface StoriesLine {
  /** The key the slice was shown under when the note was written. */
  under: string;
  /** Every story the slice was shown from at that moment. */
  members: string[];
  /**
   * Every story the slice was shown from when the note was first made. Carried unchanged each
   * time the note is replaced in place, so that what a note said at the start cannot be gained
   * later. Left out by a note that does not say.
   */
  first?: string[] | undefined;
}

/** The line as it is written, above the line that says who the note was recorded for. */
export const storiesLine = (line: StoriesLine): string =>
  `${PREFIX}${JSON.stringify({
    under: line.under,
    members: line.members.slice(0, MAX_MEMBERS),
    ...(line.first ? { first: line.first.slice(0, MAX_MEMBERS) } : {}),
  })}`;

/** What the line says, or null for anything that is not exactly such a line. */
export function parseStoriesLine(text: string): StoriesLine | null {
  if (!text.startsWith(PREFIX)) return null;
  let value: unknown;
  try {
    value = JSON.parse(text.slice(PREFIX.length));
  } catch {
    return null;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const { under, members, first, ...more } = value as Record<string, unknown>;
  if (Object.keys(more).length > 0) return null;
  if (typeof under !== 'string' || !KEY.test(under)) return null;
  const keys = (list: unknown): list is string[] =>
    Array.isArray(list) &&
    list.length > 0 &&
    list.length <= MAX_MEMBERS &&
    list.every((member) => typeof member === 'string' && KEY.test(member));
  if (!keys(members)) return null;
  if (first !== undefined && !keys(first)) return null;
  return { under, members, ...(first !== undefined ? { first } : {}) };
}

/** One of Rangefinder's own notes, as it was found on one story. */
export interface FoundNote {
  /** The story it is on. */
  on: string;
  marker: string;
  /** What the tracker knows it by, for replacing it in place. */
  id: string;
  /** Its words, without the lines the writer added. */
  text: string;
  by: string | null;
  /** When it was last written, in milliseconds; 0 when the tracker does not say. */
  at: number;
  /** When it was first made, in milliseconds; 0 when the tracker does not say. Never changed by a later write. */
  made?: number | undefined;
  /** Its line about the slice's stories, or null for a note written before there was one. */
  recorded: StoriesLine | null;
}

/**
 * Whether a note was made for the slice whose stories are now `current` (the one it is shown
 * under first).
 *
 * A note with its line counts when:
 * - its stories include a current story other than the one it is on (it was made for a slice
 *   this story and that one were both part of); or
 * - the key it was written under is a current story, is among its own stories, and so is at
 *   least one other current story; or
 * - it is on a current story, was written under a current key, and every current story is among
 *   its stories (the slice has only lost stories since).
 * So a note made when its story was a slice of its own never counts for a slice the story has
 * since been made part of.
 *
 * A note without the line (written before there was one) counts only when it is on a current
 * story and names that story's key or the key the slice is shown under; one that names no key at
 * all, only when it is on the story the slice is shown under. `named` is the key the note's own
 * data names.
 */
export function noteCounts(
  note: { on: string; recorded: StoriesLine | null; named: string | null },
  current: readonly string[],
): boolean {
  const lead = current[0];
  const { on, recorded } = note;
  if (recorded === null) {
    if (!current.includes(on)) return false;
    return note.named === null ? on === lead : note.named === on || note.named === lead;
  }
  const { under, members } = recorded;
  if (members.some((member) => member !== on && current.includes(member))) return true;
  if (current.includes(under) && members.includes(under)) {
    if (members.some((member) => member !== under && current.includes(member))) return true;
  }
  return current.includes(on) && current.includes(under) && current.every((story) => members.includes(story));
}

/** The key a note's own line of data names, for the kinds that hold one. */
const namedIn = (text: string): string | null => {
  const key = readStructuredNote(text)?.sliceKey;
  return typeof key === 'string' ? key : null;
};

/** The most stories that are read on the word of a note, beyond the slice's current stories. */
export const MAX_EXTRA_STORIES = 5;
/** How many steps names are followed: a story a note names, and a story a note on that story names. */
export const MAX_STORY_HOPS = 2;
const STORIES_AT_A_TIME = 4;

export interface GatheredNote extends FoundNote {
  counted: boolean;
}

/** Every note found for a slice, on its current stories and on the stories those notes name. */
export interface SliceNotes {
  /** The slice's stories now, the one it is shown under first. */
  current: string[];
  /** Stories read that are no longer among them, because a counted note names them. */
  extra: string[];
  /** True when notes named more stories than are followed. */
  over: boolean;
  /** Every own note found, in the order of the stories (current first), each saying whether it counts. */
  notes: GatheredNote[];
}

/**
 * Reads the notes of a slice: its current stories, then every story named in the stories of a
 * note found there that counts, and once more from those; at most MAX_EXTRA_STORIES beyond the
 * current ones. `load` answers with the own notes on one story, or 'gone'.
 */
export async function gatherSliceNotes(
  current: readonly string[],
  load: (story: string) => Promise<FoundNote[] | 'gone'>,
): Promise<SliceNotes> {
  const notes: GatheredNote[] = [];
  const read = new Set<string>(current);
  const extra: string[] = [];
  let over = false;
  let wave = [...current];
  for (let hop = 0; hop <= MAX_STORY_HOPS && wave.length > 0; hop += 1) {
    const found: GatheredNote[] = [];
    for (let at = 0; at < wave.length; at += STORIES_AT_A_TIME) {
      const batch = await Promise.all(wave.slice(at, at + STORIES_AT_A_TIME).map(load));
      for (const each of batch) {
        if (each === 'gone') continue;
        for (const note of each) {
          found.push({ ...note, counted: noteCounts({ ...note, named: namedIn(note.text) }, current) });
        }
      }
    }
    notes.push(...found);
    standingAlone(notes, current);
    const named: string[] = [];
    for (const note of found) {
      if (!note.counted || note.recorded === null) continue;
      for (const story of [note.recorded.under, ...note.recorded.members]) {
        if (!read.has(story) && !named.includes(story)) named.push(story);
      }
    }
    if (hop === MAX_STORY_HOPS) {
      if (named.length > 0) over = true;
      break;
    }
    const room = MAX_EXTRA_STORIES - extra.length;
    if (named.length > room) over = true;
    wave = named.slice(0, Math.max(0, room));
    for (const story of wave) {
      read.add(story);
      extra.push(story);
    }
  }
  return { current: [...current], extra, over, notes };
}

/**
 * The notes a slice wrote while it was shown from fewer stories than it had been: a slice of two
 * stories whose lead left scope goes on as one story, and what is kept then names that story
 * alone. Such a note counts once the stories are together again, when a note that counts was
 * made BEFORE it and said, when it was first made, that the story was one of the slice's. A story
 * with records of its own that is put into a slice later has no such earlier note, and its
 * records stay its own.
 */
function standingAlone(notes: GatheredNote[], current: readonly string[]): void {
  for (const note of notes) {
    if (note.counted || note.recorded === null || !current.includes(note.on)) continue;
    const { under, members } = note.recorded;
    if (!current.includes(under) || !members.every((member) => current.includes(member))) continue;
    const made = note.made ?? 0;
    if (made <= 0) continue;
    note.counted = notes.some((earlier) => {
      if (!earlier.counted || earlier.recorded === null || earlier === note) return false;
      const then = earlier.made ?? 0;
      if (then <= 0 || then >= made) return false;
      const first = earlier.recorded.first ?? earlier.recorded.members;
      return members.every((member) => first.includes(member)) && first.includes(under);
    });
  }
}

const iso = (at: number): string | null => (at > 0 ? new Date(at).toISOString() : null);

/** The counted notes of one kind, the one written last first; a tie goes to the earlier story. */
export function countedOf(gathered: SliceNotes, marker: string): GatheredNote[] {
  const order = [...gathered.current, ...gathered.extra];
  return gathered.notes
    .filter((note) => note.marker === marker && note.counted)
    .sort((a, b) => b.at - a.at || order.indexOf(a.on) - order.indexOf(b.on));
}

/**
 * What a reader is answered for one kind of note: the counted one written last, with where it
 * was found, every other counted one, the stories read that have left the slice and hold one,
 * and the stories that hold one that is not the slice's. Null when no note of the kind counts.
 */
export function answerFor(gathered: SliceNotes, marker: string): ReadNote | null {
  const [winner, ...others] = countedOf(gathered, marker);
  if (!winner) return null;
  const holders = [winner, ...others].map((note) => note.on);
  const left = gathered.extra.filter((story) => holders.includes(story));
  const notCounted = gathered.notes
    .filter((note) => note.marker === marker && !note.counted)
    .map((note) => note.on);
  const stories: NoteStories = {
    on: winner.on,
    members: [...gathered.current],
    also: others.map((note) => note.on),
    at: iso(winner.at),
    recorded: winner.recorded,
    ...(others.length > 0
      ? { others: others.map((note) => ({ on: note.on, text: note.text, by: note.by, at: iso(note.at) })) }
      : {}),
    ...(left.length > 0 ? { left } : {}),
    ...(notCounted.length > 0 ? { notCounted } : {}),
    ...(gathered.over ? { over: true } : {}),
  };
  return { text: winner.text, by: winner.by, stories };
}

/**
 * Where a note of one kind is to be written for a slice, given everything found for it, and
 * which note there it replaces. The rule: nothing is written over that was not read as the
 * slice's, and of the slice's the one read as the newest.
 *
 * - `choose`: a person's choice of the note on that story. Written again where it is. A note on
 *   a story that has left the slice is written on the story the slice is shown under instead,
 *   and only when that story holds none.
 * - `union`: on the story the slice is shown under, in place of the counted note there: the text
 *   holds what every counted note held.
 * - otherwise: in place of the newest counted note, where it is, when that is on a current story;
 *   failing that, a new note on the story the slice is shown under, when it holds none.
 * A story that would be written on and holds a note that does not count is never written on.
 */
export function writeTarget(
  gathered: SliceNotes,
  marker: string,
  how: { union?: boolean | undefined; choose?: string | undefined } = {},
): { on: string; replace: string | null; first: string[] } {
  const lead = gathered.current[0] as string;
  const of = gathered.notes.filter((note) => note.marker === marker);
  const at = (story: string) => of.find((note) => note.on === story);
  const target = (on: string, replaced: GatheredNote | undefined) => ({
    on,
    replace: replaced?.id ?? null,
    // What a note said when it was first made is carried, never rewritten.
    first: replaced?.recorded?.first ?? replaced?.recorded?.members ?? [...gathered.current],
  });
  const inTheWay = (held: GatheredNote) => {
    const key = readStructuredNote(held.text)?.sliceKey;
    return new SliceStoriesRefusedError('note_in_the_way', {
      story: held.on,
      ...(typeof key === 'string' ? { key } : {}),
    });
  };
  const onLead = at(lead);
  if (how.choose !== undefined) {
    const chosen = at(how.choose);
    if (!chosen) throw new SliceStoriesRefusedError('no_such_note', { story: how.choose });
    if (gathered.current.includes(chosen.on)) return target(chosen.on, chosen);
    if (onLead) throw new SliceStoriesRefusedError('not_the_newest', { story: lead, key: chosen.on });
    return target(lead, undefined);
  }
  if (how.union === true) {
    if (onLead && !onLead.counted) throw inTheWay(onLead);
    return target(lead, onLead);
  }
  const [winner] = countedOf(gathered, marker);
  if (winner && gathered.current.includes(winner.on)) return target(winner.on, winner);
  if (onLead) {
    if (!onLead.counted) throw inTheWay(onLead);
    throw new SliceStoriesRefusedError('not_the_newest', { story: lead, key: winner?.on });
  }
  return target(lead, undefined);
}

/** What a slice's page is told of its notes beyond the notes themselves. */
export interface NotesApart {
  /** The slice's stories now, the one it is shown under first. */
  members: string[];
  /** Stories no longer shown as part of the slice whose notes are still read: a counted note names them. */
  left: string[];
  /** True when notes named more stories than are read. */
  over: boolean;
  /** True when more stories are in scope than are read, so the slice may have stories not looked on. */
  incomplete: boolean;
  /**
   * Notes of Rangefinder's own on the slice's stories that were not made for this slice: made
   * when the story was a slice of its own, or for stories the slice no longer has. They feed
   * nothing. They are given so that a page can say they are there, and a person can take one up.
   */
  notCounted: Array<{ on: string; marker: string; text: string; by: string | null; at: string | null }>;
}

export function notesApart(gathered: SliceNotes, incomplete = false): NotesApart {
  return {
    members: [...gathered.current],
    left: gathered.extra.filter((story) => gathered.notes.some((note) => note.on === story && note.counted)),
    over: gathered.over,
    incomplete,
    notCounted: gathered.notes
      .filter((note) => !note.counted)
      .map((note) => ({ on: note.on, marker: note.marker, text: note.text, by: note.by, at: iso(note.at) })),
  };
}
