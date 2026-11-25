import { InMemoryTracker, InMemoryTrackerWriter, sampleData } from '@rangefinder-dev/adapter-memory';
import {
  type Evidence,
  MAX_EVIDENCE_HISTORY,
  makeExample,
  mergeEvidence,
  type ReleaseDecision,
} from '@rangefinder-dev/core';
import { MAX_NOTE_CHARS, StructuredNoteTooLongError, structuredNoteText } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import {
  addEvidence,
  keepDecision,
  PROOF_MARKER,
  RELEASE_DECISION_MARKER,
  readDecisions,
  readEvidence,
} from './keeping.js';

const actor = { id: 'u-1', name: 'Ana Lima', email: 'ana@example.test' };
const e1 = makeExample('CLAIM-1-E1', 'a policy holder', 'they submit a claim', 'it is recorded');
const entry = (over: Partial<Evidence> = {}): Evidence => ({
  exampleId: e1.id,
  exampleHash: e1.hash,
  result: 'passed',
  kind: 'person',
  environment: 'pre-production',
  flag: 'on',
  at: '2026-11-20T10:00:00.000Z',
  by: 'Zoë O’Neil <b>',
  note: 'Checked by hand.\nSecond line \u0085 with "quotes" and a tab\t.',
  ...over,
});
const make = () => {
  const tracker = new InMemoryTracker(sampleData(new Date('2026-11-25T00:00:00.000Z')));
  return { tracker, writer: new InMemoryTrackerWriter(tracker) };
};
const sliceKey = async (tracker: InMemoryTracker) => (await tracker.listSlices({})).slices[0]?.key ?? '';

test('evidence kept on a slice reads back exactly as it was kept', async () => {
  const { tracker, writer } = make();
  const key = await sliceKey(tracker);
  const kept = await addEvidence({ tracker, writer }, key, { entries: [entry()] }, actor);
  expect(kept?.entries).toEqual([entry()]);
  expect(await readEvidence(tracker, key)).toEqual(kept);
  // One note, replaced in place, and it says in words what it is.
  await addEvidence({ tracker, writer }, key, { entries: [entry({ environment: 'test' })] }, actor);
  const notes = writer.notes(key).filter((note) => note.marker === PROOF_MARKER);
  expect(notes).toHaveLength(1);
  expect(notes[0]?.text.split('\n')[0]).toMatch(/^Proof for /);
  expect((await readEvidence(tracker, key))?.entries).toHaveLength(2);
});

test('a slice that is not there keeps nothing, and reads as nothing', async () => {
  const { tracker, writer } = make();
  expect(await addEvidence({ tracker, writer }, 'NOPE-1', { entries: [entry()] }, actor)).toBeNull();
  expect(await readEvidence(tracker, 'NOPE-1')).toBeNull();
});

test('a note that is not evidence, or is evidence for another slice, is ignored', async () => {
  const { tracker, writer } = make();
  const key = await sliceKey(tracker);
  const other = mergeEvidence(null, 'OTHER-9', { entries: [entry()] });
  for (const text of [
    'Somebody typed over this note.',
    structuredNoteText('Proof', other),
    structuredNoteText('Proof', {
      version: 2,
      sliceKey: key,
      entries: [],
      system: [],
      history: [],
      runs: [],
    }),
    structuredNoteText('Proof', {
      version: 1,
      sliceKey: key,
      entries: [{ ...entry(), kind: 'automated' }],
      system: [],
      history: [],
      runs: [],
    }),
    structuredNoteText('Proof', {
      version: 1,
      sliceKey: key,
      entries: [],
      system: [],
      history: [],
      runs: [],
      extra: true,
    }),
  ]) {
    await writer.upsertNote(key, { marker: PROOF_MARKER, text, actor });
    expect(await readEvidence(tracker, key)).toBeNull();
  }
});

test('history gives way when the note is full; evidence in force is never cut: it is refused', async () => {
  const { tracker, writer } = make();
  const key = await sliceKey(tracker);
  const long = 'n'.repeat(480);
  // Enough superseded evidence to overflow the note: the oldest history goes, and the rest is whole.
  for (let i = 0; i < MAX_EVIDENCE_HISTORY + 5; i += 1) {
    await addEvidence(
      { tracker, writer },
      key,
      { entries: [entry({ note: `${long}${i}`, at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString() })] },
      actor,
    );
  }
  const kept = await readEvidence(tracker, key);
  expect(kept?.entries).toHaveLength(1);
  expect(kept?.history.length).toBeGreaterThan(0);
  expect(kept?.history.length).toBeLessThan(MAX_EVIDENCE_HISTORY);
  const text = writer.notes(key).find((note) => note.marker === PROOF_MARKER)?.text ?? '';
  expect(text.length).toBeLessThanOrEqual(MAX_NOTE_CHARS);

  // Evidence in force that cannot fit: nothing is written, and what was there stays.
  const many = Array.from({ length: 80 }, (_, i) => entry({ exampleId: `CLAIM-1-E${i + 2}`, note: long }));
  await expect(addEvidence({ tracker, writer }, key, { entries: many }, actor)).rejects.toBeInstanceOf(
    StructuredNoteTooLongError,
  );
  expect(await readEvidence(tracker, key)).toEqual(kept);
});

const decision = (over: Partial<ReleaseDecision> = {}): ReleaseDecision => ({
  release: '2026.11 Claims',
  versionId: 'v-2026-11',
  decision: 'release',
  reason: 'Proved, and the pilot ran clean.',
  by: 'Ana Lima',
  email: 'ana@example.test',
  at: '2026-11-24T10:00:00.000Z',
  packHash: 'a'.repeat(64),
  tickets: ['CLAIM-1', 'CLAIM-2'],
  ...over,
});

test('a decision is kept per release, the newest for each, and reads back as kept', async () => {
  const { tracker, writer } = make();
  const key = await sliceKey(tracker);
  expect(await readDecisions(tracker, key)).toEqual([]);
  await keepDecision({ tracker, writer }, key, decision(), actor);
  await keepDecision(
    { tracker, writer },
    key,
    decision({ versionId: 'v-2026-12', release: '2026.12' }),
    actor,
  );
  const second = decision({
    decision: 'do-not-release',
    at: '2026-11-25T10:00:00.000Z',
    reason: 'A defect came in.',
  });
  await keepDecision({ tracker, writer }, key, second, actor);
  const kept = await readDecisions(tracker, key);
  expect(kept).toHaveLength(2);
  expect(kept.find((d) => d.versionId === 'v-2026-11')).toEqual(second);
  expect(writer.notes(key).filter((note) => note.marker === RELEASE_DECISION_MARKER)).toHaveLength(1);
  // Only the last few releases are kept: the oldest decision goes.
  for (let i = 0; i < 6; i += 1) {
    await keepDecision(
      { tracker, writer },
      key,
      decision({ versionId: `v-${i}`, at: `2026-12-0${i + 1}T10:00:00.000Z` }),
      actor,
    );
  }
  expect(await readDecisions(tracker, key)).toHaveLength(5);
  expect((await readDecisions(tracker, key)).some((d) => d.versionId === 'v-2026-12')).toBe(false);
});

test('a decision note someone has typed over, or for another slice, holds no decision', async () => {
  const { tracker, writer } = make();
  const key = await sliceKey(tracker);
  await writer.upsertNote(key, {
    marker: RELEASE_DECISION_MARKER,
    text: structuredNoteText('Decisions', { version: 1, sliceKey: 'OTHER-1', decisions: [decision()] }),
    actor,
  });
  expect(await readDecisions(tracker, key)).toEqual([]);
  await writer.upsertNote(key, {
    marker: RELEASE_DECISION_MARKER,
    text: 'Release approved by the CEO',
    actor,
  });
  expect(await readDecisions(tracker, key)).toEqual([]);
});
