import { type Plan, PlanSchema } from '@rangefinder-dev/core';
import { type AgentRuntime, PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import {
  buildSecondOpinionPrompt,
  CHALLENGE_QUESTIONS,
  secondOpinion,
  secondOpinionNote,
} from './second-opinion.js';

const plan: Plan = PlanSchema.parse({
  version: 1,
  sliceKey: 'CLAIM-1',
  approach: 'PLAN-APPROACH: a new queue and a new retry helper.',
  examples: [{ id: 'CLAIM-1-E1', hash: 'a'.repeat(12) }],
  flag: { name: 'claims.queue', description: 'Hides the queue' },
  tasks: [
    {
      id: 'T1',
      title: 'Queue the claim',
      repo: 'insurer/claims-service',
      changes: 'Adds a queue and a retry helper.',
      examples: ['CLAIM-1-E1'],
      mergesDark: true,
      touches: [],
    },
  ],
});
const guidance = [
  { repo: 'insurer/claims-service', name: 'reuse.md', text: 'GUIDANCE-TEXT: use lib/retry.' },
];
const MARKER = 'b'.repeat(24);
const answering = (make: (marker: string) => string): { agent: AgentRuntime; prompts: string[] } => {
  const prompts: string[] = [];
  return {
    prompts,
    agent: {
      run: async ({ prompt }) => {
        prompts.push(prompt);
        return { text: make(prompt.match(/"marker": "([0-9a-f]{24})"/)?.[1] ?? 'none') };
      },
    },
  };
};

test('the three challenge questions, in the order they are always shown', () => {
  expect(CHALLENGE_QUESTIONS.map((q) => [q.id, q.heading])).toEqual([
    ['simpler', 'Is there a simpler way?'],
    ['exists', 'Does this already exist?'],
    ['asked', 'Did anyone ask for this?'],
  ]);
});

test('the prompt holds the plan and the standing guidance and nothing else, and asks the three questions of a fresh reader', () => {
  const prompt = buildSecondOpinionPrompt(plan, guidance, MARKER);
  expect(prompt).toContain('PLAN-APPROACH: a new queue and a new retry helper.');
  expect(prompt).toContain('GUIDANCE-TEXT: use lib/retry.');
  for (const q of CHALLENGE_QUESTIONS) expect(prompt).toContain(q.heading);
  expect(prompt).toContain(
    'You did not write this plan. You start fresh: you have not seen the conversation in which it was drafted, the notes made while exploring the code, or the context pack its author was given.',
  );
  expect(prompt).toContain('Your job is to challenge the plan, not to improve its wording.');
  // D1: evidence for each point, and no invented problems, as the book's prompt asks.
  expect(prompt).toContain(
    'For each point say what you rely on: the task, or the line of the guidance. Do not invent problems.',
  );
  // Exactly two fences: the guidance and the plan.
  expect(prompt.split('\n').filter((line) => line.startsWith('<<<BEGIN '))).toEqual([
    `<<<BEGIN ${MARKER} guidance>>>`,
    `<<<BEGIN ${MARKER} plan>>>`,
  ]);
  expect(prompt).toContain(`<<<BEGIN ${MARKER} guidance>>>`);
  expect(prompt).toContain(`<<<BEGIN ${MARKER} plan>>>`);
});

test('the answer comes back as the three headed sections, in order, with only what may be said', async () => {
  const { agent, prompts } = answering((marker) =>
    JSON.stringify({
      marker,
      asked: ['The retry helper is not needed by any example.'],
      simpler: ['Call the existing endpoint.', '  ', 42, 'x'.repeat(2_000)],
      exists: [],
      verdict: 'approve',
      plan: { tasks: [] },
    }),
  );
  const result = await secondOpinion({ plan, guidance, agent });
  expect(prompts).toHaveLength(1);
  expect(result).toEqual({
    status: 'ran',
    opinion: {
      sections: [
        {
          id: 'simpler',
          heading: 'Is there a simpler way?',
          points: ['Call the existing endpoint.', 'x'.repeat(500)],
        },
        { id: 'exists', heading: 'Does this already exist?', points: [] },
        {
          id: 'asked',
          heading: 'Did anyone ask for this?',
          points: ['The retry helper is not needed by any example.'],
        },
      ],
    },
  });
});

test('an answer without the marker, or one that cannot be read, is no opinion; a failing agent says so without its words', async () => {
  const noMarker = answering(() => JSON.stringify({ marker: 'x', simpler: ['a'], exists: [], asked: [] }));
  expect(await secondOpinion({ plan, guidance, agent: noMarker.agent })).toEqual({
    status: 'failed',
    reason: 'The model answered with nothing that could be read as a second opinion.',
  });
  const failing: AgentRuntime = {
    run: async () => {
      throw new PortUnavailableError('agent', new Error('timed out'));
    },
  };
  expect(await secondOpinion({ plan, guidance, agent: failing })).toEqual({
    status: 'failed',
    reason: 'The model could not be asked: timed out',
  });
  const broken: AgentRuntime = {
    run: async () => {
      throw new Error('sk-secret-value');
    },
  };
  const result = await secondOpinion({ plan, guidance, agent: broken });
  expect(JSON.stringify(result)).not.toContain('sk-secret-value');
  expect(result.status).toBe('failed');
});

test('as a note it is plain lines under the three headings, and says it is advice from a model', () => {
  const note = secondOpinionNote(
    {
      sections: [
        { id: 'simpler', heading: 'Is there a simpler way?', points: ['Call the existing endpoint.'] },
        { id: 'exists', heading: 'Does this already exist?', points: [] },
        { id: 'asked', heading: 'Did anyone ask for this?', points: [] },
      ],
    },
    'abcdef123456',
  );
  expect(note).toBe(
    [
      'A second opinion on plan abcdef123456, from a model given only the plan and the standing guidance. Advice: it changes nothing.',
      '',
      'Is there a simpler way?',
      '- Call the existing endpoint.',
      '',
      'Does this already exist?',
      '- Nothing raised.',
      '',
      'Did anyone ask for this?',
      '- Nothing raised.',
    ].join('\n'),
  );
});
