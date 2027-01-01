import { CONNECTION_REFUSALS } from '@rangefinder-dev/core/model';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectionSection } from './ConnectionSection';
import { jsonResponse, mockFetch } from './test/fixtures';
import { connected, renderWithMoves, routedFetch, unconnected } from './test/moves-fixtures';

const TOKEN = 'MARKER-ada-token-55e1';
const section = () => screen.findByRole('region', { name: 'Your Jira connection' });

describe('with moves off', () => {
  it('is one line, asks the server nothing, and offers nothing', async () => {
    const fetchMock = mockFetch();
    render(
      <MemoryRouter>
        <ConnectionSection />
      </MemoryRouter>,
    );
    expect(
      screen.getByText(
        'Moving work from the boards is not switched on here. It is switched on only in the config file (tracker.moves).',
      ),
    ).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Your Jira connection' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/token/i)).not.toBeInTheDocument();
  });
});

describe('a person who has not connected', () => {
  it('is asked for their own API token in a field that is never filled in for them', async () => {
    routedFetch({ '/api/connection': unconnected() });
    renderWithMoves(<ConnectionSection />);
    const region = await section();
    const token = within(region).getByLabelText('Your Atlassian API token');
    expect(token).toHaveAttribute('type', 'password');
    expect(token).toHaveValue('');
    expect(token).toHaveAttribute('autocomplete', 'off');
    // Another account's address is asked for only where the config file allows one.
    expect(within(region).queryByLabelText(/email/i)).not.toBeInTheDocument();
    expect(within(region).getByText(/can never be shown again/)).toBeVisible();
    expect(within(region).getByText(/An admin cannot read it or use it/)).toBeVisible();
  });

  it('saving sends the token as JSON, and then says who Jira says it is', async () => {
    const routes = routedFetch({ '/api/connection': unconnected() });
    renderWithMoves(<ConnectionSection />);
    const region = await section();
    routes.on('PUT', '/api/connection', jsonResponse(200, connected()));
    await userEvent.type(within(region).getByLabelText('Your Atlassian API token'), TOKEN);
    await userEvent.click(within(region).getByRole('button', { name: 'Connect' }));
    expect(routes.sent).toEqual([
      { method: 'PUT', path: '/api/connection', body: { token: TOKEN }, contentType: 'application/json' },
    ]);
    expect(await within(region).findByText('Connected as Ada Lovelace.')).toBeVisible();
    expect(within(region).getByRole('button', { name: 'Disconnect' })).toBeVisible();
    // The token is nowhere on the page once it is saved.
    expect(document.body.innerHTML).not.toContain(TOKEN);
    expect(within(region).queryByLabelText('Your Atlassian API token')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Your Jira connection' })).toHaveFocus();
  });

  it("a refusal is said beside the field in the server's fixed words, and what was typed stays", async () => {
    const routes = routedFetch({ '/api/connection': unconnected() });
    renderWithMoves(<ConnectionSection />);
    const region = await section();
    routes.on(
      'PUT',
      '/api/connection',
      jsonResponse(400, { error: 'email_mismatch', message: CONNECTION_REFUSALS.email_mismatch }),
    );
    const token = within(region).getByLabelText('Your Atlassian API token');
    await userEvent.type(token, TOKEN);
    await userEvent.click(within(region).getByRole('button', { name: 'Connect' }));
    expect(await within(region).findByRole('alert')).toHaveTextContent(CONNECTION_REFUSALS.email_mismatch);
    expect(token).toHaveValue(TOKEN);
    expect(token).toHaveAccessibleDescription(CONNECTION_REFUSALS.email_mismatch);
  });

  it('an empty token is not sent', async () => {
    const routes = routedFetch({ '/api/connection': unconnected() });
    renderWithMoves(<ConnectionSection />);
    const region = await section();
    await userEvent.click(within(region).getByRole('button', { name: 'Connect' }));
    expect(routes.sent).toEqual([]);
    expect(await within(region).findByRole('alert')).toHaveTextContent('Paste your API token first.');
  });

  it('where the file allows another address, it can be given, and is sent with the token', async () => {
    const routes = routedFetch({ '/api/connection': unconnected({ otherEmailAllowed: true }) });
    renderWithMoves(<ConnectionSection />);
    const region = await section();
    routes.on('PUT', '/api/connection', jsonResponse(200, connected()));
    await userEvent.type(within(region).getByLabelText('Your Atlassian API token'), TOKEN);
    await userEvent.type(
      within(region).getByLabelText(
        'Email address of the Atlassian account, if it is not the one you signed in with',
      ),
      'ada@other.example',
    );
    await userEvent.click(within(region).getByRole('button', { name: 'Connect' }));
    expect(routes.sent[0]?.body).toEqual({ token: TOKEN, email: 'ada@other.example' });
  });
});

describe('a person who has connected', () => {
  it('can test the connection, and is told when Jira no longer takes it', async () => {
    const routes = routedFetch({ '/api/connection': connected() });
    renderWithMoves(<ConnectionSection />);
    const region = await section();
    routes.on('POST', '/api/connection/test', jsonResponse(200, connected()));
    await userEvent.click(await within(region).findByRole('button', { name: 'Test the connection' }));
    expect(routes.sent[0]).toEqual({
      method: 'POST',
      path: '/api/connection/test',
      body: {},
      contentType: 'application/json',
    });
    expect(await within(region).findByText('Jira accepts it.')).toBeVisible();
    routes.on(
      'POST',
      '/api/connection/test',
      jsonResponse(200, unconnected({ needsReconnect: true, via: 'token', displayName: 'Ada Lovelace' })),
    );
    await userEvent.click(within(region).getByRole('button', { name: 'Test the connection' }));
    expect(
      await within(region).findByText(/Jira no longer accepts the connection as Ada Lovelace/),
    ).toBeVisible();
    expect(within(region).getByLabelText('Your Atlassian API token')).toBeVisible();
  });

  it('disconnects only after saying so twice', async () => {
    const routes = routedFetch({ '/api/connection': connected() });
    renderWithMoves(<ConnectionSection />);
    const region = await section();
    await userEvent.click(await within(region).findByRole('button', { name: 'Disconnect' }));
    expect(routes.sent).toEqual([]);
    const yes = within(region).getByRole('button', { name: 'Yes, disconnect' });
    expect(yes).toHaveFocus();
    routes.on('DELETE', '/api/connection', jsonResponse(200, unconnected()));
    await userEvent.click(yes);
    expect(routes.sent).toEqual([
      { method: 'DELETE', path: '/api/connection', body: undefined, contentType: 'application/json' },
    ]);
    expect(await within(region).findByLabelText('Your Atlassian API token')).toBeVisible();
    expect(within(region).queryByText(/Connected as/)).not.toBeInTheDocument();
  });

  it('and may think better of it', async () => {
    const routes = routedFetch({ '/api/connection': connected() });
    renderWithMoves(<ConnectionSection />);
    const region = await section();
    await userEvent.click(await within(region).findByRole('button', { name: 'Disconnect' }));
    await userEvent.click(within(region).getByRole('button', { name: 'Cancel' }));
    expect(routes.sent).toEqual([]);
    expect(within(region).getByRole('button', { name: 'Disconnect' })).toHaveFocus();
  });
});

describe('what else it says', () => {
  it('an admin is told how many people are connected, and nothing about who', async () => {
    routedFetch({ '/api/connection': unconnected({ connectedPeople: 3 }) });
    renderWithMoves(<ConnectionSection />);
    expect(
      await within(await section()).findByText('3 people have connected an account of their own.'),
    ).toBeVisible();
  });

  it("on one person's own machine with the configured account there is nothing to connect", async () => {
    routedFetch({ '/api/connection': connected({ via: 'configured-account', displayName: null }) });
    renderWithMoves(<ConnectionSection />);
    const region = await section();
    expect(
      await within(region).findByText(
        /Moves you make here are made with the Jira account the config file names/,
      ),
    ).toBeVisible();
    expect(within(region).queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument();
  });

  it('with sample data it says that nothing leaves the machine', async () => {
    routedFetch({ '/api/connection': connected({ via: 'sample-data', displayName: null }) });
    renderWithMoves(<ConnectionSection />);
    expect(await within(await section()).findByText(/This is sample data/)).toBeVisible();
    expect(screen.queryByLabelText('Your Atlassian API token')).not.toBeInTheDocument();
  });

  it('with no store it says why nobody can connect', async () => {
    routedFetch({ '/api/connection': unconnected({ unavailable: CONNECTION_REFUSALS.no_store }) });
    renderWithMoves(<ConnectionSection />);
    expect(await within(await section()).findByText(CONNECTION_REFUSALS.no_store)).toBeVisible();
    expect(screen.queryByLabelText('Your Atlassian API token')).not.toBeInTheDocument();
  });

  it('a server that cannot be asked says so, with a way to try again', async () => {
    const routes = routedFetch({});
    renderWithMoves(<ConnectionSection />);
    const region = await section();
    expect(await within(region).findByRole('alert')).toHaveTextContent('Your connection could not be read.');
    await waitFor(() => expect(routes.asked).toContain('/api/connection'));
    expect(within(region).getByRole('button', { name: 'Retry' })).toBeVisible();
  });
});

describe('in the app', () => {
  const settings = {
    admin: false,
    demo: false,
    store: { configured: true, problem: null },
    settings: [],
    problems: [],
  };
  const me = (moves?: { enabled: boolean }) => ({
    user: { id: 'u', name: 'Ada', email: 'ada@example.com' },
    modules: { plan: false, review: false, boardSummary: true },
    ...(moves ? { moves } : {}),
  });
  const open = async (meBody: unknown, path = '/settings') => {
    const { App } = await import('./App');
    const routes = routedFetch({
      '/api/me': meBody,
      '/api/teams': { teams: [], defaultTeam: null },
      '/api/settings': settings,
      '/api/connection': unconnected(),
    });
    render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { level: 1, name: path === '/settings' ? 'Settings' : 'Connections' });
    return routes;
  };

  it('the Connections page has the section for everyone, once the server says moves are on', async () => {
    const routes = await open(me({ enabled: true }), '/connections');
    expect(await screen.findByRole('region', { name: 'Your Jira connection' })).toBeVisible();
    expect(routes.asked).toContain('/api/connection');
    expect(
      within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Connections' }),
    ).toHaveAttribute('aria-current', 'page');
  });

  it('where only GitHub sign-in is set up, the tab is there and holds the GitHub section', async () => {
    vi.stubGlobal('location', { ...window.location, search: '', hash: '' });
    const { App } = await import('./App');
    const routes = routedFetch({
      '/api/me': { ...me(), githubSignIn: true },
      '/api/teams': { teams: [], defaultTeam: null },
      '/api/settings': settings,
      '/api/connection/github': {
        available: true,
        connected: false,
        login: null,
        needsReconnect: false,
        lapsesAt: null,
        lapsesSoon: false,
        unavailable: null,
        connectedPeople: null,
      },
    });
    render(
      <MemoryRouter initialEntries={['/connections']}>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('region', { name: 'Your GitHub connection' })).toBeVisible();
    expect(
      within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Connections' }),
    ).toBeVisible();
    expect(routes.asked).not.toContain('/api/connection');
    vi.unstubAllGlobals();
  });

  it('with moves on, Settings points to it and no longer holds the section', async () => {
    const routes = await open(me({ enabled: true }));
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'Connections' })).toHaveLength(2));
    expect(screen.queryByRole('region', { name: 'Your Jira connection' })).not.toBeInTheDocument();
    expect(routes.asked).not.toContain('/api/connection');
  });

  it('where the server does not say so, there is no tab, no pointer and nothing asked', async () => {
    const routes = await open(me());
    await waitFor(() => expect(routes.asked).toContain('/api/settings'));
    expect(screen.queryByRole('link', { name: 'Connections' })).not.toBeInTheDocument();
    expect(routes.asked).not.toContain('/api/connection');
  });

  it('on its own address with moves off, the page is one line and asks nothing', async () => {
    const routes = await open(me(), '/connections');
    expect(await screen.findByText(/Moving work from the boards is not switched on here/)).toBeVisible();
    expect(routes.asked).not.toContain('/api/connection');
  });
});

describe('a setting the file keeps to itself while moves are on', () => {
  it('says so in its own words, and not that it does not apply', async () => {
    const { SettingsPage } = await import('./SettingsPage');
    const why =
      'It is set in the config file while moves are on (tracker.moves): a move writes these labels to Jira as the person who makes it, so which labels they are is not something the app can change. The config file has: committed is rf-committed.';
    routedFetch({
      '/api/settings': {
        admin: true,
        demo: false,
        store: { configured: true, problem: null },
        problems: [],
        settings: [
          {
            key: 'tracker.stageLabels',
            label: 'Labels that say a stage',
            description: 'A Jira label for each upstream stage.',
            hint: { kind: 'text-map', keys: ['committed'] },
            value: null,
            fileValue: null,
            source: 'file',
            by: null,
            at: null,
            applies: false,
            whyNot: why,
          },
        ],
      },
      '/api/secrets': { secrets: [] },
      '/api/audit': { entries: [] },
    });
    render(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(why)).toBeVisible();
    expect(screen.queryByText(/Does not apply here/)).not.toBeInTheDocument();
    const section = screen.getByRole('region', { name: 'Labels that say a stage' });
    // A setting's own open-and-fold button is not an action.
    expect(
      within(section)
        .queryAllByRole('button')
        .filter((button) => !button.hasAttribute('aria-expanded')),
    ).toHaveLength(0);
  });
});

describe('connecting with Atlassian', () => {
  const stubLocation = (over: Record<string, unknown>) => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign, search: '', hash: '', ...over });
    return assign;
  };
  afterEach(() => vi.unstubAllGlobals());

  it('is offered only when the server says an app is set up, and goes to Atlassian only', async () => {
    const assign = stubLocation({});
    const routes = routedFetch({ '/api/connection': unconnected({ oauthAvailable: true }) });
    routes.on(
      'POST',
      '/api/connection/oauth/start',
      jsonResponse(200, { redirect: 'https://auth.atlassian.com/authorize?state=s' }),
    );
    renderWithMoves(<ConnectionSection />);
    await userEvent.click(await screen.findByRole('button', { name: 'Connect with Atlassian' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://auth.atlassian.com/authorize?state=s'));
    expect(routes.sent).toEqual([
      { method: 'POST', path: '/api/connection/oauth/start', body: {}, contentType: 'application/json' },
    ]);
  });

  it('does not follow an address that is not Atlassian’s sign-in', async () => {
    const assign = stubLocation({});
    const routes = routedFetch({ '/api/connection': unconnected({ oauthAvailable: true }) });
    routes.on(
      'POST',
      '/api/connection/oauth/start',
      jsonResponse(200, { redirect: 'https://evil.example/authorize?state=s' }),
    );
    renderWithMoves(<ConnectionSection />);
    await userEvent.click(await screen.findByRole('button', { name: 'Connect with Atlassian' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it('has no such button without an app, and says why a sign-in came back refused', async () => {
    stubLocation({ search: '?oauth_error=oauth_wrong_site' });
    routedFetch({ '/api/connection': unconnected() });
    renderWithMoves(<ConnectionSection />);
    expect(await screen.findByText(CONNECTION_REFUSALS.oauth_wrong_site)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Connect with Atlassian' })).toBeNull();
  });

  it('shows a connected person who signed in with Atlassian, and what to do when it is withdrawn', async () => {
    stubLocation({});
    routedFetch({ '/api/connection': connected({ via: 'oauth', connected: false, needsReconnect: true }) });
    renderWithMoves(<ConnectionSection />);
    expect(await screen.findByText(/Connect with Atlassian again/)).toBeInTheDocument();
  });

  it('says when a sign-in ends if it is soon, and offers to connect again', async () => {
    stubLocation({});
    routedFetch({
      '/api/connection': connected({
        via: 'oauth',
        oauthAvailable: true,
        lapsesSoon: true,
        lapsesAt: '2027-01-05T00:00:00.000Z',
      }),
    });
    renderWithMoves(<ConnectionSection />);
    expect(await screen.findByText(/This sign-in ends on .*2027 unless you use it/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Connect with Atlassian again' })).toBeVisible();
  });

  it('says nothing about an end for a pasted token, which Jira does not let us see', async () => {
    stubLocation({});
    routedFetch({ '/api/connection': connected({ via: 'token' }) });
    renderWithMoves(<ConnectionSection />);
    await screen.findByText(/Connected as/);
    expect(screen.queryByText(/sign-in ends/)).toBeNull();
  });
});
