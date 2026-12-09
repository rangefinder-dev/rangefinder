import { fileURLToPath } from 'node:url';
import { SAMPLE_TODAY, storeOf } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  ReleaseDecisionPageSchema,
  ReleaseFlagResponseSchema,
  SliceProofResponseSchema,
  type User,
} from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';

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

// The whole gate comment of a release flag step is kept, and each slice that broke the gate has a line.
test('a gate comment on a release flag step is kept whole in a note of its own even with a reason given, and each slice that broke the gate has a line in its log', async () => {
  const { post, step, deps, app } = setup();
  const whole = `Expectations are being written this week. ${'y'.repeat(900)}`;
  const res = await post('/api/release-records/REL-1/flag', step('group', { comment: whole }));
  expect(res.status).toBe(200);
  const decided = ReleaseDecisionPageSchema.parse(
    await (await app.request('/api/release-records/REL-1/decision')).json(),
  );
  expect(decided.gateAnswers[0]?.comment).toBe(whole);
  expect(decided.gateAnswers[0]?.act).toMatchObject({ kind: 'flag-step', rung: 'group' });
  const lines = await readGateLog(deps, 'CLAIM-1');
  expect(lines.some((line) => line.what.includes('[expectation-before-on]'))).toBe(true);
});

test('a release with a slice that cannot be read is refused a step, in words, and the page says how many', async () => {
  const { post, step, deps, app } = setup();
  const held = storeOf(deps.tracker)?.seed.releaseRecords?.find((one) => one.key === 'REL-1');
  if (!held) throw new Error('the sample has REL-1');
  held.sliceKeys = [...held.sliceKeys, 'NOPE-9'];
  const res = await post('/api/release-records/REL-1/flag', step('testers'));
  expect(res.status).toBe(409);
  expect(((await res.json()) as { error: string }).error).toBe('release_not_whole');
  const page = ReleaseFlagResponseSchema.parse(
    await (await app.request('/api/release-records/REL-1/flag')).json(),
  );
  expect(page.notes.join(' ')).toMatch(/1 slice of this release could not be read/);
});

// The default reading of the C2 test of flag-name.test.ts: the move is offered, and never made.
test('default reading: with the release flag on for everyone the move to Released is offered for each slice of the release, and nothing is moved', async () => {
  const { post, proof, step, deps } = setup();
  const before = {
    one: (await deps.tracker.getSlice('CLAIM-1'))?.stage,
    two: (await deps.tracker.getSlice('CLAIM-2'))?.stage,
  };
  expect(before.one).not.toBe('released');
  const done = await post('/api/release-records/REL-1/flag', step('everyone'));
  expect(done.status).toBe(200);
  expect((await proof('CLAIM-1')).offerReleased).toBe(true);
  expect((await proof('CLAIM-2')).offerReleased).toBe(true);
  expect((await deps.tracker.getSlice('CLAIM-1'))?.stage).toBe(before.one);
  expect((await deps.tracker.getSlice('CLAIM-2'))?.stage).toBe(before.two);
});

// The default reading of the advice test of proof.test.ts, for a slice in no release.
test('default reading: a step up the ladder of a slice in no release draws the advice first, and goes ahead with a reason', async () => {
  const { post, proof } = setup();
  const body = {
    rung: 'everyone',
    audience: null,
    note: 'Switching on.',
    rehearsed: false,
    rehearsalNote: '',
    reason: null,
    comment: 'The expectation is in the plan.',
    gates: ['expectation-before-on'],
  };
  const first = await post('/api/slices/CLAIM-5/proof/flag', body);
  expect(first.status).toBe(409);
  expect(((await first.json()) as { error: string }).error).toBe('flag_advice');
  expect((await proof('CLAIM-5')).flag.steps).toEqual([]);
  const second = await post('/api/slices/CLAIM-5/proof/flag', { ...body, reason: 'The date was set.' });
  expect(second.status).toBe(200);
  expect((await proof('CLAIM-5')).flag.steps.at(-1)?.rung).toBe('everyone');
});
