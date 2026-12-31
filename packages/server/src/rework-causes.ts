import type { Deps } from '@rangefinder-dev/compose';
import {
  countReworkCauses,
  type ReworkCause,
  type ReworkCausesResponse,
  readReworkCause,
  reworkCauseLine,
  type User,
} from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { readGateLog, recordGateLine } from './gate-log.js';
import { MAX_GATE_LOGS_READ } from './gates.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const AT_ONCE = 6;

export class ReworkCauseError extends Error {
  constructor(
    readonly code: 'writes_off' | 'slice_not_found' | 'not_kept',
    readonly status: 404 | 409 | 502,
    readonly reason?: string,
  ) {
    super(code);
  }
}

/**
 * One person's one act: the cause of rework on a slice, from the book's short list. It is a line
 * of the slice's gate log, by the person's own name, as they chose it. Rangefinder moves nothing:
 * the person who reopens or sends back work says why, and this keeps what they said.
 */
export async function recordReworkCause(
  deps: Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>,
  sliceKey: string,
  cause: ReworkCause,
  user: User,
): Promise<{ recorded: true; cause: ReworkCause; line: string }> {
  if (!deps.trackerWriter) throw new ReworkCauseError('writes_off', 409);
  const slice = (await deps.tracker.listSlices({})).slices.find((one) => one.key === sliceKey);
  if (!slice) throw new ReworkCauseError('slice_not_found', 404);
  const line = reworkCauseLine(cause);
  const written = await recordGateLine(deps, slice.key, line, user);
  if (!written.written && written.why !== null) {
    throw new ReworkCauseError('not_kept', 502, written.why);
  }
  return { recorded: true, cause, line };
}

/**
 * The causes recorded for one team (or all), counted from the gate logs of its slices in flight
 * and those released within the weeks read. A team's measure: the name on each line is left
 * behind and is in nothing this gives back. Causes nobody recorded are not guessed.
 */
export async function reworkCauses(
  deps: Pick<Deps, 'tracker' | 'config' | 'clock'>,
  team: string | null,
): Promise<ReworkCausesResponse> {
  const now = deps.clock.now();
  const weeks = deps.config.reporting?.weeks ?? 12;
  const since = now.getTime() - weeks * 7 * DAY_MS;
  const of = team === null ? {} : { owningTeam: team };
  const [flight, released] = await Promise.all([
    deps.tracker.listSlices(of),
    deps.tracker.listSlices({ ...of, released: { withinDays: weeks * 7 } }),
  ]);
  const byKey = new Map([...flight.slices, ...released.slices].map((slice) => [slice.key, slice]));
  const slices = [...byKey.values()].sort((a, b) => ((a.updatedAt ?? '') < (b.updatedAt ?? '') ? 1 : -1));
  const looked = slices.slice(0, MAX_GATE_LOGS_READ);
  const notes: string[] = [];
  if (slices.length > looked.length) {
    notes.push(
      `Only the ${looked.length} slices changed most lately had their gate logs read: ${slices.length - looked.length} were not, so the counts may be short.`,
    );
  }
  const whats: string[] = [];
  let read = 0;
  try {
    for (let i = 0; i < looked.length; i += AT_ONCE) {
      const batch = looked.slice(i, i + AT_ONCE);
      const logs = await Promise.all(batch.map((slice) => readGateLog(deps, slice.key)));
      read += batch.length;
      for (const entries of logs) {
        for (const entry of entries) {
          // Only what is in the weeks read, and only the cause: the name is not carried on.
          if (Date.parse(entry.at) >= since && readReworkCause(entry.what) !== null) whats.push(entry.what);
        }
      }
    }
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    notes.push(
      `The gate logs of ${looked.length - read} of ${looked.length} slices could not be read, so the counts may be short.`,
    );
  }
  notes.push(
    'Counted from what people recorded when they reopened or sent work back. Rework nobody recorded a cause for is not counted and no cause is guessed. A log keeps only so many lines. The first four causes are waste; something learned is not.',
  );
  const causes = countReworkCauses(whats);
  return {
    team,
    generatedAt: now.toISOString(),
    causes,
    recorded: causes.reduce((sum, one) => sum + one.count, 0),
    waste: causes.filter((one) => one.waste).reduce((sum, one) => sum + one.count, 0),
    slicesRead: read,
    notes,
  };
}
