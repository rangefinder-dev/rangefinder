import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { jsonResponse, mockFetch } from './test/fixtures';

const me = {
  user: { id: 'u', name: 'Ann', email: 'ann@example.com' },
  modules: { plan: false, review: false, boardSummary: false },
};

let assigned: string[] = [];

beforeEach(() => {
  assigned = [];
  sessionStorage.clear();
  const original = window.location;
  vi.stubGlobal('location', {
    ...original,
    pathname: '/slices/RAN-1',
    search: '?x=1',
    assign: (to: string) => assigned.push(to),
  });
});
afterEach(() => vi.unstubAllGlobals());

function open(me401: boolean, extra: Record<string, unknown> = {}) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => {
    const url = String(input);
    if (url === '/auth/logout') return jsonResponse(200, { ok: true });
    if (url.startsWith('/api/me')) {
      return me401
        ? jsonResponse(401, { error: 'unauthenticated', signIn: true })
        : jsonResponse(200, { ...me, ...extra });
    }
    void init;
    return jsonResponse(200, { slices: [], problems: [] });
  });
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );
  return fetchMock;
}

describe('signing in where Rangefinder does it itself', () => {
  it('sends the browser to sign in when the server says that is needed, and to come back to where it was', async () => {
    open(true);
    await waitFor(() => expect(assigned).toEqual(['/auth/login?returnTo=%2Fslices%2FRAN-1%3Fx%3D1']));
  });

  it('does not go round in circles: a second try within a minute says so instead', async () => {
    sessionStorage.setItem('rangefinder-sign-in-at', String(Date.now()));
    open(true);
    expect(await screen.findByRole('alert')).toHaveTextContent(/signing in did not stay in effect/);
    expect(assigned).toEqual([]);
  });

  it('offers to sign out only where Rangefinder keeps the session', async () => {
    open(false);
    await screen.findByText('Ann');
    await userEvent.click(screen.getByRole('button', { name: /Ann/ }));
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
  });

  it('signing out ends the session, then goes to the start', async () => {
    const fetchMock = open(false, { signOut: true });
    await screen.findByText('Ann');
    await userEvent.click(screen.getByRole('button', { name: /Ann/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(assigned).toEqual(['/']));
    expect(fetchMock).toHaveBeenCalledWith('/auth/logout', expect.objectContaining({ method: 'POST' }));
  });

  it('signing out forgets a sign-in made a moment ago, so the next visit is sent to sign in, not told it failed', async () => {
    sessionStorage.setItem('rangefinder-sign-in-at', String(Date.now()));
    open(false, { signOut: true });
    await screen.findByText('Ann');
    await userEvent.click(screen.getByRole('button', { name: /Ann/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(assigned).toEqual(['/']));
    expect(sessionStorage.getItem('rangefinder-sign-in-at')).toBeNull();
  });

  it('a plain 401 (a proxy in front) is still just an error, with no redirect', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) =>
      String(input).startsWith('/api/me')
        ? jsonResponse(401, { error: 'unauthenticated' })
        : jsonResponse(200, { slices: [], problems: [] }),
    );
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(/401 \(unauthenticated\)/);
    expect(assigned).toEqual([]);
  });
});

describe('signed in but not a member', () => {
  const notMember = (email = 'eve@elsewhere.example') => jsonResponse(403, { error: 'not_a_member', email });

  it('says so in its own words, with the address they signed in as, and not that sign-in failed or cookies', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) =>
      String(input).startsWith('/api/me') ? notMember() : jsonResponse(200, { slices: [], problems: [] }),
    );
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole('heading', { name: 'You are not a member of this organisation' }),
    ).toBeVisible();
    expect(screen.getByText('eve@elsewhere.example')).toBeVisible();
    expect(screen.getByText(/Ask an admin of this organisation to add your email address/)).toBeVisible();
    expect(document.body).not.toHaveTextContent(/cookies/);
    expect(document.body).not.toHaveTextContent(/did not stay in effect/);
    // It does not send the browser round to sign in again, and offers nothing of the organisation.
    expect(assigned).toEqual([]);
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeInTheDocument();
    expect(document.title).toContain('Not a member');
  });

  it('says it without an address if the server named none, and offers signing out to use another', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === '/auth/logout') return jsonResponse(200, { ok: true });
      void init;
      return url.startsWith('/api/me') ? jsonResponse(403, { error: 'not_a_member' }) : jsonResponse(200, {});
    });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/your address has not been added here/)).toBeVisible();
    sessionStorage.setItem('rangefinder-sign-in-at', String(Date.now()));
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(assigned).toEqual(['/']));
    expect(fetchMock).toHaveBeenCalledWith('/auth/logout', expect.objectContaining({ method: 'POST' }));
    expect(sessionStorage.getItem('rangefinder-sign-in-at')).toBeNull();
  });

  it('a person who is not signed in at all is still sent to sign in', async () => {
    open(true);
    await waitFor(() => expect(assigned).toEqual(['/auth/login?returnTo=%2Fslices%2FRAN-1%3Fx%3D1']));
    expect(screen.queryByText(/not a member/i)).not.toBeInTheDocument();
  });
});

describe('roles', () => {
  it('a viewer is told, at the top, that nothing here can be changed', async () => {
    open(false, { role: 'viewer' });
    expect(await screen.findByText(/your role is viewer/i)).toBeVisible();
  });

  it('a member is told nothing', async () => {
    open(false, { role: 'member' });
    await screen.findByText('Ann');
    expect(screen.queryByText(/your role is viewer/i)).not.toBeInTheDocument();
  });
});
