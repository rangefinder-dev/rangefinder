import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { TelemetrySection } from './TelemetrySection';
import { jsonResponse } from './test/fixtures';

const status = (over: Record<string, unknown> = {}) => ({
  allowedByPlatform: true,
  allowedHosts: [],
  state: 'off',
  headersSecret: { name: 'TELEMETRY_HEADERS', set: false },
  record: null,
  ...over,
});
const setting = (value: unknown) => ({
  admin: true,
  demo: false,
  store: { configured: true, problem: null },
  settings: [
    {
      key: 'tenantTelemetry',
      label: 'Telemetry',
      description: 'd',
      hint: { kind: 'telemetry' },
      value,
      fileValue: null,
      source: value ? 'app' : 'file',
      by: null,
      at: null,
      applies: true,
      whyNot: null,
    },
  ],
  problems: [],
  serverDraft: null,
});

function serve(table: Record<string, () => Response>) {
  const calls: { key: string; body: unknown }[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`;
    calls.push({ key, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
    const answer = table[key];
    if (!answer) throw new Error(`unexpected request: ${key}`);
    return answer();
  }) as unknown as typeof fetch;
  return calls;
}

describe('the tenant telemetry section', () => {
  it('says where things stand in words, and shows the host and counters', async () => {
    serve({
      'GET /api/settings/telemetry': () =>
        jsonResponse(
          200,
          status({
            state: 'sending',
            record: {
              host: 'collector.tenant.example:4318',
              enabled: true,
              sampling: 0.5,
              signals: { metrics: true, traces: true, logs: false },
              setBy: 'boss@acme.example',
              setAt: '2026-12-30T00:00:00.000Z',
              suspended: false,
              suspendedBy: null,
              sent: 1200,
              dropped: 3,
              failed: 1,
              attributesDropped: 0,
              lastStatus: 'ok',
              lastAt: '2026-12-30T00:05:00.000Z',
            },
          }),
        ),
      'GET /api/settings': () => jsonResponse(200, setting(null)),
    });
    render(<TelemetrySection version={0} onChanged={() => undefined} />);
    expect(await screen.findByText('Sending.')).toBeTruthy();
    expect(screen.getByText(/collector\.tenant\.example:4318/)).toBeTruthy();
    expect(screen.getByText(/1,200 sent/)).toBeTruthy();
  });

  it('says why nothing is sent when a platform admin stopped it or has not allowed it', async () => {
    serve({
      'GET /api/settings/telemetry': () => jsonResponse(200, status({ state: 'suspended' })),
      'GET /api/settings': () => jsonResponse(200, setting(null)),
    });
    render(<TelemetrySection version={0} onChanged={() => undefined} />);
    expect(await screen.findByText(/a platform admin has stopped this exporter/)).toBeTruthy();
  });

  it('saves what was typed as the setting, as one value, and says what the server refused', async () => {
    const user = userEvent.setup();
    const calls = serve({
      'GET /api/settings/telemetry': () => jsonResponse(200, status()),
      'GET /api/settings': () => jsonResponse(200, setting(null)),
      'PUT /api/settings/tenantTelemetry': () =>
        jsonResponse(400, {
          error: 'invalid_setting',
          issues: [{ path: 'endpoint', message: 'must be an https address' }],
        }),
    });
    render(<TelemetrySection version={0} onChanged={() => undefined} />);
    await user.type(await screen.findByLabelText(/Collector address/), 'http://collector.example.com');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/must be an https address/)).toBeTruthy();
    const put = calls.find((one) => one.key.startsWith('PUT'));
    expect(put?.body).toEqual({
      value: {
        enabled: true,
        endpoint: 'http://collector.example.com',
        headers: false,
        signals: { metrics: true, traces: true, logs: true },
        sampling: 0.1,
      },
    });
  });

  it('checks the share of traces before asking the server', async () => {
    const user = userEvent.setup();
    const calls = serve({
      'GET /api/settings/telemetry': () => jsonResponse(200, status()),
      'GET /api/settings': () => jsonResponse(200, setting(null)),
    });
    render(<TelemetrySection version={0} onChanged={() => undefined} />);
    await user.type(await screen.findByLabelText(/Collector address/), 'https://collector.example.com');
    const share = screen.getByLabelText(/Share of traces/);
    await user.clear(share);
    await user.type(share, '150');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/from 0 to 100/)).toBeTruthy();
    expect(calls.some((one) => one.key.startsWith('PUT'))).toBe(false);
  });

  it('takes it away with a delete', async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    const calls = serve({
      'GET /api/settings/telemetry': () => jsonResponse(200, status()),
      'GET /api/settings': () => jsonResponse(200, setting(null)),
      'DELETE /api/settings/tenantTelemetry': () => jsonResponse(200, setting(null)),
    });
    render(<TelemetrySection version={0} onChanged={onChanged} />);
    await user.type(await screen.findByLabelText(/Collector address/), 'https://collector.example.com');
    await user.click(screen.getByRole('button', { name: 'Take it away' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(calls.some((one) => one.key.startsWith('DELETE'))).toBe(true);
  });

  it('is not there at all where the server has no such thing', async () => {
    serve({
      'GET /api/settings/telemetry': () => jsonResponse(404, { error: 'not_found' }),
      'GET /api/settings': () => jsonResponse(200, setting(null)),
    });
    const { container } = render(<TelemetrySection version={0} onChanged={() => undefined} />);
    await waitFor(() => expect(container.querySelector('#section-telemetry')).toBeNull());
    expect(screen.queryByText(/Telemetry to a backend/)).toBeNull();
  });
});
