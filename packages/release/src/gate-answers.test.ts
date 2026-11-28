import { InMemoryTracker, InMemoryTrackerWriter, sampleData } from '@rangefinder-dev/adapter-memory';
import { GATE_ANSWER_MARKER, type GateAnswer, MAX_GATE_ANSWERS } from '@rangefinder-dev/core';
import { NoteUnreadableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { keepGateAnswer, readGateAnswers } from './gate-answers.js';

const actor = { id: 'u-1', name: 'Ana Lima', email: 'ana@example.test' };
const key = 'CLAIM-1';
const answer = (n: number, comment = `Comment ${n}.`): GateAnswer => ({
  act: { kind: 'flag-step', rung: 'everyone', at: `2026-11-20T10:${String(n).padStart(2, '0')}:00.000Z` },
  gates: ['expectation-before-on'],
  slices: [key],
  comment,
  by: 'Ana Lima',
  email: 'ana@example.test',
  at: `2026-11-20T10:${String(n).padStart(2, '0')}:00.000Z`,
});
function world() {
  const tracker = new InMemoryTracker(sampleData());
  const writer = new InMemoryTrackerWriter(tracker);
  return { tracker, writer, keeper: { tracker, writer } };
}

test('answers are added to, never edited: each is kept whole, in the order given, and the same one sent twice is one', async () => {
  const { tracker, keeper } = world();
  expect(await readGateAnswers(tracker, key)).toEqual({ answers: [], unreadable: false });
  const long = `${'Every word of it. '.repeat(55)}END`;
  expect(await keepGateAnswer(keeper, key, answer(1, long), actor)).toEqual({ letGo: 0 });
  await keepGateAnswer(keeper, key, answer(2), actor);
  await keepGateAnswer(keeper, key, answer(2), actor);
  const read = await readGateAnswers(tracker, key);
  expect(read.answers.map((one) => one.comment)).toEqual([long, 'Comment 2.']);
  // The part people read names the act of the newest and holds its words.
  const text = (await tracker.getNote(key, GATE_ANSWER_MARKER))?.text ?? '';
  expect(text.split('\n')[0]).toBe(
    'Gate answer for the flag step to on for everyone by Ana Lima on 2026-11-20.',
  );
  expect(text).toContain('1 earlier gate answer is kept in the line below');
});

test('past what a note keeps the oldest go, and how many went is answered and kept: never silently', async () => {
  const { tracker, keeper } = world();
  for (let n = 1; n <= MAX_GATE_ANSWERS; n += 1) await keepGateAnswer(keeper, key, answer(n), actor);
  expect(await keepGateAnswer(keeper, key, answer(MAX_GATE_ANSWERS + 1), actor)).toEqual({ letGo: 1 });
  const read = await readGateAnswers(tracker, key);
  expect(read.answers).toHaveLength(MAX_GATE_ANSWERS);
  expect(read.answers[0]?.comment).toBe('Comment 2.');
  expect(read.dropped).toBe(1);
});

test('a note of gate answers that cannot be read is said to be so, and is never written over', async () => {
  const { tracker, writer, keeper } = world();
  await writer.upsertNote(key, { marker: GATE_ANSWER_MARKER, text: 'Typed over by somebody.', actor });
  const before = (await tracker.getNote(key, GATE_ANSWER_MARKER))?.text;
  expect((await readGateAnswers(tracker, key)).unreadable).toBe(true);
  await expect(keepGateAnswer(keeper, key, answer(1), actor)).rejects.toBeInstanceOf(NoteUnreadableError);
  expect((await tracker.getNote(key, GATE_ANSWER_MARKER))?.text).toBe(before);
  // One of a newer version is the same: a field this version does not know.
  await writer.upsertNote(key, {
    marker: GATE_ANSWER_MARKER,
    text: `Newer.\n${JSON.stringify({ version: 2, sliceKey: key, answers: [], more: true })}`,
    actor,
  });
  await expect(keepGateAnswer(keeper, key, answer(1), actor)).rejects.toBeInstanceOf(NoteUnreadableError);
});

test('a slice that is not there holds none, and nothing is kept for it', async () => {
  const { keeper } = world();
  expect(await keepGateAnswer(keeper, 'CLAIM-9999', answer(1), actor)).toBeNull();
});
