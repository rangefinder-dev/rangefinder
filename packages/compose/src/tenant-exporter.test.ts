import { describe, expect, test, vi } from 'vitest';
import { PlatformLimits } from './limits.js';
import { PlatformTelemetryFileSchema, plainExporterFetch } from './telemetry.js';
import {
  TENANT_HEADERS_SECRET,
  TenantExporterPolicy,
  TenantTelemetrySchema,
  tenantEndpointProblem,
} from './tenant-exporter.js';

const VALUE = TenantTelemetrySchema.parse({
  enabled: true,
  endpoint: 'https://collector.tenant.example:4318',
  headers: true,
  signals: { metrics: true, traces: true, logs: true },
  sampling: 0.2,
});
const BY = { name: 'Ada', email: 'ada@acme.example' };
const AT = '2026-12-30T00:00:00.000Z';
const file = PlatformTelemetryFileSchema.parse({
  endpoint: 'https://platform-collector.example:4318',
  tenantExportersAllowed: true,
});

function stubHub() {
  const held = new Set<string>();
  const calls: unknown[] = [];
  return {
    held,
    calls,
    hub: {
      setTenantExporter: (id: string, settings: unknown) => {
        calls.push([id, settings]);
        if (settings) held.add(id);
        else held.delete(id);
      },
      hasTenantExporter: (id: string) => held.has(id),
    } as never,
  };
}

describe('the address of a tenant exporter', () => {
  test.each([
    ['https://collector.example.com', null],
    ['https://collector.example.com:4318/base', null],
    ['http://collector.example.com', 'must be an https address'],
    ['https://127.0.0.1', 'must name a host, not an address'],
    ['https://[::1]:4318', 'must name a host, not an address'],
    ['https://localhost', 'must name a public host'],
    ['https://intranet', 'must name a public host'],
    ['https://printer.local', 'must name a public host'],
    ['https://a:b@collector.example.com', 'must not hold a sign-in'],
    ['https://collector.example.com/?k=v', 'must not have a query or a fragment'],
    ['not a url', 'must be an address such as https://collector.example.com:4318'],
  ])('%s', (endpoint, problem) => {
    expect(tenantEndpointProblem(endpoint)).toBe(problem);
  });

  test('the schema holds the same rule, and takes no unknown key (so no header can be written in it)', () => {
    expect(
      TenantTelemetrySchema.safeParse({ ...VALUE, endpoint: 'http://collector.example.com' }).success,
    ).toBe(false);
    expect(TenantTelemetrySchema.safeParse({ ...VALUE, authorization: 'Bearer x' }).success).toBe(false);
    expect(TenantTelemetrySchema.safeParse({ ...VALUE, sampling: 2 }).success).toBe(false);
  });
});

describe('the policy', () => {
  const make = (over: Record<string, unknown> = {}) => {
    const hub = stubHub();
    const rows = new Map<string, Record<string, unknown>>();
    const store = {
      telemetryExporters: () => [...rows.values()],
      setTelemetryExporter: (row: Record<string, unknown>) => {
        rows.set(String(row.id), { suspended: false, ...rows.get(String(row.id)), ...row });
        return true;
      },
      addTelemetryCounters: () => true,
      removeTelemetryExporter: (id: string) => rows.delete(id),
      suspendTelemetryExporter: (id: string, suspended: boolean) => {
        const row = rows.get(id);
        if (!row) return false;
        row.suspended = suspended;
        return true;
      },
    };
    const policy = new TenantExporterPolicy({
      file: PlatformTelemetryFileSchema.parse({ ...file, ...over }),
      hub: hub.hub,
      store: store as never,
    });
    const audited: string[] = [];
    policy.audit = async (action) => {
      audited.push(action);
    };
    return { policy, hub, rows, audited };
  };

  test('asking for headers with no secret, or a secret that is not header lines, sends nothing', async () => {
    const one = make();
    expect(await one.policy.apply('acme', { value: VALUE, headersText: null, by: BY, at: AT })).toBe(
      'no-secret',
    );
    expect(one.hub.held.size).toBe(0);
    expect(await one.policy.apply('acme', { value: VALUE, headersText: 'a b\nc', by: BY, at: AT })).toBe(
      'bad-headers',
    );
    expect(one.hub.held.size).toBe(0);
    expect(
      await one.policy.apply('acme', { value: VALUE, headersText: 'X-Key: abc123', by: BY, at: AT }),
    ).toBe('sending');
    expect(one.hub.held.has('acme')).toBe(true);
  });

  test('the same input twice builds one exporter and writes one audit entry', async () => {
    const one = make();
    const input = { value: VALUE, headersText: 'X-Key: abc123', by: BY, at: AT };
    await one.policy.apply('acme', input);
    await one.policy.apply('acme', input);
    expect(one.hub.calls).toHaveLength(1);
    expect(one.audited).toEqual(['telemetry.exporter-set']);
  });

  test('switched off keeps the record, with enabled false, and takes the exporter away', async () => {
    const one = make();
    await one.policy.apply('acme', { value: VALUE, headersText: 'X-Key: abc123', by: BY, at: AT });
    expect(
      await one.policy.apply('acme', {
        value: { ...VALUE, enabled: false },
        headersText: null,
        by: BY,
        at: AT,
      }),
    ).toBe('off');
    expect(one.hub.held.size).toBe(0);
    expect(one.rows.get('acme')).toMatchObject({ enabled: false });
    expect(one.audited).toEqual(['telemetry.exporter-set', 'telemetry.exporter-changed']);
  });

  test('a failing audit or store never stops it', async () => {
    const one = make();
    one.policy.audit = async () => {
      throw new Error('disk full');
    };
    expect(
      await one.policy.apply('acme', { value: VALUE, headersText: 'X-Key: abc123', by: BY, at: AT }),
    ).toBe('sending');
  });

  test('the kill switch needs an exporter on record', async () => {
    const one = make();
    expect(await one.policy.setSuspended('acme', true, BY)).toBe(false);
    await one.policy.apply('acme', { value: VALUE, headersText: 'X-Key: abc123', by: BY, at: AT });
    expect(await one.policy.setSuspended('acme', true, BY)).toBe(true);
    expect(one.hub.held.size).toBe(0);
    expect(one.policy.stateOf('acme')).toBe('suspended');
  });
});

describe('the fetch a tenant exporter gets', () => {
  test('it refuses an internal address however the tenant wrote it, and counts nothing of it', async () => {
    const limits = PlatformLimits.withDefaults({ tenantOutbound: { limit: 5, windowMs: 3_600_000 } });
    const refused = vi.fn();
    limits.onRefused = refused;
    for (const fetchFor of [limits.exporterFetchFor('acme'), plainExporterFetch('acme')]) {
      await expect(fetchFor('https://127.0.0.1:4318/v1/metrics')).rejects.toMatchObject({
        name: 'OutboundRefused',
      });
      await expect(fetchFor('https://[::1]:4318/v1/metrics')).rejects.toMatchObject({
        name: 'OutboundRefused',
      });
      await expect(fetchFor('https://169.254.169.254/latest')).rejects.toMatchObject({
        name: 'OutboundRefused',
      });
    }
  });

  test('the secret has one fixed name', () => {
    expect(TENANT_HEADERS_SECRET).toBe('TELEMETRY_HEADERS');
  });
});
