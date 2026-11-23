import { isLinkUrl, MAX_LINK_URL } from '@rangefinder-dev/core/model';
import type { ReactNode } from 'react';

/** Past this many, the rest of the text is shown as it is: a page of links helps nobody. */
const MAX_LINKS = 50;
/** How many possible addresses one text may cost to look at, whether or not they turn out to be one. */
const MAX_CANDIDATES = 500;
/** An address longer than this is shown with its middle left out. */
const MAX_SHOWN = 80;
const SHOWN_HEAD = 50;
const SHOWN_TAIL = MAX_SHOWN - SHOWN_HEAD - 1;
const ELLIPSIS = '…';
const START = 'https://';

/** What closes, and what opens it. A closer at the end of an address stays only if its opener is inside. */
const OPENER: Record<string, string> = { ')': '(', ']': '[', '}': '{', '>': '<' };
/** What often follows an address in a sentence and is rarely part of one. */
const TRAILING = new Set(['.', ',', ';', ':', '!', '?', '"', "'", ...Object.keys(OPENER)]);

type Part = { at: number; text: string; link: boolean };

/**
 * Text from a ticket, a plan, a review or a note, with every https address in it as a link.
 *
 * Every word is still put on the page as text: nothing here makes markup of what the text says. The
 * only thing added is a link around an address, and what it shows is the address itself, so a
 * person always sees where a link goes and never a label its author chose. Only an address that
 * `isLinkUrl` allows is linked; anything else (http, a script, a bare host) stays as the words it is.
 *
 * Do not put it inside a link or a button: a link must not sit inside either.
 */
export function LinkedText({ text }: { text: string }): ReactNode {
  // The common case, and the cheapest: no address, so the text goes through untouched.
  if (!text.includes(START)) return text;
  return split(text).map((part) =>
    part.link ? (
      <a
        key={part.at}
        href={part.text}
        title={part.text}
        target="_blank"
        rel="noreferrer noopener"
        className="linked-text"
        aria-label={`${shorten(part.text)} (opens in a new tab)`}
      >
        {shorten(part.text)}
      </a>
    ) : (
      part.text
    ),
  );
}

/**
 * The text as runs of plain words and addresses, in order and with nothing lost. One pass: each
 * character is looked at a bounded number of times, however many "https://" the text holds.
 */
function split(text: string): Part[] {
  const parts: Part[] = [];
  /** Up to here the text has been given out. */
  let done = 0;
  let from = 0;
  let links = 0;
  /** Where the run of non-space characters now being read ends, so it is found once and not per start. */
  let runEnd = -1;

  for (let seen = 0; seen < MAX_CANDIDATES && links < MAX_LINKS; seen += 1) {
    const start = text.indexOf(START, from);
    if (start === -1) break;
    if (runEnd < start) {
      runEnd = start + START.length;
      while (runEnd < text.length && !isSpace(text.charCodeAt(runEnd))) runEnd += 1;
    }
    const address = runEnd - start <= MAX_LINK_URL + TRAILING_SLACK ? trim(text.slice(start, runEnd)) : '';
    // An address ending in an ellipsis was cut short where the text was clipped: it now leads
    // somewhere else, so it is left as words.
    if (address === '' || address.endsWith(ELLIPSIS) || !isLinkUrl(address)) {
      from = start + START.length;
      continue;
    }
    if (start > done) parts.push({ at: done, text: text.slice(done, start), link: false });
    parts.push({ at: start, text: address, link: true });
    links += 1;
    done = start + address.length;
    from = done;
  }
  if (done < text.length) parts.push({ at: done, text: text.slice(done), link: false });
  return parts;
}

/** Punctuation after an address may take it a little past the bound and still leave one that fits. */
const TRAILING_SLACK = 100;

/** The address without the punctuation that follows it in a sentence. */
function trim(run: string): string {
  // How many of each closer have no opener before them is only needed if the run ends in one.
  let unmatched: Record<string, number> | null = null;
  let end = run.length;
  while (end > 0) {
    const last = run.charAt(end - 1);
    if (!TRAILING.has(last)) break;
    if (last in OPENER) {
      unmatched ??= countUnmatched(run);
      const left = unmatched[last] ?? 0;
      if (left <= 0) break;
      unmatched[last] = left - 1;
    }
    end -= 1;
  }
  return run.slice(0, end);
}

/** For each kind of closer, how many more of it than of its opener the run holds. */
function countUnmatched(run: string): Record<string, number> {
  const counts: Record<string, number> = {};
  const closerOf: Record<string, string> = {};
  for (const [closer, opener] of Object.entries(OPENER)) {
    counts[closer] = 0;
    closerOf[opener] = closer;
  }
  for (const char of run) {
    if (char in OPENER) counts[char] = (counts[char] ?? 0) + 1;
    else {
      const closer = closerOf[char];
      if (closer !== undefined) counts[closer] = (counts[closer] ?? 0) - 1;
    }
  }
  return counts;
}

/** The address as shown: whole when short, otherwise its start and its end with the middle left out. */
function shorten(address: string): string {
  if (address.length <= MAX_SHOWN) return address;
  // The host is never cut: it is the part that says where the link goes. Only what follows it is.
  const origin = /^https:\/\/[^/?#]*/i.exec(address)?.[0] ?? '';
  const rest = address.slice(origin.length);
  if (origin.length + 12 > SHOWN_HEAD) {
    if (rest.length <= SHOWN_TAIL + 12) return address;
    let end = rest.slice(rest.length - SHOWN_TAIL);
    if (isLow(end.charCodeAt(0))) end = end.slice(1);
    return `${origin}${rest.slice(0, 1)}${ELLIPSIS}${end}`;
  }
  let head = address.slice(0, SHOWN_HEAD);
  let tail = address.slice(address.length - SHOWN_TAIL);
  // Half of a pair at either cut: the character it belongs to is dropped whole.
  if (isHigh(head.charCodeAt(head.length - 1))) head = head.slice(0, -1);
  if (isLow(tail.charCodeAt(0))) tail = tail.slice(1);
  return `${head}${ELLIPSIS}${tail}`;
}

const isHigh = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

/**
 * Where an address ends: a space of any kind. Any other control character counts as part of the run,
 * so the run is refused whole instead of being linked up to the character before it.
 */
function isSpace(code: number): boolean {
  return (
    (code >= 0x09 && code <= 0x0d) ||
    code === 0x20 ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}
