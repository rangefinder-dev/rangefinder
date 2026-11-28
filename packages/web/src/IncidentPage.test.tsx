import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { forgetEverything } from './cache';
import { IncidentPage } from './IncidentPage';
import { MovesEnabledContext } from './moves';
import { jsonResponse, mockFetch } from './test/fixtures';

const page = {
  asOf: '2026-11-23T09:00:00.000Z',
  incident: {
    key: 'OPS-2',
    title: 'Receipt photos failed to upload for forty minutes',
    url: 'https://example.atlassian.net/browse/OPS-2',
    stage: 'closed',
    open: false,
    openedAt: '2026-11-17T01:00:00.000Z',
    closedAt: '2026-11-18T03:00:00.000Z',
  },
  leftBehind: {
    state: 'kept',
    entries: [
      {
        kind: 'test',
        value: 'https://github.com/insurer/claims/pull/7',
        by: 'Ana Lima',
        at: '2026-11-18T04:00:00.000Z',
      },
      { kind: 'alert', value: 'Upload failures over 5%', by: 'Ben Okoro', at: '2026-11-19T04:00:00.000Z' },
    ],
  },
  canRecord: true,
  notes: [],
};
const show = (key = 'OPS-2') =>
  render(
    <MemoryRouter initialEntries={[`/incidents/${key}`]}>
      <Routes>
        <Route path="/incidents/:key" element={<IncidentPage />} />
      </Routes>
    </MemoryRouter>,
  );

afterEach(() => forgetEverything());

describe('the incident page', () => {
  it('shows the title, the stage, when it was opened and closed, the link out, and what it left behind with who recorded each thing', async () => {
    const fetchMock = mockFetch(jsonResponse(200, page));
    show();
    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: 'OPS-2 Receipt photos failed to upload for forty minutes',
      }),
    ).toBeVisible();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/incidents/OPS-2');
    expect(screen.getByText('A production incident. Closed. Stage: Closed.')).toBeVisible();
    expect(screen.getByText('Opened 17 Nov 2026 01:00 UTC. Closed 18 Nov 2026 03:00 UTC.')).toBeVisible();
    expect(
      screen.getByRole('link', { name: 'Open OPS-2 in the tracker (opens in a new tab)' }),
    ).toHaveAttribute('href', 'https://example.atlassian.net/browse/OPS-2');
    const left = screen.getByRole('region', { name: 'What it left behind' });
    const rows = within(left).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      'A test: https://github.com/insurer/claims/pull/7 (recorded by Ana Lima on 2026-11-18)',
      'An alert: Upload failures over 5% (recorded by Ben Okoro on 2026-11-19)',
    ]);
    expect(within(left).getByRole('link', { name: /github\.com/ })).toHaveAttribute(
      'href',
      'https://github.com/insurer/claims/pull/7',
    );
    expect(screen.getByText('Read 23 Nov 2026 09:00 UTC.')).toBeVisible();
  });

  it('an open incident with nothing recorded says so; recording a thing is one act, and the page then shows what the ticket holds', async () => {
    const open = {
      ...page,
      incident: { ...page.incident, key: 'OPS-1', open: true, stage: 'in-build', closedAt: null, url: null },
      leftBehind: { state: 'none', entries: [] },
    };
    const after = {
      ...open,
      leftBehind: {
        state: 'kept',
        entries: [{ kind: 'nothing', value: 'A one-off.', by: 'Ana Lima', at: '2026-11-23T09:00:00.000Z' }],
      },
    };
    const fetchMock = mockFetch(jsonResponse(200, open), jsonResponse(200, after));
    show('OPS-1');
    expect(await screen.findByText('A production incident. Open. Stage: In build.')).toBeVisible();
    expect(screen.getByText('Nothing is recorded yet.')).toBeVisible();
    expect(screen.queryByRole('link', { name: /in the tracker/ })).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('What kind of thing'), 'nothing');
    await userEvent.type(screen.getByLabelText('Nothing, because'), 'A one-off.');
    await userEvent.click(screen.getByRole('button', { name: 'Record' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [path, init] = fetchMock.mock.calls[1] ?? [];
    expect(path).toBe('/api/incidents/OPS-1/left-behind');
    expect(JSON.parse(String(init?.body))).toEqual({ kind: 'nothing', value: 'A one-off.' });
    expect(
      await screen.findByText('Nothing, because: A one-off. (recorded by Ana Lima on 2026-11-23)'),
    ).toBeVisible();
    expect(screen.getByLabelText('Nothing, because')).toHaveValue('');
  });

  it('a refusal is shown in the server’s own words and what was typed is kept; with writes off there is no form', async () => {
    mockFetch(
      jsonResponse(200, { ...page, leftBehind: { state: 'none', entries: [] } }),
      jsonResponse(400, {
        error: 'left_behind_refused',
        reason: 'A link must be a whole address that starts with https://. Nothing was recorded.',
      }),
    );
    const first = show();
    await userEvent.type(await screen.findByLabelText('Link to the test (https)'), 'http://x.example');
    await userEvent.click(screen.getByRole('button', { name: 'Record' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A link must be a whole address that starts with https://. Nothing was recorded.',
    );
    expect(screen.getByLabelText('Link to the test (https)')).toHaveValue('http://x.example');
    first.unmount();
    forgetEverything();
    mockFetch(
      jsonResponse(200, {
        ...page,
        canRecord: false,
        leftBehind: { state: 'unreadable', entries: [] },
        notes: ['There is a note that Rangefinder could not read.'],
      }),
    );
    show();
    expect(await screen.findByText('There is a note that Rangefinder could not read.')).toBeVisible();
    expect(screen.queryByText('Nothing is recorded yet.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Record' })).toBeNull();
  });

  it('where moves are on and the person is connected, the incident is moved from its page: a gate asks for the comment in the same place, and with it the move is made', async () => {
    const open = {
      ...page,
      incident: { ...page.incident, key: 'OPS-1', open: true, stage: 'in-build', closedAt: null },
      leftBehind: { state: 'none', entries: [] },
    };
    const closed = { ...open, incident: { ...open.incident, open: false, stage: 'closed' } };
    const sent: unknown[] = [];
    let moved = false;
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url, init) => {
      const path = String(url);
      if (path === '/api/connection') {
        return jsonResponse(200, { enabled: true, connected: true, via: 'token', displayName: 'Ana' });
      }
      if (path === '/api/incidents/OPS-1/move') {
        const body = JSON.parse(String(init?.body));
        sent.push(body);
        if (body.comment === undefined) {
          return jsonResponse(409, {
            error: 'comment_needed',
            message: 'This move needs a comment saying why.',
            gates: [
              {
                id: 'incident-leaves-something',
                name: 'Incident closed with nothing left behind',
                reason: 'Nothing is recorded of what this incident left behind.',
              },
            ],
          });
        }
        moved = true;
        return jsonResponse(200, {
          now: { key: 'OPS-1', stage: 'closed', status: 'Closed', priority: null, rank: null },
          written: 'Jira now has it in Closed.',
          beside: [],
        });
      }
      return jsonResponse(200, moved ? closed : open);
    });
    render(
      <MovesEnabledContext.Provider value={true}>
        <MemoryRouter initialEntries={['/incidents/OPS-1']}>
          <Routes>
            <Route path="/incidents/:key" element={<IncidentPage />} />
          </Routes>
        </MemoryRouter>
      </MovesEnabledContext.Provider>,
    );
    await userEvent.selectOptions(await screen.findByLabelText('Move this incident to'), 'closed');
    await userEvent.click(screen.getByRole('button', { name: 'Move' }));
    expect(await screen.findByText(/Nothing is recorded of what this incident left behind\./)).toBeVisible();
    expect(screen.getByText('This move breaks a gate. Say why, and the move goes ahead.')).toBeVisible();
    await userEvent.type(
      screen.getByLabelText('Why this move is made all the same'),
      'The supplier was down.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Move with this comment' }));
    expect(await screen.findByText('A production incident. Closed. Stage: Closed.')).toBeVisible();
    expect(sent).toEqual([
      { toStage: 'closed' },
      { toStage: 'closed', comment: 'The supplier was down.', gates: ['incident-leaves-something'] },
    ]);
    expect(screen.getByText('Jira now has it in Closed.')).toBeVisible();
  });

  it('where the server asks the right-size question (the tracker could not say what the item is), the page shows it and sends the answer with the comment', async () => {
    const open = {
      ...page,
      incident: { ...page.incident, key: 'OPS-1', open: true, stage: 'ready', closedAt: null },
      leftBehind: { state: 'none', entries: [] },
    };
    const sent: unknown[] = [];
    const ask = {
      question: 'Is this small enough to finish in a few days?',
      offer: 'Say why it is pulled all the same.',
    };
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url, init) => {
      const path = String(url);
      if (path === '/api/connection') {
        return jsonResponse(200, { enabled: true, connected: true, via: 'token', displayName: 'Ana' });
      }
      if (path === '/api/incidents/OPS-1/move') {
        const body = JSON.parse(String(init?.body));
        sent.push(body);
        if (body.rightSize === undefined) {
          return jsonResponse(409, {
            error: 'comment_needed',
            message: 'This move needs a comment saying why.',
            gates: [
              {
                id: 'column-limit',
                name: 'Column at its limit',
                reason: 'Column at its limit could not be checked just now: the tracker could not be read.',
              },
            ],
            rightSize: ask,
          });
        }
        return jsonResponse(200, {
          now: { key: 'OPS-1', stage: 'in-build', status: 'In build', priority: null, rank: null },
          written: 'Jira now has it in In build.',
          beside: [],
        });
      }
      return jsonResponse(200, open);
    });
    render(
      <MovesEnabledContext.Provider value={true}>
        <MemoryRouter initialEntries={['/incidents/OPS-1']}>
          <Routes>
            <Route path="/incidents/:key" element={<IncidentPage />} />
          </Routes>
        </MemoryRouter>
      </MovesEnabledContext.Provider>,
    );
    await userEvent.selectOptions(await screen.findByLabelText('Move this incident to'), 'in-build');
    await userEvent.click(screen.getByRole('button', { name: 'Move' }));
    expect(await screen.findByText(ask.question)).toBeVisible();
    // Until the question is answered the move cannot be sent: it would only be asked again.
    expect(screen.getByRole('button', { name: 'Move with this comment' })).toBeDisabled();
    await userEvent.click(screen.getByRole('radio', { name: 'Not sure' }));
    expect(screen.getByText(ask.offer)).toBeVisible();
    await userEvent.type(screen.getByLabelText('Why this move is made all the same'), 'It is an incident.');
    await userEvent.click(screen.getByRole('button', { name: 'Move with this comment' }));
    expect(await screen.findByText('Jira now has it in In build.')).toBeVisible();
    expect(sent).toEqual([
      { toStage: 'in-build' },
      {
        toStage: 'in-build',
        rightSize: 'not-sure',
        comment: 'It is an incident.',
        gates: ['column-limit', 'too-big'],
      },
    ]);
  });

  it('with moves off, or for a person not connected, nothing on the page moves it', async () => {
    mockFetch(jsonResponse(200, page));
    show();
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByLabelText('Move this incident to')).toBeNull();
  });
});
