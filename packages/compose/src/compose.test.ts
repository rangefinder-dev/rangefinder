import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { assertSafeToServe, compose } from './compose.js';
import { loadConfig } from './config.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.json', import.meta.url));

test('compose wires the memory tracker with sample data', async () => {
  const deps = compose(loadConfig(DEMO));
  expect((await deps.tracker.listSlices({})).slices.length).toBeGreaterThan(0);
  expect(deps.clock.now()).toBeInstanceOf(Date);
});
test('local identity returns the configured user for every request', async () => {
  const deps = compose(loadConfig(DEMO));
  expect(await deps.identity.identify({ headers: {}, remoteAddress: '10.0.0.9' })).toEqual({
    id: 'demo',
    name: 'Demo User',
    email: 'demo@example.com',
  });
});
test('local identity on a non-loopback host is refused unless demo', () => {
  const base = loadConfig(DEMO);
  const open = { host: '0.0.0.0', port: 4400 };
  expect(() => assertSafeToServe({ ...base, demo: false, server: open })).toThrow(/local identity/);
  expect(() => assertSafeToServe({ ...base, demo: true, server: open })).not.toThrow();
  expect(() => assertSafeToServe({ ...base, demo: false })).not.toThrow();
  for (const host of ['127.0.0.1', '::1', 'localhost']) {
    expect(() => assertSafeToServe({ ...base, demo: false, server: { host, port: 4400 } })).not.toThrow();
  }
});
