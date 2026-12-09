import type { AgentRuntime } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { GIT_DIFF, GIT_DIFF_WITH_UNTOUCHED_HUNK } from './fixtures/diffs.js';
import { attachRecord, decide, recordOf } from './record.js';
import { renderInlineComments, renderSummaryComment } from './render.js';
import { reviewDiff } from './review.js';

/**
 * A model may add to what a person sees. It may never take a medium or high finding out of a
 * person's view, and nothing is dropped without being counted and said.
 *
 * In GIT_DIFF, src/claims/submit.ts: lines 3 and 4 are added, 5 is unchanged; 21 and 22 are
 * unchanged, 23 is added.
 */
const pullRequest = { title: 'Require a user on submit', body: 'Submit now needs a user.', number: 7 };
const markerOf = (prompt: string): string => prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none';
const finding = (title: string, line: number, more: Record<string, unknown> = {}) => ({
  risk: 'high',
  lens: 'correctness',
  file: 'src/claims/submit.ts',
  line,
  title,
  body: `Body of ${title}.`,
  action: 'Do something.',
  ...more,
});
function agentWith(findings: unknown[], verdict?: (prompt: string) => Record<string, unknown>) {
  const agent: AgentRuntime = {
    run: async ({ prompt }) => {
      const marker = markerOf(prompt);
      return {
        text: JSON.stringify(
          prompt.startsWith('# Try to disprove one finding')
            ? {
                marker,
                ...(verdict?.(prompt) ?? { verdict: 'stands', reason: 'It is so.', alreadyThere: 'no' }),
              }
            : { marker, findings },
        ),
      };
    },
  };
  return agent;
}
const run = (findings: unknown[], verdict?: (prompt: string) => Record<string, unknown>, disprove = true) =>
  reviewDiff({
    diff: GIT_DIFF,
    pullRequest,
    agent: agentWith(findings, verdict),
    ...(disprove ? { disprove: { enabled: true, cap: 50 } } : {}),
  });

test('C1: the finding pass cannot move a finding on an added line out of the findings by saying it was already there', async () => {
  const result = await run([finding('ON-ADDED', 4, { alreadyThere: true })], undefined, false);
  expect(result.findings.map((f) => [f.title, f.risk])).toEqual([['ON-ADDED', 'high']]);
  expect(result.alreadyThere).toBeUndefined();
  expect(result.findings[0]?.beforeNote).toBe('The review thinks this may have been so before the change.');
  expect(renderInlineComments(result)[0]?.body).toContain(
    'The review thinks this may have been so before the change.',
  );
});

test('C1: nor can the second check, whatever it answers; its view is shown on the finding as a note', async () => {
  const result = await run([finding('ON-ADDED', 4)], () => ({
    verdict: 'stands',
    reason: 'The throw was there in the old file.',
    alreadyThere: 'yes',
  }));
  expect(result.findings.map((f) => f.title)).toEqual(['ON-ADDED']);
  expect(result.alreadyThere).toBeUndefined();
  expect(result.findings[0]?.beforeNote).toBe(
    'The second check thinks this may have been so before the change: The throw was there in the old file.',
  );
});

test('C1: a high finding stays whatever lines it names, added or not, and a finding with no lines is never moved', async () => {
  const result = await run(
    [
      finding('SPANS-AN-ADDED-LINE', 22, { endLine: 23, alreadyThere: true }),
      finding('ONLY-UNCHANGED-LINES', 5, { alreadyThere: true }),
      {
        risk: 'medium',
        lens: 'correctness',
        file: null,
        title: 'WHOLE-CHANGE',
        body: 'b',
        alreadyThere: true,
      },
    ],
    undefined,
    false,
  );
  expect(result.findings.map((f) => f.title)).toEqual([
    'SPANS-AN-ADDED-LINE',
    'ONLY-UNCHANGED-LINES',
    'WHOLE-CHANGE',
  ]);
  expect(result.alreadyThere).toBeUndefined();
});

test('C2: a medium or high finding is never removed by the second check: it stays, counted, with the argument against it shown', async () => {
  const result = await run(
    [finding('HIGH', 4), finding('MEDIUM', 23, { risk: 'medium' }), finding('LOW', 3, { risk: 'low' })],
    () => ({ verdict: 'disproved', reason: 'A guard above covers it.', alreadyThere: 'no' }),
  );
  expect(result.findings.map((f) => [f.title, f.risk, f.check, f.checkNote])).toEqual([
    ['HIGH', 'high', 'argued-against', 'A guard above covers it.'],
    ['MEDIUM', 'medium', 'argued-against', 'A guard above covers it.'],
  ]);
  expect(result.disproved?.map((d) => [d.title, d.risk])).toEqual([['LOW', 'low']]);
  const summary = renderSummaryComment(result);
  expect(summary).toContain('### Findings (2), most severe first');
  expect(summary).toContain('A second check argued against this: A guard above covers it.');
  expect(summary).toContain(
    '2 finding(s), each one advice to check. The second check argued against 2 of them, which are still shown, and 1 low finding was folded as disproved.',
  );
  // The folded list says each one's risk as well as the reason.
  expect(summary).toMatch(
    /- \*\*LOW\*\* LOW \(`src\/claims\/submit\.ts:3`\)\. Why it is not so: A guard above covers it\./,
  );
  expect(recordOf(result).findings.map((f) => f.check)).toEqual(['argued-against', 'argued-against']);
});

test('C3: nothing is dropped without being counted: thirty already-there findings list twenty and say ten are not shown, in the result, the comment and the record', async () => {
  const many = Array.from({ length: 30 }, (_, i) =>
    finding(`OLD-${i}`, 42, { risk: 'low', alreadyThere: true }),
  );
  const result = await reviewDiff({
    diff: GIT_DIFF_WITH_UNTOUCHED_HUNK,
    pullRequest,
    agent: agentWith(many),
  });
  expect(result.alreadyThere).toHaveLength(20);
  expect(result.notShown).toEqual({ alreadyThere: 10 });
  const summary = renderSummaryComment(result);
  expect(summary).toContain('<details><summary>Already there before this change (30)</summary>');
  expect(summary).toContain('...and 10 more that are not listed here.');
  const record = recordOf(result);
  expect(record.alreadyThere).toHaveLength(20);
  expect(record.notShown).toEqual({ alreadyThere: 10 });
});

test('C3: thirty low findings disproved list twenty and say ten are not shown', async () => {
  const many = Array.from({ length: 30 }, (_, i) => finding(`LOW-${i}`, 4, { risk: 'low' }));
  const result = await run(many, () => ({ verdict: 'disproved', reason: 'No.', alreadyThere: 'no' }));
  expect(result.findings).toEqual([]);
  expect(result.disproved).toHaveLength(20);
  expect(result.notShown).toEqual({ disproved: 10 });
  const summary = renderSummaryComment(result);
  expect(summary).toContain('<details><summary>Raised and disproved (30)</summary>');
  expect(summary).toContain('...and 10 more that are not listed here.');
  expect(summary).toContain('30 low findings were folded as disproved.');
  expect(recordOf(result).notShown).toEqual({ disproved: 10 });
});

test("I1: being out of scope never changes a finding's risk: it adds the quoted line", async () => {
  const result = await reviewDiff({
    diff: GIT_DIFF,
    pullRequest,
    specification: { outOfScope: [{ id: 'O1', text: 'Withdrawal is not part of this slice' }] },
    agent: agentWith([
      finding('A DEFECT IN OUT-OF-SCOPE WORK', 23, { outOfScope: 'O1' }),
      finding('ONLY OUT OF SCOPE', 4, { risk: 'low', lens: 'correctness', outOfScope: 'O1' }),
    ]),
  });
  expect(result.findings.map((f) => [f.title, f.risk, f.outOfScope?.id])).toEqual([
    ['A DEFECT IN OUT-OF-SCOPE WORK', 'high', 'O1'],
    ['ONLY OUT OF SCOPE', 'low', 'O1'],
  ]);
});

test('C3: the other cut lists say so too: notes on the run, the reading of the examples, and out-of-scope lines given to the model', async () => {
  const base = await run([], undefined, false);
  const summary = renderSummaryComment({
    ...base,
    problems: Array.from({ length: 25 }, (_, i) => `Note ${i}.`),
    exampleNotes: Array.from({ length: 23 }, (_, i) => ({ exampleId: `E${i}`, covered: true, note: '' })),
  });
  expect(summary).toContain('- ...and 5 more notes that are not listed here.');
  expect(summary).toContain('- ...and 3 more examples that are not listed here.');

  const wide = await reviewDiff({
    diff: GIT_DIFF,
    pullRequest,
    specification: {
      outOfScope: Array.from({ length: 53 }, (_, i) => ({ id: `O${i + 1}`, text: `Line ${i}` })),
    },
    agent: agentWith([]),
  });
  expect(wide.problems).toContain(
    'The specification has 53 out-of-scope lines; only the first 50 were given to the model.',
  );
  expect(wide.specification).toEqual({ status: 'used', outOfScope: 50, examples: 0 });
});

test('the summary and the record carry which slice was used and why', async () => {
  const result = await reviewDiff({
    diff: GIT_DIFF,
    pullRequest,
    agent: null,
    sliceTie: 'Checked against CLAIM-1: the first slice the pull request names (in its title).',
  });
  expect(result.sliceTie).toBe(
    'Checked against CLAIM-1: the first slice the pull request names (in its title).',
  );
  expect(renderSummaryComment(result)).toContain(
    'Checked against CLAIM-1: the first slice the pull request names (in its title).',
  );
  expect(recordOf(result).sliceTie).toBe(result.sliceTie);
});

test('the twenty-first decision on a finding that has gone is not dropped unsaid: the record and the comment say how many are not shown', async () => {
  const decided = (n: number) => ({
    decision: 'comment' as const,
    note: 'Kept for later.',
    by: 'Ana Lima',
    at: new Date(Date.UTC(2026, 10, 1, 0, n)).toISOString(),
  });
  // A review with 25 findings, each decided on; then a run in which none of them is reported.
  const first = await run(
    Array.from({ length: 25 }, (_, i) => finding(`GONE-${i}`, 4, { risk: 'low' })),
    undefined,
    false,
  );
  let record = recordOf(first);
  for (const [i, f] of record.findings.entries()) record = decide(record, f.fingerprint, decided(i));
  const later = recordOf(await run([], undefined, false), record);
  expect(later.earlier).toHaveLength(20);
  expect(later.notShown).toEqual({ earlier: 5 });
  // And it is carried: a run after that still says so.
  const again = recordOf(await run([], undefined, false), later);
  expect(again.notShown).toEqual({ earlier: 5 });
  const comment = attachRecord('summary', later, 60_000);
  expect(comment).toContain('5 more decisions on earlier versions are no longer kept here.');
});
