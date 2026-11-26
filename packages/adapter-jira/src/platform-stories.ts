import { platformTitle } from '@rangefinder-dev/core';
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

/**
 * What the tracker's grouping says of one story's key at one moment, for a move:
 * - `single`: a slice of one story, moved as any story is;
 * - `group`: the key is the one a slice of several stories is shown under, with every story of
 *   it that was read, lowest issue number first;
 * - `member`: one of the stories of a slice shown under another key;
 * - `unknown`: the reading of the stories does not hold it (out of scope, ignored, or no story);
 * - `unavailable`: the stories could not be read, or not all of them, so nothing can be said;
 * - `busy`: the stories have been read afresh too often lately, and were not read again.
 *
 * `title`: for a platform's story, the title its stories share as the grouping compares titles
 * (the platform's prefix taken off, letter case and spacing made one); absent for a story whose
 * title names no platform. `cut`: the stories could not all be read because there are more in
 * scope than are read, which no waiting will change.
 */
export type StoryGrouping =
  | { kind: 'single'; title?: string }
  | { kind: 'group'; slice: string; title?: string; members: Array<{ key: string; platform: string }> }
  | { kind: 'member'; slice: string; title?: string }
  | { kind: 'unknown' }
  | { kind: 'unavailable'; why: string; cut?: boolean }
  | { kind: 'busy' };

/** What was said of each key asked about, and how many requests to the tracker the saying took. */
export interface StoryGroupingAnswer {
  groupings: StoryGrouping[];
  requests: number;
}

/**
 * The title key of a story: what the slice it is, or is a story of, is known by where its notes
 * are concerned. For a platform's story, the title with the platform taken off, in lower case,
 * every run of white space made one space: exactly the key the stories are put together by. A
 * story whose title names no platform is a slice of its own and is known by its ticket, as it
 * always was: its key behind an equals sign, which no title key of a platform's story can equal
 * (those never begin with one that is followed by a ticket key and nothing else, see below). So
 * its notes stay its own however its title is edited, and it brings none of them with it when it
 * is given a platform, nor takes a slice's with it when its platform is taken off.
 */
export function titleKeyOf(
  title: string,
  platforms: readonly { platform: string; prefixes: readonly string[] }[],
  key: string,
): string {
  const found = platformTitle(title, platforms as never);
  // A platform story titled exactly "=CLAIM-3" would share a plain story's key: kept apart.
  if (found)
    return /^=[A-Za-z][A-Za-z0-9_]*-\d+$/i.test(found.groupKey) ? `=${found.groupKey}` : found.groupKey;
  return `=${key}`;
}
