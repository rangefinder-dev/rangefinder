import { extractJson } from './check.js';
import { fence, fenceRule } from './fence.js';

/**
 * Drafting a solution design with a model. One model call is given the slice, its acceptance
 * examples, its feature and the decision records linked on the feature (labels and addresses only,
 * never their pages), and writes a first draft for the technical lead to judge and rework.
 *
 * What it is: text, shown to a person. Nothing here, or anywhere it is used, writes the draft to a
 * ticket or a document, links it, or treats it as kept: a person reads it and writes it where they
 * keep their designs, or does not. What goes in from the tracker is fenced as data. What comes back
 * is read only if it carries the marker issued for the run, is bounded, and is shown as text.
 */

export const MAX_DESIGN_DRAFT_CHARS = 30_000;
const MAX_FIELD_CHARS = 2000;
const MAX_EXAMPLES = 30;
const MAX_RECORDS = 10;

export interface SolutionDesignInput {
  slice: {
    key: string;
    title: string;
    intent: string;
    examples: ReadonlyArray<{ given: string; when: string; then: string }>;
  };
  /** The feature's title, or null where the slice has none. */
  feature: string | null;
  /** The labels and addresses of the feature's decision records, one line each. */
  decisionRecords: readonly string[];
  marker: string;
}

const oneLine = (text: string, max = MAX_FIELD_CHARS): string =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .trim()
    .slice(0, max);

export function buildSolutionDesignPrompt(input: SolutionDesignInput): string {
  const { slice, marker } = input;
  const data = [
    `Slice: ${oneLine(slice.key, 100)}: ${oneLine(slice.title, 300)}`,
    `What the slice is for: ${oneLine(slice.intent, 4000) || '(not written)'}`,
    ...(input.feature ? [`Feature: ${oneLine(input.feature, 300)}`] : []),
    'Acceptance examples:',
    ...(slice.examples.length === 0
      ? ['(none are written yet)']
      : slice.examples
          .slice(0, MAX_EXAMPLES)
          .map(
            (one, n) =>
              `${n + 1}. Given ${oneLine(one.given, 500)}. When ${oneLine(one.when, 500)}. Then ${oneLine(one.then, 500)}.`,
          )),
    'Decision records linked in Rangefinder, by label and address:',
    ...(input.decisionRecords.length === 0
      ? ['(no decision record is linked in Rangefinder)']
      : input.decisionRecords.slice(0, MAX_RECORDS).map((one) => `- ${oneLine(one, 400)}`)),
  ].join('\n');
  return [
    'Draft a solution design for the slice described in the data block below, which is about to be built. You are given no code and no other document: say what you had to assume.',
    fenceRule(marker),
    'Keep it to a few pages, at a level a person outside the team could follow, in Markdown. Include:',
    [
      '- the purpose, and which slice this serves',
      '- one diagram of the systems involved and how they connect (Mermaid is fine)',
      '- a sequence diagram for each main flow',
      '- the error cases that shape the design',
      '- the data in outline: what is held where, and which system is the authority for it',
      '- what is asked of other teams, and what is offered to them',
      '- key considerations: security, load, operation',
      '- the decision records it relies on, and any new decision it needs',
      '- what is deliberately left to the build',
    ].join('\n'),
    'Do not include class names, table definitions, field layouts or the internals of any component. Show the longer-term direction separately from the first slice, and label which is which. Mark anything you assumed. List any decision record this design would contradict.',
    'This is a draft for the technical lead and the team to judge and rework. It is not kept anywhere by itself.',
    'Reply with one JSON object and nothing else. It has two properties:',
    `  "marker": "${marker}"   (exactly this value; it shows the reply is yours)`,
    `  "design": the draft, as Markdown text, at most ${MAX_DESIGN_DRAFT_CHARS} characters`,
    '## The slice',
    fence('slice', data, marker),
  ].join('\n\n');
}

export type SolutionDesignReading = { status: 'ok'; design: string } | { status: 'unusable'; reason: string };

/** The draft the model wrote, if the reply carries the marker issued for this run. Bounded; NUL bytes removed. */
export function readSolutionDesign(answer: string, marker: string): SolutionDesignReading {
  const isAnswer = (value: unknown): value is { design?: unknown } =>
    typeof value === 'object' && value !== null && (value as { marker?: unknown }).marker === marker;
  const found = extractJson(answer, isAnswer);
  if (!found || typeof found.design !== 'string') {
    return { status: 'unusable', reason: 'The agent answered with nothing that could be read.' };
  }
  const design = found.design.replaceAll('\u0000', '').trim();
  if (design === '') return { status: 'unusable', reason: 'The agent wrote an empty draft.' };
  if (design.length > MAX_DESIGN_DRAFT_CHARS) {
    return { status: 'unusable', reason: 'The draft is longer than one may be here, so it was not kept.' };
  }
  return { status: 'ok', design };
}
