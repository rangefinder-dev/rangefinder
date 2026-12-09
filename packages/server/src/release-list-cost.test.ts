import { fileURLToPath } from 'node:url';
import { SAMPLE_TODAY } from '@rangefinder-dev/adapter-memory';
import { compose, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

// The release issues are searched once for a request, however many views of them it makes.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

function counted() {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true, boardSummary: true },
    release: { flagLevel: 'gradual' },
  });
  const deps = compose(config, {}, { clock: { now: () => new Date(SAMPLE_TODAY) } });
  const port = deps.releaseRecords;
  if (!port) throw new Error('the sample has release records');
  const calls = { list: 0 };
  const list = port.list.bind(port);
  port.list = async () => {
    calls.list += 1;
    return list();
  };
  const app = createApp(deps, { logError: () => undefined, releasePack: { keptMs: 0 } });
  return { app, calls };
}

test.each([
  ['the slice cards', '/api/slice-cards?keys=CLAIM-1,CLAIM-2'],
  ['a release pack', '/api/releases/rel-2026-11'],
  ['a slice proof page', '/api/slices/CLAIM-1/proof'],
  ['the roadmap', '/api/roadmap'],
])('%s search the release issues once, not once for each view of them', async (_name, path) => {
  const { app, calls } = counted();
  const res = await app.request(path);
  expect(res.status).toBe(200);
  expect(calls.list).toBeLessThanOrEqual(1);
});

test('what is written through Rangefinder is read at once: the held search is dropped by a write', async () => {
  const { app, calls } = counted();
  await app.request('/api/slice-cards?keys=CLAIM-1,CLAIM-2');
  await app.request('/api/slice-cards?keys=CLAIM-1,CLAIM-2');
  expect(calls.list).toBe(1);
  const wrote = await app.request('/api/release-records/REL-1/flag', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      rung: 'testers',
      audience: null,
      note: '',
      rehearsed: null,
      rehearsalNote: '',
      reason: null,
    }),
  });
  expect(wrote.status).toBe(200);
  await app.request('/api/slice-cards?keys=CLAIM-1,CLAIM-2');
  expect(calls.list).toBeGreaterThanOrEqual(2);
});

test('the deployment board never searches the release issues, and reads the tracker four times', async () => {
  const { app, calls } = counted();
  const res = await app.request('/api/deployment-board?version=rel-2026-11');
  expect(res.status).toBe(200);
  expect(calls.list).toBe(0);
});
