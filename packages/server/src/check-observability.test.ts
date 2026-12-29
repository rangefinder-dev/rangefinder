import {
  InMemorySourceControl,
  InMemoryTracker,
  sampleData,
  sampleSourceControl,
} from '@rangefinder-dev/adapter-memory';
import { GrafanaObservability, PrometheusObservability } from '@rangefinder-dev/adapter-observability';
import { type RangefinderConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import {
  fakeGrafana,
  fakePrometheus,
} from '../../adapter-observability/src/test-support/fake-observability.js';
import { CHECK_TITLES, type CheckParts, checkSetup } from './check.js';
import { checkParts, secretsOf } from './check-parts.js';

/*
 * The Setup check of the alerts and measures source: read only, in plain words, naming the setting
 * to change, and never repeating the token or an address. Only stand-ins answer.
 */

const TOKEN = 'tok-secret-observability';
const ERRORS = 'sum(rate(errors[5m]))';
const queries = [
  { name: 'errors', label: 'Errors', query: ERRORS, unit: 'req/s' },
  { name: 'broken', label: 'Broken', query: 'sum(' },
];

function config(observability: Record<string, unknown> | undefined): RangefinderConfig {
  return RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: false, operate: true },
    tracker: { kind: 'memory' },
    sourceControl: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'u', name: 'Ada', email: 'ada@example.com' } },
    ...(observability ? { observability } : {}),
  });
}

function parts(given: RangefinderConfig, observability: CheckParts['observability']): CheckParts {
  const tracker = new InMemoryTracker(sampleData());
  return {
    config: given,
    configPath: '/etc/rangefinder/config.yaml',
    tracker: () => ({ tracker, trackerWriter: null }),
    sourceControl: () => new InMemorySourceControl(sampleSourceControl()),
    agent: () => null,
    notifier: () => null,
    ...(observability ? { observability } : {}),
  };
}

const prometheusSection = {
  kind: 'prometheus',
  baseUrl: 'https://metrics.example.com',
  tokenEnv: 'PROM_TOKEN',
  queries,
};
const find = (report: Awaited<ReturnType<typeof checkSetup>>) =>
  report.sections.find((one) => one.name === 'observability');

test('with nothing configured the report has no such section, as before', async () => {
  const report = await checkSetup(parts(config(undefined), undefined));
  expect(find(report)).toBeUndefined();
  expect(report.sections.map((one) => one.name)).not.toContain('observability');
});

test('Prometheus: the alerts, each measure and what was refused are reported, read only', async () => {
  const fake = fakePrometheus({
    token: TOKEN,
    alerts: [
      { labels: { alertname: 'A' }, state: 'firing' },
      { labels: { alertname: 'B' }, state: 'pending' },
    ],
    results: { [ERRORS]: [{ metric: {}, at: () => 1 }] },
  });
  const given = config(prometheusSection);
  const report = await checkSetup(
    parts(given, () =>
      PrometheusObservability.fromEnv(
        given.observability as never,
        { PROM_TOKEN: TOKEN },
        { fetch: fake.fetch },
      ),
    ),
  );
  const one = find(report);
  expect(one?.title).toBe(CHECK_TITLES.observability);
  expect(one?.lines.join('\n')).toContain('Prometheus at https://metrics.example.com');
  expect(one?.lines.join('\n')).toContain('2 measures configured: errors, broken');
  expect(one?.lines.join('\n')).toContain('Alerts: read. 2 alerts firing or pending (1 firing).');
  expect(one?.lines.join('\n')).toContain('Measure errors: read, 1 series.');
  expect(one?.lines.join('\n')).toContain('This check only read');
  // The query the service refused is one problem, naming the measure and where to fix it.
  expect(one?.status).toBe('problem');
  expect(one?.problems).toHaveLength(1);
  expect(one?.problems[0]?.message).toContain('"broken" was refused');
  expect(one?.problems[0]?.message).not.toContain('sum(');
  expect(one?.problems[0]?.fix).toContain('observability.queries');
  expect(fake.requests.every((request) => request.method === 'GET')).toBe(true);
  expect(JSON.stringify(report)).not.toContain(TOKEN);
});

test('a wrong token names the variable and the permission, and holds no token', async () => {
  const fake = fakePrometheus({ token: 'another-token' });
  const given = config({ ...prometheusSection, queries: [] });
  const report = await checkSetup(
    parts(given, () =>
      PrometheusObservability.fromEnv(
        given.observability as never,
        { PROM_TOKEN: TOKEN },
        { fetch: fake.fetch },
      ),
    ),
  );
  const one = find(report);
  expect(one?.status).toBe('problem');
  expect(one?.problems[0]?.message).toContain('refused the credentials');
  expect(one?.problems[0]?.fix).toContain('PROM_TOKEN');
  expect(JSON.stringify(report)).not.toContain(TOKEN);
  expect(JSON.stringify(report)).not.toContain('another-token');
});

test('a token variable that is not set is the setup`s fault, said with its name', async () => {
  const given = config(prometheusSection);
  const real = checkParts(given, '/c.yaml', {});
  const report = await checkSetup({
    ...parts(given, undefined),
    ...(real.observability ? { observability: real.observability } : {}),
  });
  const one = find(report);
  expect(one?.problems[0]?.message).toContain('PROM_TOKEN');
  expect(one?.problems[0]?.message).toContain('observability.tokenEnv');
});

test('Grafana: firing rules and the dashboards that would be linked', async () => {
  const section = { kind: 'grafana', baseUrl: 'https://grafana.example.com', tokenEnv: 'GRAFANA_TOKEN' };
  const fake = fakeGrafana({
    token: TOKEN,
    rules: [{ name: 'R', alerts: [{ labels: { alertname: 'R' }, state: 'Alerting' }] }, { name: 'S' }],
    dashboards: [{ uid: 'abc', title: 'One' }],
  });
  const given = config(section);
  const report = await checkSetup(
    parts(given, () =>
      GrafanaObservability.fromEnv(
        given.observability as never,
        { GRAFANA_TOKEN: TOKEN },
        { fetch: fake.fetch },
      ),
    ),
  );
  const one = find(report);
  expect(one?.status).toBe('ok');
  expect(one?.lines.join('\n')).toContain('Alerts: read. 1 alert firing or pending, of 2 alert rules.');
  expect(one?.lines.join('\n')).toContain('Dashboards: 1 link would be offered.');
  expect(one?.lines.join('\n')).not.toContain('measure');
});

test('a service that cannot be reached is one problem that names the address setting', async () => {
  const section = { kind: 'prometheus', baseUrl: 'https://metrics.example.com' };
  const down = (async () => {
    throw Object.assign(new Error('fetch failed'), {
      cause: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }),
    });
  }) as unknown as typeof fetch;
  const given = config(section);
  const report = await checkSetup(
    parts(given, () => PrometheusObservability.fromEnv(given.observability as never, {}, { fetch: down })),
  );
  const one = find(report);
  expect(one?.problems).toHaveLength(1);
  expect(one?.problems[0]?.fix).toContain('observability.baseUrl');
});

test('the token is among the values the check never prints, bare and as sent', () => {
  const given = config(prometheusSection);
  const values = secretsOf(given, { PROM_TOKEN: ` ${TOKEN}\n` });
  expect(values).toContain(TOKEN);
  expect(values).toContain(`Bearer ${TOKEN}`);
});
