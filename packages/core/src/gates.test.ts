import { describe, expect, it, test } from 'vitest';
import { type GateAnswer, placeFlagAnswers } from './gate-answer.js';
import {
  BrokenGateSchema,
  commentCounts,
  gateCommentLine,
  gateCommentsByWeek,
  healthNotAskedLine,
  isFlagStepComment,
  isReleaseDecisionComment,
  MAX_GATE_COMMENT,
  MOVE_PHRASES,
  MOVE_REFUSALS,
  MoveRefusedResponseSchema,
  MoveResponseSchema,
  readGateComment,
  releaseDecisionGateCommentLine,
  type Stage,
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
    toStage: 'planning',
    comment: 'The customer call is tomorrow: we start now.',
  });

  it('says the gate, the move, the reason and the words, and is read back as that gate', () => {
    expect(line).toBe(
      'Gate comment [ready-conditions] on the move to Planning: There is no specification yet. Comment: The customer call is tomorrow: we start now.',
    );
    expect(readGateComment(line)).toEqual({ gate: 'ready-conditions', followUp: false, stage: 'planning' });
  });

  it('still reads a line stored before Planning, which says Ready, as that gate and as the move into Planning', () => {
    const stored =
      'Gate comment [ready-conditions] on the move to Ready: There is no specification yet. Comment: The customer call is tomorrow.';
    expect(readGateComment(stored)).toEqual({ gate: 'ready-conditions', followUp: false, stage: 'planning' });
  });

  it('says so when only part of the move was made', () => {
    const partly = gateCommentLine({
      gate: { id: 'column-limit', name: 'Column limit', reason: 'In build already holds 4 of 4 tasks.' },
      toStage: 'in-build',
      comment: 'why',
      partly: true,
    });
    expect(partly).toContain('on the move to In build (only part of it was made):');
    expect(readGateComment(partly)).toEqual({ gate: 'column-limit', followUp: false, stage: 'in-build' });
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

describe('fix pass: comments nobody can see, and which move a line is for', () => {
  it('a comment of only blank or invisible code points does not count', () => {
    for (const blank of [
      'ㅤ', // Hangul filler
      'ᅟᅠﾠ', // Hangul choseong, jungseong and halfwidth fillers
      '⠀', // Braille blank
      '️︀', // variation selectors
      '\u{e0100}', // a variation selector supplement
      '͏', // combining grapheme joiner
      '­؜᠎⁠⁤﻿', // soft hyphen and other ignorables
      '\u{e0020}\u{e007f}', // tags
      ' ㅤ⠀️\n',
    ]) {
      expect(commentCounts(blank)).toBe(false);
    }
    expect(commentCounts('ㅤa')).toBe(true);
    expect(commentCounts('⠀ ok')).toBe(true);
    expect(commentCounts('\u{1f44d}️')).toBe(true);
    expect(commentCounts('한')).toBe(true);
  });

  it('a line says which stage its move was to, and that is read back', () => {
    const line = gateCommentLine({
      gate: { id: 'column-limit', name: 'Column limit', reason: 'r.' },
      toStage: 'in-testing',
      comment: 'c',
    });
    expect(readGateComment(line)).toEqual({ gate: 'column-limit', followUp: false, stage: 'in-testing' });
    const partly = gateCommentLine({
      gate: { id: 'ready-conditions', name: 'Ready conditions', reason: 'r.' },
      toStage: 'planning',
      comment: 'c',
      partly: true,
    });
    expect(readGateComment(partly)?.stage).toBe('planning');
    expect(
      readGateComment('Gate comment [column-limit] on the move to Nowhere: r. Comment: c')?.stage,
    ).toBeNull();
  });
});

describe('second fix pass', () => {
  it('a comment of only combining marks is not one anybody can see', () => {
    expect(commentCounts('\u0301')).toBe(false);
    expect(commentCounts(' \u0301\u0308\u20dd ')).toBe(false);
    expect(commentCounts('e\u0301')).toBe(true);
  });
});

describe('health signals before release: what the gate log says', () => {
  it('a spike or enabling work moved to Released is not asked: one fixed line says so and why', () => {
    expect(healthNotAskedLine('spike')).toBe(
      'Health signals not asked on the move to Released: this is a spike, and a spike is not held to them.',
    );
    expect(healthNotAskedLine('enabling')).toBe(
      'Health signals not asked on the move to Released: this is enabling work, and enabling work is not held to them.',
    );
    // Not a gate comment: nobody was asked, and none is counted.
    expect(readGateComment(healthNotAskedLine('spike'))).toBeNull();
  });

  it('a comment given with a release decision leaves a pointer in the gate log, never the words cut: the decision note holds them whole', () => {
    const line = releaseDecisionGateCommentLine({
      gate: {
        id: 'health-signals-before-release',
        name: 'Released without health signals',
        reason: 'No health\nsignal.',
      },
      release: 'Claims 1.4',
    });
    expect(line).toBe(
      'Gate comment [health-signals-before-release] on the release decision for Claims 1.4: No health signal. Comment: see the gate answer for the release decision for Claims 1.4 on this ticket, which holds it in full.',
    );
    expect(readGateComment(line)).toEqual({
      gate: 'health-signals-before-release',
      followUp: false,
      stage: null,
    });
    expect(isReleaseDecisionComment(line)).toBe(true);
    expect(isFlagStepComment(line)).toBe(false);
    expect(isReleaseDecisionComment('Gate comment [column-limit] on the move to Ready: x Comment: y')).toBe(
      false,
    );
    // A release's name is the tracker's: whatever it holds, the line is one line and still read.
    const odd = releaseDecisionGateCommentLine({
      gate: { id: 'health-signals-before-release', name: 'n', reason: 'r' },
      release: 'v2: the\nbig one [final] '.padEnd(200, 'x'),
    });
    expect(odd).not.toContain('\n');
    expect(odd.length).toBeLessThanOrEqual(300);
    expect(readGateComment(odd)?.gate).toBe('health-signals-before-release');
    expect(
      gateCommentsByWeek([{ at: '2026-11-24T10:00:00.000Z', what: line }], {
        since: new Date('2026-11-23T00:00:00.000Z'),
        until: new Date('2026-11-27T00:00:00.000Z'),
      }),
    ).toEqual([{ week: '2026-11-23', counts: { 'health-signals-before-release': 1 } }]);
  });
});

it('a flag-step answer stands with its own step, or is taken up once by the same person’s next step onto the same rung; another rung or another person leaves it unrecorded', () => {
  const answer = (at: string, by = 'Ana'): GateAnswer => ({
    act: { kind: 'flag-step', rung: 'everyone', at },
    gates: ['expectation-before-on'],
    slices: ['A-1'],
    comment: 'Why.',
    by,
    email: 'ana@example.com',
    at,
  });
  const T1 = '2026-11-01T10:00:00.000Z';
  const T2 = '2026-11-02T10:00:00.000Z';
  const T3 = '2026-11-03T10:00:00.000Z';
  const one = answer(T1);
  expect(placeFlagAnswers([one], [{ rung: 'everyone', at: T1, by: 'Ana' }])).toEqual([
    { answer: one, step: { rung: 'everyone', at: T1 }, exact: true },
  ]);
  // No step at all, a step onto another rung, and a step by somebody else: not recorded.
  expect(placeFlagAnswers([one], [])[0]?.step).toBeNull();
  expect(placeFlagAnswers([one], [{ rung: 'group', at: T2, by: 'Ana' }])[0]?.step).toBeNull();
  expect(placeFlagAnswers([one], [{ rung: 'everyone', at: T2, by: 'Ben' }])[0]?.step).toBeNull();
  // The same person's next such step takes it up, and only the first does.
  const steps = [
    { rung: 'everyone', at: T2, by: 'Ana' },
    { rung: 'everyone', at: T3, by: 'Ana' },
  ];
  expect(placeFlagAnswers([one], steps)).toEqual([
    { answer: one, step: { rung: 'everyone', at: T2 }, exact: false },
  ]);
  // The retry carried a comment of its own: the earlier answer is superseded by it, and never
  // answers the step after (the review's sequence). A gate is never skipped.
  const two = answer(T2);
  const placed = placeFlagAnswers([one, two], steps);
  expect(placed.map((each) => each.step?.at ?? null)).toEqual([null, T2]);
  expect(placed[0]).toMatchObject({ spent: 'superseded', spentBy: { rung: 'everyone', at: T2 } });
  // Any other step recorded since (another rung, another person): the answer has lapsed.
  const lapsed = placeFlagAnswers(
    [one],
    [
      { rung: 'group', at: T2, by: 'Ana' },
      { rung: 'everyone', at: T3, by: 'Ana' },
    ],
  );
  expect(lapsed[0]).toMatchObject({ step: null, spent: 'lapsed' });
  // With no step since, it is still to be taken up: not spent.
  expect(placeFlagAnswers([one], [])[0]?.spent).toBeUndefined();
});

it('two refused tries leave two answers: only the later one may be taken up, and the earlier says that, never that the retry had a comment of its own', () => {
  const answer = (at: string): GateAnswer => ({
    act: { kind: 'flag-step', rung: 'everyone', at },
    gates: ['expectation-before-on'],
    slices: ['A-1'],
    comment: `Why at ${at}.`,
    by: 'Ana',
    email: 'ana@example.com',
    at,
  });
  const T1 = '2026-11-01T10:00:00.000Z';
  const T2 = '2026-11-02T10:00:00.000Z';
  const T3 = '2026-11-03T10:00:00.000Z';
  const [one, two] = [answer(T1), answer(T2)];
  // Both refused, no step yet: the later answer waits for the retry; the earlier is replaced by it.
  const waiting = placeFlagAnswers([one, two], []);
  expect(waiting[0]).toEqual({ answer: one, step: null, exact: false, spent: 'replaced', replacedBy: T2 });
  expect(waiting[1]).toEqual({ answer: two, step: null, exact: false });
  // The retry with no comment takes the LATER answer up. The earlier one was not superseded by
  // a comment of the retry's own: it was replaced by the later answer, which the retry took up.
  const taken = placeFlagAnswers([one, two], [{ rung: 'everyone', at: T3, by: 'Ana' }]);
  expect(taken[1]).toEqual({ answer: two, step: { rung: 'everyone', at: T3 }, exact: false });
  expect(taken[0]).toEqual({
    answer: one,
    step: null,
    exact: false,
    spent: 'replaced',
    replacedBy: T2,
    spentBy: { rung: 'everyone', at: T3 },
  });
  // Another person's answer for the same rung replaces nobody's.
  const other = { ...answer(T2), by: 'Ben', email: 'ben@example.com' };
  expect(placeFlagAnswers([one, other], []).map((each) => each.spent)).toEqual([undefined, undefined]);
});

describe('gate-log lines written before the stages were renamed', () => {
  // Every name the gate log has ever said for a stage: the log is kept on tickets and never rewritten.
  const WRITTEN_BEFORE: Array<[string, Stage]> = [
    ['Backlog', 'backlog'],
    ['Proposed', 'proposed'],
    ['Being shaped', 'being-sliced'],
    ['Being sliced', 'being-sliced'],
    ['Selected', 'being-sliced'],
    ['Sliced', 'sliced'],
    ['Committed', 'committed'],
    // A stored line that says Ready is for the move into Planning: the gate it answers is still asked.
    ['Ready', 'planning'],
    ['Specifying', 'specifying'],
    ['Planning', 'planning'],
    ['In build', 'in-build'],
    ['In review', 'in-review'],
    ['Handover', 'handover'],
    ['In testing', 'in-testing'],
    ['Ready for release', 'proved'],
    // The wait for a deployment is outside the team's clock, so this stage reads as Proved too.
    ['In release testing', 'proved'],
    ['Proved', 'proved'],
    ['Deployed', 'deployed'],
    ['Released', 'released'],
    ['Closed', 'closed'],
  ];
  test.each(WRITTEN_BEFORE)('a line "on the move to %s" still reads as %s', (name, stage) => {
    const line = `Gate comment [column-limit] on the move to ${name}: It holds 4 of 4. Comment: because`;
    expect(readGateComment(line)).toEqual({ gate: 'column-limit', followUp: false, stage });
    const partly = `Gate comment [column-limit] on the move to ${name} (only part of it was made): x Comment: y`;
    expect(readGateComment(partly)?.stage).toBe(stage);
  });
});
