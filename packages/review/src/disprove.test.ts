import type { AgentRuntime } from '@rangefinder-dev/ports';
import { expect, test, vi } from 'vitest';
import { DEFAULT_DISPROVE_CAP } from './disprove.js';
import { GUIDANCE, PLAN, SLICE } from './fixtures/context.js';
import { GIT_DIFF } from './fixtures/diffs.js';
import { type ReviewInput, reviewDiff } from './review.js';

const pullRequest = {
  title: 'Require a user on submit',
  body: 'Submit now needs a user. BUILDER-CLAIM-IN-DESCRIPTION',
  number: 7,
  headSha: 'abcdef1234567890abcdef1234567890abcdef12',
};
const markerOf = (prompt: string): string => prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none';
const isDisprove = (prompt: string): boolean => prompt.startsWith('# Try to disprove one finding');

const finding = (title: string, line: number, more: Record<string, unknown> = {}) => ({
  risk: 'high',
  lens: 'correctness',
  file: 'src/claims/submit.ts',
  line,
  title,
  body: `BODY-OF ${title}`,
  action: `ACTION-OF ${title}`,
  ...more,
});

/** Answers the finding pass with `findings`, and each disproving call with what `verdict` says for its prompt. */
function agentWith(
  findings: unknown[],
  verdict: (prompt: string) => Record<string, unknown> | string | Error,
): { agent: AgentRuntime; prompts: string[] } {
  const prompts: string[] = [];
  const agent: AgentRuntime = {
    run: vi.fn(async ({ prompt }: { prompt: string }) => {
      prompts.push(prompt);
      const marker = markerOf(prompt);
      if (!isDisprove(prompt)) {
        return {
          text: JSON.stringify({
            marker,
            reasoning: 'CHAIN-OF-REASONING-FROM-THE-FINDING-PASS',
            findings,
            examples: [],
          }),
        };
      }
      const answer = verdict(prompt);
      if (answer instanceof Error) throw answer;
      return { text: typeof answer === 'string' ? answer : JSON.stringify({ marker, ...answer }) };
    }),
  };
  return { agent, prompts };
}

const input: Omit<ReviewInput, 'agent'> = {
  diff: GIT_DIFF,
  pullRequest,
  slice: SLICE,
  plan: PLAN,
  guidance: GUIDANCE,
  disprove: { enabled: true },
};

test('each finding gets a call of its own: one that stands is kept with its evidence, a low one disproved is listed apart with its risk and the reason, one that cannot be told is kept as not confirmed', async () => {
  const { agent, prompts } = agentWith(
    [finding('STANDS-TITLE', 4), finding('WRONG-TITLE', 5, { risk: 'low' }), finding('UNSURE-TITLE', 23)],
    (prompt) =>
      prompt.includes('STANDS-TITLE')
        ? { verdict: 'stands', reason: 'src/claims/submit.ts:4 throws with no user.', alreadyThere: 'no' }
        : prompt.includes('WRONG-TITLE')
          ? { verdict: 'disproved', reason: 'The save on line 5 is unchanged.', alreadyThere: 'no' }
          : { verdict: 'cannot_tell', reason: 'The store is not shown.', alreadyThere: 'cannot_tell' },
  );
  const result = await reviewDiff({ ...input, agent });

  expect(prompts.filter(isDisprove)).toHaveLength(3);
  expect(result.findings.map((f) => [f.id, f.title, f.check, f.checkNote])).toEqual([
    ['H1', 'STANDS-TITLE', 'stands', 'src/claims/submit.ts:4 throws with no user.'],
    ['H2', 'UNSURE-TITLE', 'not-confirmed', 'The store is not shown.'],
  ]);
  expect(result.disproved).toEqual([
    {
      title: 'WRONG-TITLE',
      risk: 'low',
      lens: 'correctness',
      file: 'src/claims/submit.ts',
      line: 5,
      reason: 'The save on line 5 is unchanged.',
    },
  ]);
  expect(result.disprovePass).toEqual({ status: 'ran', calls: 3, cap: DEFAULT_DISPROVE_CAP });
});

test('findings beyond the cap are kept and marked not checked, and no call is made for them', async () => {
  const { agent, prompts } = agentWith(
    [finding('FIRST', 4), finding('SECOND', 5), finding('THIRD', 23)],
    () => ({ verdict: 'stands', reason: 'It is so.', alreadyThere: 'no' }),
  );
  const result = await reviewDiff({ ...input, agent, disprove: { enabled: true, cap: 2 } });

  expect(prompts.filter(isDisprove)).toHaveLength(2);
  expect(result.findings.map((f) => [f.title, f.check])).toEqual([
    ['FIRST', 'stands'],
    ['SECOND', 'stands'],
    ['THIRD', 'not-checked'],
  ]);
  expect(result.problems).toContain(
    '1 finding was over the limit of 2 checked in one review and is marked "not checked".',
  );
});

test('the disproving call starts fresh: its prompt holds the one finding, its lines, and nothing else from the finding pass', async () => {
  const { agent, prompts } = agentWith([finding('ONE-TITLE', 4), finding('OTHER-TITLE', 23)], () => ({
    verdict: 'stands',
    reason: 'It is so.',
    alreadyThere: 'no',
  }));
  const fileText = Array.from({ length: 30 }, (_, i) => `line ${i + 1} of the file`).join('\n');
  await reviewDiff({ ...input, agent, readFile: async () => fileText });

  const [findingPass] = prompts.filter((p) => !isDisprove(p));
  const one = prompts.find((p) => isDisprove(p) && p.includes('ONE-TITLE')) ?? '';
  expect(one).toContain('BODY-OF ONE-TITLE');
  // The hunk the finding points at, and the file around it.
  expect(one).toContain('L4 +  if (!user) throw new Error("no user");');
  expect(one).toContain('4: line 4 of the file');
  // Nothing of the other finding, the other hunk, or what the finding pass was given or said.
  expect(one).not.toContain('OTHER-TITLE');
  expect(one).not.toContain('store.get(id)');
  expect(one).not.toContain('CHAIN-OF-REASONING-FROM-THE-FINDING-PASS');
  expect(one).not.toContain('BUILDER-CLAIM-IN-DESCRIPTION');
  expect(one).not.toContain(pullRequest.title);
  expect(one).not.toContain(SLICE.intent);
  expect(one).not.toContain(PLAN.approach);
  for (const g of GUIDANCE) expect(one).not.toContain(g.text);
  // A marker of its own: the finding pass's is not reused.
  expect(markerOf(one)).not.toBe(markerOf(findingPass ?? ''));
  // The stance: fresh, not the author, asked to prove it wrong.
  expect(one).toContain('You did not write this finding and you did not build the change.');
  expect(one).toContain('Your job is to prove the finding wrong.');
});

test('with the pass switched off the review is exactly as before: one call, and no field of the pass', async () => {
  const off = agentWith([finding('ONE-TITLE', 4)], () => new Error('must not be called'));
  const result = await reviewDiff({ ...input, disprove: { enabled: false }, agent: off.agent });
  const absent = agentWith([finding('ONE-TITLE', 4)], () => new Error('must not be called'));
  const before = await reviewDiff({ ...input, disprove: undefined, agent: absent.agent });

  expect(off.prompts).toHaveLength(1);
  expect(absent.prompts).toHaveLength(1);
  expect(result).toEqual(before);
  expect(Object.keys(result)).not.toContain('disproved');
  expect(Object.keys(result)).not.toContain('disprovePass');
  expect(Object.keys(result.findings[0] ?? {})).not.toContain('check');
});

test('a check that fails or answers with nothing readable leaves the finding in place, marked not checked', async () => {
  const { agent } = agentWith([finding('FIRST', 4), finding('SECOND', 5)], (prompt) =>
    prompt.includes('FIRST') ? 'I think it is fine.' : new Error('boom sk-secret-value'),
  );
  const result = await reviewDiff({ ...input, agent });

  expect(result.findings.map((f) => [f.title, f.check])).toEqual([
    ['FIRST', 'not-checked'],
    ['SECOND', 'not-checked'],
  ]);
  expect(result.disproved).toEqual([]);
  expect(result.problems.join(' ')).not.toContain('sk-secret-value');
  expect(result.problems).toContain(
    '2 findings could not be checked (the check failed or gave no answer that could be read) and are marked "not checked".',
  );
});

test('a finding about the change as a whole names no lines to check against: it is kept, not checked, with no call', async () => {
  const { agent, prompts } = agentWith(
    [{ risk: 'low', lens: 'intent', file: null, title: 'WHOLE', body: 'b', action: 'a' }],
    () => new Error('must not be called'),
  );
  const result = await reviewDiff({ ...input, agent });
  expect(prompts.filter(isDisprove)).toHaveLength(0);
  expect(result.findings.map((f) => [f.title, f.check])).toEqual([['WHOLE', 'not-checked']]);
});
