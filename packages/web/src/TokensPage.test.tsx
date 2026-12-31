import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TokensPage } from './TokensPage';
import { jsonResponse } from './test/fixtures';

const view = (over: Record<string, unknown> = {}) => ({
  id: 'abcdef123456',
  kind: 'api',
  label: 'dashboard',
  scopes: ['read:slices'],
  createdAt: '2026-12-01T00:00:00.000Z',
  createdBy: 'ada@example.com',
  expiresAt: '2027-03-01T00:00:00.000Z',
  firstUsedAt: null,
  lastUsedAt: null,
  revokedAt: null,
  ratePerMinute: 60,
  cidrs: [],
  state: 'active',
  ...over,
});
const list = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  why: null,
  tokens: [view()],
  scopes: [
    { name: 'read:slices', description: 'Read features, slices and their tasks.' },
    { name: 'read:board', description: 'Read the board snapshot.' },
  ],
  limits: { maxDays: 365, defaultRatePerMinute: 60, maxRatePerMinute: 6000, maxActive: 50, active: 1 },
  ...over,
});
const SECRET = `rft_abcdefghijkl_${'x'.repeat(43)}`;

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
      <TokensPage />
    </MemoryRouter>,
  );

afterEach(() => vi.restoreAllMocks());

describe('the access tokens page', () => {
  it('lists the tokens with their scopes, state and use, and never a secret', async () => {
    serve({ 'GET /api/tokens': () => jsonResponse(200, list()) });
    show();
    const table = await screen.findByRole('table', { name: 'Access tokens' });
    expect(within(table).getByText('dashboard')).toBeInTheDocument();
    expect(within(table).getByText('read:slices')).toBeInTheDocument();
    expect(within(table).getByText(/Active/)).toBeInTheDocument();
    expect(within(table).getByText(/60 a minute, from anywhere/)).toBeInTheDocument();
  });

  it('says why tokens are off and offers nothing to make', async () => {
    serve({
      'GET /api/tokens': () =>
        jsonResponse(200, list({ enabled: false, why: 'Access tokens are off here.', tokens: [] })),
    });
    show();
    expect(await screen.findByText('Access tokens are off here.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Make the token' })).toBeNull();
    expect(screen.getByText('No tokens yet.')).toBeInTheDocument();
  });

  it('makes a token, shows it once, and drops it when it is put away', async () => {
    const user = userEvent.setup();
    const calls = serve({
      'GET /api/tokens': () => jsonResponse(200, list()),
      'POST /api/tokens': () =>
        jsonResponse(201, { token: SECRET, view: view({ id: 'zzzzzzzzzzzz', label: 'ci' }) }),
    });
    show();
    await user.type(await screen.findByLabelText(/Label/), 'ci');
    await user.click(screen.getByRole('checkbox', { name: 'read:slices' }));
    await user.clear(screen.getByLabelText(/Expires in/));
    await user.type(screen.getByLabelText(/Expires in/), '30');
    await user.type(screen.getByLabelText(/Only from these addresses/), '203.0.113.0/24');
    await user.click(screen.getByRole('button', { name: 'Make the token' }));
    expect(await screen.findByTestId('new-token')).toHaveTextContent(SECRET);
    const post = calls.find((call) => call.key === 'POST /api/tokens');
    expect(post?.body).toEqual({
      label: 'ci',
      scopes: ['read:slices'],
      expiresInDays: 30,
      cidrs: ['203.0.113.0/24'],
    });
    await user.click(screen.getByRole('button', { name: 'I have kept it' }));
    expect(screen.queryByTestId('new-token')).toBeNull();
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it('refuses an expiry beyond the longest one before asking the server', async () => {
    const user = userEvent.setup();
    const calls = serve({ 'GET /api/tokens': () => jsonResponse(200, list()) });
    show();
    await user.clear(await screen.findByLabelText(/Expires in/));
    await user.type(screen.getByLabelText(/Expires in/), '366');
    await user.click(screen.getByRole('button', { name: 'Make the token' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('from 1 to 365');
    expect(calls.some((call) => call.key.startsWith('POST'))).toBe(false);
  });

  it('says in the server\u2019s words when a token could not be made', async () => {
    const user = userEvent.setup();
    serve({
      'GET /api/tokens': () => jsonResponse(200, list()),
      'POST /api/tokens': () =>
        jsonResponse(400, { error: 'bad_scopes', reason: 'Choose at least one scope.' }),
    });
    show();
    await user.click(await screen.findByRole('button', { name: 'Make the token' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose at least one scope.');
  });

  it('asks again before it revokes, then revokes', async () => {
    const user = userEvent.setup();
    const calls = serve({
      'GET /api/tokens': () => jsonResponse(200, list()),
      'DELETE /api/tokens/abcdef123456': () =>
        jsonResponse(
          200,
          list({ tokens: [view({ state: 'revoked', revokedAt: '2026-12-31T00:00:00.000Z' })] }),
        ),
    });
    show();
    await user.click(await screen.findByRole('button', { name: 'Revoke dashboard' }));
    expect(calls.some((call) => call.key.startsWith('DELETE'))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Yes, revoke dashboard' }));
    await waitFor(() => expect(screen.getByText(/Revoked 2026-12-31/)).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /Revoke dashboard/ })).toBeNull();
  });

  it('says so when it is not an admin', async () => {
    serve({
      'GET /api/tokens': () =>
        jsonResponse(403, { error: 'not_admin', reason: 'Only an admin may do this.' }),
    });
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('Only an admin may do this.');
  });
});
