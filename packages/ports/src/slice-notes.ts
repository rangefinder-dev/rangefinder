import { PortUnavailableError } from './errors.js';
import { type NoteStories, SliceStoriesRefusedError } from './slice-stories.js';
import { type ReadNote, readStructuredNote } from './structured-note.js';

/*
 * Which notes are a slice's, where a tracker shows several stories as one slice. Shared by every
 * tracker adapter that does, so that they cannot disagree. Nothing here asks anything of a
 * tracker: it is given what was found on each story.
 *
 * The rule, in one line: a slice is its title. The stories of such a slice are put together by
 * their title with the platform taken off, made one in letter case and spacing; that title key
 * is what the slice IS. Every note written for it records the key, and a note counts for a slice
 * if and only if the key it records is the slice's now. Which stories the slice has, which of
 * them it is shown under, and when a note was written decide nothing.
 */

const KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const PREFIX = 'rangefinder-stories: ';
const MAX_MEMBERS = 100;
/** A title key is a title: Jira's summaries end at 255 characters. */
const MAX_TITLE = 300;
const PART = /^[A-Za-z0-9._:-]{1,80}$/;

/** The kind of note that only says where a slice's notes are: never a record. */
export const POINTER_MARKER = 'slice-pointer';

/** What a note says of the slice it was written for. */
export interface StoriesLine {
  /** The slice's title key: what the slice is. */
  title: string;
  /** The key the slice was shown under when the note was written. Told to people; decides nothing. */
  under: string;
  /** Every story of the slice known when the note was written: where its other notes may be. */
  members: string[];
  /**
   * For a kind that a slice may hold several of at once, each its own note: which one this is.
   * An approval is of one plan, and names that plan's hash here.
   */
  part?: string | undefined;
  /**
   * When the record was made, in milliseconds, where that is not when the note was written: a
   * copy keeps the time of what it was copied from, so that copying never makes it the newest.
   */
  at?: number | undefined;
  /** For a copy: who took it up, and the day. Who the record is by stays who made the original. */
  taken?: { by: string; on: string } | undefined;
  /**
   * The notes this one holds a copy of, each as `STORY#id`: taken up from another title, or from
   * before notes said their slice. Carried each time the note is written again, so that what
   * has been taken up is known for good.
   */
  of?: string[] | undefined;
}

const MAX_OF = 100;
const OF = /^[A-Za-z][A-Za-z0-9_]*-\d+#[A-Za-z0-9._:-]{1,100}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** How an original is named in `of`. */
export const copyOf = (story: string, id: string): string => `${story}#${id}`;

/** The line as it is written, above the line that says who the note was recorded for. */
export const storiesLine = (line: StoriesLine): string =>
  `${PREFIX}${JSON.stringify({
    title: line.title.slice(0, MAX_TITLE),
    under: line.under,
    members: line.members.slice(0, MAX_MEMBERS),
    ...(line.part !== undefined ? { part: line.part } : {}),
    ...(line.at !== undefined ? { at: line.at } : {}),
    ...(line.taken !== undefined ? { taken: { by: line.taken.by.slice(0, 100), on: line.taken.on } } : {}),
    ...(line.of !== undefined && line.of.length > 0 ? { of: line.of.slice(-MAX_OF) } : {}),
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
  const { title, under, members, part, at, taken, of, ...more } = value as Record<string, unknown>;
  if (Object.keys(more).length > 0) return null;
  if (typeof title !== 'string' || title === '' || title.length > MAX_TITLE) return null;
  if (typeof under !== 'string' || !KEY.test(under)) return null;
  if (!Array.isArray(members) || members.length === 0 || members.length > MAX_MEMBERS) return null;
  if (!members.every((member): member is string => typeof member === 'string' && KEY.test(member))) {
    return null;
  }
  if (part !== undefined && (typeof part !== 'string' || !PART.test(part))) return null;
  if (at !== undefined && (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0)) return null;
  let who: { by: string; on: string } | undefined;
  if (taken !== undefined) {
    if (taken === null || typeof taken !== 'object' || Array.isArray(taken)) return null;
    const { by, on, ...rest } = taken as Record<string, unknown>;
    if (Object.keys(rest).length > 0 || typeof by !== 'string' || by === '' || by.length > 100) return null;
    if (typeof on !== 'string' || !DAY.test(on)) return null;
    who = { by, on };
  }
  if (of !== undefined) {
    if (!Array.isArray(of) || of.length === 0 || of.length > MAX_OF) return null;
    if (!of.every((one): one is string => typeof one === 'string' && OF.test(one))) return null;
  }
  return {
    title,
    under,
    members,
    ...(part !== undefined ? { part } : {}),
    ...(at !== undefined ? { at } : {}),
    ...(who !== undefined ? { taken: who } : {}),
    ...(of !== undefined ? { of: of as string[] } : {}),
  };
}

/** One of Rangefinder's own notes, as it was found on one story. A story may hold several of one kind. */
export interface FoundNote {
  /** The story it is on. */
  on: string;
  marker: string;
  /** What the tracker knows it by, for replacing it in place. */
  id: string;
  /** Its words, without the lines the writer added. */
  text: string;
  by: string | null;
  /** When it was last written, in milliseconds; 0 when the tracker does not say. Orders notes; decides nothing else. */
  at: number;
  /** Its line about the slice, or null for a note written before notes carried one. */
  recorded: StoriesLine | null;
}

/** The key a note's own line of data names, for the kinds that hold one. */
const namedIn = (text: string): string | null => {
  const key = readStructuredNote(text)?.sliceKey;
  return typeof key === 'string' ? key : null;
};

/**
 * Whether a note is the slice's whose title key is `title` and whose stories are now `current`.
 *
 * A note with its line: if and only if the title key it records is `title`.
 *
 * A note with no line was written before notes said what slice they were for, so what its story
 * was called then cannot be known. On a story that is alone in its slice it counts as it always
 * did (it names that story's key, or names none). On a story shown as part of a slice of several
 * it does not count: the story may have been a slice of its own, under another title, when it
 * was written, and nothing in the note says otherwise. The page says it is there.
 */
export function noteCounts(
  note: { on: string; recorded: StoriesLine | null; named: string | null },
  title: string,
  current: readonly string[],
): boolean {
  if (note.recorded !== null) return note.recorded.title === title;
  if (current.length !== 1 || current[0] !== note.on) return false;
  return note.named === null || note.named === note.on;
}

/**
 * Kinds that are not a record by themselves but belong to another: a note of one from before
 * notes said their slice counts only while the one it belongs to does. (The markers are the
 * plan's and the specification's; they are named here because the rule is the same everywhere.)
 */
const LEGACY_WITH: Record<string, string> = {
  'plan-approval': 'plan',
  'plan-check': 'plan',
  'specification-log-v1': 'specification-v1',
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
  /** The slice's title key. */
  title: string;
  /** The slice's stories now, the one it is shown under first. */
  current: string[];
  /** Stories read that are no longer among them, because a counted note or pointer names them. */
  extra: string[];
  /** True when notes named more stories than are followed. */
  over: boolean;
  /** Stories the notes name that are not there any more (deleted, or moved out of the project). */
  gone: string[];
  /** Stories the notes name that the tracker would not or could not give just now: what they hold is not known. */
  unreadable: string[];
  /** Every own note found, in the order of the stories (current first), each saying whether it counts. */
  notes: GatheredNote[];
  /**
   * Where the tracker can say: the stories in scope, apart from the slice's own, that carry a
   * given title key now, by the same reading the notes were found with. A writer asks it at the
   * moment of a taking up: notes made under a title some story still carries are that slice's.
   */
  carrying?: ((title: string) => string[]) | undefined;
}

/**
 * Reads the notes of a slice: its current stories, then every story named by a note or a pointer
 * found there that counts, and once more from those; at most MAX_EXTRA_STORIES beyond the
 * current ones. A story read that way is read whatever it is called now and wherever it stands:
 * its notes count by the title they record, as every note does. `load` answers with the own
 * notes on one story, oldest first, or 'gone'.
 */
export async function gatherSliceNotes(
  title: string,
  current: readonly string[],
  load: (story: string) => Promise<FoundNote[] | 'gone'>,
): Promise<SliceNotes> {
  const notes: GatheredNote[] = [];
  const read = new Set<string>(current);
  const extra: string[] = [];
  const gone: string[] = [];
  const unreadable: string[] = [];
  let over = false;
  let wave = [...current];
  for (let hop = 0; hop <= MAX_STORY_HOPS && wave.length > 0; hop += 1) {
    const found: GatheredNote[] = [];
    for (let at = 0; at < wave.length; at += STORIES_AT_A_TIME) {
      const asked = wave.slice(at, at + STORIES_AT_A_TIME);
      const batch = await Promise.all(
        asked.map((story) =>
          // One of the slice's own stories failing fails the reading. A story read only on the
          // word of a note is said to be unreadable, and the rest is read.
          hop === 0
            ? load(story)
            : load(story).catch((error: unknown) => {
                if (error instanceof PortUnavailableError) return 'unreadable' as const;
                throw error;
              }),
        ),
      );
      for (const [place, each] of batch.entries()) {
        const story = asked[place] as string;
        if (each === 'unreadable') {
          unreadable.push(story);
          continue;
        }
        if (each === 'gone') {
          if (hop > 0) gone.push(story);
          continue;
        }
        // Every own note, however many of one kind a story holds: a kind's reader takes those
        // it can read, and a writer replaces only the one it read. A record's own time, where
        // its line says one, is the time it is ordered by.
        for (const note of each) {
          found.push({
            ...note,
            at: note.recorded?.at ?? note.at,
            counted: noteCounts({ ...note, named: namedIn(note.text) }, title, current),
          });
        }
      }
    }
    notes.push(...found);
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
  // A note from before notes said their slice, on a story alone in a slice that is its title,
  // counts KIND BY KIND, until the slice has a note of that kind under its title: from then on
  // the old one is only ever something a person may take up. No other kind affects it: a flag
  // step or a pointer says nothing of a plan. A kind that belongs to another (an approval to its
  // plan) goes when that one goes. A story with no platform is its ticket, and keeps what it held.
  if (!title.startsWith('=')) {
    const titled = new Set(
      notes.filter((note) => note.counted && note.recorded !== null).map((note) => note.marker),
    );
    for (const note of notes) {
      if (note.recorded !== null || !note.counted) continue;
      const main = LEGACY_WITH[note.marker];
      if (titled.has(note.marker) || (main !== undefined && titled.has(main))) note.counted = false;
    }
  }
  return { title, current: [...current], extra, over, gone, unreadable, notes };
}

/** What the note about to be replaced says it was copied from: carried into what replaces it. */
export function copiedInto(gathered: SliceNotes, replaced: string | null): string[] {
  if (replaced === null) return [];
  return gathered.notes.find((note) => note.id === replaced && note.counted)?.recorded?.of ?? [];
}

const iso = (at: number): string | null => (at > 0 ? new Date(at).toISOString() : null);

/** The counted notes of one kind, the one written last first; a tie goes to the earlier story. A pointer is no kind. */
export function countedOf(gathered: SliceNotes, marker: string): GatheredNote[] {
  const order = [...gathered.current, ...gathered.extra];
  return gathered.notes
    .filter((note) => note.marker === marker && note.counted)
    .sort((a, b) => b.at - a.at || order.indexOf(a.on) - order.indexOf(b.on));
}

/** Every story the slice is known to have or to have had: its own now, and those that were followed. */
export const knownStories = (gathered: SliceNotes): string[] => [...gathered.current, ...gathered.extra];

/**
 * What a reader is answered for one kind of note: the counted one written last, with where it
 * was found and every other counted one. Null when no note of the kind counts.
 */
export function answerFor(gathered: SliceNotes, marker: string): ReadNote | null {
  // A pointer says where to look and is never a record: no reader is answered with one.
  if (marker === POINTER_MARKER) return null;
  const [winner, ...others] = countedOf(gathered, marker);
  if (!winner) return null;
  const holders = [winner, ...others].map((note) => note.on);
  const left = gathered.extra.filter((story) => holders.includes(story));
  const stories: NoteStories = {
    on: winner.on,
    id: winner.id,
    title: gathered.title,
    members: [...gathered.current],
    also: [...new Set(others.map((note) => note.on).filter((story) => story !== winner.on))],
    at: iso(winner.at),
    recorded: winner.recorded,
    ...(others.length > 0
      ? {
          others: others.map((note) => ({
            on: note.on,
            id: note.id,
            text: note.text,
            by: note.by,
            at: iso(note.at),
            ...(note.recorded?.part !== undefined ? { part: note.recorded.part } : {}),
          })),
        }
      : {}),
    ...(left.length > 0 ? { left } : {}),
    ...(gathered.over ? { over: true } : {}),
  };
  return { text: winner.text, by: winner.by, stories };
}

/** What a slice's page is told of its notes beyond the notes themselves. */
export interface NotesApart {
  /** The slice's title key. */
  title: string;
  /** The slice's stories now, the one it is shown under first. */
  members: string[];
  /** Stories no longer shown as part of the slice whose notes are still read: a counted note or pointer names them. */
  left: string[];
  /** True when notes named more stories than are read. */
  over: boolean;
  /** Stories its notes name that are not there any more, and that could not be read just now. */
  gone: string[];
  unreadable: string[];
  /** How many stories beyond its own were read because a note or a pointer names them, whatever they held. */
  followed: number;
  /** True when more stories are in scope than are read, so the slice may have stories not looked on. */
  incomplete: boolean;
  /**
   * The titles notes here were made under that some story in scope still carries, with those
   * stories: the notes are then that slice's records, not anyone's to take up. Filled by the
   * tracker, which knows the stories; empty when none is.
   */
  alive: Array<{ title: string; stories: string[] }>;
  /**
   * Stories whose records may be an earlier piece of work under the same title, said and never
   * acted on: `finished` (a day) when the story is released while another has not started;
   * `notes` (a day) and `days` when its notes for the slice are older than the creation of the
   * slice's newest story by more than that many days. Filled by the tracker; empty when none.
   */
  reused: Array<{ story: string; finished: string | null; notes: string | null; days: number | null }>;
  /** How many notes of the slice's own were found, pointers apart. With none, earlier records may be out of view. */
  counted: number;
  /**
   * Notes of Rangefinder's own on the slice's stories that are not this slice's: made under
   * another title (`title` says which), or before notes said (`title` null). They feed nothing
   * and are never written over. Given so that a page can say they are there, and a person can
   * take them up.
   */
  notCounted: Array<{
    on: string;
    marker: string;
    id: string;
    title: string | null;
    part: string | null;
    text: string;
    by: string | null;
    at: string | null;
    /** True once a note of this slice's own says it holds a copy of this one. */
    taken: boolean;
  }>;
}

export function notesApart(gathered: SliceNotes, incomplete = false): NotesApart {
  const records = gathered.notes.filter((note) => note.marker !== POINTER_MARKER);
  const copied = new Set(gathered.notes.flatMap((note) => (note.counted ? (note.recorded?.of ?? []) : [])));
  return {
    title: gathered.title,
    members: [...gathered.current],
    left: gathered.extra.filter((story) => gathered.notes.some((note) => note.on === story && note.counted)),
    over: gathered.over,
    gone: [...gathered.gone],
    unreadable: [...gathered.unreadable],
    followed: gathered.extra.length,
    incomplete,
    alive: [],
    reused: [],
    counted: records.filter((note) => note.counted).length,
    notCounted: records
      .filter((note) => !note.counted && gathered.current.includes(note.on))
      .map((note) => ({
        on: note.on,
        marker: note.marker,
        id: note.id,
        title: note.recorded?.title ?? null,
        part: note.recorded?.part ?? null,
        text: note.text,
        by: note.by,
        at: iso(note.at),
        taken: copied.has(copyOf(note.on, note.id)),
      })),
  };
}

export interface WriteHow {
  /** A list: the text holds what every counted note of the kind held. Written on the story the slice is shown under. */
  union?: boolean | undefined;
  /** Which of several notes of the kind this is (see `StoriesLine.part`). */
  part?: string | undefined;
  /** For a new note with a part: the story to make it on, beside what it belongs to. */
  beside?: string | undefined;
  /** A person's choice or taking up: exactly this note, on this story, written again where it is. */
  replace?: { on: string; id: string } | undefined;
  /** Notes the kind could not read: never replaced. */
  spare?: readonly string[] | undefined;
  /** The note the write was made from (null: none). It must still be the one written last. */
  from?: { id: string | null } | undefined;
  /** The write is a copy taken up for the slice: a new note of its own, and never in place of another. */
  copy?: unknown;
}

/**
 * Where a note of one kind is to be written for a slice, given everything found for it, and
 * which note there it replaces. Only a note that counts for the slice is ever replaced, and of
 * those only the one the write was made from: a note made under another title, or before notes
 * said, is a different note, however alike, and the slice's goes beside it.
 *
 * - `replace`: a person named one note on one of the slice's stories. That one, where it is.
 * - `part`: in place of the counted note with the same part; failing that a new note, on
 *   `beside` when that is one of the slice's stories, else on the story the slice is shown under.
 * - `union`: on the story the slice is shown under, in place of its own counted note there
 *   (unless that one is to be spared), else a new note there.
 * - otherwise (one thing at a time): in place of the newest counted note, where it is, when that
 *   is on a current story; failing that a new note on the story the slice is shown under, but
 *   never when that story holds an older counted one, which a newer on a story that has left
 *   would then silently replace.
 */
export function writeTarget(
  gathered: SliceNotes,
  marker: string,
  how: WriteHow = {},
): { on: string; replace: string | null } {
  const lead = gathered.current[0] as string;
  const spare = new Set(how.spare ?? []);
  if (how.replace !== undefined) {
    const { on, id } = how.replace;
    const named = gathered.notes.find((note) => note.on === on && note.id === id && note.marker === marker);
    if (!named || !gathered.current.includes(on)) {
      throw new SliceStoriesRefusedError('no_such_note', { story: on });
    }
    // Written again in place only while it is the slice's, as read just now: if its stories were
    // retitled since the page was read it records another title, and rewriting it here would
    // carry another slice's note over to this one.
    if (!named.counted) throw new SliceStoriesRefusedError('changed_since_read', { story: on });
    return { on, replace: id };
  }
  // A copy is a new note of the slice's own on the story it is shown under: nothing is replaced
  // by it. Checked once more, by what was read just now: notes made under a title that a story
  // in scope carries (again) are that slice's records, and are not copied.
  if (how.copy !== undefined) {
    const under = (how.copy as { under?: unknown } | null)?.under;
    const still = typeof under === 'string' ? (gathered.carrying?.(under) ?? []) : [];
    if (still.length > 0) throw new SliceStoriesRefusedError('title_still_used', { stories: still });
    return { on: lead, replace: null };
  }
  const every = countedOf(gathered, marker).filter((note) => !spare.has(note.id));
  // A note from before notes said their slice is never the one replaced for a slice that is its
  // title: what is written goes beside it, and the old one stays as it was.
  const counted = every.filter((note) => gathered.title.startsWith('=') || note.recorded !== null);
  if (how.part !== undefined) {
    const same = counted.find(
      (note) => note.recorded?.part === how.part && gathered.current.includes(note.on),
    );
    if (same) return { on: same.on, replace: same.id };
    const beside = how.beside !== undefined && gathered.current.includes(how.beside) ? how.beside : lead;
    return { on: beside, replace: null };
  }
  const whole = counted.filter((note) => note.recorded?.part === undefined);
  const onLead = whole.find((note) => note.on === lead);
  if (how.union === true) {
    // A list is written as everything every story holds. With a named story unread, what it
    // holds is not in it, and writing would make the lead's note look whole when it is not.
    if (gathered.unreadable.length > 0) {
      throw new SliceStoriesRefusedError('story_unreadable', { story: gathered.unreadable[0] });
    }
    return { on: lead, replace: onLead?.id ?? null };
  }
  const [winner] = whole;
  // Made from a note that is no longer the newest, or from none when there now is one: another
  // act came between the reading and this write, and it is not written over unread. What it was
  // made from may be a note from before grouping: read, and then left where it is.
  const [read] = every.filter((note) => note.recorded?.part === undefined);
  if (how.from !== undefined && (read?.id ?? null) !== how.from.id) {
    throw new SliceStoriesRefusedError('changed_since_read', { story: read?.on });
  }
  if (winner && gathered.current.includes(winner.on)) return { on: winner.on, replace: winner.id };
  if (winner && onLead) {
    throw new SliceStoriesRefusedError('not_the_newest', { story: lead, key: winner.on });
  }
  return { on: lead, replace: null };
}

/**
 * The pointers a write for a slice of several stories is to leave: on every current story but
 * the one written on, a note that names the slice's title and every story known. A pointer that
 * already names them all is left alone; one that names fewer is written again. Bounded by the
 * slice's own stories.
 */
export function pointersWanted(
  gathered: SliceNotes,
  writtenOn: string,
): Array<{ on: string; replace: string | null; members: string[] }> {
  if (gathered.current.length < 2) return [];
  const known = knownStories(gathered);
  return gathered.current.flatMap((story) => {
    if (story === writtenOn) return [];
    const held = gathered.notes.find(
      (note) => note.on === story && note.marker === POINTER_MARKER && note.counted,
    );
    if (held?.recorded && known.every((one) => held.recorded?.members.includes(one))) return [];
    return [{ on: story, replace: held?.id ?? null, members: known }];
  });
}

/** The words of a pointer: for whoever reads the ticket. Only its line of stories is ever read back. */
export const pointerText = (members: readonly string[]): string =>
  `Rangefinder shows this story as part of one slice with others (${members.slice(0, 20).join(', ')}) and keeps that slice's notes on them. This note only says where to look. Please leave it in place.`;

/** What a write says of a copy it makes: see `NoteInput.copy`. */
export interface CopyOf {
  by: string | null;
  at: number | null;
  of: readonly string[];
  /** The title the originals were made under, for a taking up from another title. */
  under?: string | undefined;
}

/**
 * The line of a note about to be written for a slice: its title, where it was written from,
 * every story known, and what it holds copies of (what the note it replaces said, and what this
 * write adds). A copy of one thing keeps the time of its original and says who took it up.
 */
export function lineOfWrite(
  gathered: SliceNotes,
  replaced: string | null,
  how: {
    under: string;
    marker?: string | undefined;
    part?: string | undefined;
    union?: boolean | undefined;
    copy?: CopyOf | undefined;
  },
  taker: { name: string; today: string },
): StoriesLine {
  // A first write of a kind under the title carries what the notes of the kind from before
  // grouping held (the kind's reader gave them to the writer with the rest), and says so: they
  // stop counting with this write, and are marked as carried so that they are not offered again.
  const carried =
    // Only a list carries: one thing at a time is a new thing, and the old one stays an offer.
    how.marker === undefined || how.union !== true || how.copy !== undefined || gathered.title.startsWith('=')
      ? []
      : gathered.notes
          .filter((note) => note.marker === how.marker && note.counted && note.recorded === null)
          .map((note) => copyOf(note.on, note.id));
  const of = [...new Set([...copiedInto(gathered, replaced), ...carried, ...(how.copy?.of ?? [])])];
  const one = how.copy !== undefined && how.union !== true;
  return {
    title: gathered.title,
    under: how.under,
    members: knownStories(gathered),
    ...(how.part !== undefined ? { part: how.part } : {}),
    ...(one && how.copy?.at != null ? { at: how.copy.at } : {}),
    ...(one ? { taken: { by: taker.name.slice(0, 100) || 'a signed-in person', on: taker.today } } : {}),
    ...(of.length > 0 ? { of } : {}),
  };
}

/** The name a copy of one thing is recorded for: who made the original, when that is known. */
export const copyBy = (how: {
  union?: boolean | undefined;
  copy?: CopyOf | undefined;
}): string | null | undefined =>
  how.copy !== undefined && how.union !== true ? (how.copy.by ?? 'a person who was not recorded') : undefined;

/** Whether a note of the slice's own already says it holds a copy of every one of these: nothing more is to be written. */
export function alreadyCopied(gathered: SliceNotes, of: readonly string[]): boolean {
  if (of.length === 0) return false;
  const held = new Set(gathered.notes.flatMap((note) => (note.counted ? (note.recorded?.of ?? []) : [])));
  return of.every((one) => held.has(one));
}
