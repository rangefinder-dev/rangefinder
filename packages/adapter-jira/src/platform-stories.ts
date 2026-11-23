/**
 * The parts of showing platform stories as one slice that need nothing from Jira: which feature a
 * group is shown under, and how a list of keys is written out.
 */

/**
 * The feature a group is shown under: the one most of its members sit under, and on a tie the
 * lead's, or failing that the one met first. `features` is in member order, the lead first; null is
 * a member with no feature, which never outvotes one that has.
 */
export function sharedFeature(features: readonly (string | null)[]): string | null {
  const counts = new Map<string, number>();
  for (const key of features) if (key !== null) counts.set(key, (counts.get(key) ?? 0) + 1);
  const most = Math.max(0, ...counts.values());
  const lead = features[0] ?? null;
  if (lead !== null && counts.get(lead) === most) return lead;
  for (const [key, count] of counts) if (count === most) return key;
  return null;
}

const MAX_NAMED = 10;

/** "A", "A and B", "A, B and C": at most ten are named, and the rest counted. */
export function listed(names: readonly string[]): string {
  if (names.length > MAX_NAMED) {
    return `${names.slice(0, MAX_NAMED).join(', ')} and ${names.length - MAX_NAMED} more`;
  }
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
