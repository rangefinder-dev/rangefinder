/*
 * Confluence's storage format (XHTML with its own elements) reduced to plain text. Not a parser of
 * HTML: one pass over the text that keeps words, turns the ends of blocks into line ends, and
 * leaves out every tag and everything inside a macro, an image, a script or a style. What comes
 * out is text to be read by a person or fenced for a model, never markup.
 */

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
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  rarr: '\u2192',
  larr: '\u2190',
};

/** Decoded once: "&amp;lt;" becomes the five characters "&lt;", never "<". */
function decode(text: string): string {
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
      return NAMED[name] ?? whole;
    },
  );
}

const TAG_NAME = /^<\/?([A-Za-z][A-Za-z0-9:_-]{0,60})/;

export function storageToText(storage: string): string {
  const out: string[] = [];
  /** The skipped elements now open, innermost last. Text inside any is left out. */
  const skipping: string[] = [];
  let at = 0;
  const length = storage.length;
  /** Once no ">" is left, none is looked for again: a million "<a" must not each scan to the end. */
  let noMoreCloses = false;
  while (at < length) {
    const open = storage.indexOf('<', at);
    if (open === -1) {
      if (skipping.length === 0) out.push(decode(storage.slice(at)));
      break;
    }
    if (open > at && skipping.length === 0) out.push(decode(storage.slice(at, open)));
    if (storage.startsWith('<!--', open)) {
      const end = storage.indexOf('-->', open + 4);
      at = end === -1 ? length : end + 3;
      continue;
    }
    if (storage.startsWith('<![CDATA[', open)) {
      const end = storage.indexOf(']]>', open + 9);
      // Literal text, by definition: nothing in it is decoded or read as a tag.
      if (skipping.length === 0) out.push(storage.slice(open + 9, end === -1 ? length : end));
      at = end === -1 ? length : end + 3;
      continue;
    }
    const name = TAG_NAME.exec(storage.slice(open, open + 64))?.[1]?.toLowerCase();
    const close = name === undefined || noMoreCloses ? -1 : storage.indexOf('>', open);
    if (name !== undefined && close === -1) noMoreCloses = true;
    if (name === undefined || close === -1) {
      // Not a tag: a "<" someone typed. It is text.
      if (skipping.length === 0) out.push('<');
      at = open + 1;
      continue;
    }
    const closing = storage[open + 1] === '/';
    const selfClosing = storage[close - 1] === '/';
    if (SKIPPED.has(name)) {
      if (closing) {
        // Closes the innermost one of that name, and whatever was left open inside it.
        const index = skipping.lastIndexOf(name);
        if (index !== -1) skipping.length = index;
      } else if (!selfClosing) skipping.push(name);
    } else if (skipping.length === 0) {
      if (BLOCKS.has(name)) out.push('\n');
      if (name === 'li' && !closing) out.push('- ');
      if ((name === 'td' || name === 'th') && closing) out.push(' | ');
    }
    at = close + 1;
  }
  return (
    out
      .join('')
      // Nothing a terminal or a page would act on, and nothing invisible.
      .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' ')
      .replace(/[\u2028\u2029]/g, '\n')
      .replace(/[^\S\n]+/g, ' ')
      .split('\n')
      .map((row) =>
        row
          .trim()
          .replace(/( \|)+$/, '')
          .trim(),
      )
      .filter((row) => row !== '' && row !== '-')
      .join('\n')
      // A line of text that itself reads as a tag after decoding is still only text; a tag that
      // was cut in two by this pass must not be put back together either.
      .replace(/<(?=\/?[A-Za-z][^<>]*>)/g, '< ')
  );
}
