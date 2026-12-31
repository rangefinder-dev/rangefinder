import { expect, test } from 'vitest';
import { GIT_DIFF } from './fixtures/diffs.js';
import { MAX_PRESCAN_FILES, PreScanSchema, preScanOf } from './prescan.js';
import { attachRecord, ReviewRecordSchema, recordOf, splitRecordedComment } from './record.js';
import { renderSummaryComment } from './render.js';
import { reviewDiff } from './review.js';

const HEAD = 'abcdef1234567890abcdef1234567890abcdef12';
const run = () =>
  reviewDiff({
    diff: GIT_DIFF,
    pullRequest: { title: 'Require a user on submit', number: 7, headSha: HEAD },
    agent: null,
  });

test('the pre-scan is by rule: the same diff gives the same answer, and it matches the summary comment', async () => {
  const a = preScanOf((await run()).classification);
  const b = preScanOf((await run()).classification);
  expect(a).toEqual(b);
  expect(PreScanSchema.safeParse(a).success).toBe(true);
  const summary = renderSummaryComment(await run());
  const contracts = a.rows.find((row) => row.id === 'contracts');
  const flows = a.rows.find((row) => row.id === 'flows');
  expect(summary).toContain(`| Contracts | public contract / schema files changed | ${contracts?.count} |`);
  expect(summary).toContain(`| Flows | production flow files changed | ${flows?.count} |`);
  expect(a.rows.map((row) => row.id)).toHaveLength(8);
});

test('the files behind a count are listed up to a limit and the rest are counted, never dropped unsaid', async () => {
  const result = await run();
  const many = Array.from({ length: MAX_PRESCAN_FILES + 4 }, (_, i) => `src/file-${i}.ts`);
  const scan = preScanOf({ ...result.classification, untestedSources: many });
  expect(scan.untested?.files).toHaveLength(MAX_PRESCAN_FILES);
  expect(scan.untested?.more).toBe(4);
  expect(preScanOf({ ...result.classification, untestedSources: [] }).untested).toBeUndefined();
});

test('the record keeps the pre-scan and it survives the comment, and a record without one still reads', async () => {
  const result = await run();
  const record = recordOf(result);
  expect(record.preScan).toEqual(preScanOf(result.classification));
  const body = attachRecord(renderSummaryComment(result), record, 60_000);
  expect(splitRecordedComment(`<!-- rangefinder:summary -->\n${body}`)?.record.preScan).toEqual(
    record.preScan,
  );
  const { preScan: _gone, ...older } = record;
  expect(ReviewRecordSchema.safeParse(older).success).toBe(true);
});

test('a prompt of the rules is one line and cut to a bounded length', async () => {
  const result = await run();
  const long = {
    ...result.classification.attentionSignals,
    humanFocusPrompts: [`a\n  b ${'x'.repeat(900)}`],
  };
  const scan = preScanOf({ ...result.classification, attentionSignals: long });
  expect(scan.lookFirst[0]?.length).toBeLessThanOrEqual(400);
  expect(scan.lookFirst[0]).not.toContain('\n');
});
