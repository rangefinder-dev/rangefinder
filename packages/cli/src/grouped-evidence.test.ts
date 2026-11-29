import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { SliceStoriesRefusedError, structuredNoteText } from '@rangefinder-dev/ports';
import { readEvidence } from '@rangefinder-dev/release';
import { expect, test } from 'vitest';
import { InputError } from './plan-commands.js';
import { evidenceReportCommand } from './release-commands.js';

/*
 * `rangefinder evidence report` for a slice the tracker shows from several stories. The sample's
 * CLAIM-30 is such a slice, from CLAIM-30, CLAIM-31 and CLAIM-32; its one example is CLAIM-30-E1.
 */

/** The day the sample is dated from and the evidence is read on: fixed, never the real clock. */
const NOW = new Date('2026-11-23T09:00:00.000Z');
const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'rf-grouped-cli-'));
const junit = join(dir, 'junit.xml');
writeFileSync(
  junit,
  `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="live status">
    <testcase classname="status.test.ts" name="[CLAIM-30-E1] says so within a minute"/>
    <testcase classname="status.test.ts" name="[CLAIM-31-E1] the same on Android"/>
    <testcase classname="status.test.ts" name="[CLAIM-32-E7] something else on the web"/>
    <testcase classname="other.test.ts" name="rounds totals"/>
  </testsuite>
</testsuites>`,
);

function deps(): Deps {
  const base = loadConfig(DEMO);
  return compose(
    RangefinderConfigSchema.parse({
      ...base,
      modules: { ...base.modules, release: true },
      release: { flagLevel: 'gradual' },
      tracker: { kind: 'memory', groupedSlice: true },
    }),
    {},
    { clock: { now: () => NOW } },
  );
}
const report = (d: Deps, slice: string) =>
  evidenceReportCommand(d, {
    slice,
    junit: [junit],
    environment: 'test',
    flag: 'on',
    wholeSuite: false,
    settleMs: 0,
  });
const held = async (d: Deps, key: string) =>
  (await readEvidence(d.tracker, key, ['test', 'pre-production', 'production'], NOW)).evidence;

test('given the key of any story of the slice, it records for the slice and says which slice that is', async () => {
  const d = deps();
  const { out } = await report(d, 'CLAIM-31');
  expect(out[0]).toBe(
    'CLAIM-31 is one of the stories of a slice shown from 3 stories (CLAIM-30, CLAIM-31, CLAIM-32). The evidence is recorded for that slice, CLAIM-30.',
  );
  expect(out[1]).toMatch(/^CLAIM-30: evidence recorded for test/);
  expect((await held(d, 'CLAIM-30'))?.entries.map((entry) => entry.exampleId)).toEqual(['CLAIM-30-E1']);
  // On the story the slice is shown under, and nowhere else.
  expect((await d.tracker.getNote('CLAIM-32', 'proof:test'))?.stories?.on).toBe('CLAIM-30');
});

test('given the key the slice is shown under, it says nothing more than it did', async () => {
  const { out } = await report(deps(), 'CLAIM-30');
  expect(out[0]).toMatch(/^CLAIM-30: evidence recorded for test/);
});

test('a tag that uses another story\u2019s key is reported as naming a story and proves nothing; an id is suggested only when the tag\u2019s hash is an example\u2019s', async () => {
  const d = deps();
  const slice = await d.tracker.getSlice('CLAIM-30');
  const hash = slice?.examples[0]?.hash.slice(0, 6) ?? '';
  const tagged = join(dir, 'hashed.xml');
  writeFileSync(
    tagged,
    `<testsuites><testsuite name="s">
      <testcase classname="a" name="[CLAIM-30-E1] says so within a minute"/>
      <testcase classname="a" name="[CLAIM-31-E1@${hash}] the same on Android"/>
      <testcase classname="a" name="[CLAIM-31-E1] no hash at all"/>
      <testcase classname="a" name="[CLAIM-32-E1@ffffff] a hash no example has"/>
    </testsuite></testsuites>`,
  );
  const { err } = await evidenceReportCommand(d, {
    slice: 'CLAIM-30',
    junit: [tagged],
    environment: 'test',
    flag: 'on',
    wholeSuite: false,
    settleMs: 0,
  });
  const listed = 'CLAIM-30-E1 (the screen says so within a minute, without being reloaded)';
  expect(err).toContain(
    `Warning: a test names CLAIM-31-E1. CLAIM-31 is one of the stories of this slice, not the slice: its examples are named after CLAIM-30. Nothing was recorded for that tag. Its tag carries the hash of the wording of CLAIM-30-E1: the id to use is CLAIM-30-E1.`,
  );
  // By its number alone nothing is suggested: E1 under one key need not be E1 under another.
  expect(err).toContain(
    `Warning: a test names CLAIM-32-E1. CLAIM-32 is one of the stories of this slice, not the slice: its examples are named after CLAIM-30. Nothing was recorded for that tag. Which example it meant is not guessed from its number. The slice\u2019s examples are: ${listed}.`,
  );
  expect(err.join('\n')).not.toMatch(/the id to use is CLAIM-30-E7/i);
  // One example, one test: the tests tagged with a story's key added nothing to it.
  expect((await held(d, 'CLAIM-30'))?.entries).toMatchObject([{ exampleId: 'CLAIM-30-E1', tests: 1 }]);
});

test('with no specification it says the ids follow the story the slice is shown under, and will change with it', async () => {
  const { err } = await report(deps(), 'CLAIM-30');
  expect(err).toContain(
    'Note: this slice is shown from several stories and has no specification, so the ids of its examples follow CLAIM-30, the story it is shown under: they will change if another story comes to lead it. Starting a specification fixes them.',
  );
});

test('tests tagged with ids the slice had when evidence was last recorded are said to match no longer, never only "names no example"', async () => {
  const d = deps();
  const writer = d.trackerWriter;
  if (!writer) throw new Error('no writer');
  // As it was recorded when the slice was shown under CLAIM-31, whose examples were CLAIM-31-E1.
  const text = structuredNoteText('Proof.', {
    version: 2,
    sliceKey: 'CLAIM-30',
    environment: 'production',
    entries: [
      {
        exampleId: 'CLAIM-31-E1',
        exampleHash: '0123456789ab',
        result: 'passed',
        kind: 'automated',
        environment: 'production',
        flag: 'on',
        at: '2026-11-20T10:00:00.000Z',
      },
    ],
    system: [],
    history: [],
    runs: [],
  });
  await writer.upsertNote('CLAIM-30', {
    marker: 'proof:production',
    text,
    actor: { id: 'a', name: 'A', email: 'a@example.test' },
    union: true,
  });
  const { err } = await report(d, 'CLAIM-30');
  expect(err).toContain(
    'Warning: evidence recorded before names CLAIM-31-E1, which this slice\u2019s examples no longer include: they are now CLAIM-30-E1. That evidence is kept and proves none of them. Tests still tagged with the old ids record nothing: tag them with the ids above.',
  );
});

test('what the tracker refuses for such a slice is said in its fixed phrase, and nothing is claimed as recorded', async () => {
  const d = deps();
  const writer = d.trackerWriter;
  if (!writer) throw new Error('no writer');
  writer.upsertNote = async () => {
    throw new SliceStoriesRefusedError('story_not_read');
  };
  const failed = await report(d, 'CLAIM-30').catch((error: unknown) => error);
  expect(failed).toBeInstanceOf(InputError);
  expect((failed as Error).message).toBe(new SliceStoriesRefusedError('story_not_read').reason);
});

test('for a slice with no note of its own it says earlier records may be on a story no longer in view; once it has notes it does not', async () => {
  const d = deps();
  const first = await report(d, 'CLAIM-30');
  expect(first.err).toContain(
    'Note: before this run nothing on this slice’s stories named any other story. If it was shown under another story before, earlier records, evidence among them, may be on a story that is no longer in view.',
  );
  const second = await report(d, 'CLAIM-30');
  expect(second.err.join('\n')).not.toMatch(/no longer in view/);
  // A slice that is one ticket is never told so.
  const plain = await report(d, 'CLAIM-1');
  expect(plain.err.join('\n')).not.toMatch(/no longer in view/);
});

test('a gate-log line that could not be written is said, and the evidence is still recorded', async () => {
  const d = deps();
  const writer = d.trackerWriter;
  if (!writer) throw new Error('no writer');
  const write = writer.upsertNote.bind(writer);
  writer.upsertNote = async (key, note) => {
    if (note.marker === 'gate-log') throw new SliceStoriesRefusedError('slice_busy');
    return write(key, note);
  };
  const { out, err } = await report(d, 'CLAIM-30');
  expect(out[0]).toMatch(/^CLAIM-30: evidence recorded for test/);
  expect(err).toContain(
    'Warning: Recorded; its gate-log line could not be written: This slice is being moved or written to by another request just now. Nothing was written. Try again shortly.',
  );
  expect((await held(d, 'CLAIM-30'))?.entries).toHaveLength(1);
});
