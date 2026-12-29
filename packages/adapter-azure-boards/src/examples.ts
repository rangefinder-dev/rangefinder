import { type Example, makeExample } from '@rangefinder-dev/core';

export interface SplitDescription {
  /** What the slice is for: the words before the first example. */
  intent: string;
  examples: Example[];
  /** Examples that reached a When or a Then but never all three parts. */
  incomplete: number;
  /**
   * How many of the text's lines come before the first whole example, not counting the blank lines
   * and the "Scenario:" line that lead into it. Every line, when there is no whole example.
   */
  intentLineCount: number;
}

type Part = 'given' | 'when' | 'then';

// List markers, then optional emphasis, then the keyword as a whole word, then optional emphasis and punctuation.
const LEAD = String.raw`^\s*(?:[-*+•]\s+|\d+[.)]\s+)?[*_]{0,2}`;
const TAIL = String.raw`[*_]{0,2}[:,]?[*_]{0,2}(?:\s+|$)`;
const KEYWORD = new RegExp(`${LEAD}(given|when|then|and|but)${TAIL}(.*)$`, 'i');
const HEADING = new RegExp(`${LEAD}(?:scenario(?:\\s+outline)?|examples?|background)[*_]{0,2}\\s*:`, 'i');

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * Reads a slice's description as intent followed by Given / When / Then examples.
 *
 * - When and Then only count inside an example that a Given has opened, so ordinary prose
 *   that happens to start with "Then" stays prose.
 * - A Given that is never followed by a When or Then was prose too, and stays in the intent.
 * - Any other line ends the example above it, so a note after an example is never part of its Then.
 */
export function splitDescription(sliceKey: string, text: string): SplitDescription {
  const intent: string[] = [];
  const examples: Example[] = [];
  let incomplete = 0;
  let open: { parts: Record<Part, string[]>; lines: string[]; start: number } | null = null;
  let part: Part | null = null;
  const all = text.replace(/\r\n?/g, '\n').split('\n');
  let firstExampleLine = all.length;

  const close = () => {
    if (!open) return;
    const { parts, lines, start } = open;
    open = null;
    part = null;
    const [given, when, then] = (['given', 'when', 'then'] as const).map((p) => squash(parts[p].join(' ')));
    if (given && when && then) {
      if (examples.length === 0) firstExampleLine = start;
      examples.push(makeExample(`${sliceKey}-E${examples.length + 1}`, given, when, then));
    } else if (!when && !then) {
      // Only a Given: it was a sentence, not an example.
      if (examples.length === 0) intent.push(...lines);
    } else {
      incomplete += 1;
    }
  };

  for (const [index, line] of all.entries()) {
    const match = line.match(KEYWORD);
    const keyword = match?.[1]?.toLowerCase();
    const body = squash(match?.[2] ?? '');

    if (keyword === 'given') {
      close();
      open = { parts: { given: [body], when: [], then: [] }, lines: [line], start: index };
      part = 'given';
      continue;
    }
    if (open && part && (keyword === 'when' || keyword === 'then')) {
      part = keyword;
      open.parts[part].push(body);
      open.lines.push(line);
      continue;
    }
    if (open && part && (keyword === 'and' || keyword === 'but')) {
      open.parts[part].push(`${keyword} ${body}`);
      open.lines.push(line);
      continue;
    }
    // Anything else ends the example in progress.
    const wasOpen = open !== null;
    close();
    if (HEADING.test(line)) continue;
    if (examples.length === 0 && !(wasOpen && line.trim() === '' && intent.length === 0)) intent.push(line);
  }
  close();

  let intentLineCount = firstExampleLine;
  if (examples.length > 0) {
    while (intentLineCount > 0) {
      const above = all[intentLineCount - 1] ?? '';
      if (above.trim() !== '' && !HEADING.test(above)) break;
      intentLineCount -= 1;
    }
  }
  return { intent: intent.join('\n').trim(), examples, incomplete, intentLineCount };
}
