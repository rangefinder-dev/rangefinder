import { formatTraceparent, parseTraceparent } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { checkEndpoint, endpointHost, parseHeaderText, TelemetryConfigError } from './headers.js';
import { type ExporterSettings, TelemetryHub } from './hub.js';
import { fakeCollector } from './test-support.js';

const settings = (over: Partial<ExporterSettings> = {}): ExporterSettings => ({
  endpoint: 'https://collector.example.test',
  headers: {},
  serviceName: 'rangefinder',
  signals: { metrics: true, traces: true, logs: true },
  sampling: 1,
  exportIntervalMs: 60_000,
  ...over,
});

function twoSinks() {
  const platform = fakeCollector();
  const tenant = fakeCollector();
  const hub = new TelemetryHub({
    version: '1.0.0',
    instanceId: 'i1',
    platform: settings(),
    fetch: platform.fetch,
    tenantFetch: () => tenant.fetch,
  });
  hub.setTenantExporter('acme', settings({ endpoint: 'https://theirs.example.test' }));
  return { hub, platform, tenant };
}

describe('routing: platform and tenant', () => {
  test('the platform exporter gets every tenant with its id; a tenant exporter gets only its own, with none', async () => {
    const { hub, platform, tenant } = twoSinks();
    hub.forTenant('acme').count('rangefinder.limit.hits', 1, { 'rangefinder.limit': 'rate' });
    hub.forTenant('other').count('rangefinder.limit.hits', 1, { 'rangefinder.limit': 'rate' });
    hub.platform.gauge('rangefinder.tenants', 2, { 'rangefinder.tenant.status': 'active' });
    await hub.flush();
    const platformText = platform.received.map((r) => r.text).join('');
    expect(platformText).toContain('"stringValue":"acme"');
    expect(platformText).toContain('"stringValue":"other"');
    expect(platformText).toContain('rangefinder.tenants');
    const tenantText = tenant.received.map((r) => r.text).join('');
    expect(tenantText).toContain('rangefinder.limit.hits');
    expect(tenantText).not.toContain('acme');
    expect(tenantText).not.toContain('other');
    expect(tenantText).not.toContain('rangefinder.tenants');
    expect(tenantText).not.toContain('rangefinder.tenant.id');
    expect(tenant.received[0]?.url).toBe('https://theirs.example.test/v1/metrics');
    // A tenant cannot make itself look like another by passing the attribute.
    hub
      .forTenant('acme')
      .count('rangefinder.limit.hits', 1, { 'rangefinder.limit': 'rate', 'rangefinder.tenant.id': 'other' });
    await hub.flush();
    expect(tenant.received.at(-1)?.text).not.toContain('other');
  });

  test('the counters of each destination are kept apart', async () => {
    const { hub } = twoSinks();
    hub.forTenant('acme').count('rangefinder.limit.hits', 1, { 'rangefinder.limit': 'rate' });
    await hub.flush();
    const list = hub.exporters();
    expect(list.map((one) => [one.id, one.kind])).toEqual([
      ['platform', 'platform'],
      ['acme', 'tenant'],
    ]);
    // The platform's own also sent the process gauges; the tenant's is its one counter.
    expect(list[0]?.stats.sent).toBeGreaterThan(1);
    expect(list[1]?.stats.sent).toBe(1);
  });

  test('taking a tenant exporter away stops sending to it', async () => {
    const { hub, tenant } = twoSinks();
    hub.setTenantExporter('acme', null);
    hub.forTenant('acme').count('rangefinder.limit.hits', 1, { 'rangefinder.limit': 'rate' });
    await hub.flush();
    expect(tenant.received).toHaveLength(0);
    expect(hub.hasTenantExporter('acme')).toBe(false);
  });

  test('spans: children share the trace, carry the parent and are routed the same way', async () => {
    const { hub, platform, tenant } = twoSinks();
    const t = hub.forTenant('acme');
    const parent = t.startSpan('rangefinder.server.request', { 'http.route': '/api/x' });
    t.within(parent, () => {
      const child = t.startSpan('rangefinder.adapter.call', { 'rangefinder.adapter': 'jira' });
      expect(child.context().traceId).toBe(parent.context().traceId);
      child.end();
    });
    parent.end();
    await hub.flush();
    type Traces = {
      resourceSpans: { scopeSpans: { spans: { spanId: string; parentSpanId?: string }[] }[] }[];
    };
    const body = platform.received.find((r) => r.signal === 'traces')?.body as Traces | undefined;
    const spans = body?.resourceSpans[0]?.scopeSpans[0]?.spans;
    const child = spans?.find((s) => s.parentSpanId);
    expect(child?.parentSpanId).toBe(parent.context().spanId);
    expect(tenant.received.find((r) => r.signal === 'traces')?.text).not.toContain('acme');
    expect(platform.received.find((r) => r.signal === 'traces')?.text).toContain('acme');
  });

  test('an incoming trace that is not sampled stays unsampled; sampling 0 records nothing', async () => {
    const { hub, platform } = twoSinks();
    const t = hub.forTenant('acme');
    const off = t.startSpan(
      'rangefinder.server.request',
      {},
      { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), sampled: false },
    );
    expect(off.context().sampled).toBe(false);
    off.end();
    await hub.flush();
    expect(platform.received.filter((r) => r.signal === 'traces')).toHaveLength(0);

    const quiet = new TelemetryHub({
      version: '1',
      platform: settings({ sampling: 0 }),
      fetch: platform.fetch,
    });
    const span = quiet.platform.startSpan('rangefinder.server.request');
    expect(span.context().sampled).toBe(false);
  });

  test('logs are scrubbed, correlated with the current span and carry no tenant id to a tenant', async () => {
    const { hub, platform, tenant } = twoSinks();
    const t = hub.forTenant('acme', (text) => text.replaceAll('hunter2hunter2', '[removed]'));
    const span = t.startSpan('rangefinder.server.request');
    t.within(span, () =>
      t.log('error', 'failed for a@example.test at https://jira.example.test/x?k=1 with hunter2hunter2', {
        'rangefinder.code': 'E_X',
      }),
    );
    span.end();
    await hub.flush();
    for (const text of [platform, tenant].map(
      (c) => c.received.find((r) => r.signal === 'logs')?.text ?? '',
    )) {
      expect(text).not.toContain('a@example.test');
      expect(text).not.toContain('jira.example.test');
      expect(text).not.toContain('hunter2hunter2');
      expect(text).toContain(span.context().traceId);
    }
  });

  test('a hub with nothing configured does nothing and does not throw', async () => {
    const hub = new TelemetryHub({ version: '1' });
    expect(hub.active).toBe(false);
    hub.forTenant('acme').count('rangefinder.limit.hits', 1);
    await hub.shutdown();
  });

  test('process gauges are collected for the platform exporter', async () => {
    const platform = fakeCollector();
    const hub = new TelemetryHub({ version: '1', platform: settings(), fetch: platform.fetch });
    hub.addCollector(() =>
      hub.platform.gauge('rangefinder.tenants', 1, { 'rangefinder.tenant.status': 'total' }),
    );
    hub.start();
    await hub.flush();
    await hub.shutdown();
    const names = platform.received.flatMap((r) =>
      [...r.text.matchAll(/"name":"(rangefinder\.[a-z._]+)"/g)].map((m) => m[1]),
    );
    expect(names).toEqual(
      expect.arrayContaining([
        'rangefinder.process.uptime',
        'rangefinder.process.heap.used',
        'rangefinder.tenants',
      ]),
    );
  });
});

describe('traceparent', () => {
  const valid = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
  test('parses a valid header and formats it back', () => {
    const context = parseTraceparent(valid);
    expect(context).toEqual({
      traceId: '0af7651916cd43dd8448eb211c80319c',
      spanId: 'b7ad6b7169203331',
      sampled: true,
    });
    expect(formatTraceparent(context as NonNullable<typeof context>)).toBe(valid);
    expect(parseTraceparent(valid.replace(/01$/, '00'))?.sampled).toBe(false);
  });
  test.each([
    null,
    undefined,
    '',
    'garbage',
    '01-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
    '00-00000000000000000000000000000000-b7ad6b7169203331-01',
    '00-0af7651916cd43dd8448eb211c80319c-0000000000000000-01',
    '00-0AF7651916CD43DD8448EB211C80319C-b7ad6b7169203331-01',
    `${valid}-extra`,
  ])('refuses %s', (header) => {
    expect(parseTraceparent(header)).toBeNull();
  });
});

describe('headers and endpoints', () => {
  test('header lines and a single bearer', () => {
    expect(parseHeaderText('X-Scope-OrgID: team\nAuthorization: Bearer abc')).toEqual({
      'X-Scope-OrgID': 'team',
      Authorization: 'Bearer abc',
    });
    expect(parseHeaderText('abc123')).toEqual({ Authorization: 'Bearer abc123' });
  });
  test('what cannot be used is refused without quoting the text', () => {
    for (const text of [
      '',
      'a b',
      'Content-Type: text/plain',
      'Host: x',
      'Bad Name: v',
      'X: v\r\nY: z\u0000',
    ]) {
      let said = '';
      try {
        parseHeaderText(text);
      } catch (error) {
        expect(error).toBeInstanceOf(TelemetryConfigError);
        said = (error as Error).message;
      }
      expect(said, text).not.toBe('');
      expect(said).not.toContain('Bad Name');
    }
  });
  test('https only, http only for a loopback host, no login or query', () => {
    expect(checkEndpoint('https://collector.example.test:4318/base').host).toBe(
      'collector.example.test:4318',
    );
    expect(checkEndpoint('http://127.0.0.1:4318').hostname).toBe('127.0.0.1');
    expect(checkEndpoint('http://localhost:4318').hostname).toBe('localhost');
    for (const bad of [
      'http://collector.example.test',
      'ftp://x',
      'https://u:p@x.test',
      'https://x.test/?k=1',
      'nope',
    ]) {
      expect(() => checkEndpoint(bad), bad).toThrow(TelemetryConfigError);
    }
    expect(endpointHost('https://collector.example.test:4318/secret/path?k=v')).toBe(
      'collector.example.test:4318',
    );
  });
});
