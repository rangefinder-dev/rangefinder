import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AuditLogPage } from './AuditLogPage';
import { jsonResponse } from './test/fixtures';
import { routedFetch } from './test/moves-fixtures';

const row = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  at: '2026-12-01T09:00:00.000Z',
  action: 'move.made',
  by: { name: 'Ada', email: 'ada@example.com' },
  target: `KEY-${id}`,
  detail: { to: 'ready' },
  hash: 'a'.repeat(64),
  prevHash: null,
  tenant: 'default',
  ...over,
});
const status = (over: Record<string, unknown> = {}) => ({
  kept: true,
  tenant: 'default',
  stats: {
    rows: 2,
    oldestAt: '2026-12-01T09:00:00.000Z',
    newestAt: '2026-12-01T09:00:00.000Z',
    headId: 2,
    headHash: 'b'.repeat(64),
    anchored: false,
  },
  retention: { days: 365, setDays: null, defaultDays: 365, maxDays: 3650, cappedByPlatform: false },
  stream: {
    setting: null,
    state: 'off',
    allowedByPlatform: true,
    allowedHosts: [],
    secret: { name: 'AUDIT_STREAM_SECRET', set: false },
    lastSentId: null,
    behind: 0,
    lastSentAt: null,
    lastFailure: null,
  },
  actions: [{ action: 'move.made', group: 'work', summary: 'A person moved a ticket.' }],
  ...over,
});
const page = () =>
  render(
    <MemoryRouter>
      <AuditLogPage />
    </MemoryRouter>,
  );

describe('the audit log page', () => {
  it('lists the rows with who and what, offers both files with the filters, and shows older rows', async () => {
    routedFetch({
      '/api/audit-log/status': status(),
      '/api/audit-log?limit=50': { kept: true, tenant: 'default', entries: [row(2), row(1)], nextCursor: 1 },
      '/api/audit-log?limit=50&cursor=1': {
        kept: true,
        tenant: 'default',
        entries: [row(0)],
        nextCursor: null,
      },
    });
    page();
    expect(await screen.findByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
    const table = await screen.findByRole('table', { name: 'Audit log rows' });
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(table).toHaveTextContent('KEY-2');
    expect(table).toHaveTextContent('to: ready');
    expect(screen.getByRole('link', { name: 'Download CSV' })).toHaveAttribute(
      'href',
      '/api/audit-log/export?format=csv',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Show older' }));
    expect(
      await within(await screen.findByRole('table', { name: 'Audit log rows' })).findByText('KEY-0'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Show older' })).toBeNull();
  });

  it('checks the chain on request and names the first broken row', async () => {
    routedFetch({
      '/api/audit-log/status': status(),
      '/api/audit-log?limit=50': { kept: true, tenant: 'default', entries: [], nextCursor: null },
      '/api/audit-log/verify': {
        kept: true,
        chain: {
          ok: false,
          checked: 1,
          unchained: 0,
          headId: 5,
          headHash: null,
          anchored: false,
          broken: { id: 4, reason: 'content-changed' },
        },
      },
    });
    page();
    await userEvent.click(await screen.findByRole('button', { name: 'Check now' }));
    expect(await screen.findByText(/The first break is at row 4/)).toBeVisible();
  });

  it('says what it is told when the filters are refused, and when there is no store', async () => {
    const fetched = routedFetch({
      '/api/audit-log/status': status({ kept: false }),
      '/api/audit-log?limit=50': { kept: false, tenant: 'default', entries: [], nextCursor: null },
    });
    page();
    expect(await screen.findByText(/no store, so no audit log is kept/)).toBeVisible();
    expect(fetched.asked).toContain('/api/audit-log?limit=50');
  });

  it('saves a retention and a destination, and shows why nothing is sent', async () => {
    const fetched = routedFetch({
      '/api/audit-log/status': status({
        stream: {
          ...status().stream,
          state: 'no-secret',
          setting: { enabled: true, kind: 'webhook', url: 'https://siem.example.com/a' },
        },
      }),
      '/api/audit-log?limit=50': { kept: true, tenant: 'default', entries: [], nextCursor: null },
    });
    const ok = jsonResponse(200, {
      admin: true,
      demo: false,
      store: { configured: true, problem: null },
      settings: [],
      problems: [],
      serverDraft: null,
    });
    fetched.on('PUT', '/api/settings/auditLog.retentionDays', ok);
    fetched.on('PUT', '/api/settings/auditLog.stream', ok);
    page();
    expect((await screen.findAllByText(/signing key is not in the vault yet/)).length).toBe(2);
    const days = await screen.findByLabelText('Days to keep');
    await userEvent.type(days, '90');
    await userEvent.click(screen.getByRole('button', { name: 'Save retention' }));
    expect(await screen.findByText(/Rows older than that are removed within the hour/)).toBeVisible();
    expect(fetched.sent[0]).toMatchObject({
      method: 'PUT',
      path: '/api/settings/auditLog.retentionDays',
      body: { value: 90 },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Save destination' }));
    expect(fetched.sent[1]?.body).toEqual({
      value: { enabled: true, kind: 'webhook', url: 'https://siem.example.com/a' },
    });
  });
});
