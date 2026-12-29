import { PrometheusObservability } from '@rangefinder-dev/adapter-observability';
import { newKey, openMemoryStore, readKey, type Store } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { fakePrometheus } from '../../adapter-observability/src/test-support/fake-observability.js';
import { compose, makeObservability } from './compose.js';
import { ConfigError, type RangefinderConfig, RangefinderConfigSchema } from './config.js';
import { composeLive } from './live.js';
import { effectiveConfig, settingSchemas } from './settings.js';

const ada = { name: 'Ada', email: 'ada@example.com' };
const prometheus = {
  kind: 'prometheus',
  baseUrl: 'https://metrics.example.com',
  tokenEnv: 'EXAMPLE_PROM_TOKEN',
  queries: [{ name: 'errors', label: 'Errors', query: 'up' }],
};
const base = (over: Record<string, unknown> = {}): RangefinderConfig =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: false, operate: true },
    tracker: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
    ...over,
  });
const env = { EXAMPLE_PROM_TOKEN: 'token-value-not-shown' };
const memoryStore = (): Store => openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });

test('with no observability section nothing is composed, as before', () => {
  expect(compose(base(), env).observability).toBeUndefined();
  expect(makeObservability(base(), env)).toBeNull();
});

test('a Prometheus or Grafana section is composed, read only, from the secret it names', () => {
  expect(compose(base({ observability: prometheus }), env).observability?.source).toBe('prometheus');
  const grafana = {
    kind: 'grafana',
    baseUrl: 'https://grafana.example.com',
    tokenEnv: 'EXAMPLE_GRAFANA_TOKEN',
  };
  expect(
    compose(base({ observability: grafana }), { EXAMPLE_GRAFANA_TOKEN: 'g' }).observability?.source,
  ).toBe('grafana');
});

test('a token that is not set is a config error that names the variable and never a value', () => {
  try {
    compose(base({ observability: prometheus }), {});
    throw new Error('it should have failed');
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    expect((error as Error).message).toContain('EXAMPLE_PROM_TOKEN');
    expect((error as Error).message).toContain('observability.tokenEnv');
  }
});

test('a section with a stray setting, or a token typed in place of its name, is refused', () => {
  expect(
    RangefinderConfigSchema.safeParse({ ...base(), observability: { ...prometheus, stray: 1 } }).success,
  ).toBe(false);
  expect(
    RangefinderConfigSchema.safeParse({
      ...base(),
      observability: { ...prometheus, tokenEnv: 'a real token value' },
    }).success,
  ).toBe(false);
});

test('the app sets the queries of Prometheus and nothing else of it', () => {
  const file = base({ observability: prometheus });
  const queries = [{ name: 'latency', label: 'Latency', query: 'vector(1)', unit: 's', mode: 'instant' }];
  const { config, settings } = effectiveConfig(file, {
    overrides: [{ key: 'observability.queries', value: queries, by: ada, at: '2026-12-01T00:00:00Z' }],
    problems: [],
  });
  expect(config.observability).toMatchObject({
    kind: 'prometheus',
    baseUrl: 'https://metrics.example.com',
    queries,
  });
  expect(settings.find((one) => one.key === 'observability.queries')).toMatchObject({
    applies: true,
    source: 'app',
  });
  // With nothing configured, or Grafana, the setting says why it does not apply.
  for (const section of [undefined, { kind: 'grafana', baseUrl: 'https://g.example.com', tokenEnv: 'G' }]) {
    const none = effectiveConfig(base(section ? { observability: section } : {}), {
      overrides: [],
      problems: [],
    });
    expect(none.settings.find((one) => one.key === 'observability.queries')).toMatchObject({
      applies: false,
    });
  }
});

test('a stored query list that is too long, or holds a control character, is left out and the file`s is used', () => {
  const file = base({ observability: prometheus });
  const tooMany = Array.from({ length: 13 }, (_, i) => ({ name: `m${i}`, label: 'M', query: 'up' }));
  for (const value of [
    tooMany,
    [{ name: 'a', label: 'A', query: 'up\u0000' }],
    [{ name: 'a', label: 'A', query: 'x'.repeat(501) }],
  ]) {
    const { config, problems } = effectiveConfig(file, {
      overrides: [{ key: 'observability.queries', value, by: ada, at: '2026-12-01T00:00:00Z' }],
      problems: [],
    });
    expect(config.observability).toMatchObject({
      queries: prometheus.queries.map((one) => expect.objectContaining(one)),
    });
    expect(problems.length).toBeGreaterThan(0);
  }
});

test('changing the queries rebuilds the reader and nothing else', () => {
  const store = memoryStore();
  const live = composeLive(base({ observability: prometheus }), env, { store });
  const first = live.deps();
  expect(first.observability).toBeInstanceOf(PrometheusObservability);
  expect(live.deps().observability).toBe(first.observability);
  store.settings.set('board.releasedWithinDays', 3, ada);
  expect(live.deps().observability).toBe(first.observability);
  store.settings.set('observability.queries', [{ name: 'x', label: 'X', query: 'up' }], ada);
  const second = live.deps();
  expect(second.observability).not.toBe(first.observability);
  expect(second.tracker).toBe(first.tracker);
});

test('an app-set query is the one asked, as written', async () => {
  const fake = fakePrometheus({
    results: { 'sum(rate(x[5m]))': [{ metric: {}, at: () => 1 }] },
  });
  const config = base({ observability: prometheus });
  const { config: effective } = effectiveConfig(config, {
    overrides: [
      {
        key: 'observability.queries',
        value: [{ name: 'x', label: 'X', query: 'sum(rate(x[5m]))', unit: null, mode: 'instant' }],
        by: ada,
        at: '2026-12-01T00:00:00Z',
      },
    ],
    problems: [],
  });
  const adapter = makeObservability(effective, env, {
    fetch: fake.fetch,
  } as unknown as Parameters<typeof makeObservability>[2]);
  const read = await adapter?.measures(new Date('2026-12-01T10:00:00Z'), new Date('2026-12-01T11:00:00Z'));
  expect(read?.measures.map((one) => one.name)).toEqual(['x']);
  expect(fake.requests[0]?.params.query).toBe('sum(rate(x[5m]))');
});
