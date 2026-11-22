import { fileURLToPath } from 'node:url';
import { loadConfig } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { StartupError, startServer } from './start.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

test('serves over real HTTP on a free port and closes cleanly', async () => {
  const base = loadConfig(DEMO);
  const server = await startServer({ ...base, server: { host: '127.0.0.1', port: 0 } });
  try {
    const res = await fetch(`${server.url}/api/slices/CLAIM-1`);
    expect(res.status).toBe(200);
    expect((await res.json()).slice.key).toBe('CLAIM-1');
  } finally {
    await server.close();
  }
});

test('refuses an unsafe combination before listening', async () => {
  const base = loadConfig(DEMO);
  await expect(startServer({ ...base, demo: false, server: { host: '0.0.0.0', port: 0 } })).rejects.toThrow(
    /local identity/,
  );
});

test('a port already in use fails with one plain line naming the port', async () => {
  const base = loadConfig(DEMO);
  const first = await startServer({ ...base, server: { host: '127.0.0.1', port: 0 } });
  const port = Number(new URL(first.url).port);
  try {
    const second = startServer({ ...base, server: { host: '127.0.0.1', port } });
    await expect(second).rejects.toBeInstanceOf(StartupError);
    await expect(startServer({ ...base, server: { host: '127.0.0.1', port } })).rejects.toThrow(
      new RegExp(`port ${port} .*already in use`),
    );
  } finally {
    await first.close();
  }
});

test('a configured schedule starts with the server, says when it will next run, and stops with it', async () => {
  const base = loadConfig(DEMO);
  const logged: string[] = [];
  const server = await startServer(
    {
      ...base,
      server: { host: '127.0.0.1', port: 0 },
      notifier: { kind: 'webhook', urlEnv: 'CHAT_WEBHOOK', format: 'slack', timeoutMs: 10_000 },
      schedule: { boardSummary: { at: '08:45', days: ['mon'], timeZone: 'Australia/Melbourne' } },
    },
    { env: { CHAT_WEBHOOK: 'https://hooks.example/abc' }, log: (line) => logged.push(line) },
  );
  try {
    expect(logged.join('\n')).toMatch(/Board summary scheduled: next at \d{4}-\d\d-\d\dT/);
    expect(logged.join('\n')).not.toContain('hooks.example');
  } finally {
    await server.close();
  }
});

test('without a schedule nothing is said about one', async () => {
  const base = loadConfig(DEMO);
  const logged: string[] = [];
  const server = await startServer(
    { ...base, server: { host: '127.0.0.1', port: 0 } },
    { log: (line) => logged.push(line) },
  );
  await server.close();
  expect(logged).toEqual([]);
});
