import type { Deps } from '@rangefinder-dev/compose';
import { type BrokenGate, MAX_GATE_REASON, specHealthSignals, workKind } from '@rangefinder-dev/core';
import { readSpecification } from '@rangefinder-dev/specify';
import { z } from 'zod';
import { HEALTH_SIGNALS_GATE, healthSignalsMissing } from './gates.js';

/**
 * Health signals as a release's page and a release decision need them: for each slice, whether
 * its specification says what healthy looks like once it is released. Read from the specification
 * on the slice's ticket and nowhere else: Rangefinder looks at no log, measure or alert.
 */

/** How many slices one request is told of: what a release's page shows. */
export const MAX_HEALTH_KEYS = 50;
const AT_ONCE = 4;

export const HealthSignalsListSchema = z.object({
  slices: z
    .array(
      z.object({
        key: z.string().min(1).max(100),
        /**
         * `written`: it has at least one. `none`: it has none. `not-known`: its specification could
         * not be read. `not-asked`: a spike or enabling work, which is not held to them.
         */
        state: z.enum(['written', 'none', 'not-known', 'not-asked']),
        count: z.number().int().min(0).max(5),
        kind: z.enum(['spike', 'enabling']).optional(),
      }),
    )
    .max(MAX_HEALTH_KEYS),
});
export type HealthSignalsList = z.infer<typeof HealthSignalsListSchema>;
type Said = HealthSignalsList['slices'][number] & {
  /** Why it lacks them, as the gate says it. */ reason: string | null;
};

/**
 * One slice: one reading of its specification's own note (never the decision log), and, only
 * when that holds no signal, the slice itself, to say whether it is a spike or enabling work.
 */
async function one(deps: Pick<Deps, 'tracker'>, key: string): Promise<Said> {
  const kept = await readSpecification(deps.tracker, key, { history: false });
  const reason = healthSignalsMissing(kept);
  if (reason === null) {
    const count = kept.state === 'kept' ? specHealthSignals(kept.spec).length : 0;
    return { key, state: 'written', count, reason };
  }
  const slice = await deps.tracker.getSlice(key);
  const kind = slice ? workKind(slice) : 'slice';
  if (kind !== 'slice') return { key, state: 'not-asked', count: 0, kind, reason: null };
  const readable = kept.state === 'kept' || (kept.state === 'none' && (kept.damaged?.length ?? 0) === 0);
  return { key, state: readable ? 'none' : 'not-known', count: 0, reason };
}

async function read(deps: Pick<Deps, 'tracker'>, keys: readonly string[]): Promise<Said[]> {
  const wanted = [...new Set(keys)].slice(0, MAX_HEALTH_KEYS);
  const said: Said[] = [];
  for (let i = 0; i < wanted.length; i += AT_ONCE) {
    said.push(...(await Promise.all(wanted.slice(i, i + AT_ONCE).map((key) => one(deps, key)))));
  }
  return said;
}

/** Whether each of several slices has health signals: for a release's page. Reads only. */
export async function readHealthSignalsFor(
  deps: Pick<Deps, 'tracker'>,
  keys: readonly string[],
): Promise<HealthSignalsList> {
  return { slices: (await read(deps, keys)).map(({ reason: _reason, ...slice }) => slice) };
}

const MAX_NAMED = 5;

/**
 * The gate a decision to release is held to: broken when a slice of the release has no health
 * signal (or is not known to have one). It names how many and which, and each such slice with
 * its own reason, for the line its gate log gets. Null when none lacks them, and with Specify off.
 */
export async function releaseHealthGate(
  deps: Pick<Deps, 'tracker' | 'config'>,
  sliceKeys: readonly string[],
): Promise<{ gate: BrokenGate; lacking: Array<{ key: string; reason: string }> } | null> {
  if (deps.config.modules.specify !== true) return null;
  const lacking = (await read(deps, sliceKeys)).flatMap((slice) =>
    slice.reason !== null && slice.state !== 'not-asked' ? [{ key: slice.key, reason: slice.reason }] : [],
  );
  if (lacking.length === 0) return null;
  const of = new Set(sliceKeys).size;
  const named = `${lacking
    .slice(0, MAX_NAMED)
    .map((slice) => slice.key.slice(0, 30))
    .join(', ')}${lacking.length > MAX_NAMED ? ` and ${lacking.length - MAX_NAMED} more` : ''}`;
  const one = lacking.length === 1;
  const reason = `${lacking.length} of the ${of} slice${of === 1 ? '' : 's'} of this release ${one ? 'has' : 'have'} no health signal written: ${named}. Nobody has said what healthy looks like once ${one ? 'it is' : 'they are'} released, or where to look.`;
  return { gate: { ...HEALTH_SIGNALS_GATE, reason: reason.slice(0, MAX_GATE_REASON) }, lacking };
}
