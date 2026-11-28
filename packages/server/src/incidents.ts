import type { Deps } from '@rangefinder-dev/compose';
import {
  addLeftBehind,
  type BoardIncidents,
  brief,
  INCIDENT_CLOSED_DAYS,
  type Incident,
  type IncidentPage,
  LEFT_BEHIND_MARKER,
  type LeftBehindAct,
  type LeftBehindNote,
  LeftBehindNoteSchema,
  leftBehindLines,
  MAX_WALK_INCIDENTS,
  MAX_WALK_INCIDENTS_LISTED,
  type User,
} from '@rangefinder-dev/core';
import {
  oneAtATime,
  PortUnavailableError,
  readStructuredNote,
  structuredNoteText,
} from '@rangefinder-dev/ports';

/*
 * What an incident left behind (the book's chapter 13): a test, an alert, a changed instruction,
 * a toil item, a slice, or "nothing, because ...". One note on the incident's own ticket,
 * readable there, written only for a signed-in person's explicit act, and only ever added to.
 *
 * An incident is not a slice: it has no ready conditions, no specification and no slice gates.
 * Its page is read-only apart from this note.
 */

type ItemDeps = Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>;

export class OperateItemError extends Error {
  constructor(
    readonly code:
      | 'incident_not_found'
      | 'toil_item_not_found'
      | 'writes_off'
      | 'note_unreadable'
      | 'left_behind_refused'
      | 'occurrence_refused'
      | 'key_not_checked'
      | 'not_kept',
    readonly status: 400 | 404 | 409 | 502,
    readonly reason?: string,
  ) {
    super(code);
    this.name = 'OperateItemError';
  }
}

export const LEFT_BEHIND_UNREADABLE =
  'There is a note of what this incident left behind on the ticket that Rangefinder could not read: it was written by a newer version, it is damaged, or it names another incident. It is not taken for empty and is never written over: nothing can be recorded here until it is repaired or removed there, in the tracker.';
const NOT_KEPT =
  'The record could not be kept: something else was writing the same note on the ticket at the same time. Nothing can be assumed to be recorded: try again.';

/** An issue key by its shape: anything else is asked of no tracker. */
export const ITEM_KEY = /^[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,12}$/;

export const actorName = (user: User): string =>
  brief(user.name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' '), 80) || 'a signed-in person';

export interface KeptLeftBehind {
  /** `unreadable`: a note is there and does not read as this incident's. Never taken for none. */
  state: 'none' | 'kept' | 'unreadable';
  note: LeftBehindNote | null;
}

/** The note of what the incident left behind: one listing of the incident's comments. */
export async function readLeftBehind(deps: Pick<Deps, 'tracker'>, key: string): Promise<KeptLeftBehind> {
  const held = (await deps.tracker.getItemNote?.(key, LEFT_BEHIND_MARKER)) ?? null;
  if (!held) return { state: 'none', note: null };
  const read = LeftBehindNoteSchema.safeParse(readStructuredNote(held.text));
  if (!read.success || read.data.incident !== key) return { state: 'unreadable', note: null };
  return { state: 'kept', note: read.data };
}

/** Whether something is recorded: at least one thing, "nothing, because ..." among them. */
export const leftSomething = (kept: KeptLeftBehind): boolean =>
  kept.state === 'kept' && (kept.note?.entries.length ?? 0) > 0;

async function incidentOrFail(deps: Pick<Deps, 'tracker'>, key: string): Promise<Incident> {
  const incident = ITEM_KEY.test(key)
    ? ((await deps.tracker.getIncident?.(key.toUpperCase())) ?? null)
    : null;
  if (!incident) throw new OperateItemError('incident_not_found', 404);
  return incident;
}

const canRecord = (deps: ItemDeps): boolean =>
  deps.trackerWriter?.upsertItemNote !== undefined && deps.tracker.getItemNote !== undefined;

function page(deps: ItemDeps, incident: Incident, kept: KeptLeftBehind): IncidentPage {
  const notes: string[] = [];
  if (kept.state === 'unreadable') notes.push(LEFT_BEHIND_UNREADABLE);
  if (!canRecord(deps)) {
    notes.push(
      'Nothing can be recorded from here: writing to the tracker is not switched on (tracker.writes.enabled).',
    );
  }
  return {
    asOf: deps.clock.now().toISOString(),
    incident: {
      key: incident.key,
      title: brief(incident.title, 1000),
      url: incident.url,
      stage: incident.stage,
      open: incident.open,
      openedAt: incident.openedAt ?? null,
      closedAt: incident.closedAt,
    },
    leftBehind: {
      state: kept.state,
      // Who recorded each thing, by name: the address kept in the note stays there.
      entries: (kept.note?.entries ?? []).map(({ kind, value, by, at }) => ({ kind, value, by, at })),
    },
    canRecord: canRecord(deps),
    notes,
  };
}

/** The incident's page: one reading of the incident and one listing of its comments. */
export async function incidentPage(deps: ItemDeps, key: string): Promise<IncidentPage> {
  const incident = await incidentOrFail(deps, key);
  return page(deps, incident, await readLeftBehind(deps, incident.key));
}

/** One person's explicit act: one more thing the incident left behind, added to its note. */
export async function recordLeftBehind(
  deps: ItemDeps,
  user: User,
  key: string,
  act: LeftBehindAct,
): Promise<IncidentPage> {
  const incident = await incidentOrFail(deps, key);
  const writer = deps.trackerWriter;
  if (!writer?.upsertItemNote || !deps.tracker.getItemNote) throw new OperateItemError('writes_off', 409);
  const write = writer.upsertItemNote.bind(writer);
  return oneAtATime(`${LEFT_BEHIND_MARKER}\u0001${incident.key}`, async () => {
    deps.tracker.forgetNotes?.();
    const kept = await readLeftBehind(deps, incident.key);
    if (kept.state === 'unreadable') {
      throw new OperateItemError('note_unreadable', 409, LEFT_BEHIND_UNREADABLE);
    }
    const at = deps.clock.now().toISOString();
    const done = addLeftBehind(kept.note, incident.key, act, { by: actorName(user), email: user.email, at });
    if (!done.ok) throw new OperateItemError('left_behind_refused', 400, done.reason);
    // A key is checked against the tracker, with one read of that one ticket: a slice must be
    // a slice (or a spike or enabling work) in scope, a toil item one the tracker recognises.
    const named = done.note.entries.at(-1);
    if (named && (named.kind === 'slice' || named.kind === 'toil')) {
      let there: boolean;
      try {
        there =
          named.kind === 'slice'
            ? (await deps.tracker.getSlice(named.value)) !== null
            : ((await deps.tracker.getToilItem?.(named.value)) ?? null) !== null;
      } catch (error) {
        if (!(error instanceof PortUnavailableError)) throw error;
        throw new OperateItemError(
          'key_not_checked',
          502,
          `${named.value} could not be checked just now: the tracker could not be read. Nothing was recorded. Try again, or record "nothing, because ..." with the reason.`,
        );
      }
      if (!there) {
        throw new OperateItemError(
          'left_behind_refused',
          400,
          named.kind === 'slice'
            ? `${named.value} is not a slice Rangefinder can see here (a slice, a spike or enabling work, in scope). Nothing was recorded.`
            : `${named.value} is not a toil item recognised here (tracker.toil). Nothing was recorded.`,
        );
      }
    }
    const words = leftBehindLines(done.note);
    const written = await write(incident.key, {
      marker: LEFT_BEHIND_MARKER,
      text: structuredNoteText(words.summary, done.note, words.more),
      actor: user,
    });
    if (written === null) throw new OperateItemError('incident_not_found', 404);
    // What is answered is what the ticket now holds, and it must hold this act.
    const back = await readLeftBehind(deps, incident.key);
    const mine = done.note.entries.at(-1);
    if (
      back.state !== 'kept' ||
      !back.note?.entries.some(
        (entry) => entry.kind === mine?.kind && entry.value === mine.value && entry.at === mine.at,
      )
    ) {
      throw new OperateItemError('not_kept', 502, NOT_KEPT);
    }
    return page(deps, incident, back);
  });
}

const NOTES_AT_ONCE = 4;

/**
 * For the walk of the board: the incidents closed in the last INCIDENT_CLOSED_DAYS days with
 * nothing recorded of what they left behind, oldest closed first. One reading of the incidents
 * (the one the Team board's top row makes), and one listing of comments for each closed
 * incident looked at: at most MAX_WALK_INCIDENTS, and how many were not looked at is said. A
 * note that cannot be read is listed as that. A tracker that fails costs this part only.
 */
export async function boardIncidents(
  deps: Pick<Deps, 'tracker'>,
  team: string | null,
): Promise<BoardIncidents | undefined> {
  if (!deps.tracker.listIncidents || !deps.tracker.getItemNote) return undefined;
  const none: BoardIncidents = {
    days: INCIDENT_CLOSED_DAYS,
    count: 0,
    listed: [],
    more: 0,
    notLookedAt: 0,
    notes: [],
  };
  let closed: Incident[];
  const notes: string[] = [];
  try {
    const read = await deps.tracker.listIncidents(team === null ? {} : { owningTeam: team });
    closed = read.incidents
      .filter((one) => !one.open)
      // Oldest closed first; one whose closing time is not known comes first of all.
      .sort((a, b) => (a.closedAt ?? '').localeCompare(b.closedAt ?? '') || a.key.localeCompare(b.key, 'en'));
    notes.push(...read.problems.map((problem) => brief(problem.message, 400)).slice(0, 5));
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    return {
      ...none,
      notes: ['The incidents could not be read, so those closed with nothing recorded are not listed.'],
    };
  }
  const looked = closed.slice(0, MAX_WALK_INCIDENTS);
  const found: BoardIncidents['listed'] = [];
  let read = 0;
  try {
    for (let at = 0; at < looked.length; at += NOTES_AT_ONCE) {
      const batch = looked.slice(at, at + NOTES_AT_ONCE);
      const kept = await Promise.all(batch.map((one) => readLeftBehind(deps, one.key)));
      batch.forEach((one, index) => {
        read += 1;
        const held = kept[index];
        if (held === undefined || leftSomething(held)) return;
        found.push({
          key: one.key,
          title: brief(one.title, 300),
          closedAt: one.closedAt,
          unreadable: held.state === 'unreadable',
        });
      });
    }
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    notes.push('The tracker stopped answering part of the way: the rest were not looked at.');
  }
  return {
    days: INCIDENT_CLOSED_DAYS,
    count: found.length,
    listed: found.slice(0, MAX_WALK_INCIDENTS_LISTED),
    more: Math.max(0, found.length - MAX_WALK_INCIDENTS_LISTED),
    notLookedAt: closed.length - read,
    notes: notes.slice(0, 8),
  };
}

/**
 * For the incident page's route for a move: false only when the item was read and is no
 * incident. True for an incident, and when it could not be read: a move is not refused for a
 * reading that failed, and what the item is is then decided where its gates are.
 */
export async function isIncidentOrUnread(deps: Pick<Deps, 'tracker'>, key: string): Promise<boolean> {
  if (!ITEM_KEY.test(key) || !deps.tracker.getIncident) return false;
  try {
    return (await deps.tracker.getIncident(key.toUpperCase())) !== null;
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    return true;
  }
}
