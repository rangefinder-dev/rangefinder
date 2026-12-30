import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { PlatformApp } from './PlatformApp';
import { jsonResponse } from './test/fixtures';

const me = {
  user: { name: 'Pat', email: 'pat@platform.example' },
  adminHost: 'platform.rf.example',
  signOut: true,
};
const exporter = (over: Record<string, unknown> = {}) => ({
  id: 'platform',
  kind: 'platform',
  enabled: true,
  endpointHost: 'collector.example.test',
  sampling: 0.1,
  signals: { metrics: true, traces: true, logs: false },
  setBy: 'platform file',
  setAt: '2026-12-01T10:00:00.000Z',
  suspended: false,
  suspendedBy: null,
  suspendedAt: null,
  sent: 1234,
  dropped: 5,
  failed: 2,
  attributesDropped: 0,
  lastStatus: 'ok',
  lastAt: '2026-12-01T10:05:00.000Z',
  ...over,
});

function show(reply: () => Response) {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`;
    if (key === 'GET /platform-api/me') return jsonResponse(200, me);
    if (key === 'GET /platform-api/telemetry') return reply();
    throw new Error(`unexpected request: ${key}`);
  }) as unknown as typeof fetch;
  render(
    <MemoryRouter initialEntries={['/telemetry']}>
      <PlatformApp />
    </MemoryRouter>,
  );
}

describe('the platform Telemetry page', () => {
  it('lists the exporter with its host, counters and last word', async () => {
    show(() =>
      jsonResponse(200, { platformConfigured: true, tenantExportersAllowed: false, exporters: [exporter()] }),
    );
    expect(await screen.findByText(/collector\.example\.test/)).toBeTruthy();
    expect(screen.getByText(/1,234/)).toBeTruthy();
    expect(screen.getByText(/The collector took it/)).toBeTruthy();
  });

  it('says so plainly when nothing is set', async () => {
    show(() =>
      jsonResponse(200, { platformConfigured: false, tenantExportersAllowed: false, exporters: [] }),
    );
    expect(await screen.findByRole('heading', { name: 'Telemetry' })).toBeTruthy();
  });

  it('says the telemetry could not be read when the server refuses', async () => {
    show(() => new Response('{}', { status: 500 }));
    expect(await screen.findByText(/could not be read/)).toBeTruthy();
  });
});
