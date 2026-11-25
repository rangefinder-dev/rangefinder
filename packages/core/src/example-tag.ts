/**
 * How a test says which acceptance example it checks: it carries the example's id in its name, its
 * suite's name or its class name. One convention, used by the review (which examples a changed
 * test names) and by proof (which examples a test run proved).
 *
 *   it('[CLAIM-1-E1] records the claim')        the id as it is written on the slice
 *   void CLAIM_1_E1_recordsTheClaim()           underscores, for names that cannot hold a hyphen
 *   it('[CLAIM-1-E1@8b78ae] records the claim') with the short hash of the wording it proves
 *   void CLAIM_1_E1_8b78ae_recordsTheClaim()    the same, with underscores
 *
 * Letter case is ignored. The id is a whole token: `CLAIM-1-E1` is not found in `CLAIM-1-E12`,
 * `XCLAIM-1-E1` or `MY_CLAIM-1-E1`. In the underscore form an underscore may follow the id (the
 * rest of a method's name) but may not come before it, since `MY_CLAIM_1_E1` would be another
 * project's key.
 */

/** How much of an example's hash a tag carries: enough to tell one wording from the next. */
export const SHORT_HASH_LENGTH = 6;
export const shortHash = (hash: string): string => hash.slice(0, SHORT_HASH_LENGTH);

const isWord = (ch: string | undefined): boolean => ch !== undefined && /[a-z0-9_-]/.test(ch);
const isAlnumOrHyphen = (ch: string | undefined): boolean => ch !== undefined && /[a-z0-9-]/.test(ch);
const isAlnum = (ch: string | undefined): boolean => ch !== undefined && /[a-z0-9]/.test(ch);
const HEX = /^[0-9a-f]+$/;

/** The hash after `at`, when six hexadecimal characters stand there and then end as `ends` says. */
function hashAt(hay: string, at: number, ends: (ch: string | undefined) => boolean): string | null {
  const hash = hay.slice(at, at + SHORT_HASH_LENGTH);
  if (hash.length !== SHORT_HASH_LENGTH || !HEX.test(hash) || !ends(hay[at + SHORT_HASH_LENGTH])) return null;
  return hash;
}

/**
 * Whether `text` names the example, and the short hash its tag carries when it carries one. Null
 * when it does not name it. Named more than once, a hash anywhere is what the test says of itself.
 */
export function matchExampleTag(text: string, id: string): { hash: string | null } | null {
  const needle = id.toLowerCase();
  if (needle === '') return null;
  const hay = text.toLowerCase();
  let found: { hash: string | null } | null = null;
  const note = (hash: string | null): void => {
    if (found === null || (found.hash === null && hash !== null)) found = { hash };
  };

  // As written on the slice. An at sign after it must lead a hash, or this is not the tag.
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + 1)) {
    const end = at + needle.length;
    if (isWord(hay[at - 1])) continue;
    if (hay[end] === '@') {
      const hash = hashAt(hay, end + 1, (ch) => !isWord(ch));
      if (hash !== null) note(hash);
    } else if (!isWord(hay[end])) note(null);
  }

  // With underscores for hyphens. An underscore may follow: the rest of a name, or a hash and then that.
  const under = needle.replace(/-/g, '_');
  if (under !== needle) {
    for (let at = hay.indexOf(under); at !== -1; at = hay.indexOf(under, at + 1)) {
      const end = at + under.length;
      if (isWord(hay[at - 1]) || isAlnumOrHyphen(hay[end])) continue;
      note(hay[end] === '_' ? hashAt(hay, end + 1, (ch) => !isAlnum(ch)) : null);
    }
  }
  return found;
}

/** True when `text` names the example, in either form, with or without a hash. */
export function namesExampleId(text: string, id: string): boolean {
  return matchExampleTag(text, id) !== null;
}

/** The most unknown tags reported for one text: a name is short, and nobody reads more. */
const MAX_UNKNOWN_TAGS = 20;

/**
 * Tags in `text` that are shaped like an example of this slice (the slice's key, a separator, a
 * letter and more) and are not one of its examples: a test that says it proves something the
 * slice does not hold. Each once, as the id would be written, in upper case, in the order met. An
 * id that does not start with the slice's key cannot be told from an ordinary word, so only this
 * shape is ever reported.
 */
export function unknownExampleTags(text: string, sliceKey: string, exampleIds: readonly string[]): string[] {
  const key = sliceKey.toLowerCase();
  if (!/^[a-z][a-z0-9_]*-\d+$/.test(key)) return [];
  const known = new Set(exampleIds.map((id) => id.toLowerCase()));
  const shape = new RegExp(`(?<![a-z0-9_-])${key.replace('-', '[-_]')}[-_]([a-z][a-z0-9]{0,40})`, 'g');
  const found = new Set<string>();
  for (const match of text.toLowerCase().matchAll(shape)) {
    const id = `${key}-${match[1]}`;
    if (known.has(id)) continue;
    found.add(id.toUpperCase());
    if (found.size >= MAX_UNKNOWN_TAGS) break;
  }
  return [...found];
}
