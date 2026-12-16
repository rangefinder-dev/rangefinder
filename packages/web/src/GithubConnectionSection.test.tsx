import { GITHUB_REFUSALS, type GithubConnectionResponse } from '@rangefinder-dev/core/model';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GithubConnectionSection } from './GithubConnectionSection';
import { GithubSignInContext } from './moves';
import { jsonResponse, mockFetch } from './test/fixtures';
import { routedFetch } from './test/moves-fixtures';

const PATH = '/api/connection/github';
const connected = (over: Partial<GithubConnectionResponse> = {}): GithubConnectionResponse => ({
  available: true,
  connected: true,
  login: 'ada-gh',
  needsReconnect: false,
  lapsesAt: null,
  lapsesSoon: false,
  unavailable: null,
  connectedPeople: null,
  ...over,
});
const unconnected = (over: Partial<GithubConnectionResponse> = {}) =>
  connected({ connected: false, login: null, ...over });

const show = (available = true) =>
  render(
    <GithubSignInContext.Provider value={available}>
      <MemoryRouter>
        <GithubConnectionSection />
      </MemoryRouter>
    </GithubSignInContext.Provider>,
  );
const stubLocation = (over: Record<string, unknown> = {}) => {
  const assign = vi.fn();
  vi.stubGlobal('location', { ...window.location, assign, search: '', hash: '', ...over });
  return assign;
};
afterEach(() => vi.unstubAllGlobals());

describe('the GitHub section', () => {
  it('is not there, and asks nothing, where GitHub sign-in is not set up', () => {
    const fetchMock = mockFetch();
    show(false);
    expect(screen.queryByRole('region')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('offers to connect, and goes to GitHub only', async () => {
    const assign = stubLocation();
    const routes = routedFetch({ [PATH]: unconnected() });
    routes.on(
      'POST',
      `${PATH}/start`,
      jsonResponse(200, { redirect: 'https://github.com/login/oauth/authorize?state=s' }),
    );
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Connect with GitHub' }));
    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?state=s'),
    );
    expect(routes.sent).toEqual([
      { method: 'POST', path: `${PATH}/start`, body: {}, contentType: 'application/json' },
    ]);
  });

  it('does not follow an address that is not GitHub’s sign-in', async () => {
    const assign = stubLocation();
    const routes = routedFetch({ [PATH]: unconnected() });
    routes.on(
      'POST',
      `${PATH}/start`,
      jsonResponse(200, { redirect: 'https://evil.example/authorize?state=s' }),
    );
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Connect with GitHub' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it('says who is connected, and tests the connection', async () => {
    const routes = routedFetch({ [PATH]: connected() });
    routes.on('POST', `${PATH}/test`, jsonResponse(200, connected()));
    show();
    const region = await screen.findByRole('region', { name: 'Your GitHub connection' });
    expect(within(region).getByText('Connected as ada-gh.')).toBeVisible();
    await userEvent.click(within(region).getByRole('button', { name: 'Test the connection' }));
    expect(await within(region).findByText('GitHub accepts it.')).toBeVisible();
  });

  it('disconnects only after asking', async () => {
    const routes = routedFetch({ [PATH]: connected() });
    routes.on('DELETE', PATH, jsonResponse(200, unconnected()));
    show();
    const region = await screen.findByRole('region', { name: 'Your GitHub connection' });
    await userEvent.click(within(region).getByRole('button', { name: 'Disconnect' }));
    expect(routes.sent).toEqual([]);
    await userEvent.click(within(region).getByRole('button', { name: 'Yes, disconnect' }));
    expect(await within(region).findByRole('button', { name: 'Connect with GitHub' })).toBeVisible();
    expect(routes.sent).toEqual([
      { method: 'DELETE', path: PATH, body: undefined, contentType: 'application/json' },
    ]);
  });

  it('says to connect again when GitHub has refused it, and when it is about to lapse', async () => {
    routedFetch({ [PATH]: connected({ connected: false, needsReconnect: true }) });
    const { unmount } = show();
    expect(await screen.findByText(/no longer accepts the connection as ada-gh/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Connect with GitHub again' })).toBeVisible();
    unmount();
    routedFetch({ [PATH]: connected({ lapsesSoon: true, lapsesAt: '2027-01-02T00:00:00.000Z' }) });
    show();
    expect(await screen.findByText(/This sign-in ends on/)).toBeVisible();
  });

  it('says why a sign-in came back refused, in the fixed words', async () => {
    stubLocation({ search: '?github_error=oauth_state' });
    routedFetch({ [PATH]: unconnected() });
    show();
    expect(await screen.findByText(GITHUB_REFUSALS.oauth_state)).toBeVisible();
  });

  it('shows nothing of an unknown word', async () => {
    stubLocation({ search: '?github_error=%3Cb%3Eevil' });
    routedFetch({ [PATH]: unconnected() });
    show();
    await screen.findByRole('button', { name: 'Connect with GitHub' });
    expect(document.body.textContent).not.toContain('evil');
  });

  it('says nothing can be connected where there is no store', async () => {
    routedFetch({ [PATH]: unconnected({ unavailable: GITHUB_REFUSALS.no_store }) });
    show();
    expect(await screen.findByText(GITHUB_REFUSALS.no_store)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Connect with GitHub/ })).toBeNull();
  });
});
