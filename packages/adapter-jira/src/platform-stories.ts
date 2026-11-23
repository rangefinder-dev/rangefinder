/**
 * The parts of showing platform stories as one slice that need nothing from Jira: the words a title
 * is searched by, which feature a group is shown under, and how a list of keys is written out.
 */

const MAX_SEARCH_WORDS = 12;
const MAX_SEARCH_WORD = 40;
const MAX_SEARCH_TEXT = 200;
/** How much of a title is looked through for words. A summary in Jira is far shorter. */
const MAX_SEARCHED = 2000;

/**
 * The text to give Jira's `summary ~` for a group key, or null when the key holds nothing to search
 * by. Only letters and digits, in lower case: no quote, operator or wildcard of the search syntax
 * can come through, and "AND" is only a word. A word too long to send is left out, never cut, since
 * half a word finds nothing. The search only narrows: whoever uses it still compares the whole key.
 */
export function searchWords(groupKey: string): string | null {
  const words: string[] = [];
  let length = 0;
  for (const match of groupKey
    .slice(0, MAX_SEARCHED)
    .toLowerCase()
    .matchAll(/[\p{L}\p{N}]+/gu)) {
    const word = match[0];
    // A word that runs to the end of what was looked through may be cut there.
    const whole = (match.index ?? 0) + word.length < MAX_SEARCHED || groupKey.length <= MAX_SEARCHED;
    if (!whole || word.length > MAX_SEARCH_WORD) continue;
    if (words.length === MAX_SEARCH_WORDS || length + word.length + 1 > MAX_SEARCH_TEXT) break;
    words.push(word);
    length += word.length + 1;
  }
  return words.length > 0 ? words.join(' ') : null;
}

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
