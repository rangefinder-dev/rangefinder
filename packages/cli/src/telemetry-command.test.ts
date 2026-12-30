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
