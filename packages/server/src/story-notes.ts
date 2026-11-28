import type { Deps } from '@rangefinder-dev/compose';
import { releaseSettings } from '@rangefinder-dev/compose';
import { brief, FLAG_NOTE_MARKER, type Slice, type User } from '@rangefinder-dev/core';
import { parsePlanText } from '@rangefinder-dev/plan';
import {
  copyOf,
  everyNote,
  type NotesApart,
  PortUnavailableError,
  type ReadNote,
  readNotes,
  readStructuredNote,
  SliceStoriesRefusedError,
  wasKeptAs,
} from '@rangefinder-dev/ports';
import { proofMarker, RELEASE_DECISION_MARKER } from '@rangefinder-dev/release';
import { SPEC_LOG_MARKER, SPEC_MARKER, specificationReads } from '@rangefinder-dev/specify';
import { GATE_LOG_MARKER, recordGate } from './gate-log.js';
import { DECISION_MARKER, EXPECTATION_MARKER } from './learn.js';
import { PLAN_APPROVAL_MARKER, PLAN_MARKER } from './plan-page.js';
import { POSITION_WHY_MARKER } from './position-why.js';
import { SHAPE_MARKER } from './shape.js';
import { SLICE_CARD_MARKER } from './slicing.js';

/*
 * A slice the tracker shows from several stories keeps its notes on its stories, and which
 * stories those are can change. Nothing is carried over silently and nothing is dropped
 * silently; this is what the slice's page says of it:
 * - a story that has left the slice whose notes are still read;
 * - a note on one of its stories that was not made for this slice, and so counts for nothing;
 * - a plan or a specification that more than one story holds, and which is used;
 * - a note kept when the slice was shown under another key;
 * - examples whose ids follow the story the slice is shown under, and ids that no longer match
 *   what was recorded.
 * And the one thing a person can do about it here: say which story's plan, or specification, is
 * the slice's. It reads every kind of note Rangefinder keeps, once.
 */

/** The marker of the note `rangefinder plan record` leaves: the result of a plan check. */
const PLAN_CHECK_MARKER = 'plan-check';

interface Kind {
  marker: string;
  /** "its plan", for "its plan is on CLAIM-30". */
  noun: string;
  /** "its plan was kept", for "This slice was CLAIM-31 when its plan was kept". */
  when: string;
  /** The key the note's own data names, for a kind that names one. */
  recorded?: (text: string) => string | null;
  /** True for a kind that is a list: every story's is used, so there is no "which is used" to say. */
  union?: boolean;
  /** For the kinds a person can choose between. */
  choose?: 'plan' | 'specification';
  /** For those kinds: whether a note's text reads as one. One that does not is never offered, and never chosen. */
  reads?: (text: string) => boolean;
  /** False for a kind that is never copied: an approval is only ever the act of whoever approved. */
  carried?: boolean;
  /** A kind that is one thing at a time and holds data: one that cannot be read beside one that can is named. */
  named?: boolean;
  /** A kind that belongs to another (the check of a plan, the log of a specification) and goes where it goes. */
  with?: string;
}

/** The slice a note's line of data names: every note that holds data names it the same way. */
const inData = (text: string): string | null => {
  const key = readStructuredNote(text)?.sliceKey;
  return typeof key === 'string' ? key : null;
};

function kindsOf(environments: readonly string[]): Kind[] {
  return [
    {
      marker: PLAN_MARKER,
      noun: 'its plan',
      when: 'its plan was kept',
      recorded: inData,
      choose: 'plan',
      reads: (text) => parsePlanText(text).ok,
    },
    {
      marker: PLAN_APPROVAL_MARKER,
      noun: 'the approval of its plan',
      when: 'its plan was approved',
      carried: false,
    },
    {
      marker: PLAN_CHECK_MARKER,
      noun: 'the check of its plan',
      when: 'its plan was last checked',
      with: PLAN_MARKER,
    },
    { marker: GATE_LOG_MARKER, noun: 'its gate log', when: 'its gate log was last added to', union: true },
    {
      marker: SPEC_MARKER,
      noun: 'its specification',
      when: 'its specification was first kept',
      recorded: inData,
      choose: 'specification',
      reads: specificationReads,
    },
    {
      marker: SPEC_LOG_MARKER,
      noun: 'the decision log of its specification',
      when: 'the decision log of its specification was first kept',
      recorded: inData,
      with: SPEC_MARKER,
    },
    ...environments.map((environment) => ({
      marker: proofMarker(environment),
      noun: `its evidence in ${environment}`,
      when: `evidence in ${environment} was last recorded`,
      union: true,
    })),
    {
      marker: FLAG_NOTE_MARKER,
      noun: 'the record of its flag',
      when: 'a step of its flag was last recorded',
      union: true,
    },
    {
      marker: RELEASE_DECISION_MARKER,
      noun: 'its release decisions',
      when: 'a release decision was last recorded',
      union: true,
    },
    {
      marker: POSITION_WHY_MARKER,
      noun: 'the why of its position',
      when: 'the why of its position was written',
      recorded: inData,
      named: true,
    },
    {
      marker: SHAPE_MARKER,
      noun: 'its shape',
      when: 'its shape was last changed',
      recorded: inData,
      named: true,
    },
    {
      marker: SLICE_CARD_MARKER,
      noun: 'its slice card',
      when: 'its slice card was written',
      recorded: inData,
      named: true,
    },
    {
      marker: EXPECTATION_MARKER,
      noun: 'what it is expected to show',
      when: 'what it is expected to show was written',
      recorded: inData,
      named: true,
    },
    {
      marker: DECISION_MARKER,
      noun: 'its Learn decision',
      when: 'its Learn decision was recorded',
      recorded: inData,
      named: true,
    },
  ];
}

const key = (value: string): string => brief(value, 60);
const and = (parts: readonly string[]): string =>
  parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** One story's plan, or specification, that a person may say is the slice's. */
export interface NoteChoice {
  kind: 'plan' | 'specification';
  story: string;
  /** Which note on that story: a story may hold more than one of a kind, made under different titles. */
  id: string;
  /** The words on the button. */
  label: string;
}

/** Notes on the slice's stories that are not its own and nobody else's, to take up: see `takeUpNotes`. */
export interface NoteTakeUp {
  /** The title they were made under; null for notes from before notes said their slice. */
  title: string | null;
  label: string;
  says: string;
  items: string[];
}

export interface StoryNotes {
  lines: string[];
  choices: NoteChoice[];
  takeUp: NoteTakeUp | null;
  /** What the slice is and which stories it has, as read for this page; null where notes are not kept by title. */
  shown: { title: string; members: string[] } | null;
}

/** The header a write from a slice's page carries: what the page showed of the slice. */
export const SHOWN_HEADER = 'x-rangefinder-slice-shown';

/**
 * A write from a slice's page says what the page showed the slice to be (its title key and its
 * stories). When that is no longer so, the page is out of date in the one way that decides
 * whose records a write touches, and the write is refused with the slice as it is now. A write
 * that says nothing (the CLI, a build) is checked by the tracker's writer alone, as before.
 */
export async function shownStillHolds(
  deps: Pick<Deps, 'tracker'>,
  sliceKey: string,
  header: string | undefined,
): Promise<{ ok: true } | { ok: false; now: { title: string; members: string[] } | null }> {
  if (header === undefined || !deps.tracker.notesApart || deps.tracker.notesByTitle !== true)
    return { ok: true };
  let shown: { title?: unknown; members?: unknown };
  try {
    shown = JSON.parse(decodeURIComponent(header)) as typeof shown;
  } catch {
    return { ok: false, now: null };
  }
  deps.tracker.forget?.();
  const apart = await deps.tracker.notesApart(sliceKey);
  if (apart === null) return { ok: true };
  const now = { title: apart.title, members: apart.members };
  const same =
    shown !== null &&
    typeof shown === 'object' &&
    shown.title === now.title &&
    Array.isArray(shown.members) &&
    shown.members.length === now.members.length &&
    shown.members.every((member, at) => member === now.members[at]);
  return same ? { ok: true } : { ok: false, now };
}

/** The example ids that evidence was recorded for, in a proof note's line of data. */
function evidenceIds(text: string): string[] {
  const data = readStructuredNote(text);
  const entries = Array.isArray(data?.entries) ? data.entries : [];
  return entries.flatMap((entry) => {
    const id = (entry as { exampleId?: unknown } | null)?.exampleId;
    return typeof id === 'string' ? [id] : [];
  });
}

/** "its plan" as something a story holds: "a plan"; "its evidence in test": "evidence in test". */
const held_ = (noun: string): string =>
  /^its (evidence|release decisions)/.test(noun) ? noun.slice(4) : noun.replace(/^its /, 'a ');
const quoted = (title: string): string => `‘${brief(title, 120)}’`;
/** A title key that is a ticket's own: the story was a slice of its own, with no platform in its title. */
const alone = (title: string): string | null =>
  /^=[A-Za-z][A-Za-z0-9_]*-\d+$/.test(title) ? title.slice(1) : null;
/** "made under the title ‘x’", or for a story that named no platform, "made when CLAIM-3 was a slice of its own". */
const madeUnder = (title: string): string => {
  const was = alone(title);
  return was === null
    ? `made under the title ${quoted(title)}`
    : `made when ${key(was)} was a slice of its own, with no platform in its title`;
};

type Apart = NotesApart['notCounted'][number];
const day = (at: string | null): string => (at ? at.slice(0, 10) : 'a day that was not recorded');
const who = (by: string | null): string => (by ? brief(by, 80) : 'someone who was not recorded');

/** The stories in scope that still carry a title: with any, notes made under it are that slice's. */
const carrying = (apart: NotesApart, title: string | null): string[] =>
  title === null ? [] : (apart.alive.find((one) => one.title === title)?.stories ?? []);

/**
 * What can be taken up: the notes on the slice's stories that are not its own, have not been
 * copied yet, and were made under one title no story in scope carries any more (or before notes
 * said their slice). Those from before grouping first, then by title: one set at a time.
 */
function toTakeUp(apart: NotesApart): { title: string | null; notes: Apart[] } | null {
  const open = apart.notCounted.filter((note) => !note.taken && carrying(apart, note.title).length === 0);
  if (open.length === 0) return null;
  const titles = [...new Set(open.map((note) => note.title))].sort((a, b) =>
    a === null ? -1 : b === null ? 1 : a < b ? -1 : 1,
  );
  const title = titles[0] as string | null;
  return { title, notes: open.filter((note) => note.title === title) };
}

/** What becomes of one note when its set is taken up: copied, or why not. */
function fate(
  note: Apart,
  kinds: readonly Kind[],
  has: (marker: string) => boolean,
): { copy: true } | { copy: false; why: string } {
  const kind = kinds.find((one) => one.marker === note.marker);
  if (kind?.carried === false) return { copy: false, why: 'an approval is never carried' };
  const main = kind?.with ?? note.marker;
  if (kind?.union !== true && has(main)) {
    return { copy: false, why: 'this slice has its own: which is used can be chosen on its page' };
  }
  return { copy: true };
}

const TAKE_UP_LEGACY = 'written before stories were shown as one slice';

/** What the page says, and what a person may do. Nothing for a slice that is not shown from stories. */
export async function storyNotes(deps: Pick<Deps, 'tracker' | 'config'>, slice: Slice): Promise<StoryNotes> {
  const none: StoryNotes = { lines: [], choices: [], takeUp: null, shown: null };
  const kinds = kindsOf(releaseSettings(deps.config).environments);
  let notes: Record<string, ReadNote | null>;
  let apart: NotesApart | null;
  try {
    if (!slice.grouped) {
      // One ticket with no platform in its title: nothing to say unless it holds notes made
      // when it was a story of some slice. Where notes are not kept by title this asks nothing.
      const own = (await deps.tracker.notesApart?.(slice.key)) ?? null;
      if (own === null) return none;
      if (own.notCounted.length === 0) return { ...none, shown: { title: own.title, members: own.members } };
    }
    [notes, apart] = await Promise.all([
      readNotes(
        deps.tracker,
        slice.key,
        kinds.map((kind) => kind.marker),
      ),
      deps.tracker.notesApart?.(slice.key) ?? null,
    ]);
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    if (!slice.grouped) return none;
    return {
      ...none,
      lines: ['Where this slice’s notes are kept among its stories could not be read just now.'],
    };
  }
  const several = (slice.grouped?.from.length ?? 1) > 1;
  const lines: string[] = [];
  const choices: NoteChoice[] = [];
  const offer = (kind: 'plan' | 'specification', story: string, id: string | undefined) => {
    if (id === undefined || choices.some((one) => one.id === id && one.story === story)) return;
    choices.push({ kind, story, id, label: `Use the ${kind} on ${key(story)}` });
  };

  for (const story of apart?.left ?? []) {
    lines.push(`${key(story)} is no longer shown as part of this slice; its notes are still read.`);
  }
  for (const story of (apart?.gone ?? []).slice(0, 5)) {
    lines.push(`${key(story)} is named as part of this slice and could not be read: not found.`);
  }
  for (const story of (apart?.unreadable ?? []).slice(0, 5)) {
    lines.push(
      `${key(story)} is named as part of this slice and could not be read just now: the tracker refused or failed. What it holds is not shown, and this slice’s lists (its gate log, evidence, flag steps and decisions) are not written until it can be read.`,
    );
  }
  // A title used again for new work puts new stories with old ones. It is said; nothing is split.
  for (const one of (apart?.reused ?? []).slice(0, 3)) {
    lines.push(
      one.finished !== null
        ? `${key(one.story)} has the same title and was finished on ${one.finished}: its records are being read as this slice’s. If this is new work, give it a different title.`
        : `${key(one.story)} has the same title, and its records for this slice were last written on ${one.notes ?? 'a day long past'}, more than ${one.days ?? 60} days before this slice’s newest story was made: they are being read as this slice’s. If this is new work, give it a different title.`,
    );
  }
  if (apart?.over === true) {
    lines.push(
      'The notes of this slice name more stories than are read for it (at most five, and no further than two steps from its own): notes on the others are not shown.',
    );
  }
  if (apart?.incomplete === true) {
    lines.push(
      'More stories are in scope than are read, so this slice may have stories that were not looked on for notes. Narrow tracker.scope.',
    );
  }

  // A plan or a specification on more than one story: which is used, and that the other is there.
  const held: string[] = [];
  const earlier = new Map<string, { whens: string[]; on: Set<string> }>();
  for (const kind of kinds) {
    const note = notes[kind.marker];
    if (!note?.stories) continue;
    const { on, also } = note.stories;
    // One that cannot be read is nothing to choose: it is named as damaged where its kind is read.
    const reads = kind.reads ?? (() => true);
    const whole = (note.stories.others ?? []).filter((other) => other.part === undefined);
    const others = whole.filter((other) => reads(other.text));
    if (kind.choose) {
      const unread = [...new Set(whole.filter((other) => !reads(other.text)).map((other) => other.on))];
      if (unread.length > 0) {
        lines.push(
          `${and(unread.slice(0, 5).map(key))} ${unread.length === 1 ? 'holds' : 'hold'} an older ${WORDS[kind.choose]} that cannot be read (it is damaged, or was written by a newer version). It is left as it is, is not used, and cannot be chosen.`,
        );
      }
    }
    if (others.length > 0 && kind.union !== true && kind.choose && reads(note.text)) {
      const elsewhere = [...new Set(others.map((other) => other.on))];
      held.push(
        `${kind.noun} is on ${key(on)}, and ${others.length === 1 ? 'an older one' : 'older ones'} on ${and(elsewhere.slice(0, 5).map(key))}`,
      );
      offer(kind.choose, on, note.stories.id);
      for (const other of others.slice(0, 5)) offer(kind.choose, other.on, other.id);
    }
    void also;
    const was = wasKeptAs(note, slice.key, kind.recorded?.(note.text) ?? null);
    if (was !== null) {
      const there = earlier.get(was) ?? { whens: [], on: new Set<string>() };
      there.whens.push(kind.when);
      there.on.add(on);
      earlier.set(was, there);
    }
  }
  if (held.length > 0) {
    lines.push(
      `This slice holds more than one of a kind of note that is one thing at a time. ${capital(held.join('; '))}. Of each the one written last is used, and the older one is left where it is. A person can choose which is the slice’s.`,
    );
  }
  for (const [was, there] of [...earlier].slice(0, 5)) {
    const whens = there.whens.map((when, at) => (at === 0 ? when : `when ${when}`));
    lines.push(
      `This slice was ${key(was)} when ${and(whens)}. It is shown under ${key(slice.key)} now. What was kept then is read from ${and([...there.on].map(key))} and is what is shown.`,
    );
  }

  // Notes on its stories that are not its own: said, by story and by the title they were made
  // under. One that has been taken up is a copy's original, and is not said again.
  const pending = (apart?.notCounted ?? []).filter((note) => !note.taken);
  // An approval goes unsaid once the plan it stood beside has been taken up, or there is none:
  // it is never carried, and there is nothing a person could do about it here.
  const untaken = pending.filter((note) => {
    if (kinds.find((one) => one.marker === note.marker)?.carried !== false) return true;
    return pending.some((one) => one.marker === PLAN_MARKER && one.title === note.title);
  });
  const byStory = new Map<string, { title: string | null; nouns: string[] }>();
  for (const note of untaken) {
    const kind = kinds.find((one) => one.marker === note.marker);
    const group = `${note.on}\u0001${note.title ?? ''}`;
    const there = byStory.get(group) ?? { title: note.title, nouns: [] };
    there.nouns.push(kind ? held_(kind.noun) : 'a note');
    byStory.set(group, there);
  }
  for (const [group, { title, nouns }] of [...byStory].slice(0, 10)) {
    const story = group.split('\u0001')[0] ?? '';
    const what = and([...new Set(nouns)].slice(0, 8));
    const others = apart ? carrying(apart, title) : [];
    lines.push(
      title === null
        ? `${key(story)} holds ${what} written before notes said which slice they were for (${nouns.length === 1 ? 'it predates' : 'they predate'} the showing of stories as one slice): not counted for this slice, and left as ${nouns.length === 1 ? 'it is' : 'they are'}.`
        : `${key(story)} holds ${what} ${madeUnder(title)}: not this slice’s.${
            others.length > 0
              ? ` ${and(others.slice(0, 5).map(key))} still ${others.length === 1 ? 'carries' : 'carry'} that title: these are that slice’s records, and nothing of them can be taken up here.`
              : ''
          }`,
    );
  }
  // A note of a kind that holds data, whose data cannot be read, beside others of the kind that
  // can: the others are read and used, and this one is named with its story and left as it is.
  const spoiled = new Map<string, string[]>();
  for (const kind of kinds) {
    if ((kind.union !== true && kind.named !== true) || kind.marker === GATE_LOG_MARKER) continue;
    const every = everyNote(notes[kind.marker]);
    if (every.length < 2) continue;
    for (const one of every) {
      if (one.on === undefined || readStructuredNote(one.text) !== null) continue;
      spoiled.set(one.on, [...new Set([...(spoiled.get(one.on) ?? []), kind.noun.replace(/^its /, '')])]);
    }
  }
  for (const [story, nouns] of [...spoiled].slice(0, 5)) {
    lines.push(
      `${key(story)} holds ${and(nouns.slice(0, 8))} that cannot be read (written by a newer version, or damaged). What this slice’s other notes of the same kind hold is read and used; nothing is written over that note. Repair it or remove it on ${key(story)}.`,
    );
  }
  let takeUp: NoteTakeUp | null = null;
  const set = apart ? toTakeUp(apart) : null;
  const has = (marker: string): boolean => notes[marker] != null;
  // Offered only while something of the set would be copied.
  if (apart?.incomplete !== true && set?.notes.some((note) => fate(note, kinds, has).copy)) {
    const under = set.title === null ? TAKE_UP_LEGACY : madeUnder(set.title);
    takeUp = {
      title: set.title,
      label: `Take up the notes ${under}`.slice(0, 400),
      says: `Taking these up makes copies of them for this slice, on ${key(slice.key)}, and records that you took them up. The originals stay exactly as they are, where they are. A copy keeps who made the original and when.`,
      items: set.notes.slice(0, 40).map((note) => {
        const kind = kinds.find((one) => one.marker === note.marker);
        const what = `${kind ? held_(kind.noun) : 'a note'} on ${key(note.on)}, by ${who(note.by)} on ${day(note.at)}`;
        const becomes = fate(note, kinds, has);
        return (becomes.copy ? what : `${what}: not copied, ${becomes.why}`).slice(0, 400);
      }),
    };
    lines.push(
      `This slice’s stories hold notes ${under} that have not been taken up. Taking them up copies them for this slice and leaves the originals where they are.`,
    );
  }
  // A plan or a specification among them can be chosen on its own: also a copy.
  for (const note of untaken) {
    const kind = kinds.find((one) => one.marker === note.marker);
    if (!kind?.choose || (apart && carrying(apart, note.title).length > 0)) continue;
    if (kind.reads && !kind.reads(note.text)) continue;
    if (choices.some((one) => one.id === note.id && one.story === note.on)) continue;
    choices.push({
      kind: kind.choose,
      story: note.on,
      id: note.id,
      label:
        `Use the ${kind.choose} on ${key(note.on)} ${note.title === null ? TAKE_UP_LEGACY : madeUnder(note.title)}`.slice(
          0,
          200,
        ),
    });
  }
  // Said for as long as it may be true: until something on its stories names an earlier story.
  // A slice with no notes at all, or one shown from a single story that nothing ties to another:
  // its lead may have left before any pointer was written.
  if (
    slice.grouped &&
    apart !== null &&
    apart.followed === 0 &&
    (apart.counted === 0 || apart.members.length === 1) &&
    takeUp === null
  ) {
    lines.push(
      'Nothing on this slice’s stories names any other story. If it was shown under another story before, earlier records may be on a story that is no longer in view.',
    );
  }

  // The ids of its examples: where they come from, and what was recorded under ids it no longer has.
  const ids = slice.examples.map((example) => example.id);
  const known = new Set(ids);
  const now = ids.length > 0 ? `${ids.slice(0, 5).join(', ')}${ids.length > 5 ? ', ...' : ''}` : 'none';
  const stray = new Set<string>();
  for (const kind of kinds) {
    if (!kind.marker.startsWith('proof:')) continue;
    for (const one of everyNote(notes[kind.marker])) {
      for (const id of evidenceIds(one.text)) if (!known.has(id)) stray.add(id);
    }
  }
  if (stray.size > 0) {
    const named = [...stray].slice(0, 5);
    lines.push(
      `Tests tagged ${named.join(', ')}${stray.size > named.length ? ' and others' : ''} no longer match: this slice’s examples are now ${now}. The evidence recorded for those ids is kept, and proves none of the examples shown.`,
    );
  }
  const plan = notes[PLAN_MARKER];
  const read = plan ? parsePlanText(plan.text) : null;
  if (read?.ok) {
    const gone = read.plan.examples.map((example) => example.id).filter((id) => !known.has(id));
    if (gone.length > 0) {
      lines.push(
        `Its plan names ${gone.slice(0, 5).join(', ')}${gone.length > 5 ? ' and others' : ''}, which ${gone.length === 1 ? 'is' : 'are'} not among this slice’s examples now (${now}): the plan was written against ids the slice no longer has.`,
      );
    }
  }
  if (several && notes[SPEC_MARKER] === null) {
    lines.push(
      `This slice has no specification, so its examples and their ids are read from ${key(slice.key)}, the story it is shown under: the ids will change if another story comes to lead it. Starting a specification fixes them.`,
    );
  }
  return {
    lines: lines.slice(0, 10).map((line) => line.slice(0, 1500)),
    choices: choices.slice(0, 10),
    takeUp,
    shown: apart ? { title: apart.title, members: apart.members } : null,
  };
}

const WORDS: Record<NoteChoice['kind'], string> = { plan: 'plan', specification: 'specification' };

/** One note written for the slice as a copy of another, which stays as it is. */
const copyOfNote = (note: Apart, at: 'kept' | 'now') => ({
  ...(note.title !== null ? { under: note.title } : {}),
  by: note.by,
  at: at === 'kept' && note.at !== null && Number.isFinite(Date.parse(note.at)) ? Date.parse(note.at) : null,
  of: [copyOf(note.on, note.id)],
});

/**
 * A person says which plan, or specification, is the slice's.
 *
 * One of the slice's own (two of its stories hold one): that note is written again where it is,
 * word for word, still by whoever made it, so that it is the one written last.
 *
 * One made under another title, or before notes said their slice: it is COPIED for this slice,
 * as the one written last, and the original stays exactly as it is. Refused while a story in
 * scope still carries that title: it is then that slice's. With a specification goes its
 * decision log; an approval is never carried, so a plan chosen this way arrives unapproved.
 * It is their act, and it is logged.
 */
export async function keepNoteFrom(
  deps: Deps,
  sliceKey: string,
  kind: NoteChoice['kind'],
  story: string,
  id: string,
  actor: User,
): Promise<{ kept: string[] }> {
  const slice = await deps.tracker.getSlice(sliceKey);
  const writer = deps.trackerWriter;
  if (!slice || !writer) throw new SliceStoriesRefusedError('no_such_note', { story });
  deps.tracker.forget?.();
  const [main, with_] = kind === 'plan' ? [PLAN_MARKER, null] : [SPEC_MARKER, SPEC_LOG_MARKER];
  const [notes, apart] = await Promise.all([
    readNotes(deps.tracker, slice.key, [main]),
    deps.tracker.notesApart?.(slice.key) ?? null,
  ]);
  const counted = everyNote(notes[main]).find((one) => one.on === story && one.id === id);
  const other = apart?.notCounted.find((one) => one.on === story && one.id === id && one.marker === main);
  if (!counted && !other) throw new SliceStoriesRefusedError('no_such_note', { story });
  // Whatever the page offered: a note that cannot be read is never made the slice's.
  const reads = kind === 'plan' ? (text: string) => parsePlanText(text).ok : specificationReads;
  if (!reads((counted ?? other)?.text ?? ''))
    throw new SliceStoriesRefusedError('unreadable_note', { story });
  if (other && apart) {
    const still = carrying(apart, other.title);
    if (still.length > 0) throw new SliceStoriesRefusedError('title_still_used', { stories: still });
  }
  const kept: string[] = [];
  let words = `The ${WORDS[kind]} on ${key(story)} chosen as the slice’s ${WORDS[kind]}`;
  try {
    if (counted) {
      const done = await writer.upsertNote(slice.key, {
        marker: main,
        text: counted.text,
        actor,
        replace: { on: story, id },
        copy: { by: counted.by, at: null, of: [] },
      });
      if (done === null) throw new SliceStoriesRefusedError('no_such_note', { story });
      kept.push(main);
    } else if (other) {
      const done = await writer.upsertNote(slice.key, {
        marker: main,
        text: other.text,
        actor,
        copy: copyOfNote(other, 'now'),
      });
      if (done === null) throw new SliceStoriesRefusedError('no_such_note', { story });
      kept.push(main);
      words = `The ${WORDS[kind]} on ${key(story)} ${other.title === null ? TAKE_UP_LEGACY : madeUnder(other.title)} copied as the slice’s ${WORDS[kind]}; the original is left as it is`;
      for (const beside of apart?.notCounted ?? []) {
        if (
          with_ === null ||
          beside.on !== story ||
          beside.marker !== with_ ||
          beside.title !== other.title
        ) {
          continue;
        }
        if (beside.taken) continue;
        await writer.upsertNote(slice.key, {
          marker: with_,
          text: beside.text,
          actor,
          copy: copyOfNote(beside, 'now'),
        });
        kept.push(with_);
      }
    }
  } finally {
    deps.tracker.forget?.();
    if (kept.length > 0) await recordGate(deps, slice.key, words, actor);
  }
  return { kept: [...new Set(kept)] };
}

/**
 * A person takes up the notes on the slice's stories that were made under one other title (or
 * before notes said their slice). TAKING UP IS A COPY, NEVER A MOVE: each is written as a new
 * note of this slice's own, on the story it is shown under, and every original stays exactly as
 * it was. A copy keeps who made the original and when, so it is never newer than what the slice
 * has made since; an approval is never carried; a plan or a specification is not copied when
 * the slice has one (the person chooses on the page). A list is copied as a note beside the
 * slice's own, and the two are read as one list from then on, each entry once. What was copied
 * is marked for good, so taking up twice adds nothing and a taking up that failed part way is
 * finished by another. Refused while a story in scope still carries the title. It is their act,
 * and what was and was not copied is logged whatever happens.
 */
export async function takeUpNotes(
  deps: Deps,
  sliceKey: string,
  title: string | null,
  actor: User,
): Promise<{ copied: number; left: number; failed: number }> {
  const slice = await deps.tracker.getSlice(sliceKey);
  const writer = deps.trackerWriter;
  if (!slice || !writer) throw new SliceStoriesRefusedError('nothing_to_take_up');
  deps.tracker.forget?.();
  const kinds = kindsOf(releaseSettings(deps.config).environments);
  const [notes, apart] = await Promise.all([
    readNotes(
      deps.tracker,
      slice.key,
      kinds.map((kind) => kind.marker),
    ),
    deps.tracker.notesApart?.(slice.key) ?? null,
  ]);
  if (apart === null) throw new SliceStoriesRefusedError('nothing_to_take_up');
  // More stories in scope than were read: one that still carries the title may be among them.
  if (apart.incomplete) throw new SliceStoriesRefusedError('stories_cut');
  const still = carrying(apart, title);
  if (still.length > 0) throw new SliceStoriesRefusedError('title_still_used', { stories: still });
  const set = apart.notCounted.filter((note) => note.title === title && !note.taken);
  const has = (marker: string): boolean => notes[marker] != null;
  if (!set.some((note) => fate(note, kinds, has).copy))
    throw new SliceStoriesRefusedError('nothing_to_take_up');
  let copied = 0;
  let failed = 0;
  let refusal: SliceStoriesRefusedError | null = null;
  const whyNot = new Map<string, number>();
  const not = (why: string) => whyNot.set(why, (whyNot.get(why) ?? 0) + 1);
  try {
    for (const note of set) {
      const becomes = fate(note, kinds, has);
      if (!becomes.copy) {
        not(becomes.why);
        continue;
      }
      try {
        const done = await writer.upsertNote(slice.key, {
          marker: note.marker,
          text: note.text,
          actor,
          copy: copyOfNote(note, 'kept'),
        });
        if (done === null) throw new PortUnavailableError('tracker');
        // Written already, by another taking up a moment ago: not this one's doing.
        if (done.created) copied += 1;
      } catch (error) {
        // A story carries the title again: these are that slice's records. Nothing more is tried.
        if (error instanceof SliceStoriesRefusedError && error.code === 'title_still_used') {
          if (copied === 0) refusal = error;
          else not('a story in scope carries that title again: the rest was not copied');
          break;
        }
        if (!(error instanceof PortUnavailableError) && !(error instanceof SliceStoriesRefusedError))
          throw error;
        failed += 1;
        not('the tracker could not be written to: take them up again');
      }
    }
  } finally {
    deps.tracker.forget?.();
    const left = [...whyNot.values()].reduce((sum, count) => sum + count, 0);
    const under = title === null ? `Notes ${TAKE_UP_LEGACY}` : `Notes ${madeUnder(title)}`;
    // Nothing written by this act (refused at the write, or another taking up had done it all): nothing to log.
    if (copied > 0 || failed > 0)
      await recordGate(
        deps,
        slice.key,
        `${under} taken up as copies: ${copied} copied${left > 0 ? `, ${left} not copied (${[...whyNot.keys()].join('; ')})` : ''}`,
        actor,
      );
  }
  if (refusal !== null) throw refusal;
  if (copied === 0 && failed === 0) throw new SliceStoriesRefusedError('nothing_to_take_up');
  return { copied, left: [...whyNot.values()].reduce((sum, count) => sum + count, 0) - failed, failed };
}
