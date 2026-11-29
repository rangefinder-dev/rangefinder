import { expect, test } from 'vitest';
import { readGateComment } from './gates.js';
import {
  addHandoffLine,
  HANDOFF_GATE_ID,
  HandoffRecordSchema,
  handoffBranch,
  handoffGateCommentLine,
  handoffLineWords,
  lastLineFor,
  MAX_HANDOFF_LINES,
  startIsFresh,
} from './handoff.js';

const line = (over: Partial<Parameters<typeof addHandoffLine>[2]> = {}) => ({
  at: '2026-11-29T09:05:00.000Z',
  key: 'CLAIM-12',
  event: 'started' as const,
  mode: 'run' as const,
  preset: 'claude-code',
  branch: 'rf/CLAIM-12-see-claim-status',
  ...over,
});

test('the branch is rf/<key>-<slug> with safe characters only, bounded', () => {
  expect(handoffBranch('CLAIM-12', 'See the status of a claim')).toBe(
    'rf/CLAIM-12-see-the-status-of-a-claim',
  );
  expect(handoffBranch('CLAIM-12', '  ../../Évil; rm -rf ~ "quotes" $(x) \n')).toBe(
    'rf/CLAIM-12-evil-rm-rf-quotes-x',
  );
  expect(handoffBranch('CLAIM-12', '!!!')).toBe('rf/CLAIM-12-work');
  const long = handoffBranch('CLAIM-12', 'word '.repeat(100));
  expect(long.length).toBeLessThanOrEqual(80);
  expect(long).toMatch(/^rf\/CLAIM-12-[a-z0-9-]+$/);
  expect(long.endsWith('-')).toBe(false);
  expect(handoffBranch('CLAIM-12', 'x', 2)).toBe('rf/CLAIM-12-x-2');
});

test('a key that is not a ticket key has no branch', () => {
  expect(() => handoffBranch('not a key', 'x')).toThrow();
  expect(() => handoffBranch('CLAIM-1/../x', 'x')).toThrow();
});

test('lines are added at the end, never rewritten, and the oldest are dropped and counted past the bound', () => {
  let record = addHandoffLine(null, 'CLAIM-1', line());
  expect(record.lines).toHaveLength(1);
  record = addHandoffLine(record, 'CLAIM-1', line({ event: 'finished', commits: 2 }));
  expect(record.lines.map((one) => one.event)).toEqual(['started', 'finished']);
  for (let n = 0; n < MAX_HANDOFF_LINES + 5; n += 1) {
    record = addHandoffLine(
      record,
      'CLAIM-1',
      line({ at: `2026-11-29T10:${String(n % 60).padStart(2, '0')}:00.000Z` }),
    );
  }
  expect(record.lines).toHaveLength(MAX_HANDOFF_LINES);
  expect(record.dropped).toBe(7);
  expect(HandoffRecordSchema.safeParse(record).success).toBe(true);
});

test('a line holds no name of a person', () => {
  const parsed = HandoffRecordSchema.safeParse({
    version: 1,
    sliceKey: 'CLAIM-1',
    lines: [{ ...line(), by: 'Ana Lima' }],
  });
  expect(parsed.success).toBe(false);
});

test('the last line for a ticket, and whether a start is still fresh', () => {
  const record = addHandoffLine(addHandoffLine(null, 'CLAIM-1', line({ key: 'CLAIM-2' })), 'CLAIM-1', line());
  expect(lastLineFor(record, 'CLAIM-12')?.event).toBe('started');
  expect(lastLineFor(record, 'CLAIM-9')).toBeNull();
  const started = Date.parse('2026-11-29T09:05:00.000Z');
  expect(startIsFresh(record, 'CLAIM-12', started + 60_000, 10 * 60_000)).toBe(true);
  expect(startIsFresh(record, 'CLAIM-12', started + 11 * 60_000, 10 * 60_000)).toBe(false);
  const done = addHandoffLine(record, 'CLAIM-1', line({ event: 'finished', commits: 1 }));
  expect(startIsFresh(done, 'CLAIM-12', started + 60_000, 10 * 60_000)).toBe(false);
});

test('each line reads as plain words for whoever opens the ticket', () => {
  expect(handoffLineWords(line())).toBe(
    '2026-11-29 09:05 UTC: CLAIM-12 handed to an agent (claude-code, run) on branch rf/CLAIM-12-see-claim-status.',
  );
  expect(handoffLineWords(line({ event: 'finished', commits: 3 }))).toContain('finished with 3 commits');
  expect(handoffLineWords(line({ event: 'finished', commits: 1 }))).toContain(
    'finished with 1 commit on branch',
  );
  expect(handoffLineWords(line({ event: 'failed', reason: 'the agent timed out' }))).toContain(
    'failed: the agent timed out',
  );
  expect(handoffLineWords(line({ event: 'discarded' }))).toContain('discarded');
  expect(handoffLineWords(line({ mode: 'paste', preset: 'paste' }))).toContain('prepared to paste');
});

test('the gate comment line is read as a comment for the hand-off gate, for no stage', () => {
  const text = handoffGateCommentLine({
    gate: { id: HANDOFF_GATE_ID, name: 'Hand-off before ready', reason: 'Not ready.' },
    comment: 'Going ahead: a spike to learn something.',
  });
  expect(text).toMatch(/^Gate comment \[handoff-unready\] on the hand-off to an agent: /);
  expect(readGateComment(text)).toEqual({ gate: HANDOFF_GATE_ID, followUp: false, stage: null });
});
