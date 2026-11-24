import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReleasePage } from './ReleasePage';
import { release, releaseDefect } from './test/board-fixtures';
import { jsonResponse, mockFetch } from './test/fixtures';
import { connected, renderWithMoves, routedFetch, unconnected } from './test/moves-fixtures';
import { card, rankedUpstream, upstream } from './test/upstream-fixtures';
import { UpstreamPage } from './UpstreamPage';

const now = (key: string) =>
  jsonResponse(200, { now: { key, stage: 'committed', status: 'x', priority: null, rank: '0|b:' } });

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

/** The ranked board with a second committed slice under CLAIM, so that a cell has an order to change. */
const twoCommitted = () => {
  const board = rankedUpstream();
  return {
    ...board,
    cards: [
      ...board.cards,
      card('CLAIM-20', 'committed', { title: 'Claim by post', rank: '0|d:' }),
      card('CLAIM-21', 'committed', { title: 'Claim by fax', rank: '0|e:' }),
      card('CLAIM-22', 'committed', { title: 'Claim by pigeon', rank: '0|g:' }),
    ],
  };
};

async function upstreamBoard(
  body = twoCommitted(),
  connection = connected(),
  view: Record<string, unknown> = { showProposed: true },
) {
  localStorage.setItem('rangefinder.upstream-view', JSON.stringify(view));
  const routes = routedFetch({ '/api/upstream': () => body, '/api/connection': connection });
  renderWithMoves(<UpstreamPage />);
  await screen.findByRole('heading', { level: 2, name: 'In delivery' });
  return routes;
}

describe('the Upstream board with moves off', () => {
  it('has no control, no line about connecting, and asks for nothing more', async () => {
    const fetchMock = mockFetch(jsonResponse(200, twoCommitted()));
    render(
      <MemoryRouter>
        <UpstreamPage />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { level: 2, name: 'In delivery' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Move / })).not.toBeInTheDocument();
    expect(screen.queryByText(/Connect your Jira account|reorder/i)).not.toBeInTheDocument();
    expect(screen.getByText(/nothing on this page moves a ticket/)).toBeVisible();
  });
});

describe('the Upstream board with moves on', () => {
  it('a slice before delivery can be moved between the upstream columns, and never into delivery from here', async () => {
    const routes = await upstreamBoard();
    const control = await screen.findByRole('combobox', { name: 'Move CLAIM-20 to' });
    expect(
      within(control)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Move to...', 'Proposed', 'Being sliced']);
    // A slice in delivery has no column to go to from this board.
    expect(screen.queryByRole('combobox', { name: 'Move CLAIM-1 to' })).not.toBeInTheDocument();
    // A released slice can be closed.
    expect(
      within(await screen.findByRole('combobox', { name: 'Move CLAIM-2 to' }))
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Move to...', 'Closed']);
    routes.on('POST', '/api/issues/CLAIM-20/move', now('CLAIM-20'));
    await userEvent.selectOptions(control, 'Being sliced');
    expect(routes.sent).toEqual([
      {
        method: 'POST',
        path: '/api/issues/CLAIM-20/move',
        body: { toStage: 'being-sliced' },
        contentType: 'application/json',
      },
    ]);
  });

  it('in rank order, a slice can be moved up, down and to the top among those it is listed with', async () => {
    const routes = await upstreamBoard();
    await screen.findByRole('combobox', { name: 'Move CLAIM-20 to' });
    // CLAIM-20 (d), CLAIM-21 (e) and CLAIM-22 (g) are CLAIM's committed slices, in that order.
    expect(screen.queryByRole('button', { name: 'Move up CLAIM-20' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move down CLAIM-20' })).toBeVisible();
    routes.on('POST', '/api/issues/CLAIM-21/rank', now('CLAIM-21'));
    await userEvent.click(screen.getByRole('button', { name: 'Move up CLAIM-21' }));
    expect(routes.sent.at(-1)).toEqual({
      method: 'POST',
      path: '/api/issues/CLAIM-21/rank',
      body: { before: 'CLAIM-20' },
      contentType: 'application/json',
    });
    routes.on('POST', '/api/issues/CLAIM-21/rank', now('CLAIM-21'));
    await userEvent.click(await screen.findByRole('button', { name: 'Move down CLAIM-21' }));
    expect(routes.sent.at(-1)).toMatchObject({ body: { after: 'CLAIM-22' } });
    // The top of the Committed column on the whole board is QUOTE-2 (c): "to top" goes before it.
    routes.on('POST', '/api/issues/CLAIM-22/rank', now('CLAIM-22'));
    await userEvent.click(await screen.findByRole('button', { name: 'Move to top CLAIM-22' }));
    expect(routes.sent.at(-1)).toMatchObject({
      path: '/api/issues/CLAIM-22/rank',
      body: { before: 'QUOTE-2' },
    });
    expect(screen.queryByRole('button', { name: 'Move to top QUOTE-2' })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(routes.asked.filter((path) => path === '/api/upstream').length).toBeGreaterThan(1),
    );
  });

  it('a slice dropped on another of its cell is put before it', async () => {
    const routes = await upstreamBoard();
    await screen.findByRole('combobox', { name: 'Move CLAIM-20 to' });
    const item = (key: string) =>
      screen.getByRole('link', { name: new RegExp(`^${key} `) }).closest('li') as HTMLElement;
    routes.on('POST', '/api/issues/CLAIM-22/rank', now('CLAIM-22'));
    fireEvent.dragStart(item('CLAIM-22'));
    fireEvent.dragOver(item('CLAIM-20'));
    fireEvent.drop(item('CLAIM-20'));
    await waitFor(() =>
      expect(routes.sent).toEqual([
        {
          method: 'POST',
          path: '/api/issues/CLAIM-22/rank',
          body: { before: 'CLAIM-20' },
          contentType: 'application/json',
        },
      ]),
    );
  });

  it('a slice dropped on another column is moved there', async () => {
    const routes = await upstreamBoard();
    await screen.findByRole('combobox', { name: 'Move CLAIM-20 to' });
    const item = screen.getByRole('link', { name: /^CLAIM-20 / }).closest('li') as HTMLElement;
    const target = screen
      .getByRole('list', { name: 'Proposed: No feature' })
      .closest('.upstream-cell') as HTMLElement;
    routes.on('POST', '/api/issues/CLAIM-20/move', now('CLAIM-20'));
    fireEvent.dragStart(item);
    fireEvent.dragOver(target);
    fireEvent.drop(target);
    await waitFor(() =>
      expect(routes.sent[0]).toMatchObject({
        path: '/api/issues/CLAIM-20/move',
        body: { toStage: 'proposed' },
      }),
    );
  });

  it('in key order the reordering controls are not shown, and one line says why', async () => {
    await upstreamBoard(twoCommitted(), connected(), { showProposed: true, order: 'key' });
    await screen.findByRole('combobox', { name: 'Move CLAIM-20 to' });
    expect(screen.queryByRole('button', { name: /^Move (up|down|to top) / })).not.toBeInTheDocument();
    expect(screen.getByText('Slices can be reordered in rank order only: choose Order: Rank.')).toBeVisible();
  });

  it('with no rank from the tracker the controls are not shown, and one line says why', async () => {
    const board = {
      ...upstream(),
      cards: [...upstream().cards, card('CLAIM-20', 'committed'), card('CLAIM-21', 'committed')],
    };
    await upstreamBoard(board);
    await screen.findByRole('combobox', { name: 'Move CLAIM-20 to' });
    expect(screen.queryByRole('button', { name: /^Move (up|down|to top) / })).not.toBeInTheDocument();
    expect(screen.getByText('Slices cannot be reordered here: the tracker gave no rank.')).toBeVisible();
  });

  it('a person who has not connected sees one line and no controls', async () => {
    await upstreamBoard(twoCommitted(), unconnected());
    expect(await screen.findByRole('link', { name: 'Connect your Jira account' })).toBeVisible();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Move / })).not.toBeInTheDocument();
    expect(screen.queryByText(/reordered/)).not.toBeInTheDocument();
  });
});

describe('the Release board', () => {
  const body = () => ({
    ...release(),
    defects: [releaseDefect('CLAIM-72', 'in-release-testing', { priority: 'High', urgent: true })],
    defectCounts: { readyForRelease: { count: 0, urgent: 0 }, inReleaseTesting: { count: 1, urgent: 1 } },
  });

  it('with moves off is as it was', async () => {
    const fetchMock = mockFetch(jsonResponse(200, body()));
    render(
      <MemoryRouter>
        <ReleasePage />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { level: 2, name: 'Ready for release' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /priority/i })).not.toBeInTheDocument();
    expect(document.querySelector('[draggable="true"]')).toBeNull();
  });

  it('a slice and a defect can be moved between its columns, by the control and by a drop', async () => {
    const routes = routedFetch({ '/api/release': body, '/api/connection': connected() });
    renderWithMoves(<ReleasePage />);
    const control = await screen.findByRole('combobox', { name: 'Move CLAIM-4 to' });
    expect(
      within(control)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Move to...', 'In release testing', 'Released']);
    expect(screen.getByRole('combobox', { name: 'Move CLAIM-72 to' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Change the priority of CLAIM-72' })).toBeVisible();
    routes.on('POST', '/api/issues/CLAIM-4/move', now('CLAIM-4'));
    await userEvent.selectOptions(control, 'Released');
    expect(routes.sent[0]).toMatchObject({ path: '/api/issues/CLAIM-4/move', body: { toStage: 'released' } });
    routes.on('POST', '/api/issues/CLAIM-8/move', now('CLAIM-8'));
    const item = (await screen.findByRole('link', { name: 'CLAIM-8' })).closest('li') as HTMLElement;
    const target = screen
      .getByRole('region', { name: 'In release testing' })
      .querySelector('.release-column-body') as HTMLElement;
    fireEvent.dragStart(item);
    fireEvent.dragOver(target);
    fireEvent.drop(target);
    await waitFor(() =>
      expect(routes.sent.at(-1)).toMatchObject({
        path: '/api/issues/CLAIM-8/move',
        body: { toStage: 'in-release-testing' },
      }),
    );
  });
});
