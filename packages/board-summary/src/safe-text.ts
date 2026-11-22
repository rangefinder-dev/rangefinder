/**
 * Control characters, plus the invisible and direction-changing characters that can hide or reorder
 * text in a chat message. Line and paragraph separators are here too: a title is one line.
 */
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

/**
 * Makes text from the tracker safe to put in a chat message, in one line of at most `max` characters.
 *
 * Titles are written by anyone who can edit a ticket, and chat tools act on some text: Slack reads
 * `<!here>` and `<url|text>`, older integrations read `@channel`, Teams reads `<at>`, and Markdown
 * reads `[text](url)`. Rather than escape for each tool, the characters those forms depend on are
 * swapped for harmless look-alikes, so the same line is safe wherever it is posted:
 *
 * - `@` becomes `(at)`, so nothing is a mention
 * - `<` and `>` become `‹` and `›`, so nothing is a Slack or Teams control sequence
 * - `[` and `]` become `(` and `)`, so nothing is a Markdown link or image
 * - `://` and `www.` are broken up, so an address is not turned into a link
 * - `*`, `~`, `|` and backticks are dropped or replaced, so a title cannot restyle the message
 *
 * A bare domain such as example.com is left alone: some chat tools will still link it, and breaking
 * every full stop would spoil ordinary titles.
 */
export function safeText(value: string, max: number): string {
  // Cut hostile lengths before doing any work on them; the factor leaves room for what is removed.
  const cleaned = value
    .slice(0, max * 8 + 64)
    .replace(UNSEEN, ' ')
    .replace(/@/g, '(at)')
    .replace(/</g, '‹')
    .replace(/>/g, '›')
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    // Everything that removes or swaps a character comes first: done afterwards, it could join the
    // two halves of an address that the lines below had just found nothing to break in.
    .replace(/[*~]/g, '')
    .replace(/`/g, "'")
    .replace(/\|/g, '/')
    .replace(/:\/\//g, ':/ /')
    .replace(/www\./gi, 'www .')
    .replace(/\s+/g, ' ')
    .trim();
  // By code point, so a cut never leaves half of a character behind.
  const points = Array.from(cleaned);
  if (points.length <= max) return cleaned;
  return `${points
    .slice(0, Math.max(0, max - 1))
    .join('')
    .trimEnd()}…`;
}
