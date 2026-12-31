/*
 * Jira Server keeps descriptions and comments as wiki markup text. What is written here is plain text held
 * in a {noformat} block, so that nothing in it is a mention, a link, a macro or a heading; what is read
 * back is that block's lines, and only a body of exactly that shape is ever read as ours. The one sequence
 * a block cannot hold is its own end: "{noformat}" inside the words is written as "{ noformat}".
 */

const FENCE = '{noformat}';

export const inert = (text: string): string => text.replace(/\{noformat\}/gi, '{ noformat}');

/** Plain text as a body of wiki markup that shows it as it is. */
export const noformat = (text: string): string => `${FENCE}\n${inert(text)}\n${FENCE}`;

/** The lines of a body that is exactly what `noformat` writes; null for any other body. */
export function linesOfOwnBody(body: unknown): string[] | null {
  if (typeof body !== 'string') return null;
  const text = body.replace(/\r\n?/g, '\n');
  if (!text.startsWith(`${FENCE}\n`) || !text.endsWith(`\n${FENCE}`) || text.length < FENCE.length * 2 + 2) {
    return null;
  }
  const inside = text.slice(FENCE.length + 1, text.length - FENCE.length - 1);
  if (/\{noformat\}/i.test(inside)) return null;
  return inside.split('\n');
}

/** Wiki markup as lines of plain text a person would read: macros and heading marks dropped. Bounded by the caller. */
export function wikiToText(wiki: unknown): string {
  if (typeof wiki !== 'string') return '';
  return wiki
    .replace(/\r\n?/g, '\n')
    .replace(/\{(?:noformat|code|quote|panel|color)[^}\n]{0,200}\}/gi, '')
    .replace(/^h[1-6]\.\s+/gm, '')
    .replace(/\\\\/g, '\n')
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
