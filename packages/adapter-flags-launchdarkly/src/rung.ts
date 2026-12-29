import type { Rung } from '@rangefinder-dev/core';

/**
 * Working out where a flag stands on the ladder from LaunchDarkly's targeting. This is a READING
 * and no more: LaunchDarkly has no ladder, so the rung is the nearest one to what the targeting
 * does, and a page says it is read from LaunchDarkly and never presents it as a person's record.
 *
 * The shape this reads (an environment's `on`, `targets`, `rules`, `fallthrough`, `offVariation`,
 * and a flag's `variations`) is written from memory of LaunchDarkly's REST API v2 and has been
 * tested only against a stand-in.
 */
export interface Targeting {
  on: boolean;
  targets?: Array<{ values?: readonly unknown[]; variation?: number }> | undefined;
  contextTargets?: Array<{ values?: readonly unknown[]; variation?: number }> | undefined;
  rules?: Array<{ variation?: number | undefined; rollout?: Rollout | undefined }> | undefined;
  fallthrough?: { variation?: number | undefined; rollout?: Rollout | undefined } | undefined;
  offVariation?: number | undefined;
}
interface Rollout {
  variations?: Array<{ variation: number; weight: number }> | undefined;
}

/** Weights are thousandths of a percent: 100000 is everyone. */
const WHOLE = 100_000;

/** Which variations count as "the flag is on for this user": `true` where there is one, else any that is not the off variation. */
function onVariations(variations: ReadonlyArray<{ value?: unknown }>, offVariation: number | undefined) {
  const trues = variations.flatMap((one, at) => (one.value === true ? [at] : []));
  if (trues.length > 0) return (at: number) => trues.includes(at);
  return (at: number) => at !== offVariation;
}

const percent = (weight: number): string => {
  const value = Math.round((weight / WHOLE) * 1000) / 10;
  return `${Number.isInteger(value) ? value.toFixed(0) : value.toFixed(1)}% of users`;
};

export function rungOf(
  targeting: Targeting,
  variations: ReadonlyArray<{ value?: unknown }>,
): { rung: Rung; audience: string | null } {
  if (!targeting.on) return { rung: 'off', audience: null };
  const isOn = onVariations(variations, targeting.offVariation);
  const served = (place: { variation?: number | undefined; rollout?: Rollout | undefined } | undefined) => {
    if (!place) return { share: 0 };
    if (typeof place.variation === 'number') return { share: isOn(place.variation) ? WHOLE : 0 };
    const share = (place.rollout?.variations ?? [])
      .filter((one) => isOn(one.variation))
      .reduce((sum, one) => sum + one.weight, 0);
    return { share: Math.min(WHOLE, Math.max(0, share)) };
  };
  const rest = served(targeting.fallthrough);
  if (rest.share >= WHOLE) return { rung: 'everyone', audience: null };
  if (rest.share > 0) return { rung: 'group', audience: percent(rest.share) };
  // The default serves nobody: who is left is whoever is named or matched.
  const rules = (targeting.rules ?? []).filter((rule) => served(rule).share > 0);
  if (rules.length > 0) {
    return { rung: 'group', audience: `${rules.length} targeting rule${rules.length === 1 ? '' : 's'}` };
  }
  const named = [...(targeting.targets ?? []), ...(targeting.contextTargets ?? [])].some(
    (one) => (one.values?.length ?? 0) > 0 && (one.variation === undefined || isOn(one.variation)),
  );
  return named ? { rung: 'testers', audience: null } : { rung: 'off', audience: null };
}
