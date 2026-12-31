import { PortUnavailableError } from '@rangefinder-dev/ports';
import { CANARY, HOSTILE_FAILURES, HOSTILE_RESPONSES, REDIRECT_RESPONSE } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import {
  GrafanaConfigSchema,
  GrafanaObservability,
  MAX_QUERIES,
  MeasureQueriesSchema,
  ObservabilityConfigError,
  PrometheusConfigSchema,
  PrometheusObservability,
} from './index.js';
import { fakeGrafana, fakePrometheus } from './test-support/fake-observability.js';

const TOKEN = 'prom-token-first-contact';
const ERRORS = 'sum(rate(http_requests_total{service="checkout",code=~"5.."}[5m]))';
const LATENCY = 'histogram_quantile(0.95, sum by (le) (rate(latency_bucket{service="checkout"}[5m])))';

const queries = [
  { name: 'checkout-errors', label: 'Checkout error rate', query: ERRORS, unit: 'req/s' },
  { name: 'checkout-latency', label: 'Checkout p95 latency', query: LATENCY, unit: 's', mode: 'instant' },
];
const promConfig = (over: Record<string, unknown> = {}) =>
  PrometheusConfigSchema.parse({
    kind: 'prometheus',
    baseUrl: 'https://metrics.example.com',
    tokenEnv: 'EXAMPLE_PROM_TOKEN',
    queries,
    ...over,
  });
const grafanaConfig = (over: Record<string, unknown> = {}) =>
  GrafanaConfigSchema.parse({
    kind: 'grafana',
    baseUrl: 'https://dashboards.example.com',
    tokenEnv: 'EXAMPLE_GRAFANA_TOKEN',
    ...over,
  });

const AROUND = new Date('2026-12-01T10:00:00Z');
const NOW = new Date('2026-12-01T12:00:00Z');

async function causeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    expect(error).toBeInstanceOf(PortUnavailableError);
    return ((error as PortUnavailableError).cause as Error).message;
  }
  throw new Error('it did not fail');
}

describe('the settings', () => {
  test('an address is https with no credentials and no query', () => {
    for (const bad of [
      'http://metrics.example.com',
      'https://u:p@metrics.example.com',
      'https://m.example.com/?q=1',
      'nope',
    ]) {
      expect(PrometheusConfigSchema.safeParse({ kind: 'prometheus', baseUrl: bad }).success, bad).toBe(false);
    }
    expect(promConfig({ baseUrl: 'https://metrics.example.com/prometheus/' }).baseUrl).toBe(
      'https://metrics.example.com/prometheus',
    );
  });

  test('a token is named by variable, never held', () => {
    expect(
      PrometheusConfigSchema.safeParse({
        kind: 'prometheus',
        baseUrl: 'https://m.example.com',
        tokenEnv: 'abc def',
      }).success,
    ).toBe(false);
    expect(GrafanaConfigSchema.safeParse({ kind: 'grafana', baseUrl: 'https://m.example.com' }).success).toBe(
      false,
    );
  });

  test('queries are bounded in number, size and kind of character, and named once', () => {
    const one = { name: 'a', label: 'A', query: 'up' };
    expect(
      MeasureQueriesSchema.safeParse(
        Array.from({ length: MAX_QUERIES + 1 }, (_, i) => ({ ...one, name: `m${i}` })),
      ).success,
    ).toBe(false);
    expect(MeasureQueriesSchema.safeParse([{ ...one, query: 'x'.repeat(501) }]).success).toBe(false);
    expect(MeasureQueriesSchema.safeParse([{ ...one, query: 'up\u0000' }]).success).toBe(false);
    expect(MeasureQueriesSchema.safeParse([{ ...one, label: 'a\u202eb' }]).success).toBe(false);
    expect(MeasureQueriesSchema.safeParse([one, one]).success).toBe(false);
    expect(MeasureQueriesSchema.safeParse([{ ...one, name: 'Bad Name' }]).success).toBe(false);
    expect(MeasureQueriesSchema.safeParse([{ ...one, query: 'x'.repeat(500) }]).success).toBe(true);
  });

  test('the timeout and the caps have bounds', () => {
    for (const over of [
      { timeoutMs: 0 },
      { timeoutMs: 60_000 },
      { maxSeries: 11 },
      { maxPoints: 201 },
      { maxAlerts: 51 },
    ]) {
      expect(
        PrometheusConfigSchema.safeParse({ kind: 'prometheus', baseUrl: 'https://m.example.com', ...over })
          .success,
      ).toBe(false);
    }
  });

  test('a missing or odd token variable is the setup`s fault and says which variable, never a value', () => {
    expect(() => PrometheusObservability.fromEnv(promConfig(), {})).toThrow(ObservabilityConfigError);
    expect(() =>
      PrometheusObservability.fromEnv(promConfig(), { EXAMPLE_PROM_TOKEN: 'has a space' }),
    ).toThrow(/EXAMPLE_PROM_TOKEN/);
    try {
      PrometheusObservability.fromEnv(promConfig(), { EXAMPLE_PROM_TOKEN: 'has a space' });
    } catch (error) {
      expect((error as Error).message).not.toContain('has a space');
    }
    // No token variable named: nothing is sent.
    expect(() => PrometheusObservability.fromEnv(promConfig({ tokenEnv: undefined }), {})).not.toThrow();
  });
});

describe('Prometheus alerts', () => {
  const alerts = [
    {
      labels: { alertname: 'HighLatency', severity: 'warning' },
      annotations: { summary: 'slow' },
      state: 'pending',
      activeAt: '2026-12-01T09:58:00Z',
    },
    {
      labels: { alertname: 'CheckoutErrors', severity: 'page' },
      annotations: { summary: `Errors \u202eover 5%\u0000 ${TOKEN} ${'x'.repeat(400)}` },
      state: 'firing',
      activeAt: '2026-12-01T09:50:00Z',
    },
    { labels: { alertname: 'Old' }, state: 'inactive' },
  ];

  test('firing comes before pending, inactive is left out, and nothing is written', async () => {
    const fake = fakePrometheus({ token: TOKEN, alerts });
    const adapter = PrometheusObservability.fromEnv(
      promConfig(),
      { EXAMPLE_PROM_TOKEN: ` ${TOKEN}\n` },
      { fetch: fake.fetch },
    );
    const read = await adapter.alerts();
    expect(read.alerts.map((one) => [one.name, one.state])).toEqual([
      ['CheckoutErrors', 'firing'],
      ['HighLatency', 'pending'],
    ]);
    expect(read.alerts[0]?.since).toBe('2026-12-01T09:50:00.000Z');
    expect(read.alerts[0]?.severity).toBe('page');
    expect(read.source).toBe('prometheus');
    expect(fake.requests.map((one) => [one.method, one.path])).toEqual([['GET', '/api/v1/alerts']]);
    expect(fake.requests[0]?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  test('what a service says is cleaned, cut, and has the token taken out', async () => {
    const fake = fakePrometheus({ token: TOKEN, alerts });
    const adapter = new PrometheusObservability(promConfig(), TOKEN, { fetch: fake.fetch });
    const summary = (await adapter.alerts()).alerts[0]?.summary ?? '';
    expect(summary).not.toContain('\u202e');
    expect(summary).not.toContain('\u0000');
    expect(summary).not.toContain(TOKEN);
    expect(summary).toContain('[removed]');
    expect(summary.length).toBeLessThanOrEqual(300);
  });

  test('the list is capped and the rest counted', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      labels: { alertname: `A${i}` },
      state: 'firing',
      activeAt: '2026-12-01T09:00:00Z',
    }));
    const adapter = new PrometheusObservability(promConfig({ maxAlerts: 5 }), null, {
      fetch: fakePrometheus({ alerts: many }).fetch,
    });
    const read = await adapter.alerts();
    expect(read.alerts).toHaveLength(5);
    expect(read.notShown).toBe(25);
  });

  test('a service that wants a token and was given none is refused, in words with no address or token', async () => {
    const adapter = new PrometheusObservability(promConfig(), 'wrong-token', {
      fetch: fakePrometheus({ token: TOKEN }).fetch,
    });
    const cause = await causeOf(adapter.alerts());
    expect(cause).toBe('Prometheus answered 401');
    expect(cause).not.toContain('metrics.example.com');
  });
});

describe('Prometheus measures', () => {
  const series = (extra: Partial<{ metric: Record<string, string> }> = {}) => ({
    metric: { __name__: 'x', service: 'checkout', ...extra.metric },
    at: (seconds: number) => Math.round(seconds % 7),
  });

  test('each configured query is asked as written, read-only, around the moment', async () => {
    const fake = fakePrometheus({ results: { [ERRORS]: [series()], [LATENCY]: [series()] } });
    const adapter = new PrometheusObservability(promConfig(), null, { fetch: fake.fetch });
    const read = await adapter.measures(AROUND, NOW);
    expect(read.notes).toEqual([]);
    expect(read.measures.map((one) => [one.name, one.mode, one.unit])).toEqual([
      ['checkout-errors', 'range', 'req/s'],
      ['checkout-latency', 'instant', 's'],
    ]);
    const [range, instant] = fake.requests;
    expect(range?.method).toBe('GET');
    expect(range?.path).toBe('/api/v1/query_range');
    expect(range?.params.query).toBe(ERRORS);
    expect(Number(range?.params.end) - Number(range?.params.start)).toBe(3600);
    expect(Number(range?.params.start)).toBe(AROUND.getTime() / 1000 - 1800);
    expect(instant?.path).toBe('/api/v1/query');
    expect(instant?.params.query).toBe(LATENCY);
    expect(Number(instant?.params.time)).toBe(AROUND.getTime() / 1000);
    expect(new Set(fake.requests.map((one) => one.method))).toEqual(new Set(['GET']));
    expect(Object.keys(range?.params ?? {}).sort()).toEqual(['end', 'query', 'start', 'step']);
  });

  test('the span stops at now, and a moment after now is read as now', async () => {
    const fake = fakePrometheus({ results: { [ERRORS]: [series()] } });
    const adapter = new PrometheusObservability(promConfig({ queries: [queries[0]] }), null, {
      fetch: fake.fetch,
    });
    await adapter.measures(new Date('2026-12-01T11:50:00Z'), NOW);
    expect(Number(fake.requests[0]?.params.end)).toBe(NOW.getTime() / 1000);
    await adapter.measures(new Date('2027-01-01T00:00:00Z'), NOW);
    expect(Number(fake.requests[1]?.params.end)).toBe(NOW.getTime() / 1000);
    expect(Number(fake.requests[1]?.params.start)).toBeLessThan(NOW.getTime() / 1000);
  });

  test('points and series are capped, and the series left out are counted', async () => {
    const many = Array.from({ length: 6 }, (_, i) => series({ metric: { pod: `p${i}` } }));
    const fake = fakePrometheus({ results: { [ERRORS]: many } });
    const adapter = new PrometheusObservability(
      promConfig({ queries: [queries[0]], maxSeries: 2, maxPoints: 10 }),
      null,
      { fetch: fake.fetch },
    );
    const one = (await adapter.measures(AROUND, NOW)).measures[0];
    expect(one?.series).toHaveLength(2);
    expect(one?.seriesNotShown).toBe(4);
    expect(one?.series[0]?.points.length).toBeLessThanOrEqual(10);
    expect(one?.series[0]?.labels).toBe('service=checkout, pod=p0');
    expect(Number(fake.requests[0]?.params.step.replace('s', ''))).toBeGreaterThanOrEqual(15);
  });

  test('values that are not numbers are left out', async () => {
    const fetchWith = (async () =>
      new Response(
        JSON.stringify({
          status: 'success',
          data: {
            resultType: 'matrix',
            result: [
              {
                metric: {},
                values: [
                  [1, 'NaN'],
                  [2, '+Inf'],
                  [3, '4.5'],
                ],
              },
            ],
          },
        }),
      )) as unknown as typeof fetch;
    const adapter = new PrometheusObservability(promConfig({ queries: [queries[0]] }), null, {
      fetch: fetchWith,
    });
    const points = (await adapter.measures(AROUND, NOW)).measures[0]?.series[0]?.points;
    expect(points?.map((p) => p.value)).toEqual([4.5]);
  });

  test('a query the service refuses is a note, and the others are still asked', async () => {
    const fake = fakePrometheus({ results: { [LATENCY]: [series()] } });
    const adapter = new PrometheusObservability(promConfig(), null, { fetch: fake.fetch });
    const read = await adapter.measures(AROUND, NOW);
    expect(read.measures.map((one) => one.name)).toEqual(['checkout-latency']);
    expect(read.notes).toHaveLength(1);
    expect(read.notes[0]).toContain('checkout-errors');
    expect(read.notes[0]).not.toContain(ERRORS);
  });

  test('a service that cannot be reached stops the rest, and says how many were not asked', async () => {
    const fake = fakePrometheus({ results: { [ERRORS]: [series()] }, failing: { [ERRORS]: 503 } });
    const adapter = new PrometheusObservability(promConfig(), null, { fetch: fake.fetch });
    const read = await adapter.measures(AROUND, NOW);
    expect(read.measures).toEqual([]);
    expect(read.notes[0]).toMatch(/could not be read: Prometheus answered 503.*1 more were not asked/);
    expect(fake.requests).toHaveLength(1);
  });

  test('a result type that is not read is a failure in words, not a crash', async () => {
    const fetchWith = (async () =>
      new Response(
        JSON.stringify({ status: 'success', data: { resultType: 'string', result: [1, 'x'] } }),
      )) as unknown as typeof fetch;
    const adapter = new PrometheusObservability(promConfig({ queries: [queries[0]] }), null, {
      fetch: fetchWith,
    });
    const read = await adapter.measures(AROUND, NOW);
    expect(read.notes[0]).toContain('kind of result');
  });

  test('queries given by the app replace the config`s', async () => {
    const fake = fakePrometheus({ results: { up: [series()] } });
    const adapter = new PrometheusObservability(promConfig(), null, {
      fetch: fake.fetch,
      queries: [{ name: 'up', label: 'Up', query: 'up', unit: null, mode: 'instant' }],
    });
    expect((await adapter.measures(AROUND, NOW)).measures.map((one) => one.name)).toEqual(['up']);
  });

  test('with no queries it asks nothing', async () => {
    const fake = fakePrometheus();
    const adapter = new PrometheusObservability(promConfig({ queries: [] }), null, { fetch: fake.fetch });
    expect((await adapter.measures(AROUND, NOW)).measures).toEqual([]);
    expect(fake.requests).toEqual([]);
  });

  test('it links no dashboards, and says so', async () => {
    const adapter = new PrometheusObservability(promConfig(), null, { fetch: fakePrometheus().fetch });
    const read = await adapter.dashboards();
    expect(read.links).toEqual([]);
    expect(adapter.reads).toEqual({ alerts: true, measures: true, dashboards: false });
  });
});

describe('Grafana', () => {
  const rules = [
    {
      name: 'Checkout errors',
      annotations: { summary: 'from the rule' },
      alerts: [
        {
          labels: { alertname: 'Checkout errors', severity: 'critical' },
          state: 'Alerting',
          activeAt: '2026-12-01T09:40:00Z',
        },
        { labels: { alertname: 'Checkout errors', severity: 'critical' }, state: 'Normal' },
        { labels: { alertname: 'Checkout no data' }, state: 'NoData', activeAt: '2026-12-01T09:55:00Z' },
      ],
    },
    {
      name: 'Latency',
      alerts: [{ labels: { alertname: 'Latency' }, state: 'Pending', activeAt: '2026-12-01T09:59:00Z' }],
    },
    { name: 'recorded', type: 'recording' },
  ];

  test('firing state is read from the rules, and the rules are counted', async () => {
    const fake = fakeGrafana({ token: TOKEN, rules });
    const adapter = GrafanaObservability.fromEnv(
      grafanaConfig(),
      { EXAMPLE_GRAFANA_TOKEN: TOKEN },
      { fetch: fake.fetch },
    );
    const read = await adapter.alerts();
    expect(read.rules).toBe(2);
    expect(read.alerts.map((one) => [one.name, one.state])).toEqual([
      ['Checkout errors', 'firing'],
      ['Checkout no data', 'no-data'],
      ['Latency', 'pending'],
    ]);
    expect(read.alerts[0]?.summary).toBe('from the rule');
    expect(fake.requests.map((one) => [one.method, one.path])).toEqual([
      ['GET', '/api/prometheus/grafana/api/v1/rules'],
    ]);
  });

  test('dashboards are linked from the address in the config and the dashboard`s id', async () => {
    const fake = fakeGrafana({
      token: TOKEN,
      dashboards: [
        { uid: 'abc123', title: 'Checkout \u202eoverview', tags: ['ops'] },
        { uid: 'def456', title: 'Other', tags: [] },
        { uid: 'ghi789', title: 'Third', tags: ['ops'] },
      ],
    });
    const adapter = new GrafanaObservability(
      grafanaConfig({ maxDashboards: 1, dashboardTag: 'ops' }),
      TOKEN,
      { fetch: fake.fetch },
    );
    const read = await adapter.dashboards();
    expect(read.links).toEqual([
      { source: 'grafana', title: 'Checkout overview', url: 'https://dashboards.example.com/d/abc123' },
    ]);
    expect(read.notShown).toBe(1);
    expect(fake.requests[0]?.params).toMatchObject({ type: 'dash-db', tag: 'ops', limit: '2' });
  });

  test('a dashboard whose id is not plain is not linked', async () => {
    const fetchWith = (async () =>
      new Response(
        JSON.stringify([{ uid: '../../evil', title: 'x', type: 'dash-db' }]),
      )) as unknown as typeof fetch;
    const adapter = new GrafanaObservability(grafanaConfig(), TOKEN, { fetch: fetchWith });
    await expect(adapter.dashboards()).rejects.toBeInstanceOf(PortUnavailableError);
  });

  test('it reads no measures, and says so', async () => {
    const fake = fakeGrafana({ token: TOKEN });
    const adapter = new GrafanaObservability(grafanaConfig(), TOKEN, { fetch: fake.fetch });
    const read = await adapter.measures();
    expect(read.measures).toEqual([]);
    expect(read.notes[0]).toContain('no measures');
    expect(fake.requests).toEqual([]);
    expect(adapter.reads).toEqual({ alerts: true, measures: false, dashboards: true });
  });

  test('a wrong token is refused in words with no token in them', async () => {
    const adapter = new GrafanaObservability(grafanaConfig(), 'wrong', {
      fetch: fakeGrafana({ token: TOKEN }).fetch,
    });
    expect(await causeOf(adapter.alerts())).toBe('Grafana answered 401');
  });
});

describe('a real service answers badly', () => {
  const makers: Array<[string, (fetchWith: typeof fetch) => { alerts(): Promise<unknown> }]> = [
    [
      'Prometheus',
      (fetchWith) =>
        new PrometheusObservability(promConfig({ baseUrl: 'https://tenant-host.example' }), TOKEN, {
          fetch: fetchWith,
        }),
    ],
    [
      'Grafana',
      (fetchWith) =>
        new GrafanaObservability(grafanaConfig({ baseUrl: 'https://tenant-host.example' }), TOKEN, {
          fetch: fetchWith,
        }),
    ],
  ];
  for (const [name, make] of makers) {
    for (const hostile of [...HOSTILE_RESPONSES, REDIRECT_RESPONSE]) {
      test(`${name}: ${hostile.name}`, async () => {
        const cause = await causeOf(make((async () => hostile.make()) as unknown as typeof fetch).alerts());
        expect(cause).toMatch(hostile.cause);
        for (const secret of [TOKEN, 'tenant-host', CANARY]) expect(cause).not.toContain(secret);
      });
    }
    for (const failure of HOSTILE_FAILURES) {
      test(`${name}: ${failure.name}`, async () => {
        const cause = await causeOf(
          make((async () => {
            throw failure.error();
          }) as unknown as typeof fetch).alerts(),
        );
        expect(cause).toMatch(failure.cause);
        for (const secret of [TOKEN, 'tenant-host', CANARY]) expect(cause).not.toContain(secret);
      });
    }
  }

  test('an answer larger than the bound is refused unread', async () => {
    const big = (async () => new Response('x'.repeat(1_200_000), { status: 200 })) as unknown as typeof fetch;
    const adapter = new PrometheusObservability(promConfig(), null, { fetch: big });
    expect(await causeOf(adapter.alerts())).toMatch(/more than 1000000 bytes/);
  });

  test('a request is given a timeout and never follows a redirect', async () => {
    let seen: RequestInit | undefined;
    const spy = (async (_url: string, init?: RequestInit) => {
      seen = init;
      return new Response(JSON.stringify({ status: 'success', data: { alerts: [] } }));
    }) as unknown as typeof fetch;
    await new PrometheusObservability(promConfig(), null, { fetch: spy }).alerts();
    expect(seen?.redirect).toBe('error');
    expect(seen?.signal).toBeInstanceOf(AbortSignal);
    expect(seen?.method).toBe('GET');
    expect(seen?.body).toBeUndefined();
  });
});
