import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AdminSessionsPage } from './AdminSessionsPage';
import { SessionsPage } from './SessionsPage';
import { jsonResponse } from './test/fixtures';
import { routedFetch } from './test/moves-fixtures';

const session = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  createdAt: '2026-12-01T09:00:00.000Z',
  lastSeenAt: '2026-12-01T09:30:00.000Z',
  expiresAt: '2026-12-01T17:00:00.000Z',
  authTime: null,
  mfa: true,
  agent: `Browser ${id}`,
  current: false,
  ...over,
});

describe('my sessions', () => {
  it('lists the sessions with when they began, were last used and end, marks this one and says what the provider said of a second factor', async () => {
    routedFetch({
      '/api/me/sessions': {
        kept: true,
        sessions: [
          session('a'.repeat(32), { current: true }),
          session('b'.repeat(32), { mfa: null, agent: null }),
          session('c'.repeat(32), { mfa: false }),
        ],
      },
    });
    render(
      <MemoryRouter>
        <SessionsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'My sessions' })).toBeVisible();
    const rows = within(screen.getByRole('table', { name: 'Your open sessions' })).getAllByRole('row');
    expect(rows).toHaveLength(4);
    expect(rows[1]).toHaveTextContent('(this one)');
    expect(rows[1]).toHaveTextContent('2026-12-01 09:00 UTC');
    expect(rows[1]).toHaveTextContent('The provider said a second factor was used');
    expect(rows[2]).toHaveTextContent('Not recorded');
    expect(rows[2]).toHaveTextContent('The provider said nothing about a second factor');
    expect(rows[3]).toHaveTextContent('The provider did not say a second factor was used');
  });

  it('ends another session and reads the list again', async () => {
    const other = 'b'.repeat(32);
    const routed = routedFetch({
      '/api/me/sessions': {
        kept: true,
        sessions: [session('a'.repeat(32), { current: true }), session(other)],
      },
    });
    routed.on('POST', `/api/me/sessions/${other}/end`, jsonResponse(200, { ended: true }));
    render(
      <MemoryRouter>
        <SessionsPage />
      </MemoryRouter>,
    );
    const row = (await screen.findAllByRole('row'))[2];
    if (!row) throw new Error('no row');
    await userEvent.click(within(row).getByRole('button', { name: /End this session/ }));
    expect(routed.sent).toEqual([
      expect.objectContaining({ method: 'POST', path: `/api/me/sessions/${other}/end`, body: {} }),
    ]);
    expect(routed.asked.filter((one) => one === '/api/me/sessions')).toHaveLength(2);
  });

  it('says plainly that there is nothing to list where a proxy keeps the session', async () => {
    routedFetch({ '/api/me/sessions': { kept: false, sessions: [] } });
    render(
      <MemoryRouter>
        <SessionsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/proxy or load balancer in front of Rangefinder/)).toBeVisible();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('says in words why an end failed', async () => {
    const other = 'b'.repeat(32);
    const routed = routedFetch({
      '/api/me/sessions': { kept: true, sessions: [session(other)] },
    });
    routed.on('POST', `/api/me/sessions/${other}/end`, jsonResponse(404, { error: 'session_not_found' }));
    render(
      <MemoryRouter>
        <SessionsPage />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: /Sign out here|End this session/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That session has ended already.');
  });
});

describe('sessions and access, for an admin', () => {
  const open = (sessions: unknown[], people: unknown[] = []) => {
    const routed = routedFetch({
      '/api/sessions': { kept: true, sessions },
      '/api/people/deactivated': { people },
    });
    render(
      <MemoryRouter>
        <AdminSessionsPage />
      </MemoryRouter>,
    );
    return routed;
  };

  it('lists every open session with the person it is for, and can be filtered by address', async () => {
    open([
      session('a'.repeat(32), { email: 'ann@example.com', name: 'Ann' }),
      session('b'.repeat(32), { email: 'bob@example.com', name: 'Bob' }),
    ]);
    expect(await screen.findByText('ann@example.com')).toBeVisible();
    expect(screen.getByText('bob@example.com')).toBeVisible();
    await userEvent.type(screen.getByLabelText(/Show only addresses containing/), 'bob');
    expect(screen.queryByText('ann@example.com')).toBeNull();
    expect(screen.getByText('bob@example.com')).toBeVisible();
  });

  it('ends one session, naming whose', async () => {
    const id = 'a'.repeat(32);
    const routed = open([session(id, { email: 'ann@example.com', name: 'Ann' })]);
    routed.on('POST', `/api/sessions/${id}/revoke`, jsonResponse(200, { revoked: true }));
    await userEvent.click(await screen.findByRole('button', { name: /End this session/ }));
    expect(await screen.findByRole('status')).toHaveTextContent('Ended the session of ann@example.com.');
  });

  it('deactivates a person and says how many sessions it ended', async () => {
    const routed = open([]);
    routed.on('POST', '/api/people/deactivate', jsonResponse(200, { sessionsEnded: 2, already: false }));
    await userEvent.type(await screen.findByLabelText('Email address'), 'bob@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Deactivate' }));
    expect(await screen.findByText(/Deactivated bob@example.com. 2 sessions ended./)).toBeVisible();
    expect(routed.sent[0]).toMatchObject({ body: { email: 'bob@example.com' } });
  });

  it('lists who is deactivated, and explains a refusal in words', async () => {
    const routed = open(
      [],
      [
        {
          email: 'cal@example.com',
          at: '2026-12-02T01:00:00.000Z',
          by: { name: 'Ada', email: 'ada@example.com' },
        },
      ],
    );
    expect(await screen.findByText('cal@example.com')).toBeVisible();
    routed.on('POST', '/api/people/deactivate', jsonResponse(409, { error: 'not_yourself' }));
    await userEvent.type(screen.getByLabelText('Email address'), 'ada@example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Deactivate' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You cannot deactivate yourself here');
  });
});
