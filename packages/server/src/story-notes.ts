import type { Deps } from '@rangefinder-dev/compose';
import { releaseSettings } from '@rangefinder-dev/compose';
import { brief, FLAG_NOTE_MARKER, type Slice } from '@rangefinder-dev/core';
import { parsePlanText } from '@rangefinder-dev/plan';
import {
  PortUnavailableError,
  type ReadNote,
  readNotes,
  readStructuredNote,
  wasKeptAs,
} from '@rangefinder-dev/ports';
import { proofMarker, RELEASE_DECISION_MARKER } from '@rangefinder-dev/release';
import { SPEC_LOG_MARKER, SPEC_MARKER } from '@rangefinder-dev/specify';
import { GATE_LOG_MARKER } from './gate-log.js';
import { PLAN_APPROVAL_MARKER, PLAN_MARKER } from './plan-page.js';

/*
 * A slice the tracker shows from several stories keeps its notes on the story it is shown under,
 * and that story can change. Its notes are read from every one of its stories, so nothing is lost
 * when it does; this is what its page says about where they were found, so that nothing is
 * carried over silently either:
 * - a kind of note that more than one story holds (the one written last is used);
 * - a note kept when the slice was shown under another key.
 * It reads, once, every kind of note Rangefinder keeps, and writes nothing.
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
      recorded: (text) => {
        const read = parsePlanText(text);
        return read.ok ? read.plan.sliceKey : null;
      },
    },
    { marker: PLAN_APPROVAL_MARKER, noun: 'the approval of its plan', when: 'its plan was approved' },
    { marker: PLAN_CHECK_MARKER, noun: 'the check of its plan', when: 'its plan was last checked' },
    { marker: GATE_LOG_MARKER, noun: 'its gate log', when: 'its gate log was last added to' },
    {
      marker: SPEC_MARKER,
      noun: 'its specification',
      when: 'its specification was first kept',
      recorded: inData,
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
      recorded: inData,
    })),
    {
      marker: FLAG_NOTE_MARKER,
      noun: 'the record of its flag',
      when: 'a step of its flag was last recorded',
      recorded: inData,
    },
    {
      marker: RELEASE_DECISION_MARKER,
      noun: 'its release decisions',
      when: 'a release decision was last recorded',
      recorded: inData,
    },
  ];
}

const key = (value: string): string => brief(value, 60);
const and = (parts: readonly string[]): string =>
  parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;

/** The lines, at most a few, each one sentence or three. Empty for a slice that is one story. */
export async function storyNotes(deps: Pick<Deps, 'tracker' | 'config'>, slice: Slice): Promise<string[]> {
  if ((slice.grouped?.from.length ?? 0) < 2) return [];
  const kinds = kindsOf(releaseSettings(deps.config).environments);
  let notes: Record<string, ReadNote | null>;
  try {
    notes = await readNotes(
      deps.tracker,
      slice.key,
      kinds.map((kind) => kind.marker),
    );
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    return ['Whether this slice holds notes on more than one of its stories could not be read just now.'];
  }
  const several: string[] = [];
  /** What was kept under each earlier key, and the stories those notes are on. */
  const earlier = new Map<string, { whens: string[]; on: Set<string> }>();
  for (const kind of kinds) {
    const note = notes[kind.marker];
    if (!note?.stories) continue;
    const { on, also } = note.stories;
    if (also.length > 0) {
      several.push(
        `${kind.noun} is on ${key(on)}, and ${also.length === 1 ? 'an older one' : 'older ones'} on ${and(also.slice(0, 5).map(key))}${also.length > 5 ? ' and more' : ''}`,
      );
    }
    const was = wasKeptAs(note, slice.key, kind.recorded?.(note.text) ?? null);
    if (was !== null) {
      const held = earlier.get(was) ?? { whens: [], on: new Set<string>() };
      held.whens.push(kind.when);
      held.on.add(on);
      earlier.set(was, held);
    }
  }
  const lines: string[] = [];
  if (several.length > 0) {
    const said = several.join('; ');
    lines.push(
      `This slice holds notes on more than one of its stories. ${said.charAt(0).toUpperCase()}${said.slice(1)}. Of each kind the one written last is used; the older ones are left where they are, and are not used.`,
    );
  }
  for (const [was, held] of [...earlier].slice(0, 5)) {
    const whens = held.whens.map((when, at) => (at === 0 ? when : `when ${when}`));
    lines.push(
      `This slice was ${key(was)} when ${and(whens)}. It is shown under ${key(slice.key)} now. What was kept then is still read, from ${and([...held.on].map(key))}, and still counts.`,
    );
  }
  return lines.map((line) => line.slice(0, 1500));
}
