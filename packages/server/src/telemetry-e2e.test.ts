import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { loadConfig, makeTelemetryHub, TelemetryFileSchema } from '@rangefinder-dev/compose';
import { afterEach, expect, test } from 'vitest';
import { checkSection } from './check.js';
import { checkParts } from './check-parts.js';
import { startServer } from './start.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

/** A collector on the loopback interface: the only place telemetry is ever sent to in a test. */
async function collector() {
  const received: { url: string; headers: Record<string, string | string[] | undefined>; text: string }[] =
    [];
  const server: Server = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk) => {
      text += String(chunk);
    });
    request.on('end', () => {
      received.push({ url: request.url ?? '', headers: request.headers, text });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    received,
    endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

test('a single-tenant server sends its metrics, traces and logs to a collector, with nothing of a ticket in them', async () => {
  const sink = await collector();
  closers.push(sink.close);
  const env = { COLLECTOR_HEADERS: 'X-Scope-OrgID: team-secret-value' };
  const file = TelemetryFileSchema.parse({
    enabled: true,
    endpoint: sink.endpoint,
    headersEnv: 'COLLECTOR_HEADERS',
    sampling: 1,
  });
  const { hub } = makeTelemetryHub({ file, env, version: '9.9.9-test' });
  const base = loadConfig(DEMO);
  const server = await startServer(
    { ...base, server: { host: '127.0.0.1', port: 0 }, telemetry: file },
    { env, telemetryHub: hub },
  );
  const trace = '0af7651916cd43dd8448eb211c80319c';
  try {
    await fetch(`${server.url}/api/slices/CLAIM-1`, {
      headers: { traceparent: `00-${trace}-b7ad6b7169203331-01` },
    });
    await fetch(`${server.url}/api/slices/NOPE-999`);
    await fetch(`${server.url}/api/slices/CLAIM-1?team=secret-team-name`);
    await hub.flush();
  } finally {
    await server.close();
  }
  const signals = sink.received.map((one) => one.url);
  expect(signals).toEqual(expect.arrayContaining(['/v1/metrics', '/v1/traces']));
  // The header the operator named is sent, and it is the collector alone that sees it.
  expect(sink.received[0]?.headers['x-scope-orgid']).toBe('team-secret-value');
  const all = sink.received.map((one) => one.text).join('\n');
  // What a request was about is never in what leaves.
  for (const leak of ['CLAIM-1', 'NOPE-999', 'secret-team-name', 'team-secret-value', '127.0.0.1']) {
    expect(all, leak).not.toContain(leak);
  }
  // The route template is.
  expect(all).toContain('/api/slices/:key');
  expect(all).toContain('rangefinder.http.server.requests');
  expect(all).toContain('rangefinder.http.server.duration');
  expect(all).toContain('"stringValue":"9.9.9-test"');
  // The caller's trace is continued.
  expect(all).toContain(trace);
  expect(all).toContain('"parentSpanId":"b7ad6b7169203331"');
  // The tenant of one config file is "default", and the platform exporter carries it.
  expect(all).toContain('rangefinder.tenant.id');
  // Process figures are the platform's.
  expect(all).toContain('rangefinder.process.uptime');
});

test('a collector that is down never changes how a request is answered', async () => {
  const sink = await collector();
  const endpoint = sink.endpoint;
  await sink.close();
  const file = TelemetryFileSchema.parse({
    enabled: true,
    endpoint,
    sampling: 1,
    limits: { timeoutMs: 500 },
  });
  const { hub } = makeTelemetryHub({ file, env: {}, version: '1' });
  const base = loadConfig(DEMO);
  const server = await startServer(
    { ...base, server: { host: '127.0.0.1', port: 0 } },
    { telemetryHub: hub },
  );
  try {
    const res = await fetch(`${server.url}/api/slices/CLAIM-1`);
    expect(res.status).toBe(200);
    await hub.flush();
    const [platform] = hub.exporters();
    expect(platform?.stats.lastStatus).toBe('unreachable');
    expect(platform?.stats.failed).toBeGreaterThan(0);
  } finally {
    await server.close();
  }
});

test('the Setup check names where telemetry goes and the last send, and says the collector is not known to accept it', async () => {
  const sink = await collector();
  closers.push(sink.close);
  const file = TelemetryFileSchema.parse({ enabled: true, endpoint: sink.endpoint, sampling: 1 });
  const { hub } = makeTelemetryHub({ file, env: {}, version: '1' });
  const config = { ...loadConfig(DEMO), telemetry: file };
  const server = await startServer(
    { ...config, server: { host: '127.0.0.1', port: 0 } },
    { telemetryHub: hub },
  );
  try {
    await fetch(`${server.url}/healthz`);
    await fetch(`${server.url}/api/slices/CLAIM-1`);
    await hub.flush();
    const parts = {
      ...checkParts(config, 'the config file', {}),
      telemetryStatus: () => hub.exporters()[0]?.stats ?? null,
    };
    const section = await checkSection(parts, 'telemetry');
    const text = section.lines.join('\n');
    expect(section.status).toBe('ok');
    expect(text).toContain('127.0.0.1');
    expect(text).toMatch(/not known/);
    expect(text).toMatch(/rangefinder telemetry test/);
    expect(text).toMatch(/Last send: ok at /);
    const without = await checkSection({ ...parts, telemetryStatus: undefined }, 'telemetry');
    expect(without.lines.join('\n')).toMatch(/last send is not known here/);
  } finally {
    await server.close();
  }
});

test('a section is there only when the config sets telemetry', async () => {
  const { checkSectionNames } = await import('./check.js');
  const base = loadConfig(DEMO);
  expect(checkSectionNames(base)).not.toContain('telemetry');
  expect(
    checkSectionNames({
      ...base,
      telemetry: TelemetryFileSchema.parse({ endpoint: 'https://c.example.test' }),
    }),
  ).toContain('telemetry');
});
