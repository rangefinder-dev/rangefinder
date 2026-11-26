import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { SliceStoriesRefusedError } from '@rangefinder-dev/ports';
import { readEvidence } from '@rangefinder-dev/release';
import { expect, test } from 'vitest';
import { InputError } from './plan-commands.js';
import { evidenceReportCommand } from './release-commands.js';

/*
 * `rangefinder evidence report` for a slice the tracker shows from several stories. The sample's
 * CLAIM-30 is such a slice, from CLAIM-30, CLAIM-31 and CLAIM-32; its one example is CLAIM-30-E1.
 */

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
  (await readEvidence(d.tracker, key, ['test', 'pre-production', 'production'], new Date())).evidence;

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

test('a tag that uses another story’s key is reported as naming a story, with the id to use, and proves nothing', async () => {
  const d = deps();
  const { err } = await report(d, 'CLAIM-30');
  expect(err).toContain(
    'Warning: a test names CLAIM-31-E1. CLAIM-31 is one of the stories of this slice, not the slice: its examples are named after CLAIM-30. Nothing was recorded for that tag. The id to use is CLAIM-30-E1.',
  );
  expect(err).toContain(
    'Warning: a test names CLAIM-32-E7. CLAIM-32 is one of the stories of this slice, not the slice: its examples are named after CLAIM-30. Nothing was recorded for that tag. The slice has no example CLAIM-30-E7: its examples are CLAIM-30-E1.',
  );
  // One example, one test: the tests tagged with a story's key added nothing to it.
  expect((await held(d, 'CLAIM-30'))?.entries).toMatchObject([{ exampleId: 'CLAIM-30-E1', tests: 1 }]);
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
