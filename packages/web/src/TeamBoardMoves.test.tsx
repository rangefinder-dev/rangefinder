import { MOVE_PHRASES } from '@rangefinder-dev/core/model';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ColumnBoardPage } from './ColumnBoardPage';
import { boardColumns, card, defect } from './test/board-fixtures';
import { jsonResponse, mockFetch } from './test/fixtures';
import { connected, renderWithMoves, routedFetch, unconnected } from './test/moves-fixtures';

const VIEW_KEY = 'rangefinder.board-view';
const column = (name: string) => screen.getByRole('region', { name });
const now = (key: string, stage: string) =>
  jsonResponse(200, { now: { key, stage, status: 'Some status', priority: null, rank: null } });
const refused = (status: number, error: keyof typeof MOVE_PHRASES, more: Record<string, unknown> = {}) =>
  jsonResponse(status, { error, message: MOVE_PHRASES[error], url: null, choices: [], cause: null, ...more });

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function board(
  connection = connected(),
  body = boardColumns(),
  view: Record<string, unknown> = { cards: 'slices' },
) {
  localStorage.setItem(VIEW_KEY, JSON.stringify(view));
  const routes = routedFetch({ '/api/board/columns': () => body, '/api/connection': connection });
  renderWithMoves(<ColumnBoardPage />);
  await screen.findByRole('heading', { level: 2, name: 'In build' });
  return routes;
}
const moveControl = (key: string) => screen.findByRole('combobox', { name: `Move ${key} to` });

describe('with moves off', () => {
  it('nothing on the Team board hints at moving, and the connection is never asked for', async () => {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ cards: 'slices' }));
    const fetchMock = mockFetch(jsonResponse(200, boardColumns()));
    render(
      <MemoryRouter>
        <ColumnBoardPage />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { level: 2, name: 'In build' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByText(/Connect your Jira account/)).not.toBeInTheDocument();
    expect(document.querySelector('[draggable="true"]')).toBeNull();
    expect(screen.queryByText(/Move/)).not.toBeInTheDocument();
  });

  it('nor when the app says moves are off', async () => {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ cards: 'slices' }));
    const routes = routedFetch({ '/api/board/columns': boardColumns() });
    renderWithMoves(<ColumnBoardPage />, false);
    await screen.findByRole('heading', { level: 2, name: 'In build' });
    expect(routes.asked).toEqual(['/api/board/columns']);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });
});

describe('with moves on and no connection', () => {
  it('the controls are absent and one line near the top links to where to connect', async () => {
    await board(unconnected());
    const link = await screen.findByRole('link', { name: 'Connect your Jira account' });
    expect(link).toHaveAttribute('href', '/settings#connection');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(document.querySelector('[draggable="true"]')).toBeNull();
    expect(screen.getAllByText(/Connect your Jira account/)).toHaveLength(1);
  });

  it('a connection Jira has since refused says it must be connected again', async () => {
    await board(unconnected({ needsReconnect: true }));
    expect(await screen.findByText(/Jira no longer accepts your connection/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Connect your Jira account' })).toBeVisible();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });
});

describe('moving a card from the keyboard', () => {
  it('every card has a "Move to" control listing the other columns of the board', async () => {
    await board();
    const control = await moveControl('CLAIM-1');
    expect(
      within(control)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Move to...', 'Backlog', 'Ready', 'In review', 'Handover', 'In testing', 'Ready for release']);
    // One for every slice card on the page.
    expect(screen.getAllByRole('combobox', { name: /^Move .* to$/ })).toHaveLength(6);
  });

  it('choosing a column asks the server for that one issue, as JSON, and the board is read again', async () => {
    const routes = await board();
    let release: (response: Response) => void = () => undefined;
    routes.on(
      'POST',
      '/api/issues/QUOTE-2/move',
      () => new Promise<Response>((resolve) => (release = resolve)),
    );
    await userEvent.selectOptions(await moveControl('QUOTE-2'), 'In review');
    expect(routes.sent).toEqual([
      {
        method: 'POST',
        path: '/api/issues/QUOTE-2/move',
        body: { toStage: 'in-review' },
        contentType: 'application/json',
      },
    ]);
    // In flight: the card says so, and has not moved.
    const ready = column('Ready');
    expect(within(ready).getByText('Moving to In review')).toBeVisible();
    expect(within(ready).getByRole('link', { name: 'QUOTE-2' })).toBeVisible();
    const before = routes.asked.filter((path) => path === '/api/board/columns').length;
    release(now('QUOTE-2', 'in-review'));
    await waitFor(() =>
      expect(routes.asked.filter((path) => path === '/api/board/columns').length).toBe(before + 1),
    );
    await waitFor(() => expect(screen.queryByText('Moving to In review')).not.toBeInTheDocument());
  });

  it('when Jira refuses, the card stays where it was, the fixed phrase is beside it, and focus is on its control', async () => {
    const routes = await board();
    routes.on(
      'POST',
      '/api/issues/QUOTE-2/move',
      refused(409, 'no_such_move', { url: 'https://example.atlassian.net/browse/QUOTE-2', cause: null }),
    );
    const control = await moveControl('QUOTE-2');
    await userEvent.selectOptions(control, 'In review');
    const ready = column('Ready');
    const alert = await within(ready).findByRole('alert');
    expect(alert).toHaveTextContent(MOVE_PHRASES.no_such_move);
    expect(
      within(ready).getByRole('link', { name: 'Open QUOTE-2 in the tracker (opens in a new tab)' }),
    ).toHaveAttribute('href', 'https://example.atlassian.net/browse/QUOTE-2');
    expect(within(ready).getByRole('link', { name: 'QUOTE-2' })).toBeVisible();
    expect(within(column('In review')).queryByRole('link', { name: 'QUOTE-2' })).not.toBeInTheDocument();
    expect(await moveControl('QUOTE-2')).toHaveFocus();
    expect(await moveControl('QUOTE-2')).toHaveValue('');
    // Nothing was read again: nothing changed.
    expect(routes.asked.filter((path) => path === '/api/board/columns')).toHaveLength(1);
    // The phrase can be put away.
    await userEvent.click(within(ready).getByRole('button', { name: 'Dismiss' }));
    expect(within(ready).queryByRole('alert')).not.toBeInTheDocument();
    expect(await moveControl('QUOTE-2')).toHaveFocus();
  });

  it('a server that cannot be reached is said in words, and nothing is left looking moved', async () => {
    const routes = await board();
    routes.on('POST', '/api/issues/QUOTE-2/move', () => {
      throw new TypeError('network');
    });
    await userEvent.selectOptions(await moveControl('QUOTE-2'), 'In review');
    expect(await within(column('Ready')).findByRole('alert')).toHaveTextContent(
      'Rangefinder could not be reached, so it is not known whether the move was made. Refresh to see what Jira now says.',
    );
  });

  it('several ways to make the move are offered in a small chooser, and the one chosen is sent', async () => {
    const routes = await board();
    routes.on(
      'POST',
      '/api/issues/QUOTE-2/move',
      refused(409, 'choose_transition', {
        choices: [
          { id: '11', name: 'Start', toStatus: 'In Dev' },
          { id: '12', name: 'Start pairing', toStatus: 'Pairing' },
        ],
      }),
      now('QUOTE-2', 'in-review'),
    );
    await userEvent.selectOptions(await moveControl('QUOTE-2'), 'In review');
    const chooser = await screen.findByRole('group', {
      name: 'Jira offers more than one way to move QUOTE-2 to In review',
    });
    const first = within(chooser).getByRole('button', { name: 'Start (to In Dev)' });
    expect(first).toHaveFocus();
    await userEvent.click(within(chooser).getByRole('button', { name: 'Start pairing (to Pairing)' }));
    expect(routes.sent.at(-1)).toMatchObject({ body: { toStage: 'in-review', transitionId: '12' } });
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: /more than one way/ })).not.toBeInTheDocument(),
    );
  });

  it('the chooser can be put away, and nothing more is sent', async () => {
    const routes = await board();
    routes.on(
      'POST',
      '/api/issues/QUOTE-2/move',
      refused(409, 'choose_transition', {
        choices: [
          { id: '11', name: 'Start', toStatus: 'In Dev' },
          { id: '12', name: 'Pair', toStatus: 'Pairing' },
        ],
      }),
    );
    await userEvent.selectOptions(await moveControl('QUOTE-2'), 'In review');
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: /more than one way/ })).not.toBeInTheDocument();
    expect(routes.sent).toHaveLength(1);
    expect(await moveControl('QUOTE-2')).toHaveFocus();
  });
});

describe('a column limit', () => {
  it('is pointed out before the move is made, and the person may still go ahead', async () => {
    // Limits here count slices, so a slice moved into a column is one more against its limit.
    const routes = await board(connected(), { ...boardColumns(), countBy: 'slice' });
    routes.on('POST', '/api/issues/QUOTE-2/move', now('QUOTE-2', 'in-build'));
    await userEvent.selectOptions(await moveControl('QUOTE-2'), 'In build');
    expect(await screen.findByText('This takes In build to 6 of 4.')).toBeVisible();
    expect(routes.sent).toEqual([]);
    const go = screen.getByRole('button', { name: 'Move anyway' });
    expect(go).toHaveFocus();
    await userEvent.click(go);
    expect(routes.sent).toHaveLength(1);
  });

  it('and may think better of it', async () => {
    const routes = await board(connected(), { ...boardColumns(), countBy: 'slice' });
    await userEvent.selectOptions(await moveControl('QUOTE-2'), 'In build');
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(/This takes/)).not.toBeInTheDocument();
    expect(routes.sent).toEqual([]);
    expect(await moveControl('QUOTE-2')).toHaveFocus();
  });

  it('says nothing of a column under its limit, or of a card the limit does not count', async () => {
    const routes = await board(connected(), { ...boardColumns(), countBy: 'slice' });
    routes.on('POST', '/api/issues/QUOTE-2/move', now('QUOTE-2', 'in-review'));
    await userEvent.selectOptions(await moveControl('QUOTE-2'), 'In review');
    expect(screen.queryByText(/This takes/)).not.toBeInTheDocument();
    expect(routes.sent).toHaveLength(1);
  });
});

describe('dragging a card', () => {
  it('a card dropped on another column asks for the same move as the control', async () => {
    const routes = await board();
    routes.on('POST', '/api/issues/QUOTE-2/move', now('QUOTE-2', 'in-review'));
    await moveControl('QUOTE-2');
    const item = within(column('Ready')).getByRole('listitem');
    expect(item).toHaveAttribute('draggable', 'true');
    fireEvent.dragStart(item);
    const target = column('In review').querySelector('.board-column-body') as HTMLElement;
    fireEvent.dragOver(target);
    fireEvent.drop(target);
    await waitFor(() =>
      expect(routes.sent).toEqual([
        {
          method: 'POST',
          path: '/api/issues/QUOTE-2/move',
          body: { toStage: 'in-review' },
          contentType: 'application/json',
        },
      ]),
    );
  });

  it('dropped on its own column, or on nothing, it asks for nothing', async () => {
    const routes = await board();
    await moveControl('QUOTE-2');
    const item = within(column('Ready')).getByRole('listitem');
    fireEvent.dragStart(item);
    fireEvent.drop(column('Ready').querySelector('.board-column-body') as HTMLElement);
    fireEvent.dragEnd(item);
    // A drop with nothing being dragged (a file from the desktop, say) is nothing.
    fireEvent.drop(column('In review').querySelector('.board-column-body') as HTMLElement);
    expect(routes.sent).toEqual([]);
  });

  it('a drop into a column past its limit asks first, as the control does', async () => {
    const routes = await board(connected(), { ...boardColumns(), countBy: 'slice' });
    await moveControl('QUOTE-2');
    fireEvent.dragStart(within(column('Ready')).getByRole('listitem'));
    fireEvent.drop(column('In build').querySelector('.board-column-body') as HTMLElement);
    expect(await screen.findByText('This takes In build to 6 of 4.')).toBeVisible();
    expect(routes.sent).toEqual([]);
  });
});

describe('tasks and defects', () => {
  it('a task card has the control too, and moving it names the task', async () => {
    const routes = await board(connected(), boardColumns(), { cards: 'tasks' });
    routes.on('POST', '/api/issues/CLAIM-14/move', now('CLAIM-14', 'handover'));
    await userEvent.selectOptions(await moveControl('CLAIM-14'), 'Handover');
    expect(routes.sent[0]).toMatchObject({
      path: '/api/issues/CLAIM-14/move',
      body: { toStage: 'handover' },
    });
  });

  it('a task past the board is not offered a move from it', async () => {
    await board(connected(), boardColumns(), { cards: 'tasks' });
    await moveControl('CLAIM-14');
    // CLAIM-11 is released: the Team board shows it in its last column, and has no column to move it from.
    expect(screen.queryByRole('combobox', { name: 'Move CLAIM-11 to' })).not.toBeInTheDocument();
  });

  it('a defect card has the control, and a priority control listing what Jira allows', async () => {
    const body = { ...boardColumns(), defects: [defect('CLAIM-71', 'ready', { priority: 'Medium' })] };
    localStorage.setItem(VIEW_KEY, JSON.stringify({ cards: 'slices' }));
    const routes = routedFetch({
      '/api/board/columns': () => body,
      '/api/connection': connected(),
      '/api/issues/CLAIM-71/priorities': { current: 'Medium', allowed: ['Highest', 'High', 'Medium', 'Low'] },
    });
    renderWithMoves(<ColumnBoardPage />);
    expect(await moveControl('CLAIM-71')).toBeVisible();
    // The allowed priorities are asked of Jira only when the person opens the control.
    expect(routes.asked).not.toContain('/api/issues/CLAIM-71/priorities');
    await userEvent.click(screen.getByRole('button', { name: 'Change the priority of CLAIM-71' }));
    const priority = await screen.findByRole('combobox', { name: 'Priority of CLAIM-71' });
    expect(
      within(priority)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Highest', 'High', 'Medium', 'Low']);
    expect(priority).toHaveValue('Medium');
    expect(priority).toHaveFocus();
    routes.on(
      'POST',
      '/api/issues/CLAIM-71/priority',
      jsonResponse(200, {
        now: { key: 'CLAIM-71', stage: 'ready', status: 'Ready', priority: 'Highest', rank: null },
      }),
    );
    await userEvent.selectOptions(priority, 'Highest');
    expect(routes.sent).toEqual([
      {
        method: 'POST',
        path: '/api/issues/CLAIM-71/priority',
        body: { priority: 'Highest' },
        contentType: 'application/json',
      },
    ]);
    await waitFor(() => expect(routes.asked.filter((path) => path === '/api/board/columns').length).toBe(2));
  });

  it('a priority Jira refuses is said beside the defect', async () => {
    const body = { ...boardColumns(), defects: [defect('CLAIM-71', 'ready', { priority: 'Medium' })] };
    localStorage.setItem(VIEW_KEY, JSON.stringify({ cards: 'slices' }));
    const routes = routedFetch({
      '/api/board/columns': () => body,
      '/api/connection': connected(),
      '/api/issues/CLAIM-71/priorities': { current: 'Medium', allowed: ['High', 'Medium'] },
    });
    renderWithMoves(<ColumnBoardPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Change the priority of CLAIM-71' }));
    routes.on('POST', '/api/issues/CLAIM-71/priority', refused(403, 'not_allowed_by_jira'));
    await userEvent.selectOptions(
      await screen.findByRole('combobox', { name: 'Priority of CLAIM-71' }),
      'High',
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(MOVE_PHRASES.not_allowed_by_jira);
  });

  it('a slice shown only as a lane has its control in the lane', async () => {
    await board(
      connected(),
      { ...boardColumns(), cards: [card('CLAIM-9', 'in-build', { tasks: [] })] },
      { cards: 'tasks' },
    );
    expect(await moveControl('CLAIM-9')).toBeVisible();
  });
});

describe('the Walk the board panel', () => {
  it('still opens beside a board with moves on', async () => {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ cards: 'slices' }));
    routedFetch({
      '/api/board/columns': boardColumns(),
      '/api/connection': connected(),
      '/api/board': { nope: true },
    });
    renderWithMoves(<ColumnBoardPage />);
    await moveControl('QUOTE-2');
    await userEvent.click(screen.getByRole('button', { name: /Walk the board/ }));
    expect(screen.getByRole('button', { name: /Walk the board/ })).toHaveAttribute('aria-expanded', 'true');
  });
});
