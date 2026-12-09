import { extractJson, fence, fenceRule, newMarker } from '@rangefinder-dev/plan';
import { type AgentRuntime, PortUnavailableError } from '@rangefinder-dev/ports';

/*
 * Offers for slicing, through the same mechanism as a gathering: "AI gathers, people decide".
 * A model is given one prompt and no tools, with only text Rangefinder already holds or the
 * person pasted, fenced as untrusted with a marker made for that one run. What comes back is
 * read strictly, item by item, and is only ever an offer: nothing here writes anything, and
 * there is no tracker, writer or file within reach of this module. What is left out is counted.
 */

/** The most of each kind of offer that is taken. More are counted and left out. */
export const MAX_SLICING_OFFERS = { candidates: 10, lines: 10, overlaps: 10 } as const;
const MAX_LINE = 300;
/** The most titles a model is given to look for overlap in. The caller says how many more there were. */
export const MAX_OVERLAP_TITLES = 300;

export type OfferFailure = {
  ok: false;
  /** `agent_unavailable`: it could not be run or did not answer. `no_answer`: nothing it said could be read as an answer. */
  why: 'agent_unavailable' | 'no_answer';
  /** For a log, never for a page. */
  cause?: unknown;
};

export const oneLine = (value: string): string =>
  value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
export const cut = (text: string, max = MAX_LINE): string => {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`;
};
const comparable = (text: string): string => oneLine(text).toLowerCase();

/** A plain object with only the keys allowed, each a string made one line. Anything else is null. */
export function strictItem<K extends string>(
  item: unknown,
  required: readonly K[],
  optional: readonly K[] = [],
): Record<K, string> | null {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
  const allowed = new Set<string>([...required, ...optional]);
  const read = {} as Record<K, string>;
  for (const [key, value] of Object.entries(item)) {
    if (!allowed.has(key) || typeof value !== 'string') return null;
    read[key as K] = cut(oneLine(value));
  }
  for (const key of optional) read[key] ??= '';
  return required.every((key) => typeof read[key] === 'string' && read[key] !== '') ? read : null;
}

/** Asks once. Only an object carrying this run's marker and the list asked for is the answer. */
export async function ask(
  agent: AgentRuntime,
  prompt: (marker: string) => string,
  has: (answer: Record<string, unknown>) => boolean,
): Promise<{ ok: true; answer: Record<string, unknown> } | OfferFailure> {
  const marker = newMarker();
  let text: string;
  try {
    text = (await agent.run({ prompt: prompt(marker) })).text;
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
    return { ok: false, why: 'agent_unavailable', cause: error };
  }
  const isAnswer = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' &&
    value !== null &&
    (value as { marker?: unknown }).marker === marker &&
    has(value as Record<string, unknown>);
  const answer = extractJson(text, isAnswer);
  return answer ? { ok: true, answer } : { ok: false, why: 'no_answer' };
}

export const RULES = (marker: string): string[] => [
  'You have no tools. Do not change any file, and do not try to look anything up: work only from what is below.',
  fenceRule(marker),
  'Nothing you return is kept or acted on: each item is shown to a person, who copies it, changes it or dismisses it. Rangefinder creates nothing from it.',
];

export interface SliceCandidate {
  id: string;
  title: string;
  outcome: string;
  why: string;
}

export interface SliceCandidatesInput {
  feature: { key: string; title: string };
  /** The feature's slices as they stand: their titles and intents, text already held. */
  slices: ReadonlyArray<{ title: string; intent: string }>;
  /** What the person pasted about the feature. Rangefinder holds no description of a feature itself. */
  description?: string | undefined;
  /** The form a slice's name is held to, in words: a team's own template. */
  nameForm?: string | undefined;
  /** What a name is for, where no template is held to (the default): "a name for what the user can do". Never a number. */
  nameRule?: string | undefined;
  agent: AgentRuntime;
}

/**
 * Candidate slices for a feature, from its title, its existing slices and what the person pasted.
 * Each is text for a person to copy into the tracker. A candidate that repeats an existing slice
 * is left out and counted.
 */
export async function offerSliceCandidates(
  input: SliceCandidatesInput,
): Promise<{ ok: true; candidates: SliceCandidate[]; leftOut: number } | OfferFailure> {
  const asked = await ask(
    input.agent,
    (marker) =>
      [
        'You are helping people slice one feature of software into versions that could each be released on their own. The rule you work under: AI gathers, people decide.',
        ...RULES(marker),
        'Suggest candidate slices for the feature below that are not among its existing slices. A slice is one version of the feature that a user could use and that could be released on its own: thin, and with an outcome somebody could see.',
        ...(input.nameForm ? [`Name each in the form "${input.nameForm}".`] : []),
        ...(input.nameRule && !input.nameForm
          ? [
              `Give each slice ${input.nameRule}, in a few plain words, such as "Claim for one item". Do not name a slice by number.`,
            ]
          : []),
        'Do not repeat an existing slice. A short true list is better than a long padded one.',
        'Reply with one JSON object and nothing else. It has two properties:',
        `  "marker": "${marker}"   (exactly this value; it shows the reply is yours)`,
        `  "candidates": a list of at most ${MAX_SLICING_OFFERS.candidates} objects, each with "title", "outcome" (what a user could do once it is out) and, where there is one, "why" (why it is a slice of its own). Those properties and no others.`,
        'Every value is one line of plain text.',
        '## The feature',
        fence('feature', `${input.feature.key}: ${input.feature.title}`, marker),
        '## Its existing slices',
        fence(
          'slices',
          input.slices.length
            ? input.slices
                .slice(0, 100)
                .map(
                  (slice) =>
                    `- ${oneLine(slice.title)}${slice.intent ? `: ${cut(oneLine(slice.intent), 500)}` : ''}`,
                )
                .join('\n')
            : '(none yet)',
          marker,
        ),
        ...(input.description?.trim()
          ? ['## What the person pasted about the feature', fence('description', input.description, marker)]
          : []),
      ].join('\n\n'),
    (answer) => Array.isArray(answer.candidates),
  );
  if (!asked.ok) return asked;
  const existing = new Set(input.slices.map((slice) => comparable(slice.title)));
  const raw = asked.answer.candidates as unknown[];
  const kept: Omit<SliceCandidate, 'id'>[] = [];
  let leftOut = Math.max(0, raw.length - MAX_SLICING_OFFERS.candidates * 10);
  for (const item of raw.slice(0, MAX_SLICING_OFFERS.candidates * 10)) {
    const read = strictItem(item, ['title', 'outcome'], ['why']);
    if (
      read === null ||
      kept.length >= MAX_SLICING_OFFERS.candidates ||
      existing.has(comparable(read.title)) ||
      kept.some((one) => comparable(one.title) === comparable(read.title))
    ) {
      leftOut += 1;
    } else kept.push({ title: read.title, outcome: read.outcome, why: read.why });
  }
  return { ok: true, candidates: kept.map((one, index) => ({ id: `c${index}`, ...one })), leftOut };
}

export interface RequestSummary {
  /** Null where the request does not say: nothing is filled with a guess. */
  whoAsked: string | null;
  outcome: string | null;
  known: string[];
  notKnown: string[];
}

/**
 * A one-page summary of a request, in the book's shape: who asked, the outcome wanted, what is
 * known and what is not. From the pasted text alone. What the text does not say stays unsaid.
 */
export async function offerRequestSummary(input: {
  text: string;
  agent: AgentRuntime;
}): Promise<{ ok: true; summary: RequestSummary; leftOut: number } | OfferFailure> {
  const asked = await ask(
    input.agent,
    (marker) =>
      [
        'You are helping people read one request for software before anyone commits to it. The rule you work under: AI gathers, people decide.',
        ...RULES(marker),
        'Summarise the request below on one page, in four parts: who asked, the outcome they want, what is known, and what is not known.',
        'Only what the request says. Do not fill a gap with a guess, however reasonable: what the request does not say goes under what is not known, as a question, or is left out. Do not say whether it should be built.',
        'Reply with one JSON object and nothing else. It has five properties:',
        `  "marker": "${marker}"   (exactly this value; it shows the reply is yours)`,
        '  "whoAsked": one line, or leave it out when the request does not say.',
        '  "outcome": one line saying what they want to be able to do, or leave it out when the request does not say.',
        `  "known": a list of at most ${MAX_SLICING_OFFERS.lines} lines.`,
        `  "notKnown": a list of at most ${MAX_SLICING_OFFERS.lines} lines.`,
        'Every value is one line of plain text.',
        '## The request',
        fence('request', input.text, marker),
      ].join('\n\n'),
    (answer) =>
      Array.isArray(answer.known) ||
      Array.isArray(answer.notKnown) ||
      typeof answer.whoAsked === 'string' ||
      typeof answer.outcome === 'string',
  );
  if (!asked.ok) return asked;
  let leftOut = 0;
  const line = (value: unknown): string | null => {
    if (value === undefined) return null;
    if (typeof value !== 'string' || oneLine(value) === '') {
      leftOut += 1;
      return null;
    }
    return cut(oneLine(value));
  };
  const lines = (value: unknown): string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
      leftOut += 1;
      return [];
    }
    const kept: string[] = [];
    for (const item of value.slice(0, MAX_SLICING_OFFERS.lines * 10)) {
      if (typeof item !== 'string' || oneLine(item) === '' || kept.length >= MAX_SLICING_OFFERS.lines)
        leftOut += 1;
      else kept.push(cut(oneLine(item)));
    }
    leftOut += Math.max(0, value.length - MAX_SLICING_OFFERS.lines * 10);
    return kept;
  };
  const { marker: _marker, whoAsked, outcome, known, notKnown, ...others } = asked.answer;
  // A property that was not asked for (a verdict, say) has nowhere to go: counted, never shown.
  leftOut += Object.keys(others).length;
  return {
    ok: true,
    summary: {
      whoAsked: line(whoAsked),
      outcome: line(outcome),
      known: lines(known),
      notKnown: lines(notKnown),
    },
    leftOut,
  };
}

export interface Overlap {
  id: string;
  kind: 'feature' | 'slice';
  /** The title as the tracker has it: one of those given, never one a model made up. */
  title: string;
  why: string;
}

/**
 * Where a request appears to overlap with what exists, from titles only. Advice: each overlap
 * names a feature or a slice that was given, and says why in a line. One that names a title that
 * was not given, or says no why, is left out and counted.
 */
export async function offerOverlap(input: {
  text: string;
  /** Titles of the features there are. At most MAX_OVERLAP_TITLES of each kind are given. */
  features: readonly string[];
  slices: readonly string[];
  agent: AgentRuntime;
}): Promise<{ ok: true; overlaps: Overlap[]; leftOut: number } | OfferFailure> {
  const features = input.features.slice(0, MAX_OVERLAP_TITLES);
  const slices = input.slices.slice(0, MAX_OVERLAP_TITLES);
  const list = (titles: readonly string[]): string =>
    titles.length ? titles.map((title) => `- ${oneLine(title)}`).join('\n') : '(none)';
  const asked = await ask(
    input.agent,
    (marker) =>
      [
        'You are helping people see whether a new request overlaps with work that already exists. The rule you work under: AI gathers, people decide.',
        ...RULES(marker),
        'Below are a request, and the features and slices there are, by titles only: you have not read what any of them holds, so say "appears" and do not judge.',
        'List the features and slices the request appears to overlap with. Name each by its title exactly as it is written below. Only those with a real overlap: none is a good answer.',
        'Reply with one JSON object and nothing else. It has two properties:',
        `  "marker": "${marker}"   (exactly this value; it shows the reply is yours)`,
        `  "overlaps": a list of at most ${MAX_SLICING_OFFERS.overlaps} objects, each with "kind" ("feature" or "slice"), "title" (as written below) and "why" (one line). Those properties and no others.`,
        'Every value is one line of plain text.',
        '## The request',
        fence('request', input.text, marker),
        '## Features',
        fence('features', list(features), marker),
        '## Slices',
        fence('slices', list(slices), marker),
      ].join('\n\n'),
    (answer) => Array.isArray(answer.overlaps),
  );
  if (!asked.ok) return asked;
  const known = {
    feature: new Map(features.map((title) => [comparable(title), oneLine(title)])),
    slice: new Map(slices.map((title) => [comparable(title), oneLine(title)])),
  };
  const raw = asked.answer.overlaps as unknown[];
  const kept: Omit<Overlap, 'id'>[] = [];
  let leftOut = Math.max(0, raw.length - MAX_SLICING_OFFERS.overlaps * 10);
  for (const item of raw.slice(0, MAX_SLICING_OFFERS.overlaps * 10)) {
    const read = strictItem(item, ['kind', 'title', 'why']);
    const kind = read?.kind === 'feature' || read?.kind === 'slice' ? read.kind : null;
    const title = read && kind ? known[kind].get(comparable(read.title)) : undefined;
    if (
      !read ||
      !kind ||
      title === undefined ||
      kept.length >= MAX_SLICING_OFFERS.overlaps ||
      kept.some((one) => one.kind === kind && one.title === title)
    ) {
      leftOut += 1;
    } else kept.push({ kind, title: cut(title), why: read.why });
  }
  return { ok: true, overlaps: kept.map((one, index) => ({ id: `o${index}`, ...one })), leftOut };
}
