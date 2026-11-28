import { fileURLToPath } from 'node:url';
import { compose, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { SystemsResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const MAP = {
  owner: 'The technical lead',
  environments: [
    { name: 'test', talksTo: 'stand-in' },
    { name: 'pre-production', talksTo: 'real' },
  ],
};
const app = (over: Record<string, unknown>) => {
  const base = loadConfig(DEMO);
  return createApp(compose(RangefinderConfigSchema.parse({ ...base, ...over }), {}));
};

test('GET /api/systems answers with the map as the file gives it, lined up against the evidence environments; with no map it says there is none', async () => {
  const base = loadConfig(DEMO);
  const res = await app({
    systems: { environmentMap: MAP },
    modules: { ...base.modules, release: true },
    release: { environments: ['test', 'pre-production', 'production'] },
  }).request('/api/systems');
  expect(res.status).toBe(200);
  const body = SystemsResponseSchema.parse(await res.json());
  expect(body.environmentMap?.owner).toBe('The technical lead');
  expect(body.environmentMap?.environments.map((one) => [one.name, one.talksTo])).toEqual([
    ['test', 'A stand-in'],
    ['pre-production', 'The real system'],
  ]);
  expect(body.environmentMap?.findings[0]).toMatch(/"production", which is not on the environment map/);
  const none = await app({ systems: undefined }).request('/api/systems');
  expect(await none.json()).toEqual({ environmentMap: null });
  // The map is the file's: nothing writes it.
  const post = await app({ systems: { environmentMap: MAP } }).request('/api/systems', { method: 'POST' });
  expect(post.status).toBe(404);
});

test('/api/me says whether there is a map, so the page has a tab only where there is one', async () => {
  const me = await (await app({ systems: { environmentMap: MAP } }).request('/api/me')).json();
  expect(me.environmentMap).toBe(true);
  const without = await (await app({ systems: undefined }).request('/api/me')).json();
  expect('environmentMap' in without).toBe(false);
});
