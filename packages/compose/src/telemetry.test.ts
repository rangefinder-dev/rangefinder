import { noopTelemetry, type Telemetry } from '@rangefinder-dev/ports';
import { newKey, openMemoryStore, readKey } from '@rangefinder-dev/store';
import { FakeTelemetry } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import { RangefinderConfigSchema } from './config.js';
import { PlatformConfigSchema, platformOwnEnv } from './platform-config.js';
import { measuredStore } from './store-telemetry.js';
import {
  adapterKindOf,
  instrumentedFetch,
  makeTelemetryHub,
  measuredOutbound,
  PlatformTelemetryFileSchema,
  resolveExporter,
  TelemetryFileSchema,
} from './telemetry.js';
import { telemetryRecorder } from './telemetry-record.js';
import { notForSharedHosting } from './tenant.js';

const file = (over: Record<string, unknown> = {}) =>
  TelemetryFileSchema.parse({ enabled: true, endpoint: 'https://collector.example.test:4318', ...over });

describe('the telemetry settings', () => {
  test('defaults: off unless enabled, a tenth of traces, every signal, dispatch gets a traceparent', () => {
    const parsed = TelemetryFileSchema.parse({ endpoint: 'https://collector.example.test' });
    expect(parsed).toMatchObject({
      enabled: false,
      sampling: 0.1,
      serviceName: 'rangefinder',
      signals: { metrics: true, traces: true, logs: true },
      exportIntervalMs: 30_000,
      propagateTo: ['dispatch'],
    });
  });

  test('https only; http only for a loopback host; no login, query or fragment', () => {
    for (const ok of ['https://c.example.test', 'http://127.0.0.1:4318', 'http://localhost:4318/otel']) {
      expect(TelemetryFileSchema.safeParse({ endpoint: ok }).success, ok).toBe(true);
    }
    for (const bad of [
      'http://c.example.test',
      'https://u:p@c.example.test',
      'https://c.example.test/?k=v',
      'x',
    ]) {
      expect(TelemetryFileSchema.safeParse({ endpoint: bad }).success, bad).toBe(false);
    }
  });

  test('a secret is named, never given: an unknown key such as headers is refused', () => {
    expect(
      TelemetryFileSchema.safeParse({ endpoint: 'https://c.example.test', headers: 'Authorization: x' })
        .success,
    ).toBe(false);
    expect(
      TelemetryFileSchema.safeParse({ endpoint: 'https://c.example.test', headersEnv: 'not a name' }).success,
    ).toBe(false);
  });

  test('tenantExportersAllowed is off by default and only the platform file has it', () => {
    expect(
      PlatformTelemetryFileSchema.parse({ endpoint: 'https://c.example.test' }).tenantExportersAllowed,
    ).toBe(false);
    expect(
      TelemetryFileSchema.safeParse({ endpoint: 'https://c.example.test', tenantExportersAllowed: true })
        .success,
    ).toBe(false);
  });

  test('the config and the platform file take it; a tenant file may not on a shared server', () => {
    const config = RangefinderConfigSchema.parse({
      modules: { plan: false, review: false, boardSummary: false },
      tracker: { kind: 'none' },
      identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
      telemetry: { enabled: true, endpoint: 'https://c.example.test' },
    }).telemetry;
    expect(config?.enabled).toBe(true);
    const platform = PlatformConfigSchema.parse({
      store: { path: '/x/platform.db', keyEnv: 'PK' },
      telemetry: { enabled: true, endpoint: 'https://c.example.test', headersEnv: 'PLATFORM_OTLP_HEADERS' },
    });
    expect(platform.telemetry?.tenantExportersAllowed).toBe(false);
    // The headers variable is the platform's own: no tenant may be passed it.
    expect(platformOwnEnv(platform)).toContain('PLATFORM_OTLP_HEADERS');
  });

  test('a tenant config that sets telemetry is not for a shared server', () => {
    const withTelemetry = RangefinderConfigSchema.parse({
      modules: { plan: false, review: false, boardSummary: false },
      tracker: { kind: 'none' },
      identity: { kind: 'platform' },
      admins: ['a@example.com'],
      telemetry: { endpoint: 'https://c.example.test' },
    });
    expect(notForSharedHosting(withTelemetry)).toMatch(/telemetry/);
  });
});

describe('resolving an exporter from the file and the environment', () => {
  test('ready, with the host alone to show', () => {
    const resolved = resolveExporter(file({ headersEnv: 'H' }), { H: 'X-Scope-OrgID: team' });
    expect(resolved).toMatchObject({ ok: true, host: 'collector.example.test:4318' });
    if (resolved.ok) expect(resolved.settings.headers).toEqual({ 'X-Scope-OrgID': 'team' });
  });

  test('a missing or bad headers variable is a problem in words that hold no value', () => {
    const missing = resolveExporter(file({ headersEnv: 'H' }), {});
    expect(missing).toMatchObject({ ok: false, reason: 'The environment variable H is not set.' });
    const bad = resolveExporter(file({ headersEnv: 'H' }), { H: 'Content-Type: secret-value-here' });
    expect(bad.ok).toBe(false);
    expect(JSON.stringify(bad)).not.toContain('secret-value-here');
  });

  test('a hub with a bad exporter still exists and sends nothing', () => {
    const { hub, platform } = makeTelemetryHub({ file: file({ headersEnv: 'H' }), env: {}, version: '1' });
    expect(platform?.ok).toBe(false);
    expect(hub.active).toBe(false);
    const off = makeTelemetryHub({ file: file({ enabled: false }), env: {}, version: '1' });
    expect(off.platform).toBeNull();
    expect(off.hub.active).toBe(false);
  });
});

describe('calls to a connected system', () => {
  const answer =
    (status: number): typeof fetch =>
    async () =>
      new Response('{}', { status });

  test('a call is counted, timed and traced by adapter kind and read or write, with a fixed outcome', async () => {
    const telemetry = new FakeTelemetry();
    const fetcher = instrumentedFetch('jira', answer(200), telemetry, false);
    await fetcher('https://example.atlassian.net/rest/api/3/issue/AB-123?expand=names', { method: 'GET' });
    await fetcher('https://example.atlassian.net/rest/api/3/issue', { method: 'POST', body: 'summary' });
    expect(telemetry.violations()).toEqual([]);
    expect(telemetry.named('rangefinder.adapter.calls').map((e) => e.attrs)).toEqual([
      { 'rangefinder.adapter': 'jira', 'rangefinder.operation': 'read', 'rangefinder.outcome': 'ok' },
      { 'rangefinder.adapter': 'jira', 'rangefinder.operation': 'write', 'rangefinder.outcome': 'ok' },
    ]);
    expect(telemetry.named('rangefinder.adapter.duration')).toHaveLength(2);
    expect(JSON.stringify(telemetry.emissions)).not.toMatch(/AB-123|atlassian|summary|expand/);
  });

  test('errors are counted by outcome, and the error still reaches the caller', async () => {
    const telemetry = new FakeTelemetry();
    const down = instrumentedFetch('github', answer(503), telemetry, false);
    await down('https://api.example.test/x');
    const refused = instrumentedFetch(
      'github',
      async () => {
        throw Object.assign(new Error('The address is not allowed: internal.example.test'), {
          name: 'OutboundRefused',
        });
      },
      telemetry,
      false,
    );
    await expect(refused('https://api.example.test/x')).rejects.toThrow(/not allowed/);
    expect(telemetry.named('rangefinder.adapter.errors').map((e) => e.attrs['rangefinder.outcome'])).toEqual([
      'unavailable',
      'refused',
    ]);
    expect(JSON.stringify(telemetry.emissions)).not.toContain('internal.example.test');
    expect(telemetry.violations()).toEqual([]);
  });

  test('a traceparent is sent to a configured integration only where propagation is on, and to nobody else', async () => {
    const seen: (string | null)[] = [];
    const inner: typeof fetch = async (_input, init) => {
      seen.push(new Headers(init?.headers).get('traceparent'));
      return new Response('{}');
    };
    const telemetry = new FakeTelemetry();
    await instrumentedFetch('dispatch', inner, telemetry, true)('https://agents.example.test/api');
    await instrumentedFetch('jira', inner, telemetry, false)('https://example.atlassian.net/x');
    expect(seen[0]).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(seen[1]).toBeNull();
  });

  test('with telemetry off the controls are returned as they were', () => {
    const controls = { fetch: answer(200), wrapAgent: <T>(agent: T) => agent } as never;
    expect(measuredOutbound('jira', controls, noopTelemetry, [])).toBe(controls);
    expect(measuredOutbound('jira', undefined, noopTelemetry, [])).toBeUndefined();
    const on = measuredOutbound('jira', undefined, new FakeTelemetry(), []);
    expect(typeof on?.fetch).toBe('function');
  });

  test('a config kind that is not one of the fixed words is "other"', () => {
    expect(adapterKindOf('jira-server')).toBe('jira-server');
    expect(adapterKindOf('acme-secret-tracker')).toBe('other');
    expect(adapterKindOf(undefined)).toBe('other');
  });
});

describe('store operations', () => {
  const who = { name: 'Ada', email: 'ada@example.com' };

  test('each operation is timed by name, with no argument and no result', () => {
    const telemetry = new FakeTelemetry();
    const store = measuredStore(
      openMemoryStore({ key: readKey(newKey(), 'K'), schemas: new Map() }),
      telemetry,
      'tenant',
    );
    store.vault.set('JIRA_TOKEN', 'MARKER-VALUE', who);
    store.vault.list();
    const names = telemetry
      .named('rangefinder.store.duration')
      .map((e) => e.attrs['rangefinder.store.operation']);
    expect(names).toEqual(['vaultSet', 'vaultList']);
    expect(JSON.stringify(telemetry.emissions)).not.toMatch(/MARKER-VALUE|JIRA_TOKEN|ada@example/);
    expect(telemetry.violations()).toEqual([]);
    store.close();
  });

  test('a failure is counted and still thrown; the store works as before', () => {
    const telemetry = new FakeTelemetry();
    const store = measuredStore(
      openMemoryStore({ key: readKey(newKey(), 'K'), schemas: new Map() }),
      telemetry,
      'tenant',
    );
    expect(() => store.vault.set('not a secret name!', 'x', who)).toThrow();
    expect(telemetry.named('rangefinder.store.errors')).toHaveLength(1);
    store.vault.set('GOOD_NAME', 'x', who);
    expect(store.vault.list().map((s) => s.name)).toEqual(['GOOD_NAME']);
    store.close();
  });

  test('left alone with telemetry off', () => {
    const store = openMemoryStore({ key: readKey(newKey(), 'K'), schemas: new Map() });
    expect(measuredStore(store, noopTelemetry as Telemetry, 'tenant')).toBe(store);
    store.close();
  });
});

describe('recording the exporter in the platform store', () => {
  test('only what changed since the last export is added, and a replaced exporter does not subtract', () => {
    const added: unknown[] = [];
    const recorder = telemetryRecorder({
      setTelemetryExporter: () => true,
      addTelemetryCounters: (id, delta) => {
        added.push([id, delta.sent, delta.failed, delta.lastStatus]);
        return true;
      },
    });
    const stats = (sent: number, failed: number) => ({
      sent,
      dropped: 0,
      failed,
      attributesDropped: 0,
      lastStatus: 'ok' as const,
      lastSignal: null,
      lastAt: '2026-12-30T00:00:00.000Z',
      bySignal: {} as never,
    });
    recorder.onStats('platform', 'platform', stats(5, 1));
    recorder.onStats('platform', 'platform', stats(8, 1));
    recorder.onStats('platform', 'platform', stats(2, 0));
    expect(added).toEqual([
      ['platform', 5, 1, 'ok'],
      ['platform', 3, 0, 'ok'],
      ['platform', -6, -1, 'ok'],
    ]);
  });

  test('never throws when the store does', () => {
    const recorder = telemetryRecorder({
      setTelemetryExporter: () => {
        throw new Error('disk');
      },
      addTelemetryCounters: () => {
        throw new Error('disk');
      },
    });
    expect(() => recorder.declarePlatform(file(), null)).not.toThrow();
    expect(() => recorder.onStats('platform', 'platform', {} as never)).not.toThrow();
  });
});
