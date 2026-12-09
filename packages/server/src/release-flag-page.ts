import type { Deps } from '@rangefinder-dev/compose';
import { releaseSettings } from '@rangefinder-dev/compose';
import {
  brief,
  commentCounts,
  type FlagStep,
  facesCustomers,
  flagAdvice,
  flagGateCommentLine,
  flagState,
  isTeamDone,
  MAX_FLAG_ADVICE,
  MAX_FLAG_NOTE,
  type ReleaseFlagResponse,
  RUNG_WORDS,
  releaseIsOut,
  rungsFor,
  type Slice,
  type User,
} from '@rangefinder-dev/core';
import { FlagRecordFullError, NoteUnreadableError, PortUnavailableError } from '@rangefinder-dev/ports';
import type { z } from 'zod';
import { recordGate } from './gate-log.js';
import { expectationGateBroken } from './gates.js';
import { type FlagStepRequestSchema, ReleaseRequestError } from './proof.js';
import { keepReleaseGateAnswer } from './release-gate-answers.js';
import { readReleasesOnce } from './release-records.js';

// The release flag: the one switch. A person records each step on the release's own issue, in
// their name; Rangefinder switches nothing. Asked for a rung customers see, it points out what is
// not right (a rung skipped, no rehearsal, slices not proved, a slice with no expectation) and the
// person goes ahead with a reason: advice, never a block.

const MAX_SLICES_CHECKED = 100;

async function releaseSlices(
  deps: Pick<Deps, 'releaseRecords' | 'tracker' | 'config' | 'clock'>,
  key: string,
): Promise<{ name: string; slices: Slice[]; unread: number; beyond: number }> {
  const reading = await readReleasesOnce(deps);
  const record = reading?.records.find((one) => one.key === key.toUpperCase());
  if (!reading || !record) throw new ReleaseRequestError('release_not_found', 404);
  const keys = [...new Set(record.sliceKeys)];
  const checked = keys.slice(0, MAX_SLICES_CHECKED);
  const slices = checked.flatMap((sliceKey) => {
    const slice = reading.slices.get(sliceKey);
    return slice ? [slice] : [];
  });
  return {
    name: record.name,
    slices,
    unread: checked.length - slices.length,
    beyond: keys.length - checked.length,
  };
}

function ready(deps: Deps) {
  const flags = deps.releaseFlags;
  if (!flags)
    throw new ReleaseRequestError(
      'flag_not_recorded_here',
      409,
      'The state of a release flag is not kept here.',
    );
  return flags;
}

/** A release's flag: where it stands, how it got there, and how many of its slices are proved. */
export async function readReleaseFlag(deps: Deps, key: string): Promise<ReleaseFlagResponse> {
  const flags = ready(deps);
  const { name, slices, unread, beyond } = await releaseSlices(deps, key);
  const settings = releaseSettings(deps.config);
  const reading = await flags.read(key.toUpperCase());
  const notes: string[] = [];
  if (reading.unreadable === true) {
    notes.push(
      'There is a record of this release flag that Rangefinder could not read, so where the flag stands is not known, and no step can be recorded until it is removed or repaired.',
    );
  }
  if (settings.flagLevel === 'none') {
    notes.push(
      'Releases here are behind no flag (release.flagLevel is none), so there is no step to record.',
    );
  }
  if (unread > 0) {
    notes.push(
      `${unread} slice${unread === 1 ? '' : 's'} of this release could not be read, so ${unread === 1 ? 'it is' : 'they are'} not counted below, and no step can be recorded until the release is whole.`,
    );
  }
  if (beyond > 0) {
    notes.push(
      `${beyond} slice${beyond === 1 ? '' : 's'} beyond the first ${MAX_SLICES_CHECKED} are not checked.`,
    );
  }
  const state = flagState(reading.steps);
  return {
    release: { key: key.toUpperCase(), name: brief(name, 255) },
    level: settings.flagLevel,
    rungs: rungsFor(settings.flagLevel),
    source: reading.source,
    steps: reading.steps.slice(-40),
    recordable: flags.record !== undefined && reading.unreadable !== true && settings.flagLevel !== 'none',
    dropped: reading.dropped ?? 0,
    slices: { total: slices.length, proved: slices.filter((slice) => isTeamDone(slice.stage)).length },
    out: releaseIsOut(state),
    notes,
  };
}

/** One step of the release flag, as a person made it. The same asking as a slice flag's, for the release as a whole. */
export async function recordReleaseFlagStep(
  deps: Deps,
  key: string,
  request: z.infer<typeof FlagStepRequestSchema>,
  actor: User,
): Promise<ReleaseFlagResponse> {
  const flags = ready(deps);
  if (!flags.record || !deps.trackerWriter) throw new ReleaseRequestError('writes_off', 409);
  const { slices, unread, beyond } = await releaseSlices(deps, key);
  if (unread > 0) {
    throw new ReleaseRequestError(
      'release_not_whole',
      409,
      `${unread} of the release's slices could not be read, so a step is not recorded on what is not seen.`,
    );
  }
  const releaseKey = key.toUpperCase();
  const settings = releaseSettings(deps.config);
  if (!rungsFor(settings.flagLevel).includes(request.rung)) {
    throw new ReleaseRequestError(
      'no_such_rung',
      400,
      settings.flagLevel === 'none'
        ? 'Releases here are behind no flag (release.flagLevel is none), so there is no step to record.'
        : `A flag that is ${settings.flagLevel} has no such rung.`,
    );
  }
  const customers = facesCustomers(request.rung);
  if (request.rung === 'group' && request.audience === null) {
    throw new ReleaseRequestError('bad_request', 400, 'Say which group, or what percentage.');
  }
  if (customers && request.rehearsed === null) {
    throw new ReleaseRequestError('bad_request', 400, 'Say whether turning it off was rehearsed.');
  }
  const reading = await flags.read(releaseKey);
  if (reading.unreadable === true) {
    throw new ReleaseRequestError(
      'note_unreadable',
      409,
      'There is a record of this release flag that cannot be read: it is not written over.',
    );
  }
  const unproved = slices.filter((slice) => !isTeamDone(slice.stage));
  const advice = flagAdvice({
    level: settings.flagLevel,
    steps: reading.steps,
    to: request.rung,
    rehearsed: customers ? request.rehearsed : null,
    // Said below in the release's own words, for the slices as a whole.
    proved: 'proved',
    proveIn: settings.proveIn,
  });
  if (beyond > 0) {
    advice.push(
      `${beyond} slice${beyond === 1 ? '' : 's'} of this release beyond the first ${MAX_SLICES_CHECKED} ${beyond === 1 ? 'is' : 'are'} not checked.`,
    );
  }
  if (customers && unproved.length > 0) {
    advice.push(
      `${unproved.length} of the ${slices.length} slices of this release ${unproved.length === 1 ? 'is' : 'are'} not yet proved: ${unproved
        .slice(0, 5)
        .map((slice) => slice.key)
        .join(', ')}${unproved.length > 5 ? ' and more' : ''}.`,
    );
  }
  // On for customers with a slice that has no expectation: a gate, asked as a move's is. It asks
  // for a comment and never prevents. The comment is kept in the step's own record.
  let gate: Awaited<ReturnType<typeof expectationGateBroken>> = null;
  const broken: string[] = [];
  if (customers) {
    for (const slice of slices) {
      const one = await expectationGateBroken(deps, slice);
      if (one !== null) {
        gate ??= one;
        broken.push(slice.key);
      }
    }
    if (gate !== null) {
      gate = {
        ...gate,
        reason: brief(
          `${gate.reason} Slices: ${broken.slice(0, 5).join(', ')}${broken.length > 5 ? ' and more' : ''}.`,
          600,
        ),
      };
    }
  }
  const answered =
    gate === null || (commentCounts(request.comment) && (request.gates ?? []).includes(gate.id));
  if (!answered) throw new ReleaseRequestError('comment_needed', 409, undefined, advice, gate ? [gate] : []);
  if (advice.length > 0 && request.reason === null) {
    throw new ReleaseRequestError('flag_advice', 409, undefined, advice);
  }
  const comment = gate ? (request.comment ?? '').trim() : '';
  const pointedOut = (gate ? [...advice, gate.reason] : advice).slice(0, MAX_FLAG_ADVICE);
  const why = request.reason ?? (gate ? comment.slice(0, MAX_FLAG_NOTE) : null);
  const at = deps.clock.now();
  // Every word of the gate comment, whole, in a note of its own kind on the release, whether or
  // not a reason was also given. Kept first: the step's record and the gate log's lines may be cut.
  let letGo = 0;
  if (gate && comment !== '') {
    letGo = await keepReleaseGateAnswer(
      deps,
      releaseKey,
      {
        act: { kind: 'flag-step', rung: request.rung, at: at.toISOString() },
        gates: [gate.id],
        slices: broken.slice(0, 100),
        comment,
        by: brief(actor.name, 80) || 'a signed-in person',
        email: actor.email,
        at: at.toISOString(),
      },
      actor,
    );
  }
  try {
    const recorded = await flags.record(
      releaseKey,
      {
        rung: request.rung,
        audience: request.rung === 'group' ? request.audience : null,
        note: request.note.trim(),
        rehearsed: customers ? request.rehearsed : null,
        rehearsalNote: customers ? request.rehearsalNote.trim() : '',
        advice: pointedOut,
        reason: pointedOut.length > 0 ? why : null,
      },
      actor,
      at,
    );
    if (!recorded) throw new ReleaseRequestError('release_not_found', 404);
  } catch (error) {
    if (error instanceof ReleaseRequestError) throw error;
    if (error instanceof FlagRecordFullError) throw new ReleaseRequestError('record_full', 409);
    if (error instanceof NoteUnreadableError) throw new ReleaseRequestError('note_unreadable', 409);
    if (error instanceof PortUnavailableError) throw new ReleaseRequestError('not_kept', 502);
    throw error;
  }
  // One line in the gate log of each slice that broke the gate, as a slice's own step leaves one.
  if (gate) {
    const line = flagGateCommentLine({ gate, rung: RUNG_WORDS[request.rung], comment });
    for (const slice of slices.filter((one) => broken.includes(one.key))) {
      await recordGate(deps, slice.key, line, actor);
    }
  }
  if (letGo > 0) {
    for (const slice of slices) {
      await recordGate(
        deps,
        slice.key,
        `Gate comments no longer kept on release ${releaseKey}, to make room: the ${letGo} oldest`,
        actor,
      );
    }
  }
  return readReleaseFlag(deps, releaseKey);
}

export type { FlagStep };
