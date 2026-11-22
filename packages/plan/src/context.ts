import type { Feature, Plan, Slice } from '@rangefinder-dev/core';
import { fence, fenceRule } from './fence.js';
import type { GuidanceFile } from './guidance.js';

export interface ContextPackInput {
  slice: Slice;
  feature: Feature | null;
  guidance: readonly GuidanceFile[];
  marker: string;
}

/** A plan for this slice with the fixed parts filled in and the rest left for the agent. */
export function planTemplate(slice: Slice): Plan {
  return {
    version: 1,
    sliceKey: slice.key,
    approach:
      'A few sentences: how the slice will be built, and why this is the simplest way that satisfies the examples.',
    examples: slice.examples.map((e) => ({ id: e.id, hash: e.hash })),
    tasks: [
      {
        id: 'T1',
        title: 'One piece that can be deployed on its own',
        repo: 'owner/repo',
        changes: 'What changes in this repo.',
        examples: slice.examples.slice(0, 1).map((e) => e.id),
        mergesDark: true,
        touches: [],
      },
    ],
    interfaces: [],
    reuses: [],
    introduces: [],
    flag: { name: 'area.flag-name', description: 'What it hides until the slice is released.' },
    openQuestions: [],
  };
}

export function sliceText(slice: Slice): string {
  const examples = slice.examples.length
    ? slice.examples
        .map((e) => `Example ${e.id}\n  Given ${e.given}\n  When ${e.when}\n  Then ${e.then}`)
        .join('\n\n')
    : 'This slice has no agreed examples yet.';
  return `Intent:\n${slice.intent || '(none recorded)'}\n\n${examples}`;
}

/**
 * What a driver gives their agent to get a plan back: the slice, the standing guidance, and the
 * format the plan must come in. The agent plans; it builds nothing until a person approves the plan.
 */
export function buildContextPack({ slice, feature, guidance, marker }: ContextPackInput): string {
  const parts = [
    '# Plan a slice',
    'You are planning, not building. Produce a plan for this slice and nothing else. Do not change any file.',
    fenceRule(marker),
    '## The slice',
    fence(
      'slice',
      `Slice ${slice.key}: ${slice.title}\n${feature ? `Feature: ${feature.title}\n` : ''}\n${sliceText(slice)}`,
      marker,
    ),
    '## Standing guidance',
    guidance.length
      ? guidance.map((g) => fence(`guidance ${g.repo}/${g.name}`, g.text, marker)).join('\n\n')
      : 'No guidance files were supplied. Follow the conventions already in each repo.',
    '## What makes a good plan',
    [
      '- It satisfies every example, and builds nothing no example asks for.',
      '- It is the simplest approach that works. Reuse what the repos already have before adding anything new.',
      '- It is split into tasks that can each be deployed on their own, dark, behind one flag.',
      '- Interfaces between tasks are agreed first, so tasks in different repos can proceed apart.',
      '- Each task says which examples it serves and what it touches: contract, data, security, money, ui, config, infra or other.',
      '- Anything new (a dependency, a screen, an endpoint, a pattern) is listed under "introduces", with the example that needs it.',
      '- Anything you cannot decide is an open question for the product owner, not a guess.',
    ].join('\n'),
    '## The format',
    'Reply with one JSON object and nothing else, in exactly this shape. Keep "version", "sliceKey" and "examples" as given.',
    `\`\`\`json\n${JSON.stringify(planTemplate(slice), null, 2)}\n\`\`\``,
  ];
  return `${parts.filter(Boolean).join('\n\n')}\n`;
}
