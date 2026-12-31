import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConfigError, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { describe, expect, it } from 'vitest';
import { TelemetryUsageError, telemetryCommand } from './telemetry-command.js';

const SECRET = 'tok_secret_value_0123456789';
const config = (telemetry?: Record<string, unknown>) =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: false },
    tracker: { kind: 'none' },
    identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.invalid' } },
    ...(telemetry ? { telemetry } : {}),
  });
const FILE = { enabled: true, endpoint: 'https://collector.example.test:4318/base', headersEnv: 'OTEL_H' };

function fakeCollector(reply: () => Response) {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      body: String(init?.body ?? ''),
    });
    return reply();
  }) as typeof fetch;
  return { fetch: fetchFn, calls };
}
const run = (fetch: typeof fetch | undefined, over: Partial<Parameters<typeof telemetryCommand>[0]> = {}) =>
  telemetryCommand({
    sub: 'test',
    config: config(FILE),
    platformPath: undefined,
    env: { OTEL_H: `Authorization: Bearer ${SECRET}` },
    fetch,
    ...over,
  });

describe('rangefinder telemetry test', () => {
  it('sends exactly one metric request and prints the host, not the path or the header', async () => {
    const collector = fakeCollector(() => new Response('{}', { status: 200 }));
    const result = await run(collector.fetch);
    expect(collector.calls).toHaveLength(1);
    expect(collector.calls[0]?.url).toBe('https://collector.example.test:4318/base/v1/metrics');
    expect(collector.calls[0]?.body).toContain('rangefinder.telemetry.test');
    expect(result.failed).toBe(false);
    const text = [...result.out, ...result.err].join(' ');
    expect(text).toContain('collector.example.test');
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain('/base');
  });

  it('says a refusal in a fixed word and never quotes the collector', async () => {
    const collector = fakeCollector(() => new Response(`no, ${SECRET}`, { status: 401 }));
    const result = await run(collector.fetch);
    expect(result.failed).toBe(true);
    expect([...result.out, ...result.err].join(' ')).not.toContain(SECRET);
  });

  it('sends nothing when the headers variable is not set', async () => {
    const collector = fakeCollector(() => new Response('{}'));
    await expect(run(collector.fetch, { env: {} })).rejects.toBeInstanceOf(ConfigError);
    expect(collector.calls).toHaveLength(0);
  });

  it('refuses a missing section and an unknown sub-command', async () => {
    await expect(run(undefined, { config: config() })).rejects.toBeInstanceOf(ConfigError);
    await expect(run(undefined, { sub: 'nope' })).rejects.toBeInstanceOf(TelemetryUsageError);
  });
});

describe('rangefinder telemetry status', () => {
  it('shows what is set and no value, and sends nothing', async () => {
    const collector = fakeCollector(() => new Response('{}'));
    const result = await run(collector.fetch, { sub: 'status' });
    expect(collector.calls).toHaveLength(0);
    const text = result.out.join(' ');
    expect(text).toContain('collector.example.test');
    expect(text).not.toContain(SECRET);
  });
});

describe('rangefinder telemetry test --tenant', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-telemetry-tenant-'));
  const tenantFile = (extra: string) => {
    const path = join(dir, 'acme.yaml');
    writeFileSync(
      path,
      `modules: { plan: false, review: false, boardSummary: false }
tracker: { kind: memory }
identity:
  kind: trusted-proxy
  header: x-proxy-assertion
  jwksUrl: https://proxy.example/keys
  issuer: https://proxy.example
  audience: rangefinder
${extra}`,
    );
    return path;
  };
  const platform = (telemetry: string) => {
    const path = join(dir, 'platform.yaml');
    writeFileSync(
      path,
      `${telemetry}\ntenants:\n  - { id: acme, hosts: [acme.example], config: ${tenantFile(TENANT_SETTING)} }\n`,
    );
    return path;
  };
  const TENANT_SETTING = `tenantTelemetry: { enabled: true, endpoint: "https://collector.tenant.example:4318/base", signals: { metrics: true, traces: true, logs: true }, sampling: 0.5 }`;
  const ALLOWED =
    'telemetry: { enabled: false, endpoint: "https://platform-collector.example:4318", tenantExportersAllowed: true }';
  const send = (platformPath: string, fetchFn: typeof fetch, tenantId = 'acme') =>
    telemetryCommand({
      sub: 'test',
      config: null,
      platformPath,
      tenantId,
      env: { PLATFORM_KEY: 'x' },
      fetch: fetchFn,
    });

  it('sends one metric to the tenant setting, prints the host only, and says ok', async () => {
    const collector = fakeCollector(() => new Response('{}', { status: 200 }));
    const result = await send(platform(ALLOWED), collector.fetch);
    expect(collector.calls).toHaveLength(1);
    expect(collector.calls[0]?.url).toBe('https://collector.tenant.example:4318/base/v1/metrics');
    expect(result).toMatchObject({ failed: false });
    const text = result.out.join(' ');
    expect(text).toContain('collector.tenant.example:4318');
    expect(text).not.toContain('/base');
    // Not the tenant's id in what is sent: a tenant's own exporter never carries it.
    expect(collector.calls[0]?.body).not.toContain('rangefinder.tenant.id');
  });

  it('refuses where the platform does not allow tenant exporters, or there is no such tenant', async () => {
    const collector = fakeCollector(() => new Response('{}'));
    await expect(
      send(
        platform('telemetry: { enabled: false, endpoint: "https://platform-collector.example:4318" }'),
        collector.fetch,
      ),
    ).rejects.toBeInstanceOf(ConfigError);
    await expect(send(platform(ALLOWED), collector.fetch, 'nobody')).rejects.toBeInstanceOf(ConfigError);
    expect(collector.calls).toHaveLength(0);
  });

  it('refuses a host the platform does not list', async () => {
    const collector = fakeCollector(() => new Response('{}'));
    const listed = platform(
      'telemetry: { enabled: false, endpoint: "https://platform-collector.example:4318", tenantExportersAllowed: true, tenantAllowedHosts: [other.example] }',
    );
    await expect(send(listed, collector.fetch)).rejects.toThrow(/not one the platform allows/);
    expect(collector.calls).toHaveLength(0);
  });
});
