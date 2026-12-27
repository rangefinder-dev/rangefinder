/*
 * Confluence's storage format (XHTML with its own elements) reduced to plain text. Not a parser of
 * HTML: one pass over the text that keeps words, turns the ends of blocks into line ends, and
 * leaves out every tag and everything inside a macro, an image, a script or a style. What comes
 * out is text to be read by a person or fenced for a model, never markup.
 *
 * A page is whatever someone wrote, so the pass is bounded in every way: it refuses input that is
 * too long before it starts, every step is linear in the input, it stops when its time is up, and
 * the variant the adapter uses hands the event loop its turn as it goes.
 */

/** The longest storage text that is reduced at all. A longer page is refused before any work. */
export const MAX_STORAGE_CHARS = 1_000_000;
/** How long one reduction may take. A page that needs longer is refused. */
export const STORAGE_BUDGET_MS = 500;
/** Skipped elements are tracked by name this deep; deeper ones are only counted. */
const MAX_SKIP_DEPTH = 200;
/** Tokens between looks at the clock, and between turns handed to the event loop. */
const TOKENS_PER_TURN = 20_000;

/** A page that was not reduced: it is too large, or it took too long. Nothing of it is used. */
export class StorageRefusedError extends Error {
  readonly why: 'too_large' | 'too_slow';
  constructor(why: 'too_large' | 'too_slow') {
    super(why === 'too_large' ? 'the page is too large to read' : 'the page took too long to read');
    this.name = 'StorageRefusedError';
    this.why = why;
  }
}

export interface ReduceOptions {
  /** The most text that may come out. More is refused as soon as it is known, never cut. */
  maxOutputChars?: number;
  budgetMs?: number;
  /** Milliseconds, for the time budget. Tests pass their own. */
  now?: () => number;
}

/** Elements left out with everything inside them. */
const SKIPPED = new Set([
  'ac:structured-macro',
  'ac:macro',
  'ac:image',
  'ac:parameter',
  'ac:placeholder',
  'ac:emoticon',
  'ac:adf-extension',
  'script',
  'style',
  'head',
  'template',
  'iframe',
  'object',
  'svg',
  'math',
]);
/** Elements whose start or end is a line end. */
const BLOCKS = new Set([
  'p',
  'div',
  'br',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'li',
  'ul',
  'ol',
  'tr',
  'table',
  'tbody',
  'thead',
  'blockquote',
  'pre',
  'hr',
  'ac:task',
  'ac:task-list',
  'ac:layout-section',
  'ac:layout-cell',
  'dt',
  'dd',
]);
const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  rarr: '→',
  larr: '←',
};

/** Decoded once: "&amp;lt;" becomes the five characters "&lt;", never "<". */
function decode(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(
    /&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,10});/g,
    (whole, name: string) => {
      if (name.startsWith('#')) {
        const code =
          name[1] === 'x' ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
        // Not a character, or half of one: left out.
        if (!Number.isInteger(code) || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '';
        return String.fromCodePoint(code);
      }
      // Own names only: "&constructor;" is not an entity, and must not come back as a function's text.
      return Object.hasOwn(NAMED, name) ? (NAMED[name] as string) : whole;
    },
  );
}

const TAG_NAME = /^<\/?([A-Za-z][A-Za-z0-9:_-]{0,60})/;
const QUOTE_DOUBLE = 34;
const QUOTE_SINGLE = 39;
const GREATER = 62;
const SLASH = 47;

/**
 * Where the tag that begins at `open` ends: the index of its ">", and whether it closes itself.
 * Quotes are respected, so a ">" or a "/>" inside an attribute's value ends nothing. Null when
 * the tag never ends. Each character is looked at once.
 */
function tagEnd(storage: string, open: number): { close: number; selfClosing: boolean } | null {
  let quote = 0;
  let lastOutside = 0;
  for (let i = open + 1; i < storage.length; i += 1) {
    const ch = storage.charCodeAt(i);
    if (quote !== 0) {
      if (ch === quote) quote = 0;
      continue;
    }
    if (ch === QUOTE_DOUBLE || ch === QUOTE_SINGLE) quote = ch;
    else if (ch === GREATER) return { close: i, selfClosing: lastOutside === SLASH };
    // White space between "/" and ">" does not stop a tag closing itself.
    if (ch > 32) lastOutside = ch;
  }
  return null;
}

/**
 * The reduction as steps: it yields now and then so that whoever drives it can look at the clock
 * and hand the event loop its turn, and returns the text.
 */
function* reduce(storage: string, maxOutputChars: number): Generator<void, string, void> {
  if (storage.length > MAX_STORAGE_CHARS) throw new StorageRefusedError('too_large');
  const out: string[] = [];
  let outChars = 0;
  const emit = (text: string) => {
    if (text === '') return;
    out.push(text);
    outChars += text.length;
    // White space is yet to be collapsed, so only far past the bound is it certain to be too much.
    if (outChars > maxOutputChars * 2 + 1000) throw new StorageRefusedError('too_large');
  };
  /** The skipped elements now open, innermost last, and how many of each name. */
  const skipping: string[] = [];
  const openByName = new Map<string, number>();
  /** Skipped elements opened past the depth that is tracked by name. */
  let deeper = 0;
  const skipped = () => skipping.length > 0;
  let at = 0;
  let tokens = 0;
  const length = storage.length;
  while (at < length) {
    tokens += 1;
    if (tokens % TOKENS_PER_TURN === 0) yield;
    const open = storage.indexOf('<', at);
    if (open === -1) {
      if (!skipped()) emit(decode(storage.slice(at)));
      break;
    }
    if (open > at && !skipped()) emit(decode(storage.slice(at, open)));
    if (storage.startsWith('<!--', open)) {
      const end = storage.indexOf('-->', open + 4);
      at = end === -1 ? length : end + 3;
      continue;
    }
    if (storage.startsWith('<![CDATA[', open)) {
      const end = storage.indexOf(']]>', open + 9);
      // Literal text, by definition: nothing in it is decoded or read as a tag.
      if (!skipped()) emit(storage.slice(open + 9, end === -1 ? length : end));
      at = end === -1 ? length : end + 3;
      continue;
    }
    const name = TAG_NAME.exec(storage.slice(open, open + 64))?.[1]?.toLowerCase();
    if (name === undefined) {
      // Not a tag: a "<" someone typed. It is text.
      if (!skipped()) emit('<');
      at = open + 1;
      continue;
    }
    const end = tagEnd(storage, open);
    // A tag that never ends takes the rest of the page with it. Leaving it out loses the words
    // after it; showing it would put attribute text, or a macro's contents, on the page.
    if (end === null) break;
    const closing = storage.charCodeAt(open + 1) === SLASH;
    if (SKIPPED.has(name)) {
      if (!closing) {
        if (!end.selfClosing) {
          if (skipping.length < MAX_SKIP_DEPTH) {
            skipping.push(name);
            openByName.set(name, (openByName.get(name) ?? 0) + 1);
          } else deeper += 1;
        }
      } else if (deeper > 0) {
        // Too deep to know which element this closes: it closes one of the uncounted ones. Erring
        // this way only ever keeps more left out.
        deeper -= 1;
      } else if ((openByName.get(name) ?? 0) > 0) {
        // Closes the innermost one of that name, and whatever was left open inside it. Each open
        // is popped once, so all the closes of a page together cost no more than its opens.
        for (;;) {
          const popped = skipping.pop();
          if (popped === undefined) break;
          openByName.set(popped, (openByName.get(popped) ?? 1) - 1);
          if (popped === name) break;
        }
      }
      // A close of something that is not open is nothing: no search is made for it.
    } else if (!skipped()) {
      if (BLOCKS.has(name)) emit('\n');
      if (name === 'li' && !closing) emit('- ');
      if ((name === 'td' || name === 'th') && closing) emit(' | ');
    }
    at = end.close + 1;
  }
  yield;
  return tidy(out.join(''));
}

/** A row without the empty cells at its end. A loop, not a pattern: a pattern here can be made to crawl. */
function withoutTrailingCells(row: string): string {
  let end = row.length;
  for (;;) {
    while (end > 0 && row.charCodeAt(end - 1) === 32) end -= 1;
    if (end > 0 && row.charCodeAt(end - 1) === 124 && (end === 1 || row.charCodeAt(end - 2) === 32)) end -= 1;
    else break;
  }
  return row.slice(0, end);
}

/** Each "<" that would begin a tag as the text now stands is set apart, in one pass from the right. */
function withoutTagLookalikes(text: string): string {
  if (!text.includes('<')) return text;
  const parts: string[] = [];
  /** Whether a ">" comes before the next "<" to the right. */
  let closesAhead = false;
  let from = text.length;
  for (let i = text.length - 1; i >= 0; i -= 1) {
    const ch = text.charCodeAt(i);
    if (ch === GREATER) closesAhead = true;
    else if (ch === 60) {
      const next = text.charCodeAt(i + 1);
      const afterSlash = next === SLASH ? text.charCodeAt(i + 2) : next;
      const letter = (afterSlash >= 65 && afterSlash <= 90) || (afterSlash >= 97 && afterSlash <= 122);
      if (closesAhead && letter) {
        parts.push(text.slice(i + 1, from), '< ');
        from = i;
      }
      closesAhead = false;
    }
  }
  parts.push(text.slice(0, from));
  return parts.reverse().join('');
}

function tidy(raw: string): string {
  const rows = raw
    // Nothing a terminal or a page would act on, and nothing invisible.
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ')
    .replace(/[\u2028\u2029]/g, '\n')
    .replace(/[^\S\n]+/g, ' ')
    .split('\n');
  const kept: string[] = [];
  for (const row of rows) {
    const line = withoutTrailingCells(row.trim()).trim();
    if (line !== '' && line !== '-') kept.push(line);
  }
  // A line of text that itself reads as a tag after decoding is still only text.
  return withoutTagLookalikes(kept.join('\n'));
}

function driver(storage: string, options: ReduceOptions) {
  const now = options.now ?? Date.now;
  const deadline = now() + (options.budgetMs ?? STORAGE_BUDGET_MS);
  const steps = reduce(storage, options.maxOutputChars ?? Number.MAX_SAFE_INTEGER / 4);
  return {
    /** One stretch of work. The text when it is done; undefined when there is more to do. */
    step(): string | undefined {
      const next = steps.next();
      if (next.done) return next.value;
      if (now() > deadline) throw new StorageRefusedError('too_slow');
      return undefined;
    },
  };
}

/**
 * Storage format as plain text, in one go. Throws StorageRefusedError for a page that is too
 * long, comes to too much text, or takes longer than the time allowed.
 */
export function storageToText(storage: string, options: ReduceOptions = {}): string {
  const work = driver(storage, options);
  for (;;) {
    const text = work.step();
    if (text !== undefined) return text;
  }
}

/** The same, handing the event loop its turn between stretches: what a server uses. */
export async function storageToTextYielding(storage: string, options: ReduceOptions = {}): Promise<string> {
  const work = driver(storage, options);
  for (;;) {
    const text = work.step();
    if (text !== undefined) return text;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
