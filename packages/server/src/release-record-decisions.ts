import { createHash } from 'node:crypto';
import type { Deps } from '@rangefinder-dev/compose';
import { isReleaseOwner, releaseSettings } from '@rangefinder-dev/compose';
import {
  type BrokenGate,
  brief,
  commentCounts,
  GateIdSchema,
  MAX_BROKEN_GATES,
  MAX_DECISION_REASON,
  MAX_GATE_COMMENT,
  MAX_RELEASE_GATE_ANSWERS,
  MAX_RELEASE_RECORD_DECISIONS,
  RELEASE_FLAG_REMOVAL_REF,
  RELEASE_RECORD_DECISION_MARKER,
  type ReleaseDecisionPage,
  type ReleaseFlagRemoval,
  type ReleaseRecord,
  type ReleaseRecordDecision,
  ReleaseRecordDecisionsNoteSchema,
  releaseFlagRemovalTask,
  type Slice,
  type User,
} from '@rangefinder-dev/core';
import {
  keepVerified,
  NoteNotKeptError,
  NoteUnreadableError,
  notesOnce,
  oneAtATime,
  PortUnavailableError,
  readStructuredNote,
  StructuredNoteTooLongError,
  structuredNoteText,
} from '@rangefinder-dev/ports';
import { RELEASE_DECISION_MARKER, readDecisions } from '@rangefinder-dev/release';
import { readSpecification, SPEC_MARKER } from '@rangefinder-dev/specify';
import { z } from 'zod';
import { readGateLog, recordGate } from './gate-log.js';
import { type HealthSaid, healthSignalsState, releaseHealthGate } from './health-signals.js';
import { learnNotesOnce, readDecisionNote } from './learn.js';
import { ReleaseRequestError } from './proof.js';
import { readFlagView } from './release-flags.js';
import { keepReleaseGateAnswer, readReleaseGateAnswers } from './release-gate-answers.js';
import { readReleasesOnce } from './release-records.js';
import { inBatches } from './slices.js';

// The decision to release, by the owner, is on the RELEASE (the issue that holds its slices
// behind one flag), not on the fix version. It is kept on the release's own issue in a note of
// its own kind; a later decision keeps the earlier one, marked replaced. Decisions made on fix
// versions before still read: they are shown as made on the deployment.

/** The slices whose fix-version decisions are looked for, and how many of them are shown. */
const MAX_OLD_DECISION_READS = 30;
const MAX_OLD_DECISIONS_SHOWN = 50;

export const ReleaseRecordDecisionRequestSchema = z.strictObject({
  decision: z.enum(['release', 'do-not-release']),
  reason: z.string().trim().min(1).max(MAX_DECISION_REASON),
  /** What the person was shown: it must still be what the release is. */
  shownHash: z.string().regex(/^[0-9a-f]{64}$/),
  comment: z.string().max(MAX_GATE_COMMENT).optional(),
  gates: z.array(GateIdSchema).max(MAX_BROKEN_GATES).optional(),
});

/** What identifies a release as the owner sees it: the release, its slices with where each stands, and where its flag stands. */
export function releaseShownHash(
  record: Pick<ReleaseRecord, 'key' | 'name' | 'neededBy'>,
  slices: ReadonlyArray<Pick<Slice, 'key' | 'stage'>>,
  flagRung: string | null,
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        record.key,
        record.name,
        record.neededBy,
        [...slices].map((slice) => `${slice.key}=${slice.stage}`).sort(),
        flagRung,
      ]),
    )
    .digest('hex');
}

type Held = { decisions: ReleaseRecordDecision[]; unreadable: boolean; dropped: number };

async function readHeld(deps: Pick<Deps, 'tracker'>, key: string): Promise<Held> {
  const note = await deps.tracker.getItemNote?.(key, RELEASE_RECORD_DECISION_MARKER);
  if (!note) return { decisions: [], unreadable: false, dropped: 0 };
  const parsed = ReleaseRecordDecisionsNoteSchema.safeParse(readStructuredNote(note.text));
  if (!parsed.success || parsed.data.releaseKey !== key)
    return { decisions: [], unreadable: true, dropped: 0 };
  return { decisions: marked(parsed.data.decisions), unreadable: false, dropped: parsed.data.dropped ?? 0 };
}

/** Each person's earlier decision for the release is marked replaced; another person's is not. Oldest first. */
function marked(held: readonly ReleaseRecordDecision[]): ReleaseRecordDecision[] {
  const each = [...held]
    .map(({ replaced: _mark, ...one }) => one)
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return each.map((one, at) =>
    each.some((later, place) => place > at && later.email.toLowerCase() === one.email.toLowerCase())
      ? { ...one, replaced: true as const }
      : one,
  );
}

export async function slicesOf(deps: Deps, key: string) {
  const reading = await readReleasesOnce(deps);
  const record = reading?.records.find((one) => one.key === key.toUpperCase());
  if (!reading || !record) throw new ReleaseRequestError('release_not_found', 404);
  const slices = record.sliceKeys.flatMap((sliceKey) => {
    const slice = reading.slices.get(sliceKey);
    return slice ? [slice] : [];
  });
  return { record, slices, unread: record.sliceKeys.length - slices.length };
}

async function healthOf(deps: Deps, slices: readonly Slice[]): Promise<HealthSaid[]> {
  if (deps.config.modules.specify !== true) return [];
  const reader = notesOnce(deps.tracker, [SPEC_MARKER]);
  const said: HealthSaid[] = [];
  for (const slice of slices) {
    said.push(
      healthSignalsState(slice.key, await readSpecification(reader, slice.key, { history: false }), slice),
    );
  }
  return said;
}

/** The release's decision page: its decisions, what it was shown as, and whether this person may decide. */
export async function readReleaseDecisions(
  deps: Deps,
  key: string,
  user: User | null,
): Promise<ReleaseDecisionPage> {
  const { record, slices, unread } = await slicesOf(deps, key);
  const view = await readFlagView(
    deps,
    slices.map((slice) => slice.key),
  );
  const state = view.releaseState(record.key);
  const shownHash = releaseShownHash(record, slices, state?.rung ?? null);
  const notes: string[] = [];
  let held: Held = { decisions: [], unreadable: false, dropped: 0 };
  let answers: Awaited<ReturnType<typeof readReleaseGateAnswers>> = {
    answers: [],
    dropped: 0,
    unreadable: false,
  };
  try {
    held = await readHeld(deps, record.key);
    answers = await readReleaseGateAnswers(deps, record.key);
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    notes.push('The decisions on this release could not be read just now.');
  }
  if (held.dropped > 0) {
    notes.push(
      `${held.dropped} older decision${held.dropped === 1 ? ' is' : 's are'} no longer kept on this release, to keep its note within bounds. The gate comments given with them are kept whole apart.`,
    );
  }
  if (answers.dropped > 0) {
    notes.push(
      `${answers.dropped} older gate comment${answers.dropped === 1 ? ' is' : 's are'} no longer kept.`,
    );
  }
  if (held.unreadable) {
    notes.push(
      'There is a note of decisions on this release that Rangefinder could not read. It is not written over.',
    );
  }
  const newest = held.decisions.at(-1);
  // Made on the fix versions that carried its slices, before the release was its own issue.
  const old = new Map<string, ReleaseDecisionPage['madeOnDeployment'][number]>();
  const looked = slices.slice(0, MAX_OLD_DECISION_READS);
  if (slices.length > looked.length) {
    notes.push(
      `Decisions made on the deployment were looked for on ${looked.length} of the ${slices.length} slices only.`,
    );
  }
  // One reading of the comments of each slice, shared, and a few at a time.
  const reader = notesOnce(deps.tracker, [RELEASE_DECISION_MARKER]);
  try {
    const each = await inBatches(looked, 5, (slice) => readDecisions(reader, slice.key));
    for (const read of each) {
      for (const one of read.decisions) {
        old.set(`${one.versionId}|${one.at}|${one.email}`, {
          deployment: one.release,
          decision: one.decision,
          reason: one.reason,
          by: one.by,
          at: one.at,
        });
      }
    }
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    notes.push('Decisions made on the deployment could not all be read.');
  }
  const oldShown = [...old.values()].sort((a, b) => (a.at < b.at ? 1 : -1));
  if (oldShown.length > MAX_OLD_DECISIONS_SHOWN) {
    notes.push(
      `${oldShown.length - MAX_OLD_DECISIONS_SHOWN} older decisions made on the deployment are not shown.`,
    );
  }
  const whyNot =
    !deps.trackerWriter || !deps.tracker.getItemNote
      ? 'Writing to the tracker is switched off, or it keeps no notes on a release.'
      : unread > 0
        ? `${unread} of the release's slices could not be read, so it is not decided on what is not seen.`
        : slices.length === 0
          ? 'The release holds no slices, so there is nothing to decide.'
          : held.unreadable
            ? 'The decisions already on this release cannot be read, so none is written over them.'
            : user === null || !isReleaseOwner(deps.config, user)
              ? 'Only a listed release owner (release.owners) records the decision to release.'
              : null;
  return {
    release: { key: record.key, name: brief(record.name, 255) },
    shownHash,
    decisions: held.decisions
      .map((one) => ({ ...one, current: one === newest && one.shownHash === shownHash }))
      .reverse()
      .slice(0, MAX_RELEASE_RECORD_DECISIONS * 2),
    madeOnDeployment: oldShown.slice(0, MAX_OLD_DECISIONS_SHOWN),
    canDecide: whyNot === null,
    whyNot,
    flagRemoval: await flagRemovalOf(deps, record, slices, state?.rung ?? null, unread),
    decisionsLetGo: held.dropped,
    gateAnswers: [...answers.answers].reverse().slice(0, MAX_RELEASE_GATE_ANSWERS),
    gateAnswersLetGo: answers.dropped,
    notes: notes.slice(0, 10).map((line) => brief(line, 600)),
  };
}

/**
 * The owner's decision on a release: "release" or "do not release", with a reason. Only a listed
 * owner may record one, and only for what they were shown: when that has changed, nothing is
 * recorded. A decision to release without a health signal on a slice asks for a comment and then
 * records; it never prevents. Written on the release's own issue, and one line in the gate log of
 * each of its slices.
 */
export async function recordReleaseRecordDecision(
  deps: Deps,
  key: string,
  request: z.infer<typeof ReleaseRecordDecisionRequestSchema>,
  actor: User,
): Promise<ReleaseDecisionPage> {
  if (!isReleaseOwner(deps.config, actor)) throw new ReleaseRequestError('not_release_owner', 403);
  const writer = deps.trackerWriter;
  if (!writer?.upsertItemNote || !deps.tracker.getItemNote) throw new ReleaseRequestError('writes_off', 409);
  const { record, slices, unread } = await slicesOf(deps, key);
  if (unread > 0 || slices.length === 0) {
    throw new ReleaseRequestError(
      'release_not_whole',
      409,
      unread > 0 ? `${unread} of the release's slices could not be read.` : 'The release holds no slices.',
    );
  }
  const view = await readFlagView(
    deps,
    slices.map((slice) => slice.key),
  );
  if (releaseShownHash(record, slices, view.releaseState(record.key)?.rung ?? null) !== request.shownHash) {
    throw new ReleaseRequestError('pack_changed', 409);
  }
  const health =
    request.decision === 'release'
      ? releaseHealthGate(deps.config, await healthOf(deps, slices), slices.length)
      : null;
  if (health && !(commentCounts(request.comment) && (request.gates ?? []).includes(health.gate.id))) {
    throw new ReleaseRequestError('comment_needed', 409, undefined, undefined, [health.gate as BrokenGate]);
  }
  const at = deps.clock.now().toISOString();
  const decision: ReleaseRecordDecision = {
    releaseKey: record.key,
    release: brief(record.name, 255),
    decision: request.decision,
    reason: request.reason,
    by: brief(actor.name, 80) || 'a signed-in person',
    email: actor.email,
    at,
    shownHash: request.shownHash,
    slices: slices.map((slice) => slice.key).slice(0, 100),
    ...(health
      ? {
          gateComment: {
            comment: (request.comment ?? '').trim(),
            gates: [health.gate.id],
            slices: health.lacking.map((slice) => slice.key).slice(0, 100),
          },
        }
      : {}),
  };
  // Every word of the gate comment, kept whole in a note of its own kind first: the decision note
  // may let older decisions go, and a gate-log line is cut to fit; this copy is never cut.
  let answersLetGo = 0;
  if (health && decision.gateComment) {
    answersLetGo = await keepReleaseGateAnswer(
      deps,
      record.key,
      {
        act: { kind: 'decision', decision: request.decision, at },
        gates: [health.gate.id],
        slices: health.lacking.map((slice) => slice.key).slice(0, 100),
        comment: decision.gateComment.comment,
        by: decision.by.slice(0, 80),
        email: actor.email,
        at,
      },
      actor,
    );
  }
  let decisionsLetGo = 0;
  const words = `Release decision for ${decision.release}: ${decision.decision === 'release' ? 'release' : 'do not release'}, by ${decision.by} on ${at.slice(0, 10)}.`;
  const kept = await oneAtATime(`${record.key}\u0001${RELEASE_RECORD_DECISION_MARKER}`, () =>
    keepVerified<Held>({
      read: async () => {
        deps.tracker.forgetNotes?.();
        const held = await readHeld(deps, record.key);
        if (held.unreadable) throw new NoteUnreadableError(RELEASE_RECORD_DECISION_MARKER, record.key);
        return held;
      },
      write: async (held) => {
        let decisions = marked([...(held?.decisions ?? []), decision]);
        let dropped = held?.dropped ?? 0;
        decisionsLetGo = 0;
        for (;;) {
          while (decisions.length > MAX_RELEASE_RECORD_DECISIONS) {
            // The oldest replaced one goes first, then the oldest. Counted in the note, said on the page and in the gate log.
            const at = decisions.findIndex((one) => one.replaced === true);
            decisions = decisions.filter((_, place) => place !== (at === -1 ? 0 : at));
            dropped += 1;
            decisionsLetGo += 1;
          }
          try {
            const text = structuredNoteText(words, {
              version: 1,
              releaseKey: record.key,
              decisions,
              ...(dropped > 0 ? { dropped } : {}),
            });
            return (
              (await writer.upsertItemNote?.(record.key, {
                marker: RELEASE_RECORD_DECISION_MARKER,
                text,
                actor,
              })) !== null
            );
          } catch (error) {
            if (!(error instanceof StructuredNoteTooLongError) || decisions.length <= 1) throw error;
            decisions = decisions.slice(1);
            dropped += 1;
            decisionsLetGo += 1;
          }
        }
      },
      holds: (back) =>
        (back?.decisions ?? []).some(
          (one) => one.email.toLowerCase() === decision.email.toLowerCase() && one.at >= decision.at,
        ),
    }),
  ).catch((error: unknown) => {
    if (error instanceof NoteNotKeptError) throw new ReleaseRequestError('not_kept', 502);
    if (error instanceof NoteUnreadableError) throw new ReleaseRequestError('note_unreadable', 409);
    if (error instanceof PortUnavailableError) throw new ReleaseRequestError('not_kept', 502);
    throw error;
  });
  if (kept === null) throw new ReleaseRequestError('release_not_found', 404);
  // One line in the gate log of each slice, in the person's name: what the log has always held.
  for (const slice of slices.slice(0, 100)) {
    if (decisionsLetGo > 0) {
      await recordGate(
        deps,
        slice.key,
        `Release decisions no longer kept on release ${record.key}, to make room: the ${decisionsLetGo} oldest`,
        actor,
      );
    }
    if (answersLetGo > 0) {
      await recordGate(
        deps,
        slice.key,
        `Gate comments no longer kept on release ${record.key}, to make room: the ${answersLetGo} oldest`,
        actor,
      );
    }
    await recordGate(
      deps,
      slice.key,
      `Release ${brief(decision.release, 80)}: decided ${request.decision === 'release' ? 'to release' : 'not to release'} (release ${record.key})`,
      actor,
    );
    const broke = health?.lacking.find((one) => one.key === slice.key);
    if (health && broke) {
      await recordGate(
        deps,
        slice.key,
        `Gate comment [${health.gate.id}] on the release decision for ${brief(decision.release.replace(/:/g, ' '), 60)}: ${brief(broke.reason, 300)} Comment: see the gate answer on the release ${record.key}, which holds it in full.`,
        actor,
      );
    }
  }
  return readReleaseDecisions(deps, record.key, actor);
}

export { releaseSettings };

const RAISED = /^Release flag-removal task raised: ([A-Za-z][A-Za-z0-9_]*-\d+)$/;

/**
 * The removal prompt for the release flag: once the flag is recorded on the ladder and every
 * slice of the release has a Learn decision. A task of its own, apart from each slice's. A
 * reading that fails says nothing: the prompt is advice.
 */
async function flagRemovalOf(
  deps: Deps,
  record: ReleaseRecord,
  slices: readonly Slice[],
  rung: Parameters<typeof releaseFlagRemovalTask>[0]['rung'] | null,
  unread: number,
): Promise<ReleaseFlagRemoval | null> {
  if (rung === null || unread > 0 || slices.length === 0) return null;
  if (slices.length > 30) {
    return {
      title: `Remove the release flag of ${brief(record.name, 200)}`,
      text: `This release holds ${slices.length} slices. Whether each has a Learn decision is looked at for 30 at most, so no removal task is prompted here: raise it in the tracker once every slice has one, and close it only after the review has been held.`,
      canCreate: false,
      whyNot: 'More than 30 slices: not looked at, so not prompted.',
      task: null,
    };
  }
  try {
    const notes = { tracker: learnNotesOnce(deps.tracker) };
    for (const slice of slices) {
      if ((await readDecisionNote(notes, slice.key)).note === null) return null;
    }
    const first = slices[0] as Slice;
    const log = await readGateLog(deps, first.key);
    const raised = log.map((entry) => RAISED.exec(entry.what)?.[1]).find((key) => key !== undefined);
    const canCreate = deps.trackerWriter !== null && (first.grouped?.from.length ?? 0) <= 1;
    return {
      ...releaseFlagRemovalTask({
        releaseKey: record.key,
        releaseName: brief(record.name, 200),
        rung,
        sliceKeys: slices.map((slice) => slice.key),
      }),
      canCreate,
      whyNot: canCreate
        ? null
        : 'Writing to the tracker is switched off here. Copy the text and raise the task in the tracker.',
      task: raised ?? null,
    };
  } catch (error) {
    if (error instanceof PortUnavailableError) return null;
    throw error;
  }
}

/** One person's explicit act: raise the release flag's removal task, under the release's first slice. One task, however often asked. */
export async function raiseReleaseFlagRemovalTask(
  deps: Deps,
  key: string,
  actor: User,
): Promise<ReleaseDecisionPage> {
  const writer = deps.trackerWriter;
  if (!writer) throw new ReleaseRequestError('writes_off', 409);
  return oneAtATime(`release-flag-removal\u0001${key.toUpperCase()}`, async () => {
    const before = await readReleaseDecisions(deps, key, actor);
    const prompt = before.flagRemoval;
    if (!prompt) {
      throw new ReleaseRequestError(
        'nothing_to_raise',
        409,
        'There is no removal task to raise: it is prompted once the release flag is recorded and every slice has a Learn decision.',
      );
    }
    if (!prompt.canCreate) throw new ReleaseRequestError('copy_only', 409, prompt.whyNot ?? undefined);
    const { slices } = await slicesOf(deps, key);
    const first = slices[0] as Slice;
    let made: Awaited<ReturnType<typeof writer.createTasks>>;
    try {
      made = await writer.createTasks(
        first.key,
        [{ ref: RELEASE_FLAG_REMOVAL_REF, title: prompt.title, description: prompt.text, repo: null }],
        actor,
      );
    } finally {
      deps.tracker.forget?.();
    }
    if (made === null) throw new ReleaseRequestError('release_not_found', 404);
    const task = (made.created[0] ?? made.existing[0])?.key;
    if (task !== undefined && prompt.task !== task) {
      await recordGate(deps, first.key, `Release flag-removal task raised: ${task}`, actor);
      deps.tracker.forgetNotes?.();
    }
    const after = await readReleaseDecisions(deps, key, actor);
    return after.flagRemoval && task !== undefined && after.flagRemoval.task === null
      ? { ...after, flagRemoval: { ...after.flagRemoval, task } }
      : after;
  });
}
