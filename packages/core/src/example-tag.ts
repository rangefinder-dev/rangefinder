/**
 * How a test says which acceptance example it checks: it carries the example's id in its name or
 * its suite's name, for instance `it('[CLAIM-1-E1] records the claim')`. One convention, used by
 * the review (which examples a changed test names) and by proof (which examples a test run proved).
 */

const joined = (ch: string | undefined): boolean => ch !== undefined && /[a-z0-9_-]/i.test(ch);

/**
 * True when `text` holds `id` as a whole token, letter case ignored: "E1" is not found inside "E12",
 * nor "CLAIM-1-E1" inside "XCLAIM-1-E1".
 */
export function namesExampleId(text: string, id: string): boolean {
  const needle = id.toLowerCase();
  if (needle === '') return false;
  const hay = text.toLowerCase();
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + 1)) {
    if (!joined(hay[at - 1]) && !joined(hay[at + needle.length])) return true;
  }
  return false;
}

/** The most unknown tags reported for one text: a name is short, and nobody reads more. */
const MAX_UNKNOWN_TAGS = 20;

/**
 * Tags in `text` that are shaped like an example of this slice (the slice's key, a hyphen, and
 * more) and are not one of its examples: a test that says it proves something the slice does not
 * hold. Each once, in upper case, in the order met. An id that does not start with the slice's key
 * cannot be told from an ordinary word, so only this shape is ever reported.
 */
export function unknownExampleTags(text: string, sliceKey: string, exampleIds: readonly string[]): string[] {
  const prefix = `${sliceKey.toLowerCase()}-`;
  if (prefix === '-') return [];
  const known = new Set(exampleIds.map((id) => id.toLowerCase()));
  const found = new Set<string>();
  // One pass over the tokens: a token is a run of the characters an id is made of.
  for (const match of text.toLowerCase().matchAll(/[a-z0-9_-]{1,120}/g)) {
    const token = match[0];
    if (!token.startsWith(prefix) || token.length === prefix.length || known.has(token)) continue;
    found.add(token.toUpperCase());
    if (found.size >= MAX_UNKNOWN_TAGS) break;
  }
  return [...found];
}
