import { expect, test } from 'vitest';
import { BoardSummarySchema, renderBoardSummary, summariseBoard } from './index.js';

const NOW = new Date('2026-11-22T00:00:00.000Z');
const slice = {
  key: 'CLAIM-1',
  title: 'Claim for one item\u202e <b>',
  featureKey: null,
  stage: 'in-testing' as const,
  intent: '',
  examples: [],
  owningTeam: null,
  updatedAt: '2026-11-21T23:00:00.000Z',
};
const mismatch = {
  key: 'CLAIM-1',
  title: slice.title,
  stage: slice.stage,
  message: 'The flag is recorded as on for everyone, but the stage is not Released.',
};

test('with no flag looked at, the summary and its message are exactly what they were', () => {
  const summary = summariseBoard({ slices: [slice], tasks: [], now: NOW });
  expect(summary).not.toHaveProperty('flagDisagrees');
  expect(renderBoardSummary(summary, { format: 'text' })).not.toMatch(/flag/i);
});

test('where status and flag disagree it is pointed out, in the summary and in the message', () => {
  const summary = summariseBoard({ slices: [slice], tasks: [], now: NOW, flagMismatches: [mismatch] });
  expect(BoardSummarySchema.parse(summary).flagDisagrees).toEqual([mismatch]);
  const text = renderBoardSummary(summary, { format: 'text' });
  expect(text).toContain('Status disagrees with the flag:');
  expect(text).toMatch(
    /- CLAIM-1 Claim for one item.*: The flag is recorded as on for everyone, but the stage is not Released\./,
  );
  // The title is the tracker's, and is made safe like every other.
  expect(text).not.toContain('\u202e');
  // Looked at, and all agrees: the summary says so by an empty list; the message stays quiet.
  const clear = summariseBoard({ slices: [slice], tasks: [], now: NOW, flagMismatches: [] });
  expect(clear.flagDisagrees).toEqual([]);
  expect(renderBoardSummary(clear, { format: 'text' })).not.toMatch(/flag/i);
});

test('the list is bounded', () => {
  const many = Array.from({ length: 80 }, (_, i) => ({ ...mismatch, key: `CLAIM-${i}` }));
  const summary = summariseBoard({ slices: [slice], tasks: [], now: NOW, flagMismatches: many });
  expect(summary.flagDisagrees?.length).toBeLessThanOrEqual(20);
});
