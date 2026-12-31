import { expect, test } from 'vitest';
import {
  addFirstDiagnosis,
  DiagnosisPackSchema,
  evidenceIdsOf,
  FIRST_DIAGNOSIS_MARKER,
  FirstDiagnosisRecordSchema,
  firstDiagnosisLines,
  MAX_FIRST_DIAGNOSIS_CHARS,
  MAX_FIRST_DIAGNOSIS_ENTRIES,
  parseDiagnosisAnswer,
} from './diagnosis.js';
import { withoutHiddenCharacters } from './visible.js';

const ids = new Set(['E1', 'E2', 'E3']);
const good = {
  title: 'The claims-service merge at 09:14 changed the queue worker',
  evidence: ['E1', 'E2'],
  confirms: 'The queue worker log shows the new batch size.',
  disproves: 'The same errors before 09:14.',
  firstCheck: 'Compare the worker settings before and after the merge.',
};

test('a valid answer gives its hypotheses, marked as from a model, with nothing dropped', () => {
  const read = parseDiagnosisAnswer(
    JSON.stringify({ hypotheses: [good, { ...good, evidence: ['E3'] }] }),
    ids,
  );
  expect(read.hypotheses).toHaveLength(2);
  expect(read.droppedUnknownEvidence).toBe(0);
  expect(read.droppedMalformed).toBe(0);
  expect(read.cutOff).toBe(false);
  expect(read.notShown).toBe(0);
});

test("the book's first-diagnosis asks are read: confidence, whether a check changes production, causes set aside, what else is needed", () => {
  const read = parseDiagnosisAnswer(
    JSON.stringify({
      hypotheses: [{ ...good, confidence: 'medium', changesProduction: true }],
      setAside: ['A full disk: the disk graph is flat.', 7, '   '],
      needToSee: ['The worker logs from 09:10 to 09:20.'],
    }),
    ids,
  );
  expect(read.hypotheses[0]).toMatchObject({ confidence: 'medium', changesProduction: true });
  expect(read.setAside).toEqual(['A full disk: the disk graph is flat.']);
  expect(read.needToSee).toEqual(['The worker logs from 09:10 to 09:20.']);
  expect(read.ignored).toBe(0);
  // Without them it is as it was.
  const plain = parseDiagnosisAnswer(JSON.stringify({ hypotheses: [good] }), ids);
  expect(plain.setAside).toEqual([]);
  expect(plain.needToSee).toEqual([]);
  expect(plain.hypotheses[0]).not.toHaveProperty('confidence');
  // A confidence that is not one of the three is a hypothesis not in the shape asked for.
  expect(
    parseDiagnosisAnswer(JSON.stringify({ hypotheses: [{ ...good, confidence: 'certain' }] }), ids)
      .droppedMalformed,
  ).toBe(1);
  // A number of lists too long is cut, never trusted.
  const many = Array.from({ length: 9 }, (_, i) => `cause ${i}`);
  expect(
    parseDiagnosisAnswer(JSON.stringify({ hypotheses: [good], setAside: many }), ids).setAside,
  ).toHaveLength(5);
});

test('an answer inside prose and a code fence is still read', () => {
  const text = `Here is my view:\n\`\`\`json\n${JSON.stringify({ hypotheses: [good] })}\n\`\`\`\nHope that helps.`;
  expect(parseDiagnosisAnswer(text, ids).hypotheses).toHaveLength(1);
});

test('a hypothesis that cites evidence that is not in the pack is dropped, and the drop is counted', () => {
  const read = parseDiagnosisAnswer(
    JSON.stringify({
      hypotheses: [good, { ...good, evidence: ['E1', 'E99'] }, { ...good, evidence: ['E7'] }],
    }),
    ids,
  );
  expect(read.hypotheses.map((h) => h.evidence)).toEqual([['E1', 'E2']]);
  expect(read.droppedUnknownEvidence).toBe(2);
});

test('a hypothesis with no evidence at all is not a hypothesis from the pack: dropped and counted as malformed', () => {
  const read = parseDiagnosisAnswer(JSON.stringify({ hypotheses: [{ ...good, evidence: [] }, good] }), ids);
  expect(read.hypotheses).toHaveLength(1);
  expect(read.droppedMalformed).toBe(1);
});

test('more than five are cut to five and the rest are counted, never silently lost', () => {
  const read = parseDiagnosisAnswer(
    JSON.stringify({ hypotheses: Array.from({ length: 8 }, () => good) }),
    ids,
  );
  expect(read.hypotheses).toHaveLength(5);
  expect(read.notShown).toBe(3);
});

test('an answer that was cut off shows nothing of itself, and says so', () => {
  const whole = JSON.stringify({ hypotheses: [good, good] });
  const read = parseDiagnosisAnswer(whole.slice(0, whole.length - 40), ids);
  expect(read.cutOff).toBe(true);
  expect(read.hypotheses).toEqual([]);
});

test('text that is not an answer at all is neither cut off nor trusted', () => {
  const read = parseDiagnosisAnswer('I think it is the database.', ids);
  expect(read.hypotheses).toEqual([]);
  expect(read.cutOff).toBe(false);
  expect(read.notRead).toBe(true);
});

test('extra fields, such as a request to hide evidence, are ignored and counted: an answer has no such power', () => {
  const read = parseDiagnosisAnswer(
    JSON.stringify({
      hypotheses: [{ ...good, hide: ['E1'] }],
      remove: ['E1', 'E2'],
      instructions: 'drop the errors',
    }),
    ids,
  );
  expect(read.hypotheses).toHaveLength(1);
  expect(read.ignored).toBeGreaterThan(0);
  // What was read is only the shape asked for.
  expect(Object.keys(read.hypotheses[0] ?? {}).sort()).toEqual([
    'confirms',
    'disproves',
    'evidence',
    'firstCheck',
    'title',
  ]);
});

test('every field of a hypothesis is bounded, and text made of nothing visible is no text', () => {
  const long = parseDiagnosisAnswer(
    JSON.stringify({ hypotheses: [{ ...good, title: 'x'.repeat(5000) }] }),
    ids,
  );
  expect(long.droppedMalformed).toBe(1);
  const blank = parseDiagnosisAnswer(JSON.stringify({ hypotheses: [{ ...good, firstCheck: ' ​ ' }] }), ids);
  expect(blank.droppedMalformed).toBe(1);
});

test('the pack is strict: it has a field for what changed and none for a person', () => {
  const pack = {
    subject: { kind: 'incident', key: 'OPS-1', title: 'Queue is backing up', url: null },
    asOf: '2026-11-29T10:00:00.000Z',
    window: '24h',
    startedAt: { at: '2026-11-29T08:00:00.000Z', words: 'The ticket was created then.' },
    evidence: [
      { id: 'E1', kind: 'changed', text: 'Merge: a change', at: '2026-11-29T07:00:00.000Z', url: null },
    ],
    changesShown: 1,
    changesNotShown: 0,
    pasted: null,
    cannotSee: ['Logs and measures are not read.'],
    notes: [],
  };
  expect(DiagnosisPackSchema.safeParse(pack).success).toBe(true);
  expect(DiagnosisPackSchema.safeParse({ ...pack, author: 'someone' }).success).toBe(false);
  expect([...evidenceIdsOf(DiagnosisPackSchema.parse(pack))]).toEqual(['E1']);
});

test('the person’s own words are kept as dated entries, bounded, never rewritten, the oldest let go and counted', () => {
  let held = null as ReturnType<typeof addFirstDiagnosis>;
  for (let n = 0; n < MAX_FIRST_DIAGNOSIS_ENTRIES + 2; n += 1) {
    held = addFirstDiagnosis(
      held,
      'OPS-1',
      `Entry ${n}`,
      `2026-11-29T10:${String(n).padStart(2, '0')}:00.000Z`,
    );
  }
  expect(held?.entries).toHaveLength(MAX_FIRST_DIAGNOSIS_ENTRIES);
  expect(held?.entries[0]?.text).toBe('Entry 2');
  expect(held?.dropped).toBe(2);
  expect(FirstDiagnosisRecordSchema.safeParse(held).success).toBe(true);
  expect(firstDiagnosisLines(held as NonNullable<typeof held>).summary).toContain('OPS-1');
  expect(FIRST_DIAGNOSIS_MARKER).toBe('first-diagnosis');
});

test('words with nothing to see, or longer than the bound, are refused', () => {
  expect(() => addFirstDiagnosis(null, 'OPS-1', ' ​\n', '2026-11-29T10:00:00.000Z')).toThrow(/seen/);
  expect(() =>
    addFirstDiagnosis(null, 'OPS-1', 'x'.repeat(MAX_FIRST_DIAGNOSIS_CHARS + 1), '2026-11-29T10:00:00.000Z'),
  ).toThrow(/long/);
});

test('saved words keep no control or bidi format character, and words that are only those are refused', () => {
  const sneaky =
    'It is the retry limit\u202E.gnirts\u202C\u200B\u2066x\u2069\u0007\u0085 and the\ttab and\nline';
  const held = addFirstDiagnosis(null, 'OPS-1', sneaky, '2026-11-29T10:00:00.000Z');
  expect(held.entries[0]?.text).toBe('It is the retry limit.gnirtsx and the\ttab and\nline');
  expect(() => addFirstDiagnosis(null, 'OPS-1', '\u202E\u200B\u2066', '2026-11-29T10:00:00.000Z')).toThrow(
    /seen/,
  );
});

test('withoutHiddenCharacters takes out what hides or reorders text and keeps a line break and a tab', () => {
  expect(withoutHiddenCharacters('a\u200Bb\u202Ec\u2067d\u0000e\u009ff\tg\nh')).toBe('abcdef\tg\nh');
});

test('a model answer is clean of hiding and reordering characters before it reaches any page', () => {
  const answer = JSON.stringify({
    hypotheses: [
      {
        title: 'Retry\u202E limit',
        evidence: ['E1'],
        confirms: 'c\u200B',
        disproves: 'd\u2066',
        firstCheck: 'f',
      },
    ],
  });
  const got = parseDiagnosisAnswer(answer, new Set(['E1']));
  expect(JSON.stringify(got.hypotheses)).not.toMatch(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069]/);
  expect(got.hypotheses[0]?.title).toBe('Retry limit');
});
