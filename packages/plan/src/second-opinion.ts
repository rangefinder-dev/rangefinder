import type { Plan } from '@rangefinder-dev/core';
import { type AgentRuntime, PortUnavailableError } from '@rangefinder-dev/ports';
import { extractJson } from './check.js';
import { fence, fenceRule, newMarker } from './fence.js';
import type { GuidanceFile } from './guidance.js';

/**
 * A fresh second opinion on a plan. One model call, given ONLY the plan and the standing guidance:
 * not the conversation the plan was drafted in, not the notes made while exploring the code, not
 * the context pack, not the slice. It is asked the three challenge questions, and its answer is
 * the three of them as headed sections.
 *
 * It advises. Nothing here changes a plan or its approval, and nothing is kept unless a person
 * keeps the answer as a note.
 */

/** The three questions a plan is challenged with, in the order they are always shown. */
export const CHALLENGE_QUESTIONS = [
  {
    id: 'simpler',
    heading: 'Is there a simpler way?',
    ask: 'Is there a plainly simpler approach that would do what this plan sets out to do? Name it.',
  },
  {
    id: 'exists',
    heading: 'Does this already exist?',
    ask: 'Does the plan write something the guidance says is already there, or add a dependency where one is already in use? Name what exists.',
  },
  {
    id: 'asked',
    heading: 'Did anyone ask for this?',
    ask: 'Does any task, or any part of one, go beyond what the plan itself says it is for (its approach and the examples each task names)? Name the task.',
  },
] as const;
export type ChallengeId = (typeof CHALLENGE_QUESTIONS)[number]['id'];

export const MAX_OPINION_POINTS = 5;
export const MAX_OPINION_POINT_CHARS = 500;
const MAX_REASON_CHARS = 200;
const MAX_GUIDANCE_CHARS = 200_000;
const MAX_PLAN_CHARS = 60_000;

export interface SecondOpinion {
  /** Always the three, in order. A section with no points is a question with nothing raised. */
  sections: Array<{ id: ChallengeId; heading: string; points: string[] }>;
}

export type SecondOpinionResult =
  | { status: 'ran'; opinion: SecondOpinion }
  | { status: 'failed'; reason: string };

export function buildSecondOpinionPrompt(
  plan: Plan,
  guidance: readonly GuidanceFile[],
  marker: string,
): string {
  const guidanceText = guidance.length
    ? guidance.map((g) => `--- ${g.repo}/${g.name} ---\n${g.text}`).join('\n\n')
    : '(no guidance files were supplied)';
  return [
    'You are asked for a second opinion on a plan for a piece of software, before anything is built. Do not change any file.',
    'You did not write this plan. You start fresh: you have not seen the conversation in which it was drafted, the notes made while exploring the code, or the context pack its author was given. You have the plan and the standing guidance of the repos, and nothing else.',
    'Your job is to challenge the plan, not to improve its wording. Ask three questions of it:',
    ...CHALLENGE_QUESTIONS.map((q) => `- ${q.id}: ${q.heading} ${q.ask}`),
    'For each point say what you rely on: the task, or the line of the guidance. Do not invent problems.',
    'Say nothing about what is fine. A question with nothing to raise gets an empty list. Where you cannot tell without seeing the code, say what you would need to see.',
    fenceRule(marker),
    // Described in words, not as JSON, so that this description can never be mistaken for an answer.
    'Reply with one JSON object and nothing else. It has four properties:',
    `  "marker": "${marker}"   (exactly this value; it shows the reply is yours)`,
    `  "simpler", "exists" and "asked": each a list of at most ${MAX_OPINION_POINTS} plain sentences, one point each.`,
    '## Standing guidance',
    fence('guidance', guidanceText.slice(0, MAX_GUIDANCE_CHARS), marker),
    '## The plan',
    fence('plan', JSON.stringify(plan, null, 2).slice(0, MAX_PLAN_CHARS), marker),
  ].join('\n\n');
}

function points(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const kept: string[] = [];
  for (const item of raw.slice(0, 50)) {
    if (kept.length === MAX_OPINION_POINTS) break;
    if (typeof item !== 'string') continue;
    const clean = item
      .slice(0, MAX_OPINION_POINT_CHARS * 4)
      .replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩\s]+/g, ' ')
      .trim()
      .slice(0, MAX_OPINION_POINT_CHARS);
    if (clean !== '') kept.push(clean);
  }
  return kept;
}

/** Asks once. Never throws for an agent that cannot be run or answers badly: it says so. */
export async function secondOpinion(input: {
  plan: Plan;
  guidance: readonly GuidanceFile[];
  agent: AgentRuntime;
}): Promise<SecondOpinionResult> {
  const marker = newMarker();
  let text: string;
  try {
    text = (await input.agent.run({ prompt: buildSecondOpinionPrompt(input.plan, input.guidance, marker) }))
      .text;
  } catch (error) {
    // Only a port's own short cause is repeated; any other error's words could hold anything.
    const why =
      error instanceof PortUnavailableError
        ? error.cause instanceof Error
          ? error.cause.message.replace(/\s+/g, ' ').slice(0, MAX_REASON_CHARS)
          : 'no reason given'
        : 'it failed unexpectedly';
    return { status: 'failed', reason: `The model could not be asked: ${why}` };
  }
  const isAnswer = (value: unknown): value is Record<ChallengeId, unknown> =>
    typeof value === 'object' &&
    value !== null &&
    (value as { marker?: unknown }).marker === marker &&
    CHALLENGE_QUESTIONS.some((q) => Array.isArray((value as Record<string, unknown>)[q.id]));
  const answer = extractJson(text, isAnswer);
  if (!answer) {
    return {
      status: 'failed',
      reason: 'The model answered with nothing that could be read as a second opinion.',
    };
  }
  return {
    status: 'ran',
    opinion: {
      sections: CHALLENGE_QUESTIONS.map((q) => ({
        id: q.id,
        heading: q.heading,
        points: points(answer[q.id]),
      })),
    },
  };
}

/** The opinion as the plain lines of a note, for a person who chooses to keep it. */
export function secondOpinionNote(opinion: SecondOpinion, planHash12: string): string {
  const lines = [
    `A second opinion on plan ${planHash12}, from a model given only the plan and the standing guidance. Advice: it changes nothing.`,
  ];
  for (const section of opinion.sections) {
    lines.push('', section.heading);
    if (section.points.length === 0) lines.push('- Nothing raised.');
    for (const point of section.points) lines.push(`- ${point}`);
  }
  return lines.join('\n');
}
