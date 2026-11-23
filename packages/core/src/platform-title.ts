/**
 * Some teams raise one story per platform for the same piece of work and tell them apart by a prefix
 * on the title: "[iOS] Status polling" and "[And] - Status polling". This reads such a title. It is
 * pure and browser-safe: it decides nothing about what is then done with the answer.
 */

/** One platform and the title prefixes that mean it. */
export interface PlatformPrefixes {
  platform: string;
  prefixes: readonly string[];
}

export interface PlatformTitle {
  /** The platform whose prefix the title starts with. */
  platform: string;
  /** The title without its prefix and the punctuation after it, in its own letter case. */
  rest: string;
  /** The rest in lower case with runs of white space made one space: the same for every platform's story. */
  groupKey: string;
}

/** What may stand between a prefix and the words: spaces, hyphens, en and em dashes, colons. */
const SEPARATOR = /[\s\-–—:]/;
/** After a prefix that ends in a letter or a digit, these part it from the words as well. */
const WORD_SEPARATOR = /[\s\-–—:|/.]/;
const WHITE_SPACE = /\s/;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
/** White space and characters that take no room (a zero-width space, a byte order mark, a direction mark). */
const UNSEEN = /[\s\p{Cf}]/u;
/** What a hyphen that ends a prefix stands for: people type any of these in its place. */
const HYPHEN_LIKE = /[-–—:]/;

/**
 * Where in `text` the prefix ends when `text` starts with it, or -1. One pass over the prefix with
 * no going back, so a long or hostile title costs no more than its length:
 * - letters are compared one character at a time ignoring case, so a letter whose lower case is
 *   longer than itself cannot move where the rest begins;
 * - white space in the prefix stands for any amount of it, and for none when punctuation follows
 *   ("iOS -" reads "iOS- X" and "iOS  - X");
 * - a hyphen that ends the prefix also stands for a dash or a colon;
 * - a prefix that ends in a letter or a digit has to end where the word does, so "And" does not
 *   read "Android login".
 */
function prefixEnd(text: string, prefix: string): number {
  let at = 0;
  for (let i = 0; i < prefix.length; i += 1) {
    const wanted = prefix.charAt(i);
    if (WHITE_SPACE.test(wanted)) {
      while (i + 1 < prefix.length && WHITE_SPACE.test(prefix.charAt(i + 1))) i += 1;
      const from = at;
      while (at < text.length && WHITE_SPACE.test(text.charAt(at))) at += 1;
      // Between two words the space has to be there: "Apple TV" is not "AppleTV".
      if (at === from && LETTER_OR_DIGIT.test(prefix.charAt(i + 1))) return -1;
      continue;
    }
    if (at >= text.length) return -1;
    const found = text.charAt(at);
    const last = i === prefix.length - 1;
    if (last && wanted === '-' ? !HYPHEN_LIKE.test(found) : found.toLowerCase() !== wanted.toLowerCase()) {
      return -1;
    }
    at += 1;
  }
  if (LETTER_OR_DIGIT.test(prefix.charAt(prefix.length - 1))) {
    if (at < text.length && !WORD_SEPARATOR.test(text.charAt(at))) return -1;
  }
  return at;
}

/**
 * The platform a title belongs to and what is left of the title, or null when it starts with none
 * of the prefixes or has nothing after one. Letter case, leading white space and invisible
 * characters before the prefix are ignored; the longest prefix wins. Characters are otherwise
 * compared as they are written: a bracket that only looks like one is a different character and
 * does not match.
 */
export function platformTitle(title: string, platforms: readonly PlatformPrefixes[]): PlatformTitle | null {
  let begin = 0;
  while (begin < title.length && UNSEEN.test(title.charAt(begin))) begin += 1;
  const text = title.slice(begin);
  let platform: string | null = null;
  let length = 0;
  let start = 0;
  let separator = SEPARATOR;
  for (const entry of platforms) {
    for (const prefix of entry.prefixes) {
      if (prefix.length <= length) continue;
      const end = prefixEnd(text, prefix);
      if (end === -1) continue;
      platform = entry.platform;
      length = prefix.length;
      start = end;
      separator = LETTER_OR_DIGIT.test(prefix.charAt(prefix.length - 1)) ? WORD_SEPARATOR : SEPARATOR;
    }
  }
  if (platform === null) return null;
  while (start < text.length && separator.test(text.charAt(start))) start += 1;
  const rest = text.slice(start).trimEnd();
  if (rest === '') return null;
  return { platform, rest, groupKey: rest.toLowerCase().split(/\s+/).join(' ') };
}

/**
 * A looser key than the group key, for noticing titles that were probably meant to be the same:
 * characters in their plain form (a full-width letter, a ligature), no letter case, and no
 * punctuation or white space at all. It is never used to put stories together, only to say that
 * two slices look alike. Empty when the title holds no letter or digit.
 */
export function nearMissKey(rest: string): string {
  return rest
    .normalize('NFKC')
    .toUpperCase()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '');
}
