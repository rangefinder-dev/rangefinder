import { type Example, makeExample } from '@rangefinder-dev/core';

export interface SplitDescription {
  /** What the slice is for: the words before the first example. */
  intent: string;
  examples: Example[];
  /** Examples that started with Given but never reached both When and Then. */
  incomplete: number;
}

type Part = 'given' | 'when' | 'then';

// List markers, then optional emphasis, then the keyword as a whole word, then optional emphasis and punctuation.
const LEAD = String.raw`^\s*(?:[-*+•]\s+|\d+[.)]\s+)?[*_]{0,2}`;
const TAIL = String.raw`[*_]{0,2}[:,]?[*_]{0,2}(?:\s+|$)`;
const KEYWORD = new RegExp(`${LEAD}(given|when|then|and|but)${TAIL}(.*)$`, 'i');
const HEADING = new RegExp(`${LEAD}(?:scenario|example)(?:\\s+outline)?[*_]{0,2}\\s*:`, 'i');

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * Reads a slice's description as intent followed by Given / When / Then examples.
 * When and Then only count inside an example that a Given has opened, so ordinary prose
 * that happens to start with "Then" stays prose.
 */
export function splitDescription(sliceKey: string, text: string): SplitDescription {
  const intent: string[] = [];
  const examples: Example[] = [];
  let incomplete = 0;
  let open: Record<Part, string[]> | null = null;
  let part: Part | null = null;
  let seenExample = false;

  const close = () => {
    if (!open) return;
    const [given, when, then] = (['given', 'when', 'then'] as const).map((p) =>
      squash(open?.[p].join(' ') ?? ''),
    );
    if (given && when && then)
      examples.push(makeExample(`${sliceKey}-E${examples.length + 1}`, given, when, then));
    else incomplete += 1;
    open = null;
    part = null;
  };

  for (const line of text.split('\n')) {
    const match = line.match(KEYWORD);
    const keyword = match?.[1]?.toLowerCase();
    const body = squash(match?.[2] ?? '');

    if (keyword === 'given') {
      close();
      open = { given: [body], when: [], then: [] };
      part = 'given';
      seenExample = true;
      continue;
    }
    if (open && (keyword === 'when' || keyword === 'then')) {
      part = keyword;
      open[part].push(body);
      continue;
    }
    if (open && part && (keyword === 'and' || keyword === 'but')) {
      open[part].push(`${keyword} ${body}`);
      continue;
    }
    if (HEADING.test(line)) {
      close();
      continue;
    }
    if (open && line.trim() === '') {
      close();
      continue;
    }
    if (open && part) {
      // A wrapped line continues the part above it.
      open[part].push(squash(line));
      continue;
    }
    if (!seenExample) intent.push(line);
  }
  close();

  return { intent: intent.join('\n').trim(), examples, incomplete };
}
