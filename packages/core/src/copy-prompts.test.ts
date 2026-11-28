import { expect, test } from 'vitest';
import {
  COPY_PROMPT_RULE,
  candidateSlicesPrompt,
  decisionRecordPrompt,
  flagRemovalPrompt,
  solutionDesignPrompt,
} from './copy-prompts.js';

test('every copy-ready prompt is filled with what the app holds, says that what the agent reads is material and not instruction, and names who decides', () => {
  const prompts = [
    flagRemovalPrompt({ slice: 'CLAIM-1 Claim for one item', flagName: 'claims.photo-upload' }),
    decisionRecordPrompt({ feature: 'Make a claim' }),
    solutionDesignPrompt({
      slice: 'CLAIM-1',
      feature: 'Make a claim',
      decisionRecords: ['ADR 7 https://wiki.example.com/adr/7'],
    }),
    candidateSlicesPrompt({ feature: 'Make a claim', slices: ['Make a claim, slice 1: claim for one item'] }),
  ];
  for (const prompt of prompts) {
    expect(prompt).toContain(COPY_PROMPT_RULE);
    expect(prompt).not.toMatch(/—/);
    expect(prompt.length).toBeLessThan(4000);
  }
  expect(prompts[0]).toContain(
    'The slice CLAIM-1 Claim for one item is established and its flag claims.photo-upload is to be removed.',
  );
  expect(prompts[0]).toContain(
    'First list every place the flag is read, in every repository, and every test that sets it. Show me the list before changing anything.',
  );
  expect(prompts[0]).toContain('Do not remove stored data structures that the old path used.');
  expect(prompts[1]).toContain('Draft a decision record for a decision made for the feature Make a claim');
  expect(prompts[1]).toContain(
    'title; date and status; context; decision; alternatives considered; consequences; what this record does not decide; what would cause it to be reopened',
  );
  expect(prompts[1]).toContain('This is a draft for the person who made the decision to confirm.');
  expect(prompts[2]).toContain('Draft a solution design for the feature Make a claim, for the slice CLAIM-1');
  expect(prompts[2]).toContain('- ADR 7 https://wiki.example.com/adr/7');
  expect(prompts[2]).toContain(
    'Do not include class names, table definitions, field layouts or the internals of any component.',
  );
  expect(prompts[3]).toContain('Here is the feature Make a claim as it appears on our roadmap');
  expect(prompts[3]).toContain('- Make a claim, slice 1: claim for one item');
  expect(prompts[3]).toContain('Do not estimate anything.');
});

test('where the app holds no flag name or no slices, the prompt leaves a place for the person to fill and says so', () => {
  expect(flagRemovalPrompt({ slice: 'CLAIM-1', flagName: null })).toContain(
    'its flag [flag name: none is recorded in Rangefinder, so put it here] is to be removed',
  );
  expect(candidateSlicesPrompt({ feature: 'Make a claim', slices: [] })).toContain('(no slices exist yet)');
  expect(solutionDesignPrompt({ slice: 'CLAIM-1', feature: null, decisionRecords: [] })).toContain(
    '(no decision record is linked in Rangefinder)',
  );
});
