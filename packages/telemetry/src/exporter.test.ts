import { describe, expect, test } from 'vitest';
import { type ExporterOptions, OtlpExporter } from './exporter.js';
import { type Answer, fakeCollector } from './test-support.js';

const RESOURCE = { serviceName: 'rangefinder', serviceVersion: '1.2.3', instanceId: 'abc' };
const T0 = 1_700_000_000_000;

function make(answers: Answer[] = [], over: Partial<ExporterOptions> = {}) {
  const collector = fakeCollector(answers);
  const sleeps: number[] = [];
  const exporter = new OtlpExporter({
    endpoint: 'https://collector.example.test:4318',
    headers: { Authorization: 'Bearer test-token-value' },
    resource: RESOURCE,
    signals: { metrics: true, traces: true, logs: true },
    sampling: 1,
    exportIntervalMs: 60_000,
    fetch: collector.fetch,
    platform: true,
    now: () => T0,
    random: () => 0.5,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    ...over,
  });
  return { exporter, ...collector, sleeps };
}

const span = (over: Record<string, unknown> = {}) => ({
  traceId: '0af7651916cd43dd8448eb211c80319c',
  spanId: 'b7ad6b7169203331',
  name: 'rangefinder.server.request',
  kind: 'server' as const,
  startMs: T0,
  endMs: T0 + 12.5,
  attrs: {
    'http.route': '/api/slices/:id',
    'http.request.method': 'GET',
    'http.response.status_class': '2xx',
  },
  status: 'ok' as const,
  ...over,
});

describe('encoding (golden)', () => {
  test('metrics: a counter, a gauge and a histogram, as OTLP JSON', async () => {
    const { exporter, received } = make();
    exporter.count('rangefinder.http.server.requests', 2, {
      'http.route': '/api/slices/:id',
      'http.request.method': 'GET',
      'http.response.status_class': '2xx',
    });
    exporter.gauge('rangefinder.tenants', 3, { 'rangefinder.tenant.status': 'active' });
    exporter.record('rangefinder.adapter.duration', 0.03, {
      'rangefinder.adapter': 'jira',
      'rangefinder.operation': 'read',
      'rangefinder.outcome': 'ok',
    });
    await exporter.flush();
    expect(received).toHaveLength(1);
    const first = received[0];
    expect(first?.url).toBe('https://collector.example.test:4318/v1/metrics');
    expect(first?.headers['content-type']).toBe('application/json');
    expect(first?.headers.authorization).toBe('Bearer test-token-value');
    expect(first?.redirect).toBe('manual');
    expect(first?.body).toEqual({
      resourceMetrics: [
        {
          resource: {
            attributes: [
              { key: 'service.name', value: { stringValue: 'rangefinder' } },
              { key: 'service.version', value: { stringValue: '1.2.3' } },
              { key: 'service.instance.id', value: { stringValue: 'abc' } },
            ],
          },
          scopeMetrics: [
            {
              scope: { name: 'rangefinder', version: '1.2.3' },
              metrics: [
                {
                  name: 'rangefinder.http.server.requests',
                  description: 'HTTP requests answered, by route template and status class.',
                  unit: '{request}',
                  sum: {
                    dataPoints: [
                      {
                        attributes: [
                          { key: 'http.route', value: { stringValue: '/api/slices/:id' } },
                          { key: 'http.request.method', value: { stringValue: 'GET' } },
                          { key: 'http.response.status_class', value: { stringValue: '2xx' } },
                        ],
                        startTimeUnixNano: '1700000000000000000',
                        timeUnixNano: '1700000000000000000',
                        asInt: '2',
                      },
                    ],
                    aggregationTemporality: 2,
                    isMonotonic: true,
                  },
                },
                {
                  name: 'rangefinder.adapter.duration',
                  description: 'How long calls to a connected system took.',
                  unit: 's',
                  histogram: {
                    dataPoints: [
                      {
                        attributes: [
                          { key: 'rangefinder.adapter', value: { stringValue: 'jira' } },
                          { key: 'rangefinder.operation', value: { stringValue: 'read' } },
                          { key: 'rangefinder.outcome', value: { stringValue: 'ok' } },
                        ],
                        startTimeUnixNano: '1700000000000000000',
                        timeUnixNano: '1700000000000000000',
                        count: '1',
                        sum: 0.03,
                        bucketCounts: ['0', '0', '0', '1', '0', '0', '0', '0', '0', '0', '0', '0'],
                        explicitBounds: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
                      },
                    ],
                    aggregationTemporality: 2,
                  },
                },
                {
                  name: 'rangefinder.tenants',
                  description: 'Tenants on this deployment by status (the platform exporter only).',
                  unit: '{tenant}',
                  gauge: {
                    dataPoints: [
                      {
                        attributes: [{ key: 'rangefinder.tenant.status', value: { stringValue: 'active' } }],
                        timeUnixNano: '1700000000000000000',
                        asDouble: 3,
                      },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    });
  });

  test('traces: ids as lower case hex, times as nanosecond strings, kind and status as numbers', async () => {
    const { exporter, received } = make();
    exporter.span(span({ parentSpanId: '00f067aa0ba902b7' }));
    await exporter.flush();
    expect(received[0]?.url).toMatch(/\/v1\/traces$/);
    expect(received[0]?.body).toEqual({
      resourceSpans: [
        {
          resource: expect.any(Object),
          scopeSpans: [
            {
              scope: { name: 'rangefinder', version: '1.2.3' },
              spans: [
                {
                  traceId: '0af7651916cd43dd8448eb211c80319c',
                  spanId: 'b7ad6b7169203331',
                  parentSpanId: '00f067aa0ba902b7',
                  name: 'rangefinder.server.request',
                  kind: 2,
                  startTimeUnixNano: '1700000000000000000',
                  endTimeUnixNano: '1700000000012500000',
                  attributes: [
                    { key: 'http.route', value: { stringValue: '/api/slices/:id' } },
                    { key: 'http.request.method', value: { stringValue: 'GET' } },
                    { key: 'http.response.status_class', value: { stringValue: '2xx' } },
                  ],
                  status: { code: 1 },
                },
              ],
            },
          ],
        },
      ],
    });
  });

  test('logs: severity as a number and text, the body, and the trace it belongs to', async () => {
    const { exporter, received } = make();
    exporter.log({
      atMs: T0,
      severity: 'warn',
      body: 'Background work could not start.',
      attrs: { 'rangefinder.code': 'E_START' },
      traceId: '0af7651916cd43dd8448eb211c80319c',
      spanId: 'b7ad6b7169203331',
    });
    await exporter.flush();
    expect(received[0]?.url).toMatch(/\/v1\/logs$/);
    expect(received[0]?.body).toEqual({
      resourceLogs: [
        {
          resource: expect.any(Object),
          scopeLogs: [
            {
              scope: { name: 'rangefinder', version: '1.2.3' },
              logRecords: [
                {
                  timeUnixNano: '1700000000000000000',
                  observedTimeUnixNano: '1700000000000000000',
                  severityNumber: 13,
                  severityText: 'WARN',
                  body: { stringValue: 'Background work could not start.' },
                  attributes: [{ key: 'rangefinder.code', value: { stringValue: 'E_START' } }],
                  traceId: '0af7651916cd43dd8448eb211c80319c',
                  spanId: 'b7ad6b7169203331',
                },
              ],
            },
          ],
        },
      ],
    });
  });
});

describe('the allow-list', () => {
  test('an attribute key that is not allowed is dropped and counted, never sent', async () => {
    const { exporter, received } = make();
    exporter.count('rangefinder.http.server.requests', 1, {
      'http.route': '/api/slices/:id',
      'ticket.key': 'AB-123',
      'user.email': 'a@example.test',
    });
    await exporter.flush();
    const text = received[0]?.text ?? '';
    expect(text).not.toContain('AB-123');
    expect(text).not.toContain('example.test');
    expect(exporter.stats().attributesDropped).toBe(2);
  });

  test('a metric or a span that is not in the catalog is dropped and counted', async () => {
    const { exporter, received } = make();
    exporter.count('rangefinder.made.up', 1);
    exporter.span(span({ name: 'GET /api/slices/AB-123' }));
    await exporter.flush();
    expect(received).toHaveLength(0);
    expect(exporter.stats().attributesDropped).toBe(2);
  });

  test('a value that does not fit its rule is replaced by a fixed word', async () => {
    const { exporter, received } = make();
    exporter.count('rangefinder.http.server.requests', 1, {
      'http.route': '/api/slices/AB-123',
      'http.request.method': 'BREW',
      'http.response.status_class': '2xx',
    });
    exporter.count('rangefinder.http.server.requests', 1, { 'http.route': '/api/items/12345' });
    await exporter.flush();
    const text = received[0]?.text ?? '';
    expect(text).not.toContain('AB-123');
    expect(text).not.toContain('12345');
    expect(text).not.toContain('BREW');
    expect(text).toContain('/other');
    expect(text).toContain('OTHER');
  });

  test('the tenant id goes to the platform exporter only', async () => {
    const platform = make();
    const tenant = make([], { platform: false });
    for (const one of [platform, tenant]) {
      one.exporter.count('rangefinder.limit.hits', 1, {
        'rangefinder.limit': 'rate',
        'rangefinder.tenant.id': 'acme',
      });
      await one.exporter.flush();
    }
    expect(platform.received[0]?.text).toContain('rangefinder.tenant.id');
    expect(tenant.received[0]?.text).not.toContain('rangefinder.tenant.id');
    expect(tenant.exporter.stats().attributesDropped).toBe(1);
  });

  test('a platform-only metric is not sent by a tenant exporter', async () => {
    const tenant = make([], { platform: false });
    tenant.exporter.gauge('rangefinder.process.uptime', 5);
    await tenant.exporter.flush();
    expect(tenant.received).toHaveLength(0);
  });

  test('the secret in a header never reaches a body, the stats or an error', async () => {
    const { exporter, received } = make(['throw', 'throw']);
    exporter.count('rangefinder.limit.hits', 1, { 'rangefinder.limit': 'rate' });
    await exporter.flush();
    expect(JSON.stringify(received.map((r) => r.text))).not.toContain('test-token-value');
    expect(JSON.stringify(exporter.stats())).not.toContain('test-token-value');
  });
});

describe('sending', () => {
  test('a partial success is a count and a fixed word, never the collector words', async () => {
    const { exporter } = make([
      {
        status: 200,
        body: '{"partialSuccess":{"rejectedDataPoints":"1","errorMessage":"AB-123 is not ok"}}',
      },
    ]);
    exporter.count('rangefinder.limit.hits', 1, { 'rangefinder.limit': 'rate' });
    exporter.count('rangefinder.limit.hits', 1, { 'rangefinder.limit': 'quota' });
    await exporter.flush();
    const stats = exporter.stats();
    expect(stats.lastStatus).toBe('partial');
    expect(stats.sent).toBe(1);
    expect(stats.failed).toBe(1);
    expect(JSON.stringify(stats)).not.toContain('AB-123');
  });

  test('a redirect is refused, not followed', async () => {
    const { exporter, received } = make([
      { status: 307, headers: { location: 'https://elsewhere.example.test/' } },
    ]);
    exporter.count('rangefinder.limit.hits', 1, { 'rangefinder.limit': 'rate' });
    await exporter.flush();
    expect(received).toHaveLength(1);
    expect(exporter.stats().lastStatus).toBe('refused');
    expect(exporter.stats().failed).toBe(1);
  });

  test('a failure is tried once more after a short random wait, then dropped', async () => {
    const { exporter, received, sleeps } = make(['throw', 'throw']);
    exporter.span(span());
    await exporter.flush();
    expect(received).toHaveLength(2);
    expect(sleeps).toEqual([300]);
    const stats = exporter.stats();
    expect(stats.lastStatus).toBe('unreachable');
    expect(stats.failed).toBe(1);
    expect(stats.bySignal.traces.failed).toBe(1);
  });

  test('the second try can succeed', async () => {
    const { exporter, received } = make([{ status: 503 }, { status: 200 }]);
    exporter.span(span());
    await exporter.flush();
    expect(received).toHaveLength(2);
    expect(exporter.stats()).toMatchObject({ lastStatus: 'ok', sent: 1, failed: 0 });
  });

  test('a 400 is not tried again, and a timeout and a refused host are named', async () => {
    const bad = make([{ status: 400 }]);
    bad.exporter.span(span());
    await bad.exporter.flush();
    expect(bad.received).toHaveLength(1);
    expect(bad.exporter.stats().lastStatus).toBe('rejected');

    const slow = make(['timeout', 'timeout']);
    slow.exporter.span(span());
    await slow.exporter.flush();
    expect(slow.exporter.stats().lastStatus).toBe('timeout');

    const denied = make(['refuse']);
    denied.exporter.span(span());
    await denied.exporter.flush();
    expect(denied.received).toHaveLength(1);
    expect(denied.exporter.stats().lastStatus).toBe('refused');
  });

  test('a collector that is down does not get the rest of the queue at once', async () => {
    const { exporter, received } = make(['throw', 'throw'], { limits: { maxBatch: 2, maxQueue: 100 } });
    for (let i = 0; i < 5; i += 1) exporter.span(span({ spanId: `b7ad6b716920333${i}` }));
    await exporter.flush();
    expect(received).toHaveLength(2);
    expect(exporter.stats().failed).toBe(2);
  });

  test('the queue is bounded and the oldest is dropped', () => {
    const { exporter } = make([], { limits: { maxQueue: 3, maxBatch: 100 } });
    for (let i = 0; i < 5; i += 1) exporter.span(span({ spanId: `b7ad6b716920333${i}` }));
    expect(exporter.stats().dropped).toBe(2);
    expect(exporter.stats().bySignal.traces.dropped).toBe(2);
  });

  test('a batch is cut to maxBatch, and a payload over the cap is sent in halves', async () => {
    const { exporter, received } = make([], {
      limits: { maxBatch: 4, maxQueue: 100, maxPayloadBytes: 1500 },
    });
    for (let i = 0; i < 4; i += 1) exporter.span(span({ spanId: `b7ad6b716920333${i}` }));
    await exporter.flush();
    expect(received.length).toBeGreaterThan(1);
    for (const one of received) expect(Buffer.byteLength(one.text)).toBeLessThanOrEqual(1500);
    expect(exporter.stats().sent).toBe(4);
  });

  test('one item bigger than the cap is dropped, not sent', async () => {
    const { exporter, received } = make([], { limits: { maxPayloadBytes: 200 } });
    exporter.span(span());
    await exporter.flush();
    expect(received).toHaveLength(0);
    expect(exporter.stats().dropped).toBe(1);
  });

  test('metric series are bounded', () => {
    const { exporter } = make([], { limits: { maxSeries: 2 } });
    for (const route of ['/a', '/b', '/c', '/d'])
      exporter.count('rangefinder.http.server.requests', 1, { 'http.route': route });
    expect(exporter.stats().dropped).toBe(2);
  });

  test('a signal that is off sends nothing', async () => {
    const { exporter, received } = make([], { signals: { metrics: false, traces: false, logs: true } });
    exporter.count('rangefinder.limit.hits', 1, { 'rangefinder.limit': 'rate' });
    exporter.span(span());
    exporter.log({ atMs: T0, severity: 'info', body: 'hello', attrs: {} });
    await exporter.flush();
    expect(received.map((r) => r.signal)).toEqual(['logs']);
  });

  test('shutdown sends what is held and gives up at its deadline', async () => {
    const { exporter, received } = make();
    exporter.span(span());
    await exporter.shutdown();
    expect(received).toHaveLength(1);
    // After shutdown, nothing more is taken.
    exporter.span(span());
    await exporter.flush();
    expect(received).toHaveLength(1);

    const hang = make([], {
      fetch: () => new Promise<Response>(() => undefined),
      limits: { shutdownMs: 20, timeoutMs: 10 },
      now: () => Date.now(),
    });
    hang.exporter.span(span());
    const started = Date.now();
    await hang.exporter.shutdown();
    expect(Date.now() - started).toBeLessThan(1000);
  });

  test('nothing here throws into the caller, whatever it is given', () => {
    const { exporter } = make();
    expect(() => {
      exporter.count('rangefinder.limit.hits', Number.NaN);
      exporter.count('rangefinder.limit.hits', -1);
      exporter.gauge('rangefinder.tenants', Number.POSITIVE_INFINITY);
      exporter.record('rangefinder.adapter.duration', -5);
      exporter.log({ atMs: Number.NaN, severity: 'info', body: 'x', attrs: {} });
    }).not.toThrow();
  });

  test('sampling: a fixed share of trace ids, the same for every span of a trace', async () => {
    const none = make([], { sampling: 0 });
    none.exporter.span(span());
    await none.exporter.flush();
    expect(none.received).toHaveLength(0);

    const half = make([], { sampling: 0.5 });
    expect(half.exporter.sampled('00000000000000000000000000000001')).toBe(true);
    expect(half.exporter.sampled('ffffffff000000000000000000000001')).toBe(false);
    expect(half.exporter.sampled('0af7651916cd43dd8448eb211c80319c')).toBe(
      half.exporter.sampled('0af7651916cd43dd8448eb211c80319c'),
    );
  });
});
