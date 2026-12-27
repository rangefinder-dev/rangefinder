// A platform deployment applies request limits by itself: the same wiring as
// "rangefinder serve --platform" (openPlatform, platformLimitsFromFile, startServer), a real
// listening server and memory trackers. Only fakes; nothing goes outside.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { platformLimitsFromFile } from '@rangefinder-dev/compose';
import { type RunningServer, startServer } from '@rangefinder-dev/server';
import { afterEach, expect, test } from 'vitest';
import { openPlatform } from './tenants-command.js';

const TENANT = `
modules: { plan: false, review: false, boardSummary: true }
tracker: { kind: memory }
identity:
  kind: trusted-proxy
  header: x-proxy-assertion
  jwksUrl: https://proxy.example/keys
  issuer: https://proxy.example
  audience: rangefinder
`;

let server: RunningServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

/** Serves one tenant, "acme", from a platform file with `extra` appended, as `serve --platform` does. */
async function serve(extra: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'rf-platform-limits-'));
  writeFileSync(join(dir, 'acme.yaml'), TENANT);
  writeFileSync(
    join(dir, 'platform.yaml'),
    `server: { host: 127.0.0.1, port: 4599 }
tenants:
  - { id: acme, hosts: [acme.rf.example], config: acme.yaml }
  - { id: globex, hosts: [globex.rf.example], config: acme.yaml }
${extra}`,
  );
  const opened = openPlatform(join(dir, 'platform.yaml'), {}, 'needed');
  // A clock that stands still: buckets refill with time, and on a slow machine a few seconds pass
  // between the first request and the last, which would hand back tokens the test counts on being spent.
  const limits = platformLimitsFromFile(opened.platform.file.limits, () => 1_000_000);
  server = await startServer({
    registry: opened.registry,
    server: { ...opened.platform.file.server, port: 0 },
    maxHeld: opened.platform.file.maxHeld,
    ...(limits ? { limits } : {}),
    onClose: opened.close,
  });
  return server.url;
}

function status(base: string, host: string): Promise<{ status: number; retryAfter: string | undefined }> {
  const target = new URL(base);
  return new Promise((resolve, reject) => {
    const req = request(
      { host: target.hostname, port: target.port, path: '/api/me', method: 'GET', headers: { host } },
      (res) => {
        res.resume();
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            retryAfter: res.headers['retry-after'] as string | undefined,
          }),
        );
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const many = async (base: string, host: string, count: number) => {
  const codes: number[] = [];
  for (let i = 0; i < count; i += 1) codes.push((await status(base, host)).status);
  return codes;
};

test('with no limits section a platform deployment still gets the defaults: a tenant over its limit is told 429', async () => {
  const base = await serve('');
  // Default burst for one tenant is 200: the first ones are answered by the app (not 429), then 429.
  // (The limiter's clock is fixed, so nothing refills while the requests are made.)
  const codes = await many(base, 'acme.rf.example', 240);
  expect(codes.slice(0, 200).every((code) => code !== 429)).toBe(true);
  expect(codes.slice(200).includes(429)).toBe(true);
  const over = await status(base, 'acme.rf.example');
  expect(over.status).toBe(429);
  expect(Number(over.retryAfter)).toBeGreaterThan(0);
  // Another tenant has its own bucket.
  expect((await status(base, 'globex.rf.example')).status).not.toBe(429);
});

test('a limits section sets only the fields it names', async () => {
  const base = await serve('limits: { perTenantRequestsPerMinute: 6 }');
  // A rate of 6 a minute has a burst of 5.
  const codes = await many(base, 'acme.rf.example', 8);
  expect(codes.slice(0, 5).every((code) => code !== 429)).toBe(true);
  expect(codes.slice(5)).toEqual([429, 429, 429]);
});

test('limits: off applies none', async () => {
  const base = await serve('limits: off');
  expect((await many(base, 'acme.rf.example', 230)).includes(429)).toBe(false);
});
