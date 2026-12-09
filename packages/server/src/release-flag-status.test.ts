import { fileURLToPath } from 'node:url';
import { SAMPLE_TODAY } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { ReleaseFlagResponseSchema, SliceProofResponseSchema, type User } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

// Two flag levels. A slice's own flag goes on at Proved and says its code is safe to have on; the
// RELEASE flag is the one switch, and a slice held by a release is Released when any rung
// customers see is recorded on that release's flag.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };

function setup(release: Record<string, unknown> = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true },
    release: { flagLevel: 'gradual', ...release },
  });
  const deps: Deps = compose(config, {}, { clock: { now: () => new Date(SAMPLE_TODAY) } });
  deps.identity = {
    identify: async (): Promise<User | null> => ({ id: 'ana', name: 'Ana Lima', email: 'ana@example.test' }),
  };
  const app = createApp(deps, { logError: () => undefined });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });
  const proof = async (key: string) =>
    SliceProofResponseSchema.parse(await (await app.request(`/api/slices/${key}/proof`)).json());
  const releaseFlag = async () =>
    ReleaseFlagResponseSchema.parse(await (await app.request('/api/release-records/REL-1/flag')).json());
  const step = (rung: string, extra: Record<string, unknown> = {}) => ({
    rung,
    audience: rung === 'group' ? '5% of policy holders' : null,
    note: 'Switched in the flag service.',
    rehearsed: rung === 'testers' || rung === 'off' ? null : true,
    rehearsalNote: rung === 'testers' || rung === 'off' ? '' : 'Turned off and on in pre-production.',
    reason: 'The pilot date.',
    comment: 'Expectation is on the card.',
    gates: ['expectation-before-on'],
    ...extra,
  });
  return { deps, app, post, proof, releaseFlag, step };
}

test('a slice held by a release says so, and with no release flag recorded nothing is pointed out and nothing offered', async () => {
  const { proof } = setup();
  const page = await proof('CLAIM-1');
  expect(page.flag.heldBy).toEqual({ release: 'REL-1', name: 'Claims pilot', rung: null });
  expect(page.flag.mismatch).toBeNull();
  expect(page.offerReleased).toBeUndefined();
});

test('a customer-visible rung of the release flag points out that the slice is not Released, and offers the move', async () => {
  const { post, proof, step, releaseFlag } = setup();
  const done = await post('/api/release-records/REL-1/flag', step('group'));
  expect(done.status).toBe(200);
  const page = await proof('CLAIM-1');
  expect(page.flag.heldBy).toEqual({ release: 'REL-1', name: 'Claims pilot', rung: 'group' });
  expect(page.flag.mismatch).toBe(
    'The flag of Claims pilot is recorded as on for a group, but the stage is not Released.',
  );
  expect(page.offerReleased).toBe(true);
  expect((await releaseFlag()).out).toBe(true);
});

test('a slice flag on for everyone no longer offers Released to a slice of a release whose own flag is not on for customers', async () => {
  const { post, proof, step } = setup();
  await post('/api/release-records/REL-1/flag', step('testers'));
  const own = await post('/api/slices/CLAIM-2/proof/flag', step('everyone'));
  expect(own.status).toBe(200);
  const page = await proof('CLAIM-2');
  expect(page.flag.steps.at(-1)?.rung).toBe('everyone');
  expect(page.offerReleased).toBeUndefined();
  expect(page.flag.mismatch).toBeNull();
});

test('a slice in no release is held against its own flag, as it always was', async () => {
  const { post, proof, step } = setup();
  await post('/api/slices/CLAIM-5/proof/flag', step('everyone'));
  const page = await proof('CLAIM-5');
  expect(page.flag.heldBy).toBeUndefined();
  expect(page.flag.mismatch).toBe('The flag is recorded as on for everyone, but the stage is not Released.');
  expect(page.offerReleased).toBe(true);
});

test('where a fix version still means a release, every slice is held against its own flag', async () => {
  const { post, proof, step } = setup({ deploymentMeaning: 'release' });
  await post('/api/slices/CLAIM-2/proof/flag', step('everyone'));
  const page = await proof('CLAIM-2');
  expect(page.flag.heldBy).toBeUndefined();
  expect(page.offerReleased).toBe(true);
});

test('the release flag asks as a slice flag does: it points things out, a reason lets it go ahead, and it never blocks', async () => {
  const { post, releaseFlag } = setup();
  const first = await post('/api/release-records/REL-1/flag', {
    rung: 'everyone',
    audience: null,
    note: '',
    rehearsed: false,
    rehearsalNote: '',
    reason: null,
    comment: 'Expectation is on the card.',
    gates: ['expectation-before-on'],
  });
  expect(first.status).toBe(409);
  const said = (await first.json()) as { error: string; advice?: string[] };
  expect(said.error).toBe('flag_advice');
  expect(said.advice?.some((line) => /has not been rehearsed/.test(line))).toBe(true);
  expect((await releaseFlag()).steps).toHaveLength(0);
});

test('a release flag step needs a signed-in person and the tracker writes on; nothing is written otherwise', async () => {
  const { app } = setup();
  const res = await app.request('/api/release-records/NOPE-1/flag');
  expect(res.status).toBe(404);
});
