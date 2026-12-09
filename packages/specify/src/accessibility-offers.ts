import { fence } from '@rangefinder-dev/plan';
import type { AgentRuntime } from '@rangefinder-dev/ports';
import { ask, cut, type OfferFailure, oneLine, RULES, strictItem } from './slicing-offers.js';

/*
 * "Accessibility examples" (the book's chapters 7 and 8): for a slice whose shape links a
 * design, one or two Given/When/Then examples for people who use the product differently. Like
 * every offer here: a model is given one prompt and no tools, only text Rangefinder holds (the
 * slice, its examples and the design's label and address, never the design itself), and what
 * comes back is read strictly and is only an offer. A person accepts one example at a time, as an
 * example of their own, and it is checked by a person with assistive tools: a model cannot do that.
 */

/** The most examples offered. The book asks for one or two. */
export const MAX_ACCESSIBILITY_OFFERS = 2;

export interface AccessibilityExample {
  id: string;
  title: string;
  given: string;
  when: string;
  then: string;
}

export async function offerAccessibilityExamples(input: {
  slice: { key: string; title: string; intent: string };
  /** The examples the slice already has, so that nothing is offered twice. */
  examples: ReadonlyArray<{ title?: string | undefined; given: string; when: string; then: string }>;
  design: { url: string; label?: string | undefined };
  agent: AgentRuntime;
}): Promise<{ ok: true; examples: AccessibilityExample[]; leftOut: number } | OfferFailure> {
  const designLine = `${input.design.label ? oneLine(input.design.label) : '(no label)'} (${input.design.url})`;
  const asked = await ask(
    input.agent,
    (marker) =>
      [
        'You are helping people specify one slice of software before anyone builds it. The rule you work under: AI gathers, people decide.',
        ...RULES(marker),
        `Offer at most ${MAX_ACCESSIBILITY_OFFERS} examples for people who use the product differently from the main way, such as a person using a screen reader, only a keyboard, a magnifier or voice control. Each is Given / When / Then, with a Then that says what the person would hear, reach or see. One behaviour to an example, in the words the slice itself uses.`,
        'The design is given by its label and address only: the page it points at was not read and is not given to you. Do not guess what the screens look like, and do not offer an example about a screen that the slice does not mention. Where the slice and its examples give too little to write an example, return an empty list.',
        'Do not repeat an example the slice already has.',
        'Reply with one JSON object and nothing else. It has two properties:',
        `  "marker": "${marker}"   (exactly this value; it shows the reply is yours)`,
        `  "examples": a list of at most ${MAX_ACCESSIBILITY_OFFERS} objects, each with "title", "given", "when" and "then". Those properties and no others.`,
        'Every value is one line of plain text.',
        '## The slice',
        fence(
          'slice',
          `${input.slice.key}: ${input.slice.title}\n\nIntent:\n${input.slice.intent || '(none recorded)'}`,
          marker,
        ),
        '## Its examples so far',
        fence(
          'examples',
          input.examples.length
            ? input.examples
                .slice(0, 40)
                .map(
                  (one) =>
                    `- ${oneLine(one.title ?? '')} Given ${oneLine(one.given)} When ${oneLine(one.when)} Then ${oneLine(one.then)}`,
                )
                .join('\n')
            : '(none yet)',
          marker,
        ),
        '## The design linked to the slice',
        fence('design', designLine, marker),
      ].join('\n\n'),
    (answer) => Array.isArray(answer.examples),
  );
  if (!asked.ok) return asked;
  const raw = asked.answer.examples as unknown[];
  const kept: Omit<AccessibilityExample, 'id'>[] = [];
  let leftOut = Math.max(0, raw.length - MAX_ACCESSIBILITY_OFFERS * 10);
  for (const item of raw.slice(0, MAX_ACCESSIBILITY_OFFERS * 10)) {
    const read = strictItem(item, ['given', 'when', 'then'], ['title']);
    if (read === null || kept.length >= MAX_ACCESSIBILITY_OFFERS) leftOut += 1;
    else kept.push({ title: cut(read.title, 120), given: read.given, when: read.when, then: read.then });
  }
  return { ok: true, examples: kept.map((one, index) => ({ id: `e${index}`, ...one })), leftOut };
}
