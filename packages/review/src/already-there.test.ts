import type { AgentRuntime } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { renderSummaryComment } from './render.js';
import { reviewDiff } from './review.js';

/**
 * A medium or high finding is never moved to "Already there", by either pass, whatever lines it
 * names. A low one moves only when code finds that none of its lines lie in a changed hunk.
 *
 * src/pay.ts below: the first hunk only removes (an authorisation check and an audit call go;
 * new lines 10 to 12 are all unchanged); the second changes nothing (new lines 38 to 40); the
 * third adds line 59 between 58 and 60.
 */
export const PAY_DIFF = [
  'diff --git a/src/pay.ts b/src/pay.ts',
  '--- a/src/pay.ts',
  '+++ b/src/pay.ts',
  '@@ -10,5 +10,3 @@ export function pay(req) {',
  ' const amount = req.amount;',
  '-if (!isAuthorized(req.user)) throw new Error("no");',
  '-audit(req);',
  ' return charge(amount);',
  ' }',
  '@@ -40,3 +38,3 @@',
  ' const a = 1;',
  ' const b = 2;',
  ' const c = 3;',
  '@@ -60,2 +58,3 @@',
  ' const d = 4;',
  '+const e = 5;',
  ' const f = 6;',
].join('\n');

const pullRequest = { title: 'Tidy pay', body: 'A refactor.', number: 9 };
const finding = (title: string, line: number, risk: string, more: Record<string, unknown> = {}) => ({
  risk,
  lens: 'correctness',
  file: 'src/pay.ts',
  line,
  title,
  body: `Body of ${title}.`,
  action: 'Do something.',
  ...more,
});
function agentWith(findings: unknown[], verdict?: Record<string, unknown>): AgentRuntime {
  return {
    run: async ({ prompt }) => {
      const marker = prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none';
      return {
        text: JSON.stringify(
          prompt.startsWith('# Try to disprove one finding') ? { marker, ...verdict } : { marker, findings },
        ),
      };
    },
  };
}
const ALREADY = { verdict: 'stands', reason: 'It was like this before.', alreadyThere: 'yes' };

test('a deleted guard cannot be moved by the finding pass: the finding names only unchanged lines, and it stays', async () => {
  const result = await reviewDiff({
    diff: PAY_DIFF,
    pullRequest,
    agent: agentWith([finding('THE AUTHORISATION CHECK IS GONE', 11, 'high', { alreadyThere: true })]),
  });
  expect(result.findings.map((f) => [f.title, f.risk])).toEqual([
    ['THE AUTHORISATION CHECK IS GONE', 'high'],
  ]);
  expect(result.alreadyThere).toBeUndefined();
  expect(result.findings[0]?.beforeNote).toBe('The review thinks this may have been so before the change.');
  expect(renderSummaryComment(result)).toContain('1 finding(s), each one advice to check.');
});

test('nor by the second check', async () => {
  const result = await reviewDiff({
    diff: PAY_DIFF,
    pullRequest,
    agent: agentWith([finding('THE AUTHORISATION CHECK IS GONE', 11, 'high')], ALREADY),
    disprove: { enabled: true },
  });
  expect(result.findings.map((f) => f.title)).toEqual(['THE AUTHORISATION CHECK IS GONE']);
  expect(result.alreadyThere).toBeUndefined();
  expect(result.findings[0]?.beforeNote).toBe(
    'The second check thinks this may have been so before the change: It was like this before.',
  );
});

test('a medium on an unchanged line beside an added line stays, through either pass; so does a high in a hunk that changes nothing', async () => {
  const first = await reviewDiff({
    diff: PAY_DIFF,
    pullRequest,
    agent: agentWith([
      finding('BESIDE AN ADDED LINE', 60, 'medium', { alreadyThere: true }),
      finding('HIGH WHERE NOTHING CHANGED', 39, 'high', { alreadyThere: true }),
    ]),
  });
  expect(first.findings.map((f) => f.title)).toEqual(['HIGH WHERE NOTHING CHANGED', 'BESIDE AN ADDED LINE']);
  expect(first.alreadyThere).toBeUndefined();
  const second = await reviewDiff({
    diff: PAY_DIFF,
    pullRequest,
    agent: agentWith(
      [finding('BESIDE AN ADDED LINE', 60, 'medium'), finding('HIGH WHERE NOTHING CHANGED', 39, 'high')],
      ALREADY,
    ),
    disprove: { enabled: true },
  });
  expect(second.findings.map((f) => f.title)).toEqual(['HIGH WHERE NOTHING CHANGED', 'BESIDE AN ADDED LINE']);
  expect(second.alreadyThere).toBeUndefined();
});

test('a low finding moves only when code finds none of its lines in a changed hunk: in an untouched part it moves, inside a deletion-only hunk it stays, beside an addition it stays', async () => {
  for (const disprove of [false, true]) {
    const flag = disprove ? {} : { alreadyThere: true };
    const result = await reviewDiff({
      diff: PAY_DIFF,
      pullRequest,
      agent: agentWith(
        [
          finding('LOW IN AN UNTOUCHED PART', 39, 'low', flag),
          finding('LOW INSIDE THE DELETION', 10, 'low', flag),
          finding('LOW BESIDE THE ADDITION', 58, 'low', flag),
          { risk: 'low', lens: 'correctness', file: null, title: 'LOW WITH NO LINES', body: 'b', ...flag },
        ],
        ALREADY,
      ),
      ...(disprove ? { disprove: { enabled: true } } : {}),
    });
    expect(result.findings.map((f) => f.title).sort()).toEqual([
      'LOW BESIDE THE ADDITION',
      'LOW INSIDE THE DELETION',
      'LOW WITH NO LINES',
    ]);
    expect(result.alreadyThere?.map((a) => a.title)).toEqual(['LOW IN AN UNTOUCHED PART']);
  }
});

test("the folded list says what code checked and what is only the review's view", async () => {
  const result = await reviewDiff({
    diff: PAY_DIFF,
    pullRequest,
    agent: agentWith([finding('LOW IN AN UNTOUCHED PART', 39, 'low', { alreadyThere: true })]),
  });
  const summary = renderSummaryComment(result);
  expect(summary).toContain(
    "Checked by code: each is a low finding or a nit, and none of the lines it names lie in a part of the diff where this change added or removed anything. The review's view, not checked: that the fault was there before the change. A medium or high finding is never put here.",
  );
  expect(summary).not.toContain("not taken on a model's word");
});
