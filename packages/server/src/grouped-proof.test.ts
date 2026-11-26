import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { SliceProofResponseSchema, SpecifyPageResponseSchema } from '@rangefinder-dev/core';
import { SliceStoriesRefusedError } from '@rangefinder-dev/ports';
import { proofMarker } from '@rangefinder-dev/release';
import { SPEC_MARKER } from '@rangefinder-dev/specify';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';

/*
 * Proof, the flag and the specification of a slice shown from several stories are kept like any
 * other slice's. The sample's CLAIM-30 is such a slice, from CLAIM-30, CLAIM-31 and CLAIM-32.
 */

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };

function setup() {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true, specify: true },
    release: { flagLevel: 'gradual' },
    tracker: { kind: 'memory', groupedSlice: true },
  });
  const deps: Deps = compose(config, {});
  const app = createApp(deps, { logError: () => undefined, releasePack: { keptMs: 0 } });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });
  const proof = async (key = 'CLAIM-30') =>
    SliceProofResponseSchema.parse(await (await app.request(`/api/slices/${key}/proof`)).json());
  return { deps, app, post, proof };
}

const good = { exampleId: 'CLAIM-30-E1', environment: 'test', result: 'passed', flag: 'on', note: '' };

test('the page no longer says nothing can be recorded, and a person’s proof is kept on the story it is shown under', async () => {
  const { deps, post, proof } = setup();
  const before = await proof();
  expect(before.canWrite).toBe(true);
  expect(before.notes.join(' ')).not.toMatch(/Nothing can be recorded/);
  const res = await post('/api/slices/CLAIM-30/proof/evidence', good);
  expect(res.status).toBe(200);
  const note = await deps.tracker.getNote('CLAIM-30', proofMarker('test'));
  expect(note?.stories).toMatchObject({
    on: 'CLAIM-30',
    members: ['CLAIM-30', 'CLAIM-31', 'CLAIM-32'],
    also: [],
    recorded: { under: 'CLAIM-30' },
  });
  // Read the same from any of its stories' keys.
  const fromAStory = await proof('CLAIM-31');
  expect(fromAStory.grid[0]?.cells.find((cell) => cell.environment === 'test')?.state).toBe('passed');
  expect((await readGateLog(deps, 'CLAIM-30'))[0]?.what).toMatch(/CLAIM-30-E1/);
});

test('a step of its flag is recorded for the slice', async () => {
  const { post, proof } = setup();
  const res = await post('/api/slices/CLAIM-30/proof/flag', {
    rung: 'off',
    audience: null,
    note: 'Merged dark on every platform.',
    rehearsed: null,
    rehearsalNote: '',
    reason: null,
  });
  expect(res.status).toBe(200);
  expect((await proof()).flag.steps).toHaveLength(1);
});

test('what the tracker refuses for such a slice reaches the page as a word and its fixed phrase, and is not logged as a fault', async () => {
  const { deps } = setup();
  const logged: unknown[] = [];
  const app = createApp(deps, { logError: (error) => logged.push(error), releasePack: { keptMs: 0 } });
  const writer = deps.trackerWriter;
  if (!writer) throw new Error('no writer');
  writer.upsertNote = async () => {
    throw new SliceStoriesRefusedError('grouping_changed', 'CLAIM-29');
  };
  const res = await app.request('/api/slices/CLAIM-30/proof/evidence', {
    method: 'POST',
    headers: JSON_TYPE,
    body: JSON.stringify(good),
  });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({
    error: 'grouping_changed',
    reason: new SliceStoriesRefusedError('grouping_changed', 'CLAIM-29').reason,
  });
  expect(logged).toEqual([]);
});

test('a specification is kept for the slice, on the story it is shown under, and its examples carry the slice’s key', async () => {
  const { deps, app, post } = setup();
  const path = '/api/slices/CLAIM-30/specify';
  const first = SpecifyPageResponseSchema.parse(await (await app.request(path)).json());
  expect(first.canWrite).toBe(true);
  const res = await post(path, {
    revision: first.revision,
    operation: { type: 'add-out-of-scope', text: 'Push notifications', laterSlice: null },
  });
  expect(res.status).toBe(200);
  const kept = SpecifyPageResponseSchema.parse(await res.json());
  expect(kept.specification?.outOfScope.map((item) => item.text)).toEqual(['Push notifications']);
  const note = await deps.tracker.getNote('CLAIM-31', SPEC_MARKER);
  expect(note?.stories?.on).toBe('CLAIM-30');
  // Read from any of its stories' keys, the same specification.
  const fromAStory = SpecifyPageResponseSchema.parse(
    await (await app.request('/api/slices/CLAIM-32/specify')).json(),
  );
  expect(fromAStory.revision).toBe(kept.revision);
  expect(fromAStory.specification?.examples.map((example) => example.id)).toEqual(['CLAIM-30-E1']);
});
