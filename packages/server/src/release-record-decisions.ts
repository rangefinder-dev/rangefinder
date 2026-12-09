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
import { readDecisions } from '@rangefinder-dev/release';
import { readSpecification, SPEC_MARKER } from '@rangefinder-dev/specify';
import { z } from 'zod';
import { readGateLog, recordGate } from './gate-log.js';
import { type HealthSaid, healthSignalsState, releaseHealthGate } from './health-signals.js';
import { learnNotesOnce, readDecisionNote } from './learn.js';
import { ReleaseRequestError } from './proof.js';
import { readFlagView } from './release-flags.js';
import { readReleasesOnce } from './release-records.js';

// The decision to release, by the owner, is on the RELEASE (the issue that holds its slices
// behind one flag), not on the fix version. It is kept on the release's own issue in a note of
// its own kind; a later decision keeps the earlier one, marked replaced. Decisions made on fix
// versions before still read: they are shown as made on the deployment.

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

type Held = { decisions: ReleaseRecordDecision[]; unreadable: boolean };

async function readHeld(deps: Pick<Deps, 'tracker'>, key: string): Promise<Held> {
  const note = await deps.tracker.getItemNote?.(key, RELEASE_RECORD_DECISION_MARKER);
  if (!note) return { decisions: [], unreadable: false };
  const parsed = ReleaseRecordDecisionsNoteSchema.safeParse(readStructuredNote(note.text));
  if (!parsed.success || parsed.data.releaseKey !== key) return { decisions: [], unreadable: true };
  return { decisions: marked(parsed.data.decisions), unreadable: false };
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
  let held: Held = { decisions: [], unreadable: false };
  try {
    held = await readHeld(deps, record.key);
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    notes.push('The decisions on this release could not be read just now.');
  }
  if (held.unreadable) {
    notes.push(
      'There is a note of decisions on this release that Rangefinder could not read. It is not written over.',
    );
  }
  const newest = held.decisions.at(-1);
  // Made on the fix versions that carried its slices, before the release was its own issue.
  const old = new Map<string, ReleaseDecisionPage['madeOnDeployment'][number]>();
  for (const slice of slices.slice(0, 100)) {
    try {
      for (const one of (await readDecisions(deps.tracker, slice.key)).decisions) {
        old.set(`${one.versionId}|${one.at}|${one.email}`, {
          deployment: one.release,
          decision: one.decision,
          reason: one.reason,
          by: one.by,
          at: one.at,
        });
      }
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      notes.push('Decisions made on the deployment could not all be read.');
      break;
    }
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
    madeOnDeployment: [...old.values()].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 50),
    canDecide: whyNot === null,
    whyNot,
    flagRemoval: await flagRemovalOf(deps, record, slices, state?.rung ?? null, unread),
    notes: notes.map((line) => brief(line, 600)),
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
  const words = `Release decision for ${decision.release}: ${decision.decision === 'release' ? 'release' : 'do not release'}, by ${decision.by} on ${at.slice(0, 10)}.`;
  const kept = await oneAtATime(`${record.key}\u0001${RELEASE_RECORD_DECISION_MARKER}`, () =>
    keepVerified<ReleaseRecordDecision[]>({
      read: async () => {
        deps.tracker.forgetNotes?.();
        const held = await readHeld(deps, record.key);
        if (held.unreadable) throw new NoteUnreadableError(RELEASE_RECORD_DECISION_MARKER, record.key);
        return held.decisions;
      },
      write: async (held) => {
        let decisions = marked([...(held ?? []), decision]);
        for (;;) {
          while (decisions.length > MAX_RELEASE_RECORD_DECISIONS) {
            // The oldest replaced one goes first, then the oldest: counted nowhere else, said by the page.
            const at = decisions.findIndex((one) => one.replaced === true);
            decisions = decisions.filter((_, place) => place !== (at === -1 ? 0 : at));
          }
          try {
            const text = structuredNoteText(words, { version: 1, releaseKey: record.key, decisions });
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
          }
        }
      },
      holds: (back) =>
        (back ?? []).some(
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
        `Gate comment [${health.gate.id}] on the release decision for ${brief(decision.release.replace(/:/g, ' '), 60)}: ${brief(broke.reason, 300)} Comment: see the decision on the release ${record.key}, which holds it in full.`,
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
  if (rung === null || unread > 0 || slices.length === 0 || slices.length > 30) return null;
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
