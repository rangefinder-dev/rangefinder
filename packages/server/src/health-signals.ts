import type { Deps } from '@rangefinder-dev/compose';
import {
  type BrokenGate,
  MAX_GATE_REASON,
  MAX_RELEASE_PACK_SLICES,
  type Slice,
  specHealthSignals,
  workKind,
} from '@rangefinder-dev/core';
import type { readSpecification } from '@rangefinder-dev/specify';
import { z } from 'zod';
import { HEALTH_SIGNALS_GATE, healthSignalsMissing } from './gates.js';

/**
 * Health signals as a release's page and a release decision need them: for each slice, whether
 * its specification says what healthy looks like once it is released. Worked out from what the
 * release's pack has already read of each slice (release-pack.ts): nothing is read here, and
 * Rangefinder looks at no log, measure or alert.
 */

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
    .max(MAX_RELEASE_PACK_SLICES),
  /** How many slices of the release were not looked at: more than a release's page reads in full. */
  notLookedAt: z.number().int().min(0),
});
export type HealthSignalsList = z.infer<typeof HealthSignalsListSchema>;
export type HealthSaid = HealthSignalsList['slices'][number] & {
  /** Why it lacks them, as the gate says it. Null when it has them, or is not asked. */
  reason: string | null;
};

/**
 * One slice, from its specification as kept and the slice as read. Nothing is read here: a
 * release's page has read both already, the specification from the same listing of the slice's
 * comments as its proof, its flag and its decisions.
 */
export function healthSignalsState(
  key: string,
  kept: Awaited<ReturnType<typeof readSpecification>>,
  slice: Pick<Slice, 'kind'> | null,
): HealthSaid {
  const reason = healthSignalsMissing(kept);
  if (reason === null) {
    const count = kept.state === 'kept' ? specHealthSignals(kept.spec).length : 0;
    return { key, state: 'written', count, reason };
  }
  const kind = slice ? workKind(slice) : 'slice';
  if (kind !== 'slice') return { key, state: 'not-asked', count: 0, kind, reason: null };
  const readable = kept.state === 'kept' || (kept.state === 'none' && (kept.damaged?.length ?? 0) === 0);
  return { key, state: readable ? 'none' : 'not-known', count: 0, reason };
}

/** The list a release's page is given: each slice read, without the gate's words, and how many were not. */
export function healthSignalsList(said: readonly HealthSaid[], notLookedAt: number): HealthSignalsList {
  return { slices: said.map(({ reason: _reason, ...slice }) => slice), notLookedAt };
}

const MAX_NAMED = 5;

/**
 * The gate a decision to release is held to: broken when a slice of the release has no health
 * signal (or is not known to have one). It names how many and which, and each such slice with
 * its own reason, for the line its gate log gets. Null when none lacks them, and with Specify off.
 */
export function releaseHealthGate(
  config: Deps['config'],
  /** The slices of the release as the pack read them: nothing is read again for a decision. */
  said: readonly HealthSaid[],
  of: number,
): { gate: BrokenGate; lacking: Array<{ key: string; reason: string }> } | null {
  if (config.modules.specify !== true) return null;
  const lacking = said.flatMap((slice) =>
    slice.reason !== null && slice.state !== 'not-asked' ? [{ key: slice.key, reason: slice.reason }] : [],
  );
  if (lacking.length === 0) return null;
  const named = `${lacking
    .slice(0, MAX_NAMED)
    .map((slice) => slice.key.slice(0, 30))
    .join(', ')}${lacking.length > MAX_NAMED ? ` and ${lacking.length - MAX_NAMED} more` : ''}`;
  const one = lacking.length === 1;
  const reason = `${lacking.length} of the ${of} slice${of === 1 ? '' : 's'} of this release ${one ? 'has' : 'have'} no health signal written: ${named}. Nobody has said what healthy looks like once ${one ? 'it is' : 'they are'} released, or where to look.`;
  return { gate: { ...HEALTH_SIGNALS_GATE, reason: reason.slice(0, MAX_GATE_REASON) }, lacking };
}
