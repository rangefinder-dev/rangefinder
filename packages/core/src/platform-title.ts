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

/**
 * The platform a title belongs to and what is left of the title, or null when it starts with none
 * of the prefixes or has nothing after one. Letter case and leading white space are ignored; the
 * longest prefix wins. Characters are compared as they are written: a bracket that only looks like
 * one is a different character and does not match.
 */
export function platformTitle(title: string, platforms: readonly PlatformPrefixes[]): PlatformTitle | null {
  const text = title.trimStart();
  let platform: string | null = null;
  let length = 0;
  for (const entry of platforms) {
    for (const prefix of entry.prefixes) {
      if (prefix.length <= length || prefix.length > text.length) continue;
      // The same number of characters of the title, so that a letter whose lower case is longer
      // than itself cannot move where the rest begins.
      if (text.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) continue;
      platform = entry.platform;
      length = prefix.length;
    }
  }
  if (platform === null) return null;
  let start = length;
  while (start < text.length && SEPARATOR.test(text.charAt(start))) start += 1;
  const rest = text.slice(start).trimEnd();
  if (rest === '') return null;
  return { platform, rest, groupKey: rest.toLowerCase().split(/\s+/).join(' ') };
}
