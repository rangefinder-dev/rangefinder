import { makeExample } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import type { JUnitCase } from './junit.js';
import { evidenceFromRun } from './run-evidence.js';

const e1 = makeExample('CLAIM-1-E1', 'a policy holder', 'they submit a claim', 'it is recorded');
const e2 = makeExample('CLAIM-1-E2', 'a claim form', 'the photo cannot be read', 'they are asked again');
const e3 = makeExample('CLAIM-1-E3', 'a claim', 'it is over the limit', 'it is referred');
const slice = { key: 'CLAIM-1', examples: [e1, e2, e3] };
const c = (name: string, status: JUnitCase['status'] = 'passed', suite = 'claims'): JUnitCase => ({
  suite,
  name,
  status,
});
const run = {
  environment: 'pre-production',
  flag: 'on' as const,
  at: '2026-11-20T10:00:00.000Z',
  commit: 'abcdef1',
};

test('tests are linked to examples by the tag in their name, as the review links them', () => {
  const read = evidenceFromRun(
    slice,
    [
      c('[CLAIM-1-E1] records the claim'),
      c('[claim-1-e1] and again'),
      c('asks again', 'failed', 'CLAIM-1-E2 photo'),
      c('[CLAIM-1-E12] is another example entirely'),
      c('no tag at all'),
      c('no tag, failing', 'failed'),
    ],
    run,
  );
  expect(read.entries).toEqual([
    {
      exampleId: e1.id,
      exampleHash: e1.hash,
      result: 'passed',
      kind: 'automated',
      environment: 'pre-production',
      flag: 'on',
      at: run.at,
      commit: 'abcdef1',
      tests: 2,
    },
    {
      exampleId: e2.id,
      exampleHash: e2.hash,
      result: 'failed',
      kind: 'automated',
      environment: 'pre-production',
      flag: 'on',
      at: run.at,
      commit: 'abcdef1',
      tests: 1,
    },
  ]);
  // Not tagged with any example of the slice: counted and said, never guessed at.
  expect(read.run).toMatchObject({ tests: 6, tagged: 3, untagged: 3, failedUntagged: 1 });
  // Tagged with an example the slice does not have: reported.
  expect(read.run.unknown).toEqual(['CLAIM-1-E12']);
  expect(read.notNamed).toEqual([e3.id]);
});

test('one failing test among those naming an example fails it; all skipped is not run', () => {
  const read = evidenceFromRun(
    slice,
    [
      c('[CLAIM-1-E1] a'),
      c('[CLAIM-1-E1] b', 'failed'),
      c('[CLAIM-1-E2] a', 'not-run'),
      c('[CLAIM-1-E3] a', 'not-run'),
      c('[CLAIM-1-E3] b'),
    ],
    run,
  );
  expect(read.entries.map((e) => [e.exampleId, e.result])).toEqual([
    [e1.id, 'failed'],
    [e2.id, 'not-run'],
    [e3.id, 'passed'],
  ]);
});

test('a run with the flag off records how the rest of the system did, as a pass or a failure of the system', () => {
  const off = { ...run, flag: 'off' as const };
  const passing = evidenceFromRun(
    slice,
    [c('[CLAIM-1-E1] a', 'failed'), c('other'), c('more', 'not-run')],
    off,
  );
  expect(passing.system).toEqual([
    {
      environment: 'pre-production',
      flag: 'off',
      result: 'passed',
      kind: 'automated',
      at: run.at,
      commit: 'abcdef1',
      tests: 1,
      failed: 0,
    },
  ]);
  const failing = evidenceFromRun(slice, [c('other', 'failed')], off);
  expect(failing.system[0]?.result).toBe('failed');
  // Nothing outside the slice's examples ran: that is no pass of the system, and none is invented.
  const nothing = evidenceFromRun(slice, [c('[CLAIM-1-E1] a')], off);
  expect(nothing.system).toEqual([]);
  const skippedOnly = evidenceFromRun(slice, [c('other', 'not-run')], off);
  expect(skippedOnly.system).toEqual([]);
  // With the flag on, or not said, no pass of the system is recorded at all.
  expect(evidenceFromRun(slice, [c('other')], run).system).toEqual([]);
  expect(evidenceFromRun(slice, [c('other')], { ...run, flag: 'n/a' }).system).toEqual([]);
});

test('a test name full of markup changes nothing but the counts', () => {
  const read = evidenceFromRun(
    slice,
    [c('<img src=x onerror=alert(1)> [CLAIM-1-<script>] CLAIM-1-E9"><b>')],
    run,
  );
  expect(read.entries).toEqual([]);
  expect(read.run.unknown).toEqual(['CLAIM-1-E9']);
  expect(JSON.stringify(read)).not.toMatch(/[<>]/);
});
