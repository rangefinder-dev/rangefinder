/**
 * Text from a tracker, made safe to show in an Adaptive Card.
 *
 * A TextBlock and a FactSet render a subset of Markdown, and the text here is ticket titles that
 * anyone may have written. None of it may become a link, an image, a mention, emphasis, a list or
 * a heading: a link in the team's own channel, posted by the team's own tool, is clicked on trust.
 */

/**
 * Characters that are markup somewhere, each swapped for one that looks alike and is markup nowhere.
 *
 * Swapped, not escaped with a backslash. Whether `\[` shows as `[` depends on the Markdown reader,
 * and a card is read by several (Teams on the desktop, the web, iOS and Android each have their
 * own), none of which can be tested from here. A reader that does not know the escape would show
 * the backslash and might still read the bracket. A character that is not markup cannot be read as
 * markup by any of them. The cost is that a title shows `❲x❳` where it had `[x]`, which is a fair
 * price for a ticket title that looks like a link.
 */
const SWAPS: Readonly<Record<string, string>> = {
  '\\': '⧵', // would escape whatever the adapter writes next
  '[': '❲', // links, images, reference definitions
  ']': '❳',
  '<': '‹', // <at> mentions, autolinks, HTML
  '>': '›', // and block quotes
  '*': '∗', // emphasis, lists, rules
  _: 'ˍ', // emphasis, rules
  '`': 'ˋ', // code
  '~': '∼', // strikethrough
  '&': '＆', // entities such as &lt; and &#91;, which some readers decode before reading markup
};

/** The same for a character that is markup only as the first thing in a block. */
const LEADING_SWAPS: Readonly<Record<string, string>> = {
  '#': '＃', // heading
  '-': '‐', // list, rule
  '+': '＋', // list
  '=': '＝', // underline heading
  '|': '│', // table
  '.': '․', // after digits: numbered list
  ')': '）',
};

/**
 * Removed outright: characters that change the direction text is shown in (so `exe.png` can be
 * made to read `gnp.exe`), and invisible tag characters. They have no place in a one-line summary.
 */
const DIRECTION_AND_TAGS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]/gu;

/** Control characters and line separators: each becomes a space, so text is always one line. */
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/** Shown where text turned out to be empty, so a block or a link is never invisible. */
const NOTHING = '…';

/**
 * Text as one tidy line of at most `max` characters: no control characters, nothing that reorders
 * what is shown, runs of white space as one space. The first half of `inert`, and not safe alone.
 */
function plain(text: string, max: number): string {
  if (typeof text !== 'string') return NOTHING;
  const limit = Math.max(1, Math.floor(max));
  // Work on a bounded piece. Tidying only ever shortens it, so this is generous and still keeps
  // the cost of a ten megabyte title the same as that of a long one.
  const window = limit * 16 + 256;
  const tidy = text
    .slice(0, window)
    // Half of a two-part character (left by the cut above, or sent that way) is not text at all.
    .replace(/\p{Cs}/gu, '\ufffd')
    .replace(DIRECTION_AND_TAGS, '')
    .replace(CONTROLS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Counted and cut by whole characters, so an emoji is never cut in two.
  const characters = Array.from(tidy);
  if (characters.length === 0) return NOTHING;
  if (characters.length <= limit && text.length <= window) return tidy;
  return `${characters
    .slice(0, limit - 1)
    .join('')
    .trimEnd()}…`;
}

/**
 * THE escaping rule. Text as `plain` leaves it, and then:
 *
 * 1. every character in SWAPS becomes its look-alike, wherever it is;
 * 2. `://` becomes `:⁄⁄` and `www.` becomes `www․`, because chat tools turn a bare address into
 *    a link without any markup at all;
 * 3. a first character that would open a heading, list, rule or table, or the `.` or `)` after
 *    leading digits, becomes its look-alike.
 *
 * Every swap is one character for one, so the length bound still holds afterwards. The result
 * contains none of `\ [ ] < > * _ ` ~ &`, so it can be placed inside `[...]` and cannot close it.
 */
export function inert(text: string, max: number): string {
  return plain(text, max)
    .replace(/[\\[\]<>*_`~&]/g, (character) => SWAPS[character] ?? ' ')
    .replace(/:\/\//g, ':⁄⁄')
    .replace(/(www)\./gi, '$1․')
    .replace(/^(\d*)([#\-+=|.)])/, (whole, digits: string, marker: string) => {
      const numbered = marker === '.' || marker === ')';
      // `1.` opens a list and `.5` does not; `-` opens one and `12-` does not.
      if (numbered !== digits.length > 0) return whole;
      return `${digits}${LEADING_SWAPS[marker] ?? ' '}`;
    });
}

/** Longer than any real address of a slice. An address over this is not linked. */
const MAX_TARGET = 2_048;

/** What may stand in a link's address as it is. Everything else is percent-encoded. */
const NOT_PLAIN_IN_TARGET = /[^A-Za-z0-9\-./:?#=&%+,;@]/g;

/**
 * The address a link may point at, or undefined when it may not be linked at all.
 *
 * Only https, with no user name or password, checked here again however the card was made. The
 * address is then written so that it holds nothing but letters, digits and `- . / : ? # = & % + , ; @`:
 * a `)` or a space would end `[text](address)` early and let the rest of the address be read as
 * text or as a second link, so those and every other character become `%XX`. That does not change
 * where the address leads.
 */
export function linkTarget(url: string): string | undefined {
  if (typeof url !== 'string' || url.length > MAX_TARGET) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') return undefined;
  // An IPv6 host is written in brackets, which cannot be encoded and cannot be allowed.
  if (parsed.hostname === '' || parsed.hostname.startsWith('[')) return undefined;
  // `href` is already ASCII: the host in its xn-- form, the rest percent-encoded.
  const target = parsed.href.replace(
    NOT_PLAIN_IN_TARGET,
    (character) => `%${(character.codePointAt(0) ?? 0x20).toString(16).toUpperCase().padStart(2, '0')}`,
  );
  return target.length <= MAX_TARGET && /^https:\/\/[A-Za-z0-9\-./:?#=&%+,;@]+$/.test(target)
    ? target
    : undefined;
}

/**
 * The only place a link is ever written. The text is inert, so it has no `]` to close the link
 * with; the address has no `)` or space to end it with. Without an address that passes the check,
 * the result is the inert text alone.
 */
export function markdownLink(text: string, url: string | undefined, max: number): string {
  const label = inert(text, max);
  const target = url === undefined ? undefined : linkTarget(url);
  return target === undefined ? label : `[${label}](${target})`;
}
