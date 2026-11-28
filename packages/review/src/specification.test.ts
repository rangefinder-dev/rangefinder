import type { AgentRuntime } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { SLICE } from './fixtures/context.js';
import { GIT_DIFF } from './fixtures/diffs.js';
import { recordOf } from './record.js';
import { renderInlineComments, renderSummaryComment } from './render.js';
import { reviewDiff } from './review.js';

const pullRequest = { title: 'Require a user on submit', body: 'Submit now needs a user.', number: 7 };
const specification = {
  outOfScope: [
    {
      id: 'O1',
      text: 'Withdrawing a claim is not part of this slice',
      why: 'REASON-ONE: it needs the audit work first',
    },
    { id: 'O2', text: 'No change to limits' },
  ],
};
function agentWith(findings: unknown[]) {
  const prompts: string[] = [];
  const agent: AgentRuntime = {
    run: async ({ prompt }) => {
      prompts.push(prompt);
      const marker = prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none';
      return { text: JSON.stringify({ marker, findings }) };
    },
  };
  return { agent, prompts };
}
// Work that is only out of scope, with no defect: the model is told to report it as low.
const scopeFinding = {
  risk: 'low',
  lens: 'intent',
  file: 'src/claims/submit.ts',
  line: 23,
  title: 'Withdrawal is saved here',
  body: 'withdraw() now saves, which the specification leaves out.',
  action: 'Move it to the slice that owns withdrawal.',
  outOfScope: 'O1',
};

test('the model is given the out-of-scope lines with their reasons marked as reasons, and asked the two things', async () => {
  const { agent, prompts } = agentWith([]);
  await reviewDiff({ diff: GIT_DIFF, pullRequest, slice: SLICE, specification, agent });
  const prompt = prompts[0] ?? '';
  expect(prompt).toContain('## What the specification says is out of scope');
  expect(prompt).toContain('O1: Withdrawing a claim is not part of this slice');
  expect(prompt).toContain(
    '  Reason given (a reason, not a rule): REASON-ONE: it needs the audit work first',
  );
  expect(prompt).toContain('O2: No change to limits');
  expect(prompt).toContain(
    '- an example the change appears to break or not to meet: name it in "exampleIds";',
  );
  expect(prompt).toContain(
    '- work that an out-of-scope line says is not part of this slice: put the line\'s id in "outOfScope".',
  );
  // The lines came from a ticket: they sit inside a fence, labelled with plain characters only.
  for (const line of prompt.split('\n').filter((l) => l.startsWith('<<<BEGIN')))
    expect(line).toMatch(/^<<<BEGIN [0-9a-f]+ [A-Za-z0-9 ._/-]+>>>$/);
  const fenced = prompt.slice(prompt.indexOf('specification - out of scope>>>'));
  expect(fenced.indexOf('O1: Withdrawing')).toBeLessThan(fenced.indexOf('<<<END'));
});

test('work an out-of-scope line rules out is raised as advice, at low risk, with the line quoted', async () => {
  const { agent } = agentWith([
    scopeFinding,
    { ...scopeFinding, risk: 'medium', title: 'Unknown line', line: 4, outOfScope: 'O9' },
  ]);
  const result = await reviewDiff({ diff: GIT_DIFF, pullRequest, slice: SLICE, specification, agent });

  expect(result.findings.map((f) => [f.title, f.risk, f.outOfScope])).toEqual([
    ['Unknown line', 'medium', undefined],
    ['Withdrawal is saved here', 'low', { id: 'O1', text: 'Withdrawing a claim is not part of this slice' }],
  ]);
  expect(result.specification).toEqual({ status: 'used', outOfScope: 2, examples: 2 });
  const quote =
    'The specification says this is out of scope (O1): "Withdrawing a claim is not part of this slice". Advice: say if it is meant.';
  expect(
    renderInlineComments(result)
      .map((c) => c.body)
      .join('\n'),
  ).toContain(quote);
  expect(renderSummaryComment(result)).toContain(
    '**Checked against the specification:** 2 examples and 2 out-of-scope lines.',
  );
  expect(recordOf(result).findings[1]?.outOfScope).toEqual({
    id: 'O1',
    text: 'Withdrawing a claim is not part of this slice',
  });
  expect(recordOf(result).specification).toBe('used');
});

test('with no specification the review says so once, and the model is told nothing of out of scope', async () => {
  const { agent, prompts } = agentWith([scopeFinding]);
  const result = await reviewDiff({ diff: GIT_DIFF, pullRequest, specification: null, agent });
  expect(result.specification).toEqual({ status: 'none' });
  expect(prompts[0]).not.toContain('out of scope');
  expect(result.findings[0]?.outOfScope).toBeUndefined();
  const summary = renderSummaryComment(result);
  const said =
    'This pull request could not be tied to a slice with a specification, so the change was not checked against one.';
  expect(summary.split(said)).toHaveLength(2);
  expect(recordOf(result).specification).toBe('none');
});

test('a caller that says nothing of a specification gets a review that says nothing of one', async () => {
  const result = await reviewDiff({ diff: GIT_DIFF, pullRequest, slice: SLICE, agent: null });
  expect(result.specification).toBeUndefined();
  expect(renderSummaryComment(result)).not.toContain('specification');
  expect(recordOf(result).specification).toBeUndefined();
});
