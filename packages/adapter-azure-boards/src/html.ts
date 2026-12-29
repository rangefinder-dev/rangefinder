/*
 * Azure Boards keeps text as HTML: a description and a comment. What is written here is escaped plain
 * text, one `<div>` for each line, and what is read is turned back into lines of plain text. Nothing
 * read is ever kept as markup: tags are dropped and a few entities are decoded.
 */

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
  '&nbsp;': ' ',
  '&apos;': "'",
};

export const escapeHtml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Lines of plain text as HTML: each line its own block, an empty line a break. */
export function linesToHtml(text: string): string {
  return text
    .split('\n')
    .map((line) => (line === '' ? '<div><br></div>' : `<div>${escapeHtml(line)}</div>`))
    .join('');
}

/**
 * What `linesToHtml` wrote, exactly: null when the text is not in that shape (someone else's comment,
 * or one edited by hand), so that it is never taken for ours.
 */
export function linesOfOwnHtml(html: string): string[] | null {
  const lines: string[] = [];
  let rest = html;
  while (rest.length > 0) {
    const empty = /^<div><br><\/div>/.exec(rest);
    if (empty) {
      lines.push('');
      rest = rest.slice(empty[0].length);
      continue;
    }
    const line = /^<div>([^<]*)<\/div>/.exec(rest);
    if (!line) return null;
    lines.push(decode(line[1] ?? ''));
    rest = rest.slice(line[0].length);
  }
  return lines;
}

function decode(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|apos|nbsp|#39|#x27);/g, (entity) => ENTITIES[entity] ?? entity);
}

/** Any HTML as the lines of plain text a person would read, tags dropped. Bounded by the caller. */
export function htmlToText(html: string): string {
  const withBreaks = html
    .replace(/\r\n?/g, '\n')
    .replace(/<\s*(script|style)\b[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/\s*(?:p|div|li|h[1-6]|tr|ul|ol|blockquote|pre)\s*>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '- ')
    .replace(/<[^>]*>/g, '');
  return decode(withBreaks)
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
