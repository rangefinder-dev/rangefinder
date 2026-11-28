import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { SliceProofResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';
import { TESTER_MARKER, TesterAnswersListSchema } from './proof-tester.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };

function setup(options: { writes?: boolean; module?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, ...(options.module === false ? {} : { release: true }) },
    ...(options.module === false ? {} : { release: { flagLevel: 'gradual' } }),
  });
  const deps: Deps = compose(config, {});
  if (options.writes === false) deps.trackerWriter = null;
  const app = createApp(deps, { logError: () => undefined, releasePack: { keptMs: 0 } });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });
  const proof = async (key = 'CLAIM-2') =>
    SliceProofResponseSchema.parse(await (await app.request(`/api/slices/${key}/proof`)).json());
  return { deps, app, post, proof };
}
const TESTER = '/api/slices/CLAIM-2/proof/tester';

test("until somebody answers, both of the tester's questions are not said", async () => {
  const { proof } = setup();
  expect((await proof()).tester).toEqual({ automatedBuild: null, leftByHand: null });
});

test("an answer is one person's act: kept on the ticket with their name, the day and their line, and shown in the Proof section", async () => {
  const { post, proof, deps } = setup();
  const res = await post(TESTER, {
    question: 'automated-build',
    answer: 'yes',
    line: 'They run in the pipeline on every push.',
  });
  expect(res.status).toBe(200);
  const page = SliceProofResponseSchema.parse(await res.json());
  expect(page.tester.automatedBuild).toMatchObject({
    answer: 'yes',
    line: 'They run in the pipeline on every push.',
    by: 'Demo User',
  });
  expect(page.tester.leftByHand).toBeNull();

  await post(TESTER, { question: 'left-by-hand', answer: 'yes', line: 'The printed letter, by eye.' });
  const now = await proof();
  expect(now.tester.automatedBuild?.answer).toBe('yes');
  expect(now.tester.leftByHand).toMatchObject({ answer: 'yes', line: 'The printed letter, by eye.' });

  // Kept as one note on the slice's ticket, readable by a person there.
  const note = await deps.tracker.getNote('CLAIM-2', TESTER_MARKER);
  expect(note?.text).toContain(
    'Are the tests part of the automated build? Yes: They run in the pipeline on every push.',
  );
  expect(note?.text).toContain('Is anything left to test by hand? Yes: The printed letter, by eye.');
  const log = await readGateLog(deps, 'CLAIM-2');
  expect(log.map((entry) => entry.what).join('\n')).toContain(
    'The tester\'s question "Are the tests part of the automated build?" answered: yes',
  );
});

test('an answer can be changed, and taken back to not said', async () => {
  const { post, proof } = setup();
  await post(TESTER, { question: 'automated-build', answer: 'yes', line: 'In the pipeline.' });
  await post(TESTER, { question: 'automated-build', answer: 'no', line: 'Only run by hand so far.' });
  expect((await proof()).tester.automatedBuild).toMatchObject({
    answer: 'no',
    line: 'Only run by hand so far.',
  });
  await post(TESTER, { question: 'automated-build', answer: 'not-said', line: '' });
  expect((await proof()).tester.automatedBuild).toBeNull();
});

test('they advise: no answer changes what is proved, or where the slice may go', async () => {
  const { post, proof } = setup();
  const before = await proof();
  await post(TESTER, { question: 'automated-build', answer: 'no', line: '' });
  await post(TESTER, { question: 'left-by-hand', answer: 'yes', line: 'Everything.' });
  const after = await proof();
  expect(after.proved).toEqual(before.proved);
  expect(after.grid).toEqual(before.grid);
  expect(after.flag).toEqual(before.flag);
});

test('refused with writes off, for anything that is not one of the two questions, and absent with the module off', async () => {
  const off = setup({ writes: false });
  const refused = await off.post(TESTER, { question: 'automated-build', answer: 'yes', line: '' });
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ error: 'writes_off' });
  const on = setup();
  expect((await on.post(TESTER, { question: 'approved', answer: 'yes', line: '' })).status).toBe(400);
  expect((await on.post(TESTER, { question: 'automated-build', answer: 'maybe', line: '' })).status).toBe(
    400,
  );
  expect(
    (await on.post(TESTER, { question: 'automated-build', answer: 'yes', line: 'x'.repeat(301) })).status,
  ).toBe(400);
  const none = setup({ module: false });
  expect((await none.post(TESTER, { question: 'automated-build', answer: 'yes', line: '' })).status).toBe(
    404,
  );
  expect((await none.app.request('/api/proof/tester?keys=CLAIM-2')).status).toBe(404);
});

test('the answers of several slices are read in one request, for the release page', async () => {
  const { post, app } = setup();
  await post(TESTER, { question: 'left-by-hand', answer: 'no', line: 'Nothing: all of it is in the build.' });
  const res = await app.request('/api/proof/tester?keys=CLAIM-2,CLAIM-1,NOPE-9');
  expect(res.status).toBe(200);
  const list = TesterAnswersListSchema.parse(await res.json());
  expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-2', 'CLAIM-1', 'NOPE-9']);
  expect(list.slices[0]?.tester.leftByHand).toMatchObject({
    answer: 'no',
    line: 'Nothing: all of it is in the build.',
  });
  expect(list.slices[1]?.tester).toEqual({ automatedBuild: null, leftByHand: null });
  // More than 50 keys, or a key that is not one, is refused.
  expect(
    (await app.request(`/api/proof/tester?keys=${Array.from({ length: 51 }, (_, i) => `K-${i}`).join(',')}`))
      .status,
  ).toBe(400);
});

test('a note of the answers that cannot be read, or was written by a newer version, is spared: never written over, and nothing in it stripped', async () => {
  for (const data of [
    // Written by a newer version: a field this version does not know.
    { version: 99, automatedBuild: null, leftByHand: null, risk: { answer: 'yes' } },
    { version: 1, automatedBuild: null, leftByHand: null, signedOffBy: 'Someone' },
    // Damaged: edited by hand into something else.
    { version: 1, automatedBuild: 'yes' },
  ]) {
    const { post, proof, deps } = setup();
    const text = `Edited by hand.\n${JSON.stringify(data)}`;
    await deps.trackerWriter?.upsertNote('CLAIM-2', {
      marker: TESTER_MARKER,
      text,
      actor: { id: 'x', name: 'Somebody', email: 'x@example.test' },
    });
    const before = (await deps.tracker.getNote('CLAIM-2', TESTER_MARKER))?.text;
    const page = await proof();
    expect(page.tester).toEqual({ automatedBuild: null, leftByHand: null });
    expect(page.notes.join(' ')).toContain('could not read');
    expect(page.notes.join(' ')).toContain('nothing can be answered until it is removed or repaired');

    const res = await post(TESTER, { question: 'automated-build', answer: 'yes', line: 'x' });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: string; reason: string };
    expect(body.error).toBe('note_unreadable');
    expect(body.reason).toContain('Nothing was written, so that it is not overwritten.');
    expect((await deps.tracker.getNote('CLAIM-2', TESTER_MARKER))?.text).toBe(before);
  }
});

test('a note this version wrote is read back and written again with everything it held', async () => {
  const { post, deps } = setup();
  await post(TESTER, { question: 'automated-build', answer: 'yes', line: 'In the pipeline.' });
  const data = JSON.parse(
    (await deps.tracker.getNote('CLAIM-2', TESTER_MARKER))?.text.split('\n').at(-1) ?? '{}',
  );
  expect(data.version).toBe(1);
  expect(Object.keys(data).sort()).toEqual(['automatedBuild', 'leftByHand', 'version']);
});
