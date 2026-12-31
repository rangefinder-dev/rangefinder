import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScimPage } from './ScimPage';
import { jsonResponse } from './test/fixtures';

const view = (over: Record<string, unknown> = {}) => ({
  id: 'abcdef123456',
  kind: 'scim',
  label: 'idp',
  scopes: ['scim:provision'],
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: 'ada@example.com',
  expiresAt: '2027-03-01T00:00:00.000Z',
  firstUsedAt: null,
  lastUsedAt: '2026-12-02T10:00:00.000Z',
  revokedAt: null,
  ratePerMinute: 600,
  cidrs: [],
  state: 'active',
  ...over,
});
const state = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  why: null,
  endpoint: 'https://rangefinder.example/scim/v2',
  tokens: [view()],
  counts: { people: 3, active: 2, inactive: 1, groups: 1 },
  lastProvisionedAt: '2026-12-02T10:00:00.000Z',
  limits: {
    maxPeople: 5000,
    maxDays: 365,
    defaultRatePerMinute: 600,
    maxRatePerMinute: 6000,
    maxActiveTokens: 5,
    activeTokens: 1,
  },
  mapping: { memberGroups: ['builders'], viewerGroups: [], fromFile: { memberGroups: [], viewerGroups: [] } },
  groups: [{ name: 'builders', role: 'member', members: 2 }],
  ...over,
});
const SECRET = `rfs_abcdefghijkl_${'x'.repeat(43)}`;

function serve(table: Record<string, (body: unknown) => Response>) {
  const calls: { key: string; body: unknown }[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ key, body });
    const handler = table[key];
    return handler ? handler(body) : jsonResponse(404, { error: 'not_found' });
  }) as typeof fetch;
  return calls;
}
const show = () =>
  render(
    <MemoryRouter>
      <ScimPage />
    </MemoryRouter>,
  );

afterEach(() => vi.restoreAllMocks());

describe('the SCIM page', () => {
  it('shows the switch, the address, the counts, the last time, the tokens and the groups', async () => {
    serve({ 'GET /api/scim': () => jsonResponse(200, state()) });
    show();
    expect(await screen.findByText('SCIM is on.')).toBeInTheDocument();
    expect(screen.getByText('https://rangefinder.example/scim/v2')).toBeInTheDocument();
    expect(
      screen.getByText(/3 people provisioned \(2 active, 1 deactivated\), 1 group\./),
    ).toBeInTheDocument();
    expect(screen.getByText(/Last provisioning: 2026-12-02 10:00 UTC/)).toBeInTheDocument();
    const tokens = screen.getByRole('table', { name: 'SCIM tokens' });
    expect(within(tokens).getByText('idp')).toBeInTheDocument();
    const groups = screen.getByRole('table', { name: 'Groups your identity provider has sent' });
    expect(within(groups).getByText('builders')).toBeInTheDocument();
    expect(within(groups).getByText('member')).toBeInTheDocument();
    expect(screen.getByLabelText('Groups whose people are members')).toHaveValue('builders');
  });

  it('says SCIM is off and who decides, and offers no token to make', async () => {
    serve({
      'GET /api/scim': () =>
        jsonResponse(200, state({ enabled: false, why: 'SCIM is off here.', tokens: [] })),
    });
    show();
    expect(await screen.findByText('SCIM is off.')).toBeInTheDocument();
    expect(screen.getByText('SCIM is off here.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make the token' })).toBeNull();
    expect(screen.getByText('No SCIM tokens yet.')).toBeInTheDocument();
  });

  it('makes a SCIM token with its one scope, shows it once and drops it when it is put away', async () => {
    const user = userEvent.setup();
    let after = false;
    const calls = serve({
      'GET /api/scim': () =>
        jsonResponse(
          200,
          after ? state({ tokens: [view(), view({ id: 'zzzzzz123456', label: 'second' })] }) : state(),
        ),
      'POST /api/tokens': () => {
        after = true;
        return jsonResponse(201, { token: SECRET, view: view({ id: 'zzzzzz123456', label: 'second' }) });
      },
    });
    show();
    await user.type(await screen.findByLabelText(/Label/), 'second');
    await user.click(screen.getByRole('button', { name: 'Make the token' }));
    expect(await screen.findByTestId('new-scim-token')).toHaveTextContent(SECRET);
    expect(calls.find((c) => c.key === 'POST /api/tokens')?.body).toEqual({
      kind: 'scim',
      label: 'second',
      scopes: ['scim:provision'],
      expiresInDays: 90,
    });
    await user.click(screen.getByRole('button', { name: 'I have kept it' }));
    expect(screen.queryByTestId('new-scim-token')).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it('asks before revoking, then revokes', async () => {
    const user = userEvent.setup();
    let revoked = false;
    serve({
      'GET /api/scim': () =>
        jsonResponse(
          200,
          state({
            tokens: [view(revoked ? { state: 'revoked', revokedAt: '2026-12-03T00:00:00.000Z' } : {})],
          }),
        ),
      'DELETE /api/tokens/abcdef123456': () => {
        revoked = true;
        return jsonResponse(200, {});
      },
    });
    show();
    await user.click(await screen.findByRole('button', { name: 'Revoke idp' }));
    await user.click(screen.getByRole('button', { name: 'Yes, revoke idp' }));
    await waitFor(() => expect(screen.getByText(/Revoked 2026-12-03/)).toBeInTheDocument());
  });

  it('saves the two group lists, one name a line, and nothing for admin', async () => {
    const user = userEvent.setup();
    const calls = serve({
      'GET /api/scim': () => jsonResponse(200, state()),
      'PUT /api/settings/scim.memberGroups': () =>
        jsonResponse(200, {
          admin: true,
          demo: false,
          store: { configured: true, problem: null },
          settings: [],
          problems: [],
          serverDraft: null,
        }),
      'PUT /api/settings/scim.viewerGroups': () =>
        jsonResponse(200, {
          admin: true,
          demo: false,
          store: { configured: true, problem: null },
          settings: [],
          problems: [],
          serverDraft: null,
        }),
    });
    show();
    const members = await screen.findByLabelText('Groups whose people are members');
    await user.clear(members);
    await user.type(members, 'builders{Enter}makers');
    await user.type(screen.getByLabelText('Groups whose people can only look'), 'readers');
    await user.click(screen.getByRole('button', { name: 'Save the groups' }));
    await waitFor(() =>
      expect(calls.some((c) => c.key === 'PUT /api/settings/scim.viewerGroups')).toBe(true),
    );
    expect(calls.find((c) => c.key === 'PUT /api/settings/scim.memberGroups')?.body).toEqual({
      value: ['builders', 'makers'],
    });
    expect(calls.find((c) => c.key === 'PUT /api/settings/scim.viewerGroups')?.body).toEqual({
      value: ['readers'],
    });
    expect(screen.queryByLabelText(/admin/i)).toBeNull();
  });
});
