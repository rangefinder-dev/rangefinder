import { type Evidence, makeExample, shortHash } from '@rangefinder-dev/core';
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
  wholeSuite: false,
};
const from = (cases: JUnitCase[], input = run, held: Evidence[] = []) =>
  evidenceFromRun(slice, cases, input, held);

test('tests are linked to examples by the tag in their name or class, in either form', () => {
  const read = from([
    c('[CLAIM-1-E1] records the claim'),
    c('[claim-1-e1] and again'),
    c('asks again', 'failed', 'CLAIM-1-E2 photo'),
    c('CLAIM_1_E3_refersTheClaim', 'passed', 'com.insurer.ClaimTest'),
    c('[CLAIM-1-E12] is another example entirely'),
    c('no tag at all'),
    c('no tag, failing', 'failed'),
    c('skipped', 'not-run'),
  ]);
  const common = {
    kind: 'automated',
    environment: 'pre-production',
    flag: 'on',
    at: run.at,
    commit: 'abcdef1',
  };
  expect(read.entries).toEqual([
    { exampleId: e1.id, exampleHash: e1.hash, result: 'passed', ...common, tests: 2 },
    { exampleId: e2.id, exampleHash: e2.hash, result: 'failed', ...common, tests: 1 },
    { exampleId: e3.id, exampleHash: e3.hash, result: 'passed', ...common, tests: 1 },
  ]);
  // Not tagged with any example of the slice: counted and said, never guessed at.
  expect(read.run).toMatchObject({
    tests: 8,
    tagged: 4,
    untagged: 4,
    failedUntagged: 1,
    skipped: 1,
    wholeSuite: false,
  });
  expect(read.run.unknown).toEqual(['CLAIM-1-E12']);
  expect(read.notNamed).toEqual([]);
});

test('one failing test among those naming an example fails it; all skipped is not run', () => {
  const read = from([
    c('[CLAIM-1-E1] a'),
    c('[CLAIM-1-E1] b', 'failed'),
    c('[CLAIM-1-E2] a', 'not-run'),
    c('[CLAIM-1-E3] a', 'not-run'),
    c('[CLAIM-1-E3] b'),
  ]);
  expect(read.entries.map((e) => [e.exampleId, e.result])).toEqual([
    [e1.id, 'failed'],
    [e2.id, 'not-run'],
    [e3.id, 'passed'],
  ]);
});

test('a tag that carries the hash proves that wording and no other', () => {
  const now = shortHash(e1.hash);
  const read = from([
    c(`[CLAIM-1-E1@${now}] records`),
    c('[CLAIM-1-E2@000000] old words'),
    c(`CLAIM_1_E3_${shortHash(e3.hash)}_refers`),
  ]);
  expect(read.entries.map((e) => [e.exampleId, e.result, e.tagged])).toEqual([
    [e1.id, 'passed', true],
    [e3.id, 'passed', true],
  ]);
  // The test names wording the example no longer has: reported, and it proves nothing.
  expect(read.run.oldWording).toEqual([e2.id]);
  expect(read.notNamed).toEqual([e2.id]);
  // One test with the hash and one without: the tests are not all shown to fit the wording.
  expect(from([c(`[CLAIM-1-E1@${now}] a`), c('[CLAIM-1-E1] b')]).entries[0]?.tagged).toBeUndefined();
});

test('with no hash in the tag, a run after the example was reworded is recorded and marked, not believed', () => {
  const before: Evidence = {
    exampleId: e1.id,
    exampleHash: '000000000000',
    result: 'passed',
    kind: 'automated',
    environment: 'test',
    flag: 'on',
    at: '2026-11-01T00:00:00.000Z',
  };
  const read = from([c('[CLAIM-1-E1] records'), c('[CLAIM-1-E2] asks again')], run, [before]);
  expect(read.entries.find((e) => e.exampleId === e1.id)).toMatchObject({
    result: 'passed',
    unconfirmed: true,
  });
  expect(read.entries.find((e) => e.exampleId === e2.id)?.unconfirmed).toBeUndefined();
  expect(read.unconfirmed).toEqual([e1.id]);
  // A person has since confirmed the test for this wording: later runs carry that.
  const confirmed: Evidence = {
    ...before,
    exampleHash: e1.hash,
    unconfirmed: true,
    confirmedBy: 'Ana Lima',
    confirmedAt: '2026-11-02T00:00:00.000Z',
  };
  const later = from([c('[CLAIM-1-E1] records')], run, [before, confirmed]);
  expect(later.entries[0]).toMatchObject({ unconfirmed: true, confirmedBy: 'Ana Lima' });
  expect(later.unconfirmed).toEqual([]);
  // A person's evidence for old wording says nothing of the test.
  expect(
    from([c('[CLAIM-1-E1] records')], run, [{ ...before, kind: 'person', by: 'Ana' }]).unconfirmed,
  ).toEqual([]);
});

test('the system with the flag off is recorded only from a run declared as the whole suite, with its numbers', () => {
  const off = { ...run, flag: 'off' as const, wholeSuite: true };
  const cases = [c('[CLAIM-1-E1] a', 'failed'), c('other'), c('more', 'not-run'), c('third')];
  const passing = from(cases, off);
  expect(passing.system).toEqual([
    {
      environment: 'pre-production',
      flag: 'off',
      result: 'passed',
      kind: 'automated',
      at: run.at,
      commit: 'abcdef1',
      tests: 4,
      failed: 0,
      skipped: 1,
    },
  ]);
  expect(passing.noSystem).toBeNull();
  expect(from([c('other', 'failed'), c('x')], off).system[0]).toMatchObject({
    result: 'failed',
    tests: 2,
    failed: 1,
  });

  // Not declared as the whole suite: one passing test proves nothing about the system, and it says why.
  const partial = from([c('other')], { ...off, wholeSuite: false });
  expect(partial.system).toEqual([]);
  expect(partial.noSystem).toMatch(/--whole-suite/);
  // Declared whole, but nothing outside the slice's examples ran: no pass is invented.
  const hollow = from([c('[CLAIM-1-E1] a'), c('other', 'not-run')], off);
  expect(hollow.system).toEqual([]);
  expect(hollow.noSystem).toMatch(/no test outside/);
  // With the flag on, or not said, there is nothing to say about the flag-off system.
  expect(from([c('other')], { ...run, wholeSuite: true }).system).toEqual([]);
  expect(from([c('other')], { ...run, wholeSuite: true }).noSystem).toBeNull();
});

test('a test name full of markup changes nothing but the counts', () => {
  const read = from([c('<img src=x onerror=alert(1)> [CLAIM-1-<script>] CLAIM-1-E9"><b>')]);
  expect(read.entries).toEqual([]);
  expect(read.run.unknown).toEqual(['CLAIM-1-E9']);
  expect(JSON.stringify(read)).not.toMatch(/[<>]/);
});
