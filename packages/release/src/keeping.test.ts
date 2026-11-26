import { InMemoryTracker, InMemoryTrackerWriter, sampleData } from '@rangefinder-dev/adapter-memory';
import {
  type Evidence,
  type EvidenceRun,
  MAX_EVIDENCE_HISTORY,
  makeExample,
  type ReleaseDecision,
  type SystemProof,
} from '@rangefinder-dev/core';
import {
  MAX_NOTE_CHARS,
  NoteNotKeptError,
  NoteUnreadableError,
  structuredNoteText,
} from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import {
  addEvidence,
  confirmWording,
  DecisionNoteFullError,
  EvidenceNoteFullError,
  keepDecision,
  proofMarker,
  RELEASE_DECISION_MARKER,
  readDecisions,
  readEvidence,
} from './keeping.js';

const actor = { id: 'u-1', name: 'Ana Lima', email: 'ana@example.test' };
const NOW = new Date('2026-11-25T00:00:00.000Z');
const ENVS = ['test', 'pre-production', 'production'];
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
const run = (over: Partial<Evidence> = {}): Evidence =>
  entry({ kind: 'automated', by: undefined, note: undefined, commit: 'abcdef1', ...over });
const make = () => {
  const tracker = new InMemoryTracker(sampleData(NOW));
  return { tracker, writer: new InMemoryTrackerWriter(tracker), key: 'CLAIM-2' };
};
const read = async (tracker: InMemoryTracker, key: string) => readEvidence(tracker, key, ENVS, NOW);
const add = (at: ReturnType<typeof make>, environment: string, incoming: Parameters<typeof addEvidence>[3]) =>
  addEvidence({ tracker: at.tracker, writer: at.writer }, at.key, environment, incoming, actor);

test('evidence is kept one note to an environment, and reads back exactly as it was kept', async () => {
  const at = make();
  const kept = await add(at, 'pre-production', { entries: [entry()] });
  expect(kept?.entries).toEqual([entry()]);
  await add(at, 'test', { entries: [run({ environment: 'test' })] });
  const notes = at.writer
    .notes(at.key)
    .map((note) => note.marker)
    .sort();
  expect(notes).toEqual([proofMarker('pre-production'), proofMarker('test')]);
  expect(at.writer.notes(at.key)[0]?.text.split('\n')[0]).toMatch(/^Proof for CLAIM-2 in pre-production/);
  const all = await read(at.tracker, at.key);
  expect(all.unreadable).toEqual([]);
  // In the order of the environments.
  expect(all.evidence?.entries).toEqual([run({ environment: 'test' }), entry()]);
  // What is of another environment is never put in a note.
  await expect(add(at, 'test', { entries: [entry()] })).rejects.toThrow(/environment/);
});

test('a slice that is not there keeps nothing, and reads as nothing', async () => {
  const at = { ...make(), key: 'NOPE-1' };
  expect(await add(at, 'test', { entries: [run({ environment: 'test' })] })).toBeNull();
  expect((await read(at.tracker, 'NOPE-1')).evidence).toBeNull();
});

test('a note that cannot be read is never treated as empty, and never written over', async () => {
  const at = make();
  const marker = proofMarker('pre-production');
  for (const text of [
    'Somebody typed over this note.',
    structuredNoteText('Proof', {
      version: 3,
      sliceKey: at.key,
      environment: 'pre-production',
      entries: [],
      system: [],
      history: [],
      runs: [],
      somethingNew: 1,
    }),
    structuredNoteText('Proof', {
      version: 2,
      sliceKey: 'OTHER-9',
      environment: 'pre-production',
      entries: [],
      system: [],
      history: [],
      runs: [],
    }),
    structuredNoteText('Proof', {
      version: 2,
      sliceKey: at.key,
      environment: 'test',
      entries: [],
      system: [],
      history: [],
      runs: [],
    }),
  ]) {
    await at.writer.upsertNote(at.key, { marker, text, actor });
    const all = await read(at.tracker, at.key);
    expect(all.unreadable).toEqual(['pre-production']);
    expect(all.evidence).toBeNull();
    await expect(add(at, 'pre-production', { entries: [entry()] })).rejects.toBeInstanceOf(
      NoteUnreadableError,
    );
    expect(at.writer.notes(at.key).find((note) => note.marker === marker)?.text).toBe(text);
  }
  // The other environments are not held up by it.
  expect((await add(at, 'test', { entries: [run({ environment: 'test' })] }))?.entries).toHaveLength(1);
});

test('when a note nears full the oldest history goes first; results in force are never dropped', async () => {
  const at = make();
  const long = 'n'.repeat(280);
  for (let i = 0; i < MAX_EVIDENCE_HISTORY + 60; i += 1) {
    await add(at, 'pre-production', {
      entries: [
        entry({
          note: `${long}${i}`,
          result: i % 2 ? 'failed' : 'passed',
          at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
        }),
      ],
    });
  }
  const kept = (await read(at.tracker, at.key)).evidence;
  expect(kept?.entries).toHaveLength(1);
  expect(kept?.history.length).toBeGreaterThan(0);
  expect(kept?.history.length).toBeLessThan(MAX_EVIDENCE_HISTORY);
  // The newest history is what stayed.
  expect(kept?.history.at(-1)?.note).toBe(`${long}${MAX_EVIDENCE_HISTORY + 58}`);
  const text =
    at.writer.notes(at.key).find((note) => note.marker === proofMarker('pre-production'))?.text ?? '';
  expect(text.length).toBeLessThanOrEqual(MAX_NOTE_CHARS);

  // Results in force that cannot fit: refused, saying exactly what to do, and what was there stays.
  const many = Array.from({ length: 120 }, (_, i) => entry({ exampleId: `CLAIM-1-E${i + 2}`, note: long }));
  const refused = await add(at, 'pre-production', { entries: many }).then(
    () => null,
    (error: unknown) => error,
  );
  expect(refused).toBeInstanceOf(EvidenceNoteFullError);
  expect((refused as Error).message).toMatch(
    /pre-production.*CLAIM-2.*Nothing was written.*delete Rangefinder's proof note for pre-production/s,
  );
  expect((await read(at.tracker, at.key)).evidence).toEqual(kept);
});

test('two writers at the same moment both end up kept: neither write is lost in silence', async () => {
  const at = make();
  const off: SystemProof = {
    environment: 'pre-production',
    flag: 'off',
    result: 'passed',
    kind: 'automated',
    at: '2026-11-20T10:00:01.000Z',
    commit: 'abcdef1',
    tests: 400,
    failed: 0,
    skipped: 0,
  };
  const theRun = (flag: 'on' | 'off'): EvidenceRun => ({
    at: `2026-11-20T10:00:0${flag === 'on' ? 0 : 1}.000Z`,
    environment: 'pre-production',
    flag,
    commit: 'abcdef1',
    tests: 400,
    tagged: 1,
    untagged: 399,
    failedUntagged: 0,
    skipped: 0,
    wholeSuite: true,
    unknown: [],
    oldWording: [],
  });
  await Promise.all([
    add(at, 'pre-production', { entries: [run()], run: theRun('on') }),
    add(at, 'pre-production', {
      entries: [run({ flag: 'off', result: 'failed', at: off.at })],
      system: [off],
      run: theRun('off'),
    }),
  ]);
  const kept = (await read(at.tracker, at.key)).evidence;
  expect(kept?.entries.map((e) => e.flag).sort()).toEqual(['off', 'on']);
  expect(kept?.system).toEqual([off]);
  expect(kept?.runs).toHaveLength(2);
});

test('a write that never stays written is an error, not a silent loss', async () => {
  const at = make();
  const upsert = at.writer.upsertNote.bind(at.writer);
  // Another writer replaces the note the moment it is written, every time.
  at.writer.upsertNote = async (key, input) => {
    await upsert(key, input);
    return upsert(key, {
      ...input,
      text: structuredNoteText('Proof', {
        version: 2,
        sliceKey: key,
        environment: 'pre-production',
        entries: [],
        system: [],
        history: [],
        runs: [],
      }),
    });
  };
  await expect(add(at, 'pre-production', { entries: [entry()] })).rejects.toBeInstanceOf(NoteNotKeptError);
});

test("a person confirms that a run's test still fits the reworded example: their act, in their name", async () => {
  const at = make();
  await add(at, 'pre-production', {
    entries: [run({ unconfirmed: true }), run({ flag: 'n/a', unconfirmed: true }), entry()],
  });
  const done = await confirmWording(
    { tracker: at.tracker, writer: at.writer },
    at.key,
    'pre-production',
    e1.id,
    e1.hash,
    actor,
    NOW,
  );
  expect(done).toBe(2);
  const kept = (await read(at.tracker, at.key)).evidence;
  expect(
    kept?.entries
      .filter((e) => e.kind === 'automated')
      .every((e) => e.confirmedBy === 'Ana Lima' && e.confirmedAt === NOW.toISOString()),
  ).toBe(true);
  expect(kept?.entries.find((e) => e.kind === 'person')?.confirmedBy).toBeUndefined();
  // Nothing to confirm: nothing is written, and that is said by the count.
  expect(
    await confirmWording(
      { tracker: at.tracker, writer: at.writer },
      at.key,
      'pre-production',
      e1.id,
      'ffffffffffff',
      actor,
      NOW,
    ),
  ).toBe(0);
});

test('a result dated in the future is left out of what is read, and counted', async () => {
  const at = make();
  await add(at, 'pre-production', { entries: [entry({ at: '2030-01-01T00:00:00.000Z' })] });
  const all = await read(at.tracker, at.key);
  expect(all.evidence?.entries).toEqual([]);
  expect(all.ignored).toBe(1);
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
  const { tracker, writer, key } = make();
  const keep = (d: ReleaseDecision) => keepDecision({ tracker, writer }, key, d, actor);
  expect(await readDecisions(tracker, key)).toEqual({ decisions: [], unreadable: false });
  await keep(decision());
  await keep(decision({ versionId: 'v-2026-12', release: '2026.12' }));
  const second = decision({
    decision: 'do-not-release',
    at: '2026-11-25T10:00:00.000Z',
    reason: 'A defect came in.',
  });
  await keep(second);
  const kept = (await readDecisions(tracker, key)).decisions;
  // The earlier decision for the release is still there, as it was made, and marked as replaced.
  expect(kept).toHaveLength(3);
  expect(kept.filter((d) => d.versionId === 'v-2026-11')).toEqual([
    { ...decision(), replaced: true },
    second,
  ]);
  expect(writer.notes(key).filter((note) => note.marker === RELEASE_DECISION_MARKER)).toHaveLength(1);
  // Another owner decides differently on the same release: both are kept.
  await keep(decision({ by: 'Bo Chen', email: 'bo@example.test', at: '2026-11-26T10:00:00.000Z' }));
  expect(
    (await readDecisions(tracker, key)).decisions.filter((d) => d.versionId === 'v-2026-11').map((d) => d.by),
  ).toEqual(['Ana Lima', 'Ana Lima', 'Bo Chen']);
  // Twenty are kept. Beyond that the oldest goes, the page is told how many have, and it is
  // never one made on the pack this decision is on.
  const D = 'd'.repeat(64);
  const E = 'e'.repeat(64);
  for (let i = 0; i < 20; i += 1) {
    const at = `2026-12-${String(i + 1).padStart(2, '0')}T10:00:00.000Z`;
    await keep(decision({ versionId: `v-${i}`, packHash: D, at }));
  }
  const full = await readDecisions(tracker, key);
  expect(full.decisions).toHaveLength(20);
  expect(full.dropped).toBe(4);
  expect(full.decisions.map((d) => d.versionId)).not.toContain('v-2026-11');
  for (let i = 0; i < 22; i += 1) {
    const one = { by: `Owner ${i}`, email: `o${i}@example.test`, at: '2027-01-02T10:00:00.000Z' };
    await keep(decision({ versionId: 'v-now', packHash: E, ...one }));
  }
  // More than twenty on the one pack in hand: none of them is let go to make the number.
  const many = await readDecisions(tracker, key);
  expect(many.decisions.filter((d) => d.packHash === E)).toHaveLength(22);
  expect(many.decisions.filter((d) => d.packHash !== E)).toHaveLength(0);
  expect(many.dropped).toBe(24);
});

test('the decision note never edits: deciding again writes a new entry, and the earlier one is kept as made and shown as replaced', async () => {
  const { tracker, writer, key } = make();
  const keep = (d: ReleaseDecision) => keepDecision({ tracker, writer }, key, d, actor);
  const first = decision();
  const other = decision({ by: 'Bo Chen', email: 'bo@example.test', at: '2026-11-24T11:00:00.000Z' });
  const second = decision({
    decision: 'do-not-release',
    at: '2026-11-25T10:00:00.000Z',
    reason: 'A defect.',
  });
  const third = decision({ at: '2026-11-26T10:00:00.000Z', reason: 'The defect is fixed.' });
  await keep(first);
  await keep(other);
  await keep(second);
  await keep(third);
  // Every entry, in the order it was made: nothing was changed but the mark, and nothing removed.
  expect((await readDecisions(tracker, key)).decisions).toEqual([
    { ...first, replaced: true },
    other,
    { ...second, replaced: true },
    third,
  ]);
  // The same decision kept twice (a write that is tried again) is one entry.
  await keep(third);
  expect((await readDecisions(tracker, key)).decisions).toHaveLength(4);
  // The note on the ticket holds them all, the replaced ones marked.
  const note = writer.notes(key).find((one) => one.marker === RELEASE_DECISION_MARKER)?.text ?? '';
  expect(note.match(/"replaced":true/g)).toHaveLength(2);
  expect(note).toContain('"reason":"Proved, and the pilot ran clean."');
});

test('deciding again and again on one pack never fails for want of room: the oldest replaced entries are let go, and counted', async () => {
  const { tracker, writer, key } = make();
  for (let i = 0; i < 30; i += 1) {
    const at = `2026-12-01T10:${String(i).padStart(2, '0')}:00.000Z`;
    await keepDecision({ tracker, writer }, key, decision({ at, reason: `Take ${i}` }), actor);
  }
  const read = await readDecisions(tracker, key);
  expect(read.decisions).toHaveLength(20);
  expect(read.dropped).toBe(10);
  // The one that stands is the newest, and it is never the one let go.
  expect(read.decisions.at(-1)).toMatchObject({ reason: 'Take 29' });
  expect(read.decisions.at(-1)).not.toHaveProperty('replaced');
  expect(read.decisions.slice(0, -1).every((d) => d.replaced === true)).toBe(true);
  expect(read.decisions[0]).toMatchObject({ reason: 'Take 10' });
});

test('a decision note that cannot be read is said to be unreadable, and is not written over', async () => {
  const { tracker, writer, key } = make();
  await writer.upsertNote(key, {
    marker: RELEASE_DECISION_MARKER,
    text: 'Release approved by the CEO',
    actor,
  });
  expect(await readDecisions(tracker, key)).toEqual({ decisions: [], unreadable: true });
  await expect(keepDecision({ tracker, writer }, key, decision(), actor)).rejects.toBeInstanceOf(
    NoteUnreadableError,
  );
  expect(writer.notes(key)[0]?.text).toBe('Release approved by the CEO');
});

/** Answers for `sliceKey` with what is kept on the story `on`, as a tracker showing several stories as one slice does. */
const asSlice = (tracker: InMemoryTracker, sliceKey: string, on: string, members: string[]) => ({
  getNote: async (key: string, marker: string) => {
    if (key !== sliceKey) return tracker.getNote(key, marker);
    const note = await tracker.getNote(on, marker);
    return note ? { ...note, stories: { on, members, also: [] } } : null;
  },
});

test('evidence and a decision recorded when the slice was shown under another of its stories still count', async () => {
  const at = make();
  await add(at, 'test', { entries: [run({ environment: 'test' })] });
  await keepDecision({ tracker: at.tracker, writer: at.writer }, at.key, decision(), actor);
  // CLAIM-2 led when they were kept; a story with a lower number leads now.
  const now = asSlice(at.tracker, 'CLAIM-1', 'CLAIM-2', ['CLAIM-1', 'CLAIM-2']);
  const evidence = await readEvidence(now, 'CLAIM-1', ENVS, NOW);
  expect(evidence.unreadable).toEqual([]);
  expect(evidence.evidence?.entries).toEqual([run({ environment: 'test' })]);
  expect(await readDecisions(now, 'CLAIM-1')).toMatchObject({ unreadable: false, decisions: [decision()] });
});

test('evidence and decisions on two stories of a slice are the union of both: nothing is left out because one is newer', async () => {
  const at = make();
  const other = { ...at, key: 'CLAIM-3' };
  await add(at, 'test', { entries: [run({ environment: 'test', exampleId: 'CLAIM-2-E1' })] });
  await add(other, 'test', {
    entries: [run({ environment: 'test', exampleId: 'CLAIM-2-E2', at: '2026-11-21T10:00:00.000Z' })],
  });
  await keepDecision(
    { tracker: at.tracker, writer: at.writer },
    'CLAIM-2',
    decision({ reason: 'First.' }),
    actor,
  );
  await keepDecision(
    { tracker: at.tracker, writer: at.writer },
    'CLAIM-3',
    decision({ reason: 'Second.', email: 'sam@example.test', at: '2026-11-25T10:00:00.000Z' }),
    actor,
  );
  // As a tracker that shows the two as one slice answers: the newest, and the other with it.
  const both = {
    getNote: async (_key: string, marker: string) => {
      const [newer, older] = [
        await at.tracker.getNote('CLAIM-3', marker),
        await at.tracker.getNote('CLAIM-2', marker),
      ];
      if (!newer || !older) return newer ?? older;
      return {
        ...newer,
        stories: {
          on: 'CLAIM-3',
          members: ['CLAIM-2', 'CLAIM-3'],
          also: ['CLAIM-2'],
          others: [{ on: 'CLAIM-2', text: older.text, by: older.by, at: null }],
        },
      };
    },
  };
  const evidence = await readEvidence(both, 'CLAIM-2', ENVS, NOW);
  expect(evidence.unreadable).toEqual([]);
  expect(evidence.evidence?.entries.map((entry) => entry.exampleId).sort()).toEqual([
    'CLAIM-2-E1',
    'CLAIM-2-E2',
  ]);
  expect((await readDecisions(both, 'CLAIM-2')).decisions.map((one) => one.reason)).toEqual([
    'First.',
    'Second.',
  ]);
});

test('one of several proof notes that cannot be read does not hide the others: the good one is read, the damaged one named with its story and spared by a write', async () => {
  const at = make();
  await add(at, 'test', { entries: [run({ environment: 'test' })] });
  const asked: Array<{ marker: string; union?: boolean | undefined; spare?: readonly string[] | undefined }> =
    [];
  const others = [{ on: 'CLAIM-3', id: 'typed-over', text: 'typed over', by: null, at: null }];
  const stories = { on: 'CLAIM-2', id: 'good', members: ['CLAIM-2', 'CLAIM-3'], also: ['CLAIM-3'] };
  const damaged = {
    getNote: async (_key: string, marker: string) => {
      const note = await at.tracker.getNote(at.key, marker);
      return note ? { ...note, stories: { ...stories, others } } : null;
    },
  };
  const read = await readEvidence(damaged, 'CLAIM-2', ENVS, NOW);
  expect(read.unreadable).toEqual([]);
  expect(read.evidence?.entries).toHaveLength(1);
  expect(read.damaged).toEqual([{ environment: 'test', on: 'CLAIM-3' }]);
  const writer = {
    upsertNote: async (key: string, note: Parameters<typeof at.writer.upsertNote>[1]) => {
      asked.push({ marker: note.marker, union: note.union, spare: note.spare });
      return at.writer.upsertNote(key, { marker: note.marker, text: note.text, actor: note.actor });
    },
  };
  await addEvidence(
    { tracker: damaged, writer },
    'CLAIM-2',
    'test',
    { entries: [run({ environment: 'test', exampleId: 'CLAIM-2-E2' })] },
    actor,
  );
  expect(asked).toEqual([{ marker: 'proof:test', union: true, spare: ['typed-over'] }]);
  // Every one of them damaged: the environment is unreadable, the story is named, nothing is written.
  const all = {
    getNote: async (_key: string, marker: string) =>
      (await at.tracker.getNote(at.key, marker))
        ? { text: 'typed over', by: null, stories: { ...stories, on: 'CLAIM-3', also: [] } }
        : null,
  };
  expect(await readEvidence(all, 'CLAIM-2', ENVS, NOW)).toMatchObject({
    evidence: null,
    unreadable: ['test'],
    unreadableOn: { test: 'CLAIM-3' },
  });
  const failed = await addEvidence(
    { tracker: all, writer: at.writer },
    'CLAIM-2',
    'test',
    { entries: [run({ environment: 'test' })] },
    actor,
  ).catch((error: unknown) => error);
  expect((failed as Error).message).toMatch(/The note is on CLAIM-3: repair it or remove it there/);
});

test('a full note lets go of replaced entries first, oldest first, and never a standing decision while a replaced one is held; it says which', async () => {
  const { tracker, writer, key } = make();
  // Fifteen standing decisions by fifteen owners, for earlier releases.
  const standingOnes: ReleaseDecision[] = [];
  for (let i = 0; i < 15; i += 1) {
    const one = decision({
      versionId: `v-old-${i}`,
      release: `2026.${i}`,
      by: `Owner ${i}`,
      email: `o${i}@example.test`,
      at: `2026-10-${String(i + 1).padStart(2, '0')}T10:00:00.000Z`,
      packHash: 'b'.repeat(64),
    });
    standingOnes.push(one);
    await keepDecision({ tracker, writer }, key, one, actor);
  }
  // Then one owner decides twelve times on the release in hand.
  const told: ReleaseDecision[][] = [];
  for (let i = 0; i < 12; i += 1) {
    const at = `2026-12-01T10:${String(i).padStart(2, '0')}:00.000Z`;
    await keepDecision({ tracker, writer }, key, decision({ at, reason: `Take ${i}` }), actor, {
      letGo: (gone) => told.push(gone),
    });
  }
  const read = await readDecisions(tracker, key);
  expect(read.decisions).toHaveLength(20);
  expect(read.dropped).toBe(7);
  // Every standing decision of the other owners is still there.
  expect(read.decisions.filter((d) => d.replaced !== true && d.versionId !== 'v-2026-11')).toEqual(
    standingOnes,
  );
  // What went was replaced, the oldest first, and each write said which.
  expect(read.decisions.filter((d) => d.versionId === 'v-2026-11').map((d) => d.reason)).toEqual([
    'Take 7',
    'Take 8',
    'Take 9',
    'Take 10',
    'Take 11',
  ]);
  expect(
    told.map((gone) => gone.map((d) => [d.by, d.release, d.at.slice(0, 16), d.replaced ?? false])),
  ).toEqual([
    ...Array.from({ length: 5 }, () => []),
    ...Array.from({ length: 7 }, (_, i) => [['Ana Lima', '2026.11 Claims', `2026-12-01T10:0${i}`, true]]),
  ]);
});

test('with nothing replaced to let go, the oldest standing decision of another pack goes, and is named', async () => {
  const { tracker, writer, key } = make();
  const told: ReleaseDecision[][] = [];
  for (let i = 0; i < 21; i += 1) {
    const one = decision({
      versionId: `v-${i}`,
      release: `R${i}`,
      by: `Owner ${i}`,
      email: `o${i}@example.test`,
      at: `2026-10-${String(i + 1).padStart(2, '0')}T10:00:00.000Z`,
      packHash: i === 20 ? 'c'.repeat(64) : 'b'.repeat(64),
    });
    await keepDecision({ tracker, writer }, key, one, actor, { letGo: (gone) => told.push(gone) });
  }
  expect(told.at(-1)?.map((d) => [d.by, d.release, d.at.slice(0, 10)])).toEqual([
    ['Owner 0', 'R0', '2026-10-01'],
  ]);
  expect(told.slice(0, -1).every((gone) => gone.length === 0)).toBe(true);
});

test('a note that cannot hold one more standing decision for the pack in hand refuses it in plain words and writes nothing', async () => {
  const { tracker, writer, key } = make();
  const big = 'x'.repeat(1000);
  let refused: unknown = null;
  let before = '';
  let count = 0;
  for (let i = 0; i < 60 && refused === null; i += 1) {
    before = JSON.stringify(writer.notes(key));
    count = (await readDecisions(tracker, key)).decisions.length;
    const one = decision({ by: `Owner ${i}`, email: `o${i}@example.test`, reason: big });
    refused = await keepDecision({ tracker, writer }, key, one, actor).then(
      () => null,
      (error: unknown) => error,
    );
  }
  expect(refused).toBeInstanceOf(DecisionNoteFullError);
  expect((refused as Error).message).toBe(
    'The decision note on this slice is full of decisions that stand for the release as it is now, and none of them is let go to make room. Nothing was written.',
  );
  expect(count).toBeGreaterThan(20);
  expect(JSON.stringify(writer.notes(key))).toBe(before);
  expect((await readDecisions(tracker, key)).decisions).toHaveLength(count);
});
