import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReleasePage } from './ReleasePage';
import { release, releaseDefect } from './test/board-fixtures';
import { jsonResponse, mockFetch } from './test/fixtures';
import {
  anyMoveButton,
  chooseMove,
  connected,
  moveButton,
  moveTargetsOf,
  renderWithMoves,
  routedFetch,
  unconnected,
} from './test/moves-fixtures';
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
  await screen.findByRole('heading', { level: 2, name: 'Delivery' });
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
    await screen.findByRole('heading', { level: 2, name: 'Delivery' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(anyMoveButton()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Move / })).not.toBeInTheDocument();
    expect(screen.queryByText(/Connect your Jira account|reorder/i)).not.toBeInTheDocument();
    expect(screen.getByText(/nothing on this page moves a ticket/)).toBeVisible();
  });
});

describe('the Upstream board with moves on', () => {
  it('a slice before delivery can be moved between the upstream columns, and never into delivery from here', async () => {
    const routes = await upstreamBoard();
    expect(await moveTargetsOf('CLAIM-20')).toEqual(['Proposed', 'Selected', 'Sliced']);
    // A slice in delivery has no column to go to from this board.
    expect(screen.queryByRole('button', { name: 'Move CLAIM-1' })).not.toBeInTheDocument();
    // A released slice can be closed.
    expect(await moveTargetsOf('CLAIM-2')).toEqual(['Closed']);
    routes.on('POST', '/api/issues/CLAIM-20/move', now('CLAIM-20'));
    await chooseMove('CLAIM-20', 'Selected');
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
    await moveButton('CLAIM-20');
    // Committed is one list for every feature: QUOTE-2 (c), CLAIM-20 (d), CLAIM-21 (e), CLAIM-22 (g).
    expect(screen.queryByRole('button', { name: 'Move up QUOTE-2' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Move up CLAIM-20' })).toBeVisible();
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
    await moveButton('CLAIM-20');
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
    await moveButton('CLAIM-20');
    const item = screen.getByRole('link', { name: /^CLAIM-20 / }).closest('li') as HTMLElement;
    const target = screen
      .getByRole('list', { name: 'Proposed: requests' })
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
    await moveButton('CLAIM-20');
    expect(screen.queryByRole('button', { name: /^Move (up|down|to top) / })).not.toBeInTheDocument();
    expect(screen.getByText('Slices can be reordered in rank order only: choose Order: Rank.')).toBeVisible();
  });

  it('with no rank from the tracker the controls are not shown, and one line says why', async () => {
    const board = {
      ...upstream(),
      cards: [...upstream().cards, card('CLAIM-20', 'committed'), card('CLAIM-21', 'committed')],
    };
    await upstreamBoard(board);
    await moveButton('CLAIM-20');
    expect(screen.queryByRole('button', { name: /^Move (up|down|to top) / })).not.toBeInTheDocument();
    expect(screen.getByText('Slices cannot be reordered here: the tracker gave no rank.')).toBeVisible();
  });

  it('a person who has not connected sees one line and no controls', async () => {
    await upstreamBoard(twoCommitted(), unconnected());
    expect(await screen.findByRole('link', { name: 'Connect your Jira account' })).toBeVisible();
    expect(anyMoveButton()).not.toBeInTheDocument();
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
    expect(anyMoveButton()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /priority/i })).not.toBeInTheDocument();
    expect(document.querySelector('[draggable="true"]')).toBeNull();
  });

  it('a slice and a defect can be moved between its columns, by the control and by a drop', async () => {
    const routes = routedFetch({ '/api/release': body, '/api/connection': connected() });
    renderWithMoves(<ReleasePage />);
    expect(await moveTargetsOf('CLAIM-4')).toEqual(['In release testing', 'Released']);
    // A defect has no Released column on this board: it goes between the two before it.
    expect(await moveTargetsOf('CLAIM-72')).toEqual(['Ready for release']);
    expect(screen.getByRole('button', { name: 'Move CLAIM-72' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Change the priority of CLAIM-72' })).toBeVisible();
    routes.on('POST', '/api/issues/CLAIM-4/move', now('CLAIM-4'));
    await chooseMove('CLAIM-4', 'Released');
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

describe('slices shown from several stories, on the Upstream board', () => {
  /** CLAIM-21 is such a slice (the server says nothing of it: it moves); CLAIM-22 is one of too many stories. */
  const withGrouped = () => {
    const board = twoCommitted();
    return {
      ...board,
      cards: board.cards.map((held) =>
        held.key === 'CLAIM-22'
          ? {
              ...held,
              movable: false as const,
              movableWhy: 'This slice is shown from more than 12 stories: make the change in Jira.',
            }
          : held,
      ),
    };
  };

  it('has the rank controls and can be dragged to reorder; the request names the slice and nothing else', async () => {
    const routes = await upstreamBoard(withGrouped());
    await moveButton('CLAIM-21');
    routes.on(
      'POST',
      '/api/issues/CLAIM-21/rank',
      jsonResponse(200, {
        now: { key: 'CLAIM-21', stage: 'committed', status: 'x', priority: null, rank: '0|b:' },
        written: 'CLAIM-21, CLAIM-31 and CLAIM-41 were put just before CLAIM-20 in the order of rank.',
      }),
      now('CLAIM-21'),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Move up CLAIM-21' }));
    // The page never says which stories: the server finds them.
    expect(routes.sent.at(-1)).toEqual({
      method: 'POST',
      path: '/api/issues/CLAIM-21/rank',
      body: { before: 'CLAIM-20' },
      contentType: 'application/json',
    });
    await waitFor(() =>
      expect(routes.asked.filter((path) => path === '/api/upstream').length).toBeGreaterThan(1),
    );
    const item = (key: string) =>
      screen.getByRole('link', { name: new RegExp(`^${key} `) }).closest('li') as HTMLElement;
    await waitFor(() => expect(item('CLAIM-21')).toHaveAttribute('draggable', 'true'));
    fireEvent.dragStart(item('CLAIM-21'));
    fireEvent.dragOver(item('CLAIM-20'));
    fireEvent.drop(item('CLAIM-20'));
    await waitFor(() => expect(routes.sent).toHaveLength(2));
    expect(routes.sent.at(-1)).toMatchObject({
      path: '/api/issues/CLAIM-21/rank',
      body: { before: 'CLAIM-20' },
    });
  });

  it('one of more stories than are changed in one go has no controls, is not dragged, and is nothing to go before or after', async () => {
    const routes = await upstreamBoard(withGrouped());
    await moveButton('CLAIM-21');
    for (const name of ['Move CLAIM-22', 'Move up CLAIM-22', 'Move down CLAIM-22', 'Move to top CLAIM-22']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    const item = screen.getByRole('link', { name: /^CLAIM-22 / }).closest('li') as HTMLElement;
    expect(item).not.toHaveAttribute('draggable');
    // CLAIM-21 is then last of those that can be reordered: there is nothing to go after.
    expect(screen.queryByRole('button', { name: 'Move down CLAIM-21' })).not.toBeInTheDocument();
    expect(routes.sent).toEqual([]);
  });

  it('a reordering Jira made only part of is said as that, with what the server said, and the board is read again', async () => {
    const routes = await upstreamBoard(withGrouped());
    await moveButton('CLAIM-21');
    const message =
      'Only part of the move was made. CLAIM-21 and CLAIM-31 were reordered. CLAIM-41 was not. Make the move again, or finish it in Jira.';
    routes.on(
      'POST',
      '/api/issues/CLAIM-21/rank',
      jsonResponse(502, {
        error: 'move_partial',
        message,
        url: null,
        choices: [],
        cause: 'Jira answered 207',
        changed: true,
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Move up CLAIM-21' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(`${message} (Jira answered 207)`);
    await waitFor(() =>
      expect(routes.asked.filter((path) => path === '/api/upstream').length).toBeGreaterThan(1),
    );
  });

  it('a slice that is being moved by another request says so, and nothing is read again', async () => {
    const routes = await upstreamBoard(withGrouped());
    await moveButton('CLAIM-21');
    routes.on(
      'POST',
      '/api/issues/CLAIM-21/rank',
      jsonResponse(409, {
        error: 'slice_busy',
        message:
          'This slice is being moved by another request just now: wait for it to finish, then look again.',
        changed: false,
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Move up CLAIM-21' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/is being moved by another request/);
    expect(routes.asked.filter((path) => path === '/api/upstream')).toHaveLength(1);
  });
});
