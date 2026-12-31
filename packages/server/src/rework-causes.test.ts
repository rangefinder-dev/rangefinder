import { fileURLToPath } from 'node:url';
import { SAMPLE_TODAY } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { ReworkCausesResponseSchema, type User } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };

function setup(writes = true) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({ ...base, modules: { ...base.modules, reporting: true } });
  const deps: Deps = compose(config, {}, { clock: { now: () => new Date(SAMPLE_TODAY) } });
  if (!writes) deps.trackerWriter = null;
  deps.identity = {
    identify: async ({ headers }): Promise<User | null> => {
      const who = headers['x-test-user'] ?? 'ana';
      return { id: who, name: who === 'ana' ? 'Ana Lima' : `Person ${who}`, email: `${who}@example.test` };
    },
  };
  const app = createApp(deps, { logError: () => undefined, reporting: { keptMs: 0 } });
  const post = (key: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(`/api/slices/${key}/rework-cause`, {
      method: 'POST',
      headers: { ...JSON_TYPE, ...headers },
      body: JSON.stringify(body),
    });
  const report = async () =>
    ReworkCausesResponseSchema.parse(await (await app.request('/api/reporting/rework-causes')).json());
  return { deps, app, post, report };
}

test('a person says why work was reopened: a line of the gate log by their name, from the short list only', async () => {
  const { post, deps } = setup();
  const res = await post('CLAIM-2', { cause: 'found-late' });
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ recorded: true, cause: 'found-late' });
  expect((await readGateLog(deps, 'CLAIM-2'))[0]).toMatchObject({
    by: 'Ana Lima',
    what: 'Rework cause: Found late',
  });
  expect((await post('CLAIM-2', { cause: 'because I said so' })).status).toBe(400);
  expect((await post('CLAIM-2', { cause: 'found-late', note: 'x' })).status).toBe(400);
  expect((await post('NOPE-1', { cause: 'found-late' })).status).toBe(404);
});

test('with writing to the tracker off nothing is recorded, and it is said', async () => {
  const { post } = setup(false);
  expect((await post('CLAIM-2', { cause: 'found-late' })).status).toBe(409);
});

test('the report counts by cause for the team, never by person, and says causes nobody recorded are not guessed', async () => {
  const { post, report } = setup();
  await post('CLAIM-2', { cause: 'found-late' });
  await post('CLAIM-1', { cause: 'found-late' }, { 'x-test-user': 'bob' });
  await post('CLAIM-1', { cause: 'something-learned' });
  const body = await report();
  expect(body.causes.find((one) => one.cause === 'found-late')?.count).toBe(2);
  expect(body).toMatchObject({ recorded: 3, waste: 2 });
  expect(JSON.stringify(body)).not.toMatch(/Ana|Person|bob|ana@/);
  expect(body.notes.join(' ')).toMatch(/no cause is guessed/);
});
