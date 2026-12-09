import type { AgentRuntime } from '@rangefinder-dev/ports';
import { expect, test, vi } from 'vitest';
import { GUIDANCE, PLAN, SLICE } from './fixtures/context.js';
import { GIT_DIFF } from './fixtures/diffs.js';
import { renderSummaryComment } from './render.js';
import { type ReviewInput, reviewDiff } from './review.js';

// At the highest tier the second check may be made by a different model than the first: the same
// pass, one call for each finding, but asked of another agent. Nothing else about it changes.

const pullRequest = {
  title: 'Require a user on submit',
  body: 'Submit now needs a user.',
  number: 7,
  headSha: 'abcdef1234567890abcdef1234567890abcdef12',
};
const markerOf = (prompt: string): string => prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none';
const isDisprove = (prompt: string): boolean => prompt.startsWith('# Try to disprove one finding');
const finding = {
  risk: 'high',
  lens: 'correctness',
  file: 'src/claims/submit.ts',
  line: 4,
  title: 'A real finding',
  body: 'Body.',
  action: 'Act.',
};
const first = (): AgentRuntime => ({
  run: vi.fn(async ({ prompt }: { prompt: string }) => ({
    text: JSON.stringify({ marker: markerOf(prompt), findings: [finding], examples: [] }),
  })),
});
const other = (): AgentRuntime => ({
  run: vi.fn(async ({ prompt }: { prompt: string }) => ({
    text: JSON.stringify({
      marker: markerOf(prompt),
      verdict: 'stands',
      reason: 'src/claims/submit.ts:4 shows it.',
      alreadyThere: 'no',
    }),
  })),
});
const input: Omit<ReviewInput, 'agent'> = {
  diff: GIT_DIFF,
  pullRequest,
  slice: SLICE,
  plan: PLAN,
  guidance: GUIDANCE,
};

test('with another agent given for the second check, it makes the checks and the first makes the findings', async () => {
  const one = first();
  const two = other();
  const result = await reviewDiff({ ...input, agent: one, disprove: { enabled: true, agent: two } });
  expect(vi.mocked(one.run)).toHaveBeenCalledTimes(1);
  expect(vi.mocked(two.run)).toHaveBeenCalledTimes(1);
  expect(vi.mocked(one.run).mock.calls.every(([r]) => !isDisprove(r.prompt))).toBe(true);
  expect(vi.mocked(two.run).mock.calls.every(([r]) => isDisprove(r.prompt))).toBe(true);
  expect(result.findings[0]?.check).toBe('stands');
  expect(result.disprovePass).toMatchObject({ status: 'ran', calls: 1, differentModel: true });
  // The summary comment the review leaves says so, so that it is true as read later.
  expect(renderSummaryComment(result)).toMatch(/by a different model than the one that raised them/);
});

test('with none given, one agent does both, as before, and nothing is said of another model', async () => {
  const one: AgentRuntime = {
    run: vi.fn(async ({ prompt }: { prompt: string }) =>
      isDisprove(prompt) ? await other().run({ prompt } as never) : await first().run({ prompt } as never),
    ),
  };
  const result = await reviewDiff({ ...input, agent: one, disprove: { enabled: true } });
  expect(vi.mocked(one.run)).toHaveBeenCalledTimes(2);
  expect(result.disprovePass).toEqual({ status: 'ran', calls: 1, cap: 10 });
  expect(renderSummaryComment(result)).not.toMatch(/different model/);
});

test('the second agent is never used for the finding pass, and costs no more calls than before', async () => {
  const one = first();
  const two = other();
  await reviewDiff({ ...input, agent: one, disprove: { enabled: true, cap: 0, agent: two } });
  expect(vi.mocked(one.run)).toHaveBeenCalledTimes(1);
  expect(vi.mocked(two.run)).not.toHaveBeenCalled();
});
