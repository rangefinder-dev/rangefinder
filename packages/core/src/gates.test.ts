import { describe, expect, it } from 'vitest';
import {
  BrokenGateSchema,
  commentCounts,
  gateCommentLine,
  gateCommentsByWeek,
  MAX_GATE_COMMENT,
  MOVE_PHRASES,
  MOVE_REFUSALS,
  MoveRefusedResponseSchema,
  MoveResponseSchema,
  readGateComment,
} from './index.js';

describe('a gate asks for a comment', () => {
  it('has a word and a phrase of its own, which says the move goes ahead with the comment', () => {
    expect(MOVE_REFUSALS).toContain('comment_needed');
    expect(MOVE_PHRASES.comment_needed).toMatch(/comment/);
    expect(MOVE_PHRASES.comment_needed).toMatch(/goes ahead/);
    expect(MOVE_PHRASES.comment_needed).not.toMatch(/—/);
  });

  it('an answer that asks names each gate broken, with its reason', () => {
    const gate = { id: 'column-limit', name: 'Column limit', reason: 'Ready already holds 6 of 6 slices.' };
    expect(BrokenGateSchema.parse(gate)).toEqual(gate);
    const said = MoveRefusedResponseSchema.parse({ error: 'comment_needed', message: 'x', gates: [gate] });
    expect(said.gates).toEqual([gate]);
    // An answer from before there were gates still reads, with none.
    expect(MoveRefusedResponseSchema.parse({ error: 'no_such_move', message: 'x' }).gates).toEqual([]);
    expect(BrokenGateSchema.safeParse({ ...gate, id: 'Not An Id' }).success).toBe(false);
  });

  it('a move that was made says what was written beside it, or nothing', () => {
    expect(MoveResponseSchema.parse({ now: null }).beside).toEqual([]);
    expect(MoveResponseSchema.parse({ now: null, beside: ['The comment was not written.'] }).beside).toEqual([
      'The comment was not written.',
    ]);
  });

  it('only a comment with something in it counts, and nothing else is asked of it', () => {
    expect(commentCounts(undefined)).toBe(false);
    expect(commentCounts('')).toBe(false);
    expect(commentCounts(' \n\t ​ ')).toBe(false);
    expect(commentCounts('.')).toBe(true);
    expect(commentCounts('x'.repeat(MAX_GATE_COMMENT))).toBe(true);
  });
});

describe('the line a gate comment leaves in the gate log', () => {
  const line = gateCommentLine({
    gate: { id: 'ready-conditions', name: 'Ready conditions', reason: 'There is no specification yet.' },
    toStage: 'ready',
    comment: 'The customer call is tomorrow: we start now.',
  });

  it('says the gate, the move, the reason and the words, and is read back as that gate', () => {
    expect(line).toBe(
      'Gate comment [ready-conditions] on the move to Ready: There is no specification yet. Comment: The customer call is tomorrow: we start now.',
    );
    expect(readGateComment(line)).toEqual({ gate: 'ready-conditions', followUp: false });
  });

  it('says so when only part of the move was made', () => {
    const partly = gateCommentLine({
      gate: { id: 'column-limit', name: 'Column limit', reason: 'In build already holds 4 of 4 tasks.' },
      toStage: 'in-build',
      comment: 'why',
      partly: true,
    });
    expect(partly).toContain('on the move to In build (only part of it was made):');
    expect(readGateComment(partly)).toEqual({ gate: 'column-limit', followUp: false });
  });

  it('keeps the gate and the reason when the words are long, and stays within one line of the log', () => {
    const long = gateCommentLine({
      gate: { id: 'column-limit', name: 'Column limit', reason: `${'r'.repeat(400)}.` },
      toStage: 'in-build',
      comment: 'w'.repeat(1000),
    });
    expect(long.length).toBeLessThanOrEqual(300);
    expect(long).toContain(' Comment: w');
    expect(readGateComment(long)?.gate).toBe('column-limit');
  });

  it('a line that is not a gate comment is not one', () => {
    expect(readGateComment('Plan approved')).toBeNull();
    expect(readGateComment('Gate comment [Not An Id] on the move')).toBeNull();
  });
});

describe('gate comments counted by week', () => {
  const entry = (at: string, by: string, gate: string) => ({
    at,
    by,
    what: `Gate comment [${gate}] on the move to Ready: r. Comment: c`,
  });

  it('counts by gate in weeks that start on Monday, UTC, and holds no name', () => {
    const weeks = gateCommentsByWeek(
      [
        // Monday 23 November 2026 and the Sunday that ends its week.
        entry('2026-11-23T00:00:00.000Z', 'Ada Lovelace', 'ready-conditions'),
        entry('2026-11-29T23:59:00.000Z', 'Bob Reader', 'ready-conditions'),
        entry('2026-11-25T10:00:00.000Z', 'Ada Lovelace', 'column-limit'),
        // The week before.
        entry('2026-11-22T23:59:00.000Z', 'Ada Lovelace', 'column-limit'),
        { at: '2026-11-24T10:00:00.000Z', by: 'Ada Lovelace', what: 'Plan approved' },
      ],
      { since: new Date('2026-11-16T00:00:00.000Z'), until: new Date('2026-11-30T00:00:00.000Z') },
    );
    expect(weeks).toEqual([
      { week: '2026-11-16', counts: { 'column-limit': 1 } },
      { week: '2026-11-23', counts: { 'column-limit': 1, 'ready-conditions': 2 } },
    ]);
    expect(JSON.stringify(weeks)).not.toMatch(/Ada|Bob|Lovelace|Reader/);
  });

  it('a week with none is there with nothing in it, and what is outside the weeks asked for is left out', () => {
    const weeks = gateCommentsByWeek([entry('2026-11-01T10:00:00.000Z', 'Ada', 'column-limit')], {
      since: new Date('2026-11-16T00:00:00.000Z'),
      until: new Date('2026-11-30T00:00:00.000Z'),
    });
    expect(weeks).toEqual([
      { week: '2026-11-16', counts: {} },
      { week: '2026-11-23', counts: {} },
    ]);
  });
});
