import type { Deps } from '@rangefinder-dev/compose';
import { releaseSettings } from '@rangefinder-dev/compose';
import { brief, FLAG_NOTE_MARKER, type Slice, type User } from '@rangefinder-dev/core';
import { parsePlanText } from '@rangefinder-dev/plan';
import {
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
import { SPEC_LOG_MARKER, SPEC_MARKER } from '@rangefinder-dev/specify';
import { GATE_LOG_MARKER, recordGate } from './gate-log.js';
import { PLAN_APPROVAL_MARKER, PLAN_MARKER } from './plan-page.js';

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
}

/** The slice a note's line of data names: every note that holds data names it the same way. */
const inData = (text: string): string | null => {
  const key = readStructuredNote(text)?.sliceKey;
  return typeof key === 'string' ? key : null;
};

function kindsOf(environments: readonly string[]): Kind[] {
  return [
    { marker: PLAN_MARKER, noun: 'its plan', when: 'its plan was kept', recorded: inData, choose: 'plan' },
    { marker: PLAN_APPROVAL_MARKER, noun: 'the approval of its plan', when: 'its plan was approved' },
    { marker: PLAN_CHECK_MARKER, noun: 'the check of its plan', when: 'its plan was last checked' },
    { marker: GATE_LOG_MARKER, noun: 'its gate log', when: 'its gate log was last added to', union: true },
    {
      marker: SPEC_MARKER,
      noun: 'its specification',
      when: 'its specification was first kept',
      recorded: inData,
      choose: 'specification',
    },
    {
      marker: SPEC_LOG_MARKER,
      noun: 'the decision log of its specification',
      when: 'the decision log of its specification was first kept',
      recorded: inData,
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

/** Every note the slice's stories hold that was made under one other title, to take up in one act. */
export interface NoteTakeUp {
  /** The title they were made under. */
  title: string;
  label: string;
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

/**
 * Whether every note on the slice's stories that is not its own was made under one other title,
 * and the slice has none of its own: the state a title edited across its stories leaves. Only
 * then can they all be taken up in one act; anything else could put two slices' records together.
 */
function oneOldTitle(apart: NotesApart): { title: string } | { why: string } | null {
  if (apart.notCounted.length === 0) return null;
  if (apart.notCounted.some((note) => note.title === null)) {
    return { why: 'some of them were written before notes said which slice they were for' };
  }
  const titles = [...new Set(apart.notCounted.map((note) => note.title as string))];
  if (titles.length > 1) return { why: 'they were made under more than one title' };
  if (apart.counted > 0) return { why: 'this slice already holds notes of its own' };
  return { title: titles[0] as string };
}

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
    const others = (note.stories.others ?? []).filter((other) => other.part === undefined);
    if (others.length > 0 && kind.union !== true && kind.choose) {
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

  // Notes on its stories that are not its own: said, by story and by the title they were made under.
  const byStory = new Map<string, { title: string | null; nouns: string[] }>();
  for (const note of apart?.notCounted ?? []) {
    const kind = kinds.find((one) => one.marker === note.marker);
    const group = `${note.on}\u0001${note.title ?? ''}`;
    const there = byStory.get(group) ?? { title: note.title, nouns: [] };
    there.nouns.push(kind ? held_(kind.noun) : 'a note');
    byStory.set(group, there);
  }
  for (const [group, { title, nouns }] of [...byStory].slice(0, 10)) {
    const story = group.split('\u0001')[0] ?? '';
    const what = and([...new Set(nouns)].slice(0, 8));
    lines.push(
      title === null
        ? `${key(story)} holds ${what} written before notes said which slice they were for (${nouns.length === 1 ? 'it predates' : 'they predate'} the showing of stories as one slice): not counted for this slice, and left as ${nouns.length === 1 ? 'it is' : 'they are'}.`
        : `${key(story)} holds ${what} ${madeUnder(title)}: not this slice’s.`,
    );
  }
  // A note of a kind that holds data, whose data cannot be read, beside others of the kind that
  // can: the others are read and used, and this one is named with its story and left as it is.
  const spoiled = new Map<string, string[]>();
  for (const kind of kinds) {
    if (kind.union !== true || kind.marker === GATE_LOG_MARKER) continue;
    const every = everyNote(notes[kind.marker]);
    if (every.length < 2) continue;
    for (const one of every) {
      if (one.on === undefined || readStructuredNote(one.text) !== null) continue;
      spoiled.set(one.on, [...(spoiled.get(one.on) ?? []), kind.noun.replace(/^its /, '')]);
    }
  }
  for (const [story, nouns] of [...spoiled].slice(0, 5)) {
    lines.push(
      `${key(story)} holds ${and(nouns.slice(0, 8))} that cannot be read (written by a newer version, or damaged). What this slice’s other stories hold of the same kind is read and used; nothing is written over that note. Repair it or remove it on ${key(story)}.`,
    );
  }
  let takeUp: NoteTakeUp | null = null;
  const old = apart ? oneOldTitle(apart) : null;
  if (old !== null && 'title' in old) {
    takeUp = { title: old.title, label: `Take up the notes ${madeUnder(old.title)}`.slice(0, 400) };
    lines.push(
      `This slice’s stories hold notes ${madeUnder(old.title)}, and the slice has none of its own. If its title was edited, take them up: each is written again where it is, word for word, as this slice’s.`,
    );
  } else if (old !== null) {
    // Not all together: only a plan or a specification, one at a time, and why.
    for (const note of apart?.notCounted ?? []) {
      const kind = kinds.find((one) => one.marker === note.marker);
      if (kind?.choose) offer(kind.choose, note.on, note.id);
    }
    lines.push(
      `The notes above cannot be taken up together, because ${old.why}: that could put two slices’ records in one. A plan or a specification among them can be taken up on its own.`,
    );
  }
  // Not beside the offer to take notes up: that already says where the slice's records are.
  if (slice.grouped && takeUp === null && apart !== null && apart.counted === 0 && apart.left.length === 0) {
    lines.push(
      'This slice holds no notes of its own. If it was shown under another story before, earlier records may be on a story that is no longer in view: nothing on its stories now says where.',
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

/**
 * A person says which story's plan, or specification, is the slice's. That one note is written
 * again where it is, word for word, in their name, as the slice's and so as the one written
 * last; every other note stays where it is. With a specification made under another title goes
 * its decision log on the same story, and with a plan its approvals there. It is their act, and
 * it is logged.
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
  const [main, with_] =
    kind === 'plan' ? [PLAN_MARKER, PLAN_APPROVAL_MARKER] : [SPEC_MARKER, SPEC_LOG_MARKER];
  const [notes, apart] = await Promise.all([
    readNotes(deps.tracker, slice.key, [main]),
    deps.tracker.notesApart?.(slice.key) ?? null,
  ]);
  const counted = everyNote(notes[main]).find((one) => one.on === story && one.id === id);
  const apartNote = apart?.notCounted.find((one) => one.on === story && one.id === id && one.marker === main);
  const text = counted?.text ?? apartNote?.text ?? null;
  if (text === null) throw new SliceStoriesRefusedError('no_such_note', { story });
  const kept: string[] = [];
  try {
    if (
      (await writer.upsertNote(slice.key, { marker: main, text, actor, replace: { on: story, id } })) === null
    ) {
      throw new SliceStoriesRefusedError('no_such_note', { story });
    }
    kept.push(main);
    // What belongs with a note made under another title, on the same story and under the same
    // title: a plan's approvals (each of one plan, by its hash), a specification's decision log.
    for (const beside of apartNote ? (apart?.notCounted ?? []) : []) {
      if (beside.on !== story || beside.marker !== with_ || beside.title !== apartNote?.title) continue;
      await writer.upsertNote(slice.key, {
        marker: with_,
        text: beside.text,
        actor,
        replace: { on: story, id: beside.id },
        ...(beside.part !== null ? { part: beside.part } : {}),
      });
      kept.push(with_);
    }
  } finally {
    deps.tracker.forget?.();
  }
  await recordGate(
    deps,
    slice.key,
    `The ${WORDS[kind]} on ${key(story)} chosen as the slice’s ${WORDS[kind]}`,
    actor,
  );
  return { kept: [...new Set(kept)] };
}

/**
 * A person takes up, in one act, every note the slice's stories hold that was made under one
 * other title: what a title edited across the stories leaves behind. Each note is written again
 * where it is, on its own story, word for word, as this slice's; the rules for lists and for one
 * thing at a time then apply as to any of its notes. Refused unless every such note was made
 * under that one title and the slice has none of its own, so that it cannot be used to put two
 * slices' records together. It is their act, and it is logged.
 */
export async function takeUpNotes(
  deps: Deps,
  sliceKey: string,
  title: string,
  actor: User,
): Promise<{ taken: number }> {
  const slice = await deps.tracker.getSlice(sliceKey);
  const writer = deps.trackerWriter;
  if (!slice || !writer) throw new SliceStoriesRefusedError('no_such_note');
  deps.tracker.forget?.();
  const apart = (await deps.tracker.notesApart?.(slice.key)) ?? null;
  const old = apart ? oneOldTitle(apart) : null;
  if (apart === null || old === null || !('title' in old) || old.title !== title) {
    throw new SliceStoriesRefusedError('no_such_note');
  }
  let taken = 0;
  try {
    for (const note of apart.notCounted) {
      const done = await writer.upsertNote(slice.key, {
        marker: note.marker,
        text: note.text,
        actor,
        replace: { on: note.on, id: note.id },
        ...(note.part !== null ? { part: note.part } : {}),
      });
      if (done !== null) taken += 1;
    }
  } finally {
    deps.tracker.forget?.();
  }
  await recordGate(
    deps,
    slice.key,
    `${taken} note${taken === 1 ? '' : 's'} made under the title ${quoted(title)} taken up as this slice’s`,
    actor,
  );
  return { taken };
}
