import type { Deps } from '@rangefinder-dev/compose';
import { releaseSettings } from '@rangefinder-dev/compose';
import { brief, FLAG_NOTE_MARKER, planHash, type Slice, type User } from '@rangefinder-dev/core';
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

/** A story whose plan, or specification, a person may say is the slice's. */
export interface NoteChoice {
  kind: 'plan' | 'specification';
  story: string;
  /** The words on the button. */
  label: string;
}

export interface StoryNotes {
  lines: string[];
  choices: NoteChoice[];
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

/** What the page says, and what a person may choose. Nothing for a slice that is not shown from stories. */
export async function storyNotes(deps: Pick<Deps, 'tracker' | 'config'>, slice: Slice): Promise<StoryNotes> {
  const none: StoryNotes = { lines: [], choices: [] };
  if (!slice.grouped) return none;
  const kinds = kindsOf(releaseSettings(deps.config).environments);
  let notes: Record<string, ReadNote | null>;
  let apart: NotesApart | null;
  try {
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
    return {
      lines: ['Where this slice’s notes are kept among its stories could not be read just now.'],
      choices: [],
    };
  }
  const several = slice.grouped.from.length > 1;
  // A slice of one story with nothing out of the ordinary has nothing to say.
  if (!several && (apart === null || (apart.left.length === 0 && apart.notCounted.length === 0))) return none;

  const lines: string[] = [];
  const choices: NoteChoice[] = [];
  const offer = (kind: 'plan' | 'specification', story: string) => {
    if (choices.some((one) => one.kind === kind && one.story === story)) return;
    choices.push({ kind, story, label: `Use the ${kind} on ${key(story)}` });
  };

  for (const story of apart?.left ?? []) {
    lines.push(
      `${key(story)} is no longer shown as part of this slice (it left scope, was put in a status that is left out, or was given another title); its notes are still read.`,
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
    if (also.length > 0 && kind.union !== true) {
      held.push(
        `${kind.noun} is on ${key(on)}, and ${also.length === 1 ? 'an older one' : 'older ones'} on ${and(also.slice(0, 5).map(key))}`,
      );
      if (kind.choose) for (const story of [on, ...also].slice(0, 6)) offer(kind.choose, story);
    }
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

  // Notes on its stories that were not made for it: said, by story, and never used.
  const byStory = new Map<string, string[]>();
  for (const note of apart?.notCounted ?? []) {
    const kind = kinds.find((one) => one.marker === note.marker);
    byStory.set(note.on, [...(byStory.get(note.on) ?? []), kind?.noun.replace(/^its /, 'a ') ?? 'a note']);
    if (kind?.choose) offer(kind.choose, note.on);
  }
  for (const [story, nouns] of [...byStory].slice(0, 10)) {
    lines.push(
      `${key(story)} holds ${and([...new Set(nouns)].slice(0, 8))} that ${nouns.length === 1 ? 'was' : 'were'} not made for this slice (made when ${key(story)} was a slice of its own, or for stories this slice no longer has). ${nouns.length === 1 ? 'It is' : 'They are'} not counted here, and ${nouns.length === 1 ? 'is' : 'are'} left as ${nouns.length === 1 ? 'it is' : 'they are'}.`,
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
  if (
    several &&
    notes[SPEC_MARKER] === null &&
    !(apart?.notCounted ?? []).some((n) => n.marker === SPEC_MARKER)
  ) {
    lines.push(
      `This slice has no specification, so its examples and their ids are read from ${key(slice.key)}, the story it is shown under: the ids will change if another story comes to lead it. Starting a specification fixes them.`,
    );
  }
  return { lines: lines.slice(0, 10).map((line) => line.slice(0, 1500)), choices: choices.slice(0, 10) };
}

const WORDS: Record<NoteChoice['kind'], string> = { plan: 'plan', specification: 'specification' };

/**
 * A person says which story's plan, or specification, is the slice's. That story's note is
 * written again where it is, word for word, in their name, so that it is the one written last;
 * every other note stays where it is. With a plan goes the approval on the same story, when it
 * is of that very plan; with a specification, its decision log. It is their act, and it is logged.
 */
export async function keepNoteFrom(
  deps: Deps,
  sliceKey: string,
  kind: NoteChoice['kind'],
  story: string,
  actor: User,
): Promise<{ kept: string[] }> {
  const slice = await deps.tracker.getSlice(sliceKey);
  if (!slice) throw new SliceStoriesRefusedError('no_such_note', { story });
  const writer = deps.trackerWriter;
  if (!writer) throw new SliceStoriesRefusedError('no_such_note', { story });
  deps.tracker.forget?.();
  const [main, with_] =
    kind === 'plan' ? [PLAN_MARKER, PLAN_APPROVAL_MARKER] : [SPEC_MARKER, SPEC_LOG_MARKER];
  const [notes, apart] = await Promise.all([
    readNotes(deps.tracker, slice.key, [main, with_]),
    deps.tracker.notesApart?.(slice.key) ?? null,
  ]);
  /** The words of that story's note of a kind, whether or not it counted. */
  const on = (marker: string): string | null =>
    everyNote(notes[marker]).find((one) => one.on === story)?.text ??
    apart?.notCounted.find((one) => one.on === story && one.marker === marker)?.text ??
    null;
  const text = on(main);
  if (text === null) throw new SliceStoriesRefusedError('no_such_note', { story });
  const kept: string[] = [];
  try {
    if ((await writer.upsertNote(slice.key, { marker: main, text, actor, choose: story })) === null) {
      throw new SliceStoriesRefusedError('no_such_note', { story });
    }
    kept.push(main);
    const beside = on(with_);
    // An approval goes with its plan only when it is of that very plan.
    const plan = kind === 'plan' ? parsePlanText(text) : null;
    const fits =
      beside !== null &&
      (kind !== 'plan' || (plan?.ok === true && beside.startsWith(`Plan ${planHash(plan.plan)} approved`)));
    if (beside !== null && fits) {
      await writer.upsertNote(slice.key, { marker: with_, text: beside, actor, choose: story });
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
  return { kept };
}
