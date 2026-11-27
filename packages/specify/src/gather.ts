import {
  MAX_OFFERS,
  MAX_PASSAGE_CHARS,
  type OfferedChallenge,
  OfferedChallengeSchema,
  type OfferedDecision,
  OfferedDecisionSchema,
  type OfferedExample,
  OfferedExampleSchema,
  type OfferedGap,
  OfferedGapSchema,
  type Slice,
  type Specification,
  specHasWhy,
} from '@rangefinder-dev/core';
import { extractJson, fence, fenceRule, newMarker, sliceText } from '@rangefinder-dev/plan';
import { type AgentRuntime, PortUnavailableError } from '@rangefinder-dev/ports';
import type { z } from 'zod';
import type { GatherSource } from './sources.js';

/*
 * "AI gathers, people decide." A model reads the sources a person gave it and drafts: examples,
 * decisions the sources say were already made, what has not been decided and who would know, and
 * the questions a sceptical tester would ask. Everything it returns is an offer. Nothing here
 * writes anything, and there is no tracker, writer or file within reach of this module.
 */

export interface GatherPromptInput {
  slice: Slice;
  /** The draft as it stands, or null when the slice has no specification yet. */
  spec: Specification | null;
  sources: readonly GatherSource[];
  marker: string;
}

/** The draft as a model reads it: words only, no ids of people's acts and nothing it could act on. */
function draftText(slice: Slice, spec: Specification | null): string {
  if (!spec) return `There is no specification yet.\n\n${sliceText(slice)}`;
  const examples = spec.examples.length
    ? spec.examples
        .map(
          (e) =>
            `Example ${e.id}${e.title ? ` (${e.title})` : ''}\n  Given ${e.given}\n  When ${e.when}\n  Then ${e.then}${
              e.why ? `\n  Why (the reason, not a requirement): ${e.why}` : ''
            }`,
        )
        .join('\n\n')
    : 'No examples yet.';
  const list = (title: string, lines: string[]) =>
    `${title}:\n${lines.length ? lines.map((l) => `- ${l}`).join('\n') : '- (none)'}`;
  return [
    examples,
    list(
      'Out of scope',
      spec.outOfScope.map((o) => `${o.text}${o.why ? ` (why: ${o.why})` : ''}`),
    ),
    list(
      'Open questions',
      spec.openQuestions.filter((q) => q.state === 'open').map((q) => q.question),
    ),
    list(
      'Decisions already recorded',
      spec.decisions.map((d) => d.what),
    ),
  ].join('\n\n');
}

export function buildGatherPrompt({ slice, spec, sources, marker }: GatherPromptInput): string {
  // A label is untrusted too, and goes on the fence's own first line: this run's marker is taken
  // out of it, so that line can never be read as a second fence.
  const label = (source: GatherSource, index: number) =>
    `source ${index + 1} ${source.kind} ${source.label.split(marker).join('[removed]')}`;
  return [
    'You are helping people specify one slice of software before anyone builds it. The rule you work under: AI gathers, people decide.',
    'You have no tools. Do not change any file, and do not try to look anything up: work only from what is below.',
    fenceRule(marker),
    'From the sources, gather four things:',
    '- examples: concrete acceptance examples the sources support, each as Given / When / Then with a Then that says what would be seen. Each cites the source it came from, by number, and quotes the passage, word for word and short.',
    '- decisions: things the sources say have ALREADY been decided. Each cites its source and quotes the passage. Only what a source states as decided: never what you think should be decided.',
    '- undecided: list what has NOT been decided, and who would know. Do not fill a gap with a guess, however reasonable. Never give an answer to something that is not decided, and never suggest one, in any field: say only what the question is and who would know.',
    '- challenges: the questions a sceptical tester would ask of the draft as it stands: an example that could not be run as written, an edge nobody mentioned, two examples that contradict each other. Questions only.',
    // Only where there is a why to compare with: without one the prompt is what it always was.
    ...(spec && specHasWhy(spec)
      ? [
          '- where an example carries a "Why" (the reason it is there) and its wording pulls in a different direction, so that following the letter of the example would defeat the reason given, say so as a challenge about that example: name what the words ask for and what the why asks for. Do not reword the example and do not choose between them.',
        ]
      : []),
    'If a source says nothing useful for one of these, return an empty list for it. A short true list is better than a long padded one. Do not repeat what the draft already holds.',
    'Nothing you return is kept: each item is shown to a person, who accepts, changes or dismisses it. Whoever puts their name to a specification is responsible for it.',
    // Described in words, not as JSON, so that this description can never be mistaken for an answer.
    'Reply with one JSON object and nothing else. It has five properties:',
    `  "marker": "${marker}"   (exactly this value; it shows the reply is yours)`,
    `  "examples": a list of at most ${MAX_OFFERS.examples} objects, each with "title", "given", "when", "then", "source" (the number of the source) and "passage" (at most ${MAX_PASSAGE_CHARS} characters, quoted from that source).`,
    `  "decisions": a list of at most ${MAX_OFFERS.decisions} objects, each with "what", "why" (empty when the source does not say), "source" and "passage".`,
    `  "undecided": a list of at most ${MAX_OFFERS.undecided} objects, each with "question" and "whoWouldKnow". Those two properties and no others.`,
    `  "challenges": a list of at most ${MAX_OFFERS.challenges} objects, each with "question" and, when it is about one example, "about" (that example's id).`,
    'Every value is one line of plain text.',
    '## The slice',
    fence('slice', `${slice.key}: ${slice.title}\n\nIntent:\n${slice.intent || '(none recorded)'}`, marker),
    '## The draft as it stands',
    fence('draft', draftText(slice, spec), marker),
    '## The sources',
    sources.length
      ? sources.map((source, index) => fence(label(source, index), source.text, marker)).join('\n\n')
      : '(no sources were given: gather nothing, and ask only what a sceptical tester would ask of the draft)',
  ].join('\n\n');
}

export type GatherOutcome =
  | {
      ok: true;
      examples: OfferedExample[];
      /** Decisions whose quoted passage is in the source they name. */
      decisions: OfferedDecision[];
      /** Decisions whose passage is not: set apart, since a model can dress an answer as a decision. */
      decisionsNotFound: OfferedDecision[];
      undecided: OfferedGap[];
      challenges: OfferedChallenge[];
      /** How many items the model returned that were not in the form asked for, or were too many. */
      leftOut: number;
    }
  | {
      ok: false;
      /** `agent_unavailable`: it could not be run or did not answer. `no_answer`: nothing it said could be read as an answer. */
      why: 'agent_unavailable' | 'no_answer';
      /** For a log, never for a page: an agent's own account of its failure is not shown to people. */
      cause?: unknown;
    };

export interface GatherInput {
  slice: Slice;
  spec: Specification | null;
  sources: readonly GatherSource[];
  agent: AgentRuntime;
}

const LISTS = ['examples', 'decisions', 'undecided', 'challenges'] as const;

/** One line of plain text, whatever the model sent. */
const oneLine = (value: string): string => value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();

/** An item with each of its strings made one line. Anything that is not a plain object is null. */
function tidied(item: unknown): Record<string, unknown> | null {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
  return Object.fromEntries(
    Object.entries(item)
      .slice(0, 20)
      .map(([key, value]) => [key, typeof value === 'string' ? oneLine(value) : value]),
  );
}

/** For comparing a quoted passage with its source: letter case, spacing and quote marks aside. */
const comparable = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[‘’“”"'`]/g, '')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .trim();

/**
 * Asks the model once and keeps only what it was asked for, in the form and size allowed. Strict
 * item by item: an item with a field that has no place (an "answer" on an undecided question, say)
 * is left out whole and counted. The model is given one prompt and no tools.
 */
export async function gatherFromSources({
  slice,
  spec,
  sources,
  agent,
}: GatherInput): Promise<GatherOutcome> {
  const marker = newMarker();
  let text: string;
  try {
    text = (await agent.run({ prompt: buildGatherPrompt({ slice, spec, sources, marker }) })).text;
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    return { ok: false, why: 'agent_unavailable', cause: error };
  }
  // Only an object carrying this run's marker is the model's answer: the marker is stripped from
  // every source, so nothing planted in one can pose as it, and a model that repeats its prompt
  // has not answered.
  const isAnswer = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' &&
    value !== null &&
    (value as { marker?: unknown }).marker === marker &&
    LISTS.some((name) => Array.isArray((value as Record<string, unknown>)[name]));
  const answer = extractJson(text, isAnswer);
  if (!answer) return { ok: false, why: 'no_answer' };

  let leftOut = 0;
  const comparableSources = sources.map((source) => comparable(source.text));
  /** The items of one list that fit `schema`, up to `max`; the rest are counted and dropped. */
  const take = <T>(
    name: (typeof LISTS)[number],
    max: number,
    read: (item: Record<string, unknown>) => T | null,
  ) => {
    const raw = answer[name];
    const kept: T[] = [];
    if (!Array.isArray(raw)) return kept;
    // Never more looked at than could be asked for several times over: the rest are only counted.
    for (const item of raw.slice(0, max * 10)) {
      const clean = tidied(item);
      const value = clean === null || kept.length >= max ? null : read(clean);
      if (value === null) leftOut += 1;
      else kept.push(value);
    }
    leftOut += Math.max(0, raw.length - max * 10);
    return kept;
  };
  const strict = <S extends z.ZodType>(schema: S, value: unknown): z.infer<S> | null => {
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : null;
  };
  /** Whether the passage is in the source it names. A source that is not one of those given is no source. */
  const cite = (item: Record<string, unknown>): { verbatim: boolean } | null => {
    const { source, passage } = item;
    if (typeof source !== 'number' || !Number.isInteger(source) || source < 1 || source > sources.length) {
      return null;
    }
    const quoted = typeof passage === 'string' ? comparable(passage) : '';
    return { verbatim: quoted !== '' && (comparableSources[source - 1] ?? '').includes(quoted) };
  };
  const known = new Set((spec?.examples ?? slice.examples).map((e) => e.id));

  // Each offer is numbered here, by the server's side of things: an accepted item names its offer
  // by this, and nothing else about where it came from is taken from whoever accepts it.
  const examples = take('examples', MAX_OFFERS.examples, (item) => {
    const cited = cite(item);
    return cited && strict(OfferedExampleSchema.omit({ id: true }), { ...item, ...cited });
  }).map((item, index) => ({ id: `e${index}`, ...item }));
  const found: Omit<OfferedDecision, 'id'>[] = [];
  const notFound: Omit<OfferedDecision, 'id'>[] = [];
  take('decisions', MAX_OFFERS.decisions, (item) => {
    const cited = cite(item);
    const read = cited && strict(OfferedDecisionSchema.omit({ id: true }), { why: '', ...item });
    if (!read || read.what === '') return null;
    (cited.verbatim ? found : notFound).push(read);
    return read;
  });
  const decisions = found.map((item, index) => ({ id: `d${index}`, ...item }));
  const decisionsNotFound = notFound.map((item, index) => ({ id: `d${found.length + index}`, ...item }));
  const undecided = take('undecided', MAX_OFFERS.undecided, (item) => {
    const read = strict(OfferedGapSchema.omit({ id: true }), { whoWouldKnow: '', ...item });
    return read && read.question !== '' ? read : null;
  }).map((item, index) => ({ id: `g${index}`, ...item }));
  const challenges = take('challenges', MAX_OFFERS.challenges, (item) => {
    const about = typeof item.about === 'string' && known.has(item.about) ? item.about : null;
    const read = strict(OfferedChallengeSchema.omit({ id: true }), { ...item, about });
    return read && read.question !== '' ? read : null;
  }).map((item, index) => ({ id: `c${index}`, ...item }));
  return { ok: true, examples, decisions, decisionsNotFound, undecided, challenges, leftOut };
}
