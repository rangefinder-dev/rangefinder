import { MOVE_PHRASES } from '@rangefinder-dev/core/model';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ColumnBoardPage } from './ColumnBoardPage';
import { TeamProvider } from './team';
import { boardColumns, card, defect, sliceBoardColumns } from './test/board-fixtures';
import { jsonResponse, mockFetch } from './test/fixtures';
import {
  allMoveButtons,
  anyMoveButton,
  chooseMove,
  connected,
  moveButton,
  moveTargetsOf,
  openMove,
  renderWithMoves,
  routedFetch,
  unconnected,
} from './test/moves-fixtures';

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
    expect(anyMoveButton()).not.toBeInTheDocument();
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
    expect(anyMoveButton()).not.toBeInTheDocument();
  });
});

describe('with moves on and no connection', () => {
  it('the controls are absent and one line near the top links to where to connect', async () => {
    await board(unconnected());
    const link = await screen.findByRole('link', { name: 'Connect your Jira account' });
    expect(link).toHaveAttribute('href', '/connections#connection');
    expect(anyMoveButton()).not.toBeInTheDocument();
    expect(document.querySelector('[draggable="true"]')).toBeNull();
    expect(screen.getAllByText(/Connect your Jira account/)).toHaveLength(1);
  });

  it('a connection Jira has since refused says it must be connected again', async () => {
    await board(unconnected({ needsReconnect: true }));
    expect(await screen.findByText(/Jira no longer accepts your connection/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Connect your Jira account' })).toBeVisible();
    expect(anyMoveButton()).not.toBeInTheDocument();
  });
});

describe('connecting again from the board', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('offers one click to Atlassian where an app is set up, going to Atlassian only', async () => {
    const assign = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign });
    const routes = await board(unconnected({ needsReconnect: true, oauthAvailable: true }));
    routes.on(
      'POST',
      '/api/connection/oauth/start',
      jsonResponse(200, { redirect: 'https://auth.atlassian.com/authorize?state=s' }),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Connect with Atlassian again' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://auth.atlassian.com/authorize?state=s'));
    expect(screen.getByRole('link', { name: 'Other ways to connect' })).toHaveAttribute(
      'href',
      '/connections#connection',
    );
  });

  it('says once that a sign-in ends soon, keeps the controls, and offers the same click', async () => {
    await board(
      connected({
        via: 'oauth',
        oauthAvailable: true,
        lapsesSoon: true,
        lapsesAt: '2027-01-05T00:00:00.000Z',
      }),
    );
    expect(await screen.findByText(/Your Atlassian sign-in ends on/)).toBeVisible();
    expect(screen.getAllByText(/Your Atlassian sign-in ends on/)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Connect with Atlassian again' })).toBeVisible();
    expect(await moveTargetsOf('CLAIM-1')).toContain('Backlog');
  });

  it('says nothing about lapsing when it is not soon', async () => {
    await board(connected({ via: 'oauth', oauthAvailable: true, lapsesAt: '2027-03-05T00:00:00.000Z' }));
    await moveTargetsOf('CLAIM-1');
    expect(screen.queryByText(/sign-in ends on/)).not.toBeInTheDocument();
  });
});

describe('moving a card from the keyboard', () => {
  it('every card has a "Move to" control listing the other columns of the board', async () => {
    await board();
    expect(await moveTargetsOf('CLAIM-1')).toEqual([
      'Backlog',
      'Shaping',
      'Specifying',
      'Planning',
      'In testing',
      'Proved',
    ]);
    // One for every slice card on the page, and no list is open until one is asked for.
    expect(allMoveButtons()).toHaveLength(6);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('choosing a column asks the server for that one issue, as JSON, and the board is read again', async () => {
    const routes = await board();
    let release: (response: Response) => void = () => undefined;
    routes.on(
      'POST',
      '/api/issues/QUOTE-2/move',
      () => new Promise<Response>((resolve) => (release = resolve)),
    );
    await chooseMove('QUOTE-2', 'In testing');
    expect(routes.sent).toEqual([
      {
        method: 'POST',
        path: '/api/issues/QUOTE-2/move',
        body: { toStage: 'in-testing' },
        contentType: 'application/json',
      },
    ]);
    // In flight: the card says so, and is drawn where it was asked to go.
    const ready = column('In testing');
    expect(within(ready).getByText('Moving to In testing')).toBeVisible();
    expect(within(ready).getByRole('link', { name: 'QUOTE-2' })).toBeVisible();
    const before = routes.asked.filter((path) => path === '/api/board/columns').length;
    release(now('QUOTE-2', 'in-testing'));
    await waitFor(() =>
      expect(routes.asked.filter((path) => path === '/api/board/columns').length).toBe(before + 1),
    );
    await waitFor(() => expect(screen.queryByText('Moving to In testing')).not.toBeInTheDocument());
  });

  it('when Jira refuses, the card stays where it was, the fixed phrase is beside it, and focus is on its control', async () => {
    const routes = await board();
    routes.on(
      'POST',
      '/api/issues/QUOTE-2/move',
      refused(409, 'no_such_move', { url: 'https://example.atlassian.net/browse/QUOTE-2', cause: null }),
    );
    await chooseMove('QUOTE-2', 'In testing');
    const ready = column('Planning');
    const alert = await within(ready).findByRole('alert');
    expect(alert).toHaveTextContent(MOVE_PHRASES.no_such_move);
    expect(
      within(ready).getByRole('link', { name: 'Open QUOTE-2 in the tracker (opens in a new tab)' }),
    ).toHaveAttribute('href', 'https://example.atlassian.net/browse/QUOTE-2');
    expect(within(ready).getByRole('link', { name: 'QUOTE-2' })).toBeVisible();
    expect(within(column('In testing')).queryByRole('link', { name: 'QUOTE-2' })).not.toBeInTheDocument();
    expect(await moveButton('QUOTE-2')).toHaveFocus();
    // Nothing was read again: nothing changed.
    expect(routes.asked.filter((path) => path === '/api/board/columns')).toHaveLength(1);
    // The phrase can be put away.
    await userEvent.click(within(ready).getByRole('button', { name: 'Dismiss' }));
    expect(within(ready).queryByRole('alert')).not.toBeInTheDocument();
    expect(await moveButton('QUOTE-2')).toHaveFocus();
  });

  it('a server that cannot be reached is said in words, and nothing is left looking moved', async () => {
    const routes = await board();
    routes.on('POST', '/api/issues/QUOTE-2/move', () => {
      throw new TypeError('network');
    });
    await chooseMove('QUOTE-2', 'In testing');
    expect(await within(column('Planning')).findByRole('alert')).toHaveTextContent(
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
      now('QUOTE-2', 'in-testing'),
    );
    await chooseMove('QUOTE-2', 'In testing');
    const chooser = await screen.findByRole('group', {
      name: 'Jira offers more than one way to move QUOTE-2 to In testing',
    });
    const first = within(chooser).getByRole('button', { name: 'Start (to In Dev)' });
    expect(first).toHaveFocus();
    await userEvent.click(within(chooser).getByRole('button', { name: 'Start pairing (to Pairing)' }));
    expect(routes.sent.at(-1)).toMatchObject({ body: { toStage: 'in-testing', transitionId: '12' } });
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
    await chooseMove('QUOTE-2', 'In testing');
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: /more than one way/ })).not.toBeInTheDocument();
    expect(routes.sent).toHaveLength(1);
    expect(await moveButton('QUOTE-2')).toHaveFocus();
  });
});

describe('a column limit', () => {
  const TASKS = { cards: 'tasks' };

  it('for a task, is pointed out before the move is made, and the person may still go ahead', async () => {
    // Limits here count tasks: In build holds five of four, and a task moved in is one more.
    const routes = await board(connected(), boardColumns(), TASKS);
    routes.on('POST', '/api/issues/CLAIM-14/move', now('CLAIM-14', 'in-build'));
    await chooseMove('CLAIM-14', 'In build');
    expect(await screen.findByText('This takes In build to 6 of 4.')).toBeVisible();
    expect(routes.sent).toEqual([]);
    const go = screen.getByRole('button', { name: 'Move anyway' });
    expect(go).toHaveFocus();
    await userEvent.click(go);
    expect(routes.sent).toHaveLength(1);
  });

  it('and may think better of it', async () => {
    const routes = await board(connected(), boardColumns(), TASKS);
    await chooseMove('CLAIM-14', 'In build');
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(/This takes/)).not.toBeInTheDocument();
    expect(routes.sent).toEqual([]);
    expect(await moveButton('CLAIM-14')).toHaveFocus();
  });

  it('says nothing of a column under its limit, or of a card the limit does not count', async () => {
    const routes = await board(connected(), { ...boardColumns(), countBy: 'slice' });
    routes.on('POST', '/api/issues/QUOTE-2/move', now('QUOTE-2', 'in-testing'));
    await chooseMove('QUOTE-2', 'In testing');
    expect(screen.queryByText(/This takes/)).not.toBeInTheDocument();
    expect(routes.sent).toHaveLength(1);
  });

  it('a slice is asked once, not twice: the move goes to the server, which asks for the comment with the gate', async () => {
    // Limits here count slices, and In build is over its limit: the server says so, as a gate.
    const routes = await board(connected(), { ...boardColumns(), countBy: 'slice' });
    routes.on(
      'POST',
      '/api/issues/QUOTE-2/move',
      refused(409, 'comment_needed', {
        gates: [
          { id: 'column-limit', name: 'Column limit', reason: 'In build already holds 5 of 4 slices.' },
        ],
      }),
      now('QUOTE-2', 'in-build'),
    );
    await chooseMove('QUOTE-2', 'In build');
    // Nothing is asked by the page first: no "Move anyway".
    expect(routes.sent).toHaveLength(1);
    const group = await screen.findByRole('group', { name: 'Moving QUOTE-2 to In build breaks a gate' });
    expect(screen.queryByText(/This takes/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Move anyway' })).not.toBeInTheDocument();
    expect(within(group).getByText(/In build already holds 5 of 4 slices\./)).toBeVisible();
    await userEvent.type(within(group).getByRole('textbox'), 'ok');
    await userEvent.click(within(group).getByRole('button', { name: 'Move with this comment' }));
    expect(routes.sent).toHaveLength(2);
  });
});

describe('dragging a card', () => {
  it('a card dropped on another column asks for the same move as the control', async () => {
    const routes = await board();
    routes.on('POST', '/api/issues/QUOTE-2/move', now('QUOTE-2', 'in-testing'));
    await moveButton('QUOTE-2');
    const item = within(column('Planning')).getByRole('listitem');
    expect(item).toHaveAttribute('draggable', 'true');
    fireEvent.dragStart(item);
    const target = column('In testing').querySelector('.board-column-body') as HTMLElement;
    fireEvent.dragOver(target);
    fireEvent.drop(target);
    await waitFor(() =>
      expect(routes.sent).toEqual([
        {
          method: 'POST',
          path: '/api/issues/QUOTE-2/move',
          body: { toStage: 'in-testing' },
          contentType: 'application/json',
        },
      ]),
    );
  });

  it('dropped on its own column, or on nothing, it asks for nothing', async () => {
    const routes = await board();
    await moveButton('QUOTE-2');
    const item = within(column('Planning')).getByRole('listitem');
    fireEvent.dragStart(item);
    fireEvent.drop(column('Planning').querySelector('.board-column-body') as HTMLElement);
    fireEvent.dragEnd(item);
    // A drop with nothing being dragged (a file from the desktop, say) is nothing.
    fireEvent.drop(column('In testing').querySelector('.board-column-body') as HTMLElement);
    expect(routes.sent).toEqual([]);
  });

  it('a drop of a slice into a column past its limit goes to the server at once, as the control does', async () => {
    const routes = await board(connected(), { ...sliceBoardColumns() });
    await moveButton('CLAIM-3');
    const slices = screen.getByRole('region', { name: 'Slices' });
    fireEvent.dragStart(within(slices).getByText('Slice CLAIM-3').closest('li') as HTMLElement);
    // In build is the fifth cell of the row.
    fireEvent.drop(slices.querySelectorAll('.board-lane-cell')[4] as HTMLElement);
    await waitFor(() => expect(routes.sent).toHaveLength(1));
    expect(screen.queryByText(/This takes/)).not.toBeInTheDocument();
  });
});

describe('tasks and defects', () => {
  it('a task card has the control too, and moving it names the task', async () => {
    const routes = await board(connected(), boardColumns(), { cards: 'tasks' });
    routes.on('POST', '/api/issues/CLAIM-14/move', now('CLAIM-14', 'handover'));
    await chooseMove('CLAIM-14', 'Handover');
    expect(routes.sent[0]).toMatchObject({
      path: '/api/issues/CLAIM-14/move',
      body: { toStage: 'handover' },
    });
  });

  it('a task past the board is not offered a move from it', async () => {
    await board(connected(), boardColumns(), { cards: 'tasks' });
    await moveButton('CLAIM-14');
    // CLAIM-11 is released: the Team board shows it in its last column, and has no column to move it from.
    expect(screen.queryByRole('button', { name: 'Move CLAIM-11' })).not.toBeInTheDocument();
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
    expect(await moveButton('CLAIM-71')).toBeVisible();
    // The allowed priorities are asked of Jira only when the person opens the control.
    expect(routes.asked).not.toContain('/api/issues/CLAIM-71/priorities');
    await userEvent.click(screen.getByRole('button', { name: 'Change the priority of CLAIM-71' }));
    const priority = await screen.findByRole('menu', { name: 'Priority of CLAIM-71' });
    const items = within(priority).getAllByRole('menuitemradio');
    expect(items.map((item) => item.textContent)).toEqual(['Highest', 'High', 'Medium', 'Low']);
    // The one it has is marked, and is where the keyboard starts.
    expect(items.map((item) => item.getAttribute('aria-checked'))).toEqual([
      'false',
      'false',
      'true',
      'false',
    ]);
    expect(items[2]).toHaveFocus();
    routes.on(
      'POST',
      '/api/issues/CLAIM-71/priority',
      jsonResponse(200, {
        now: { key: 'CLAIM-71', stage: 'ready', status: 'Ready', priority: 'Highest', rank: null },
      }),
    );
    await userEvent.click(within(priority).getByRole('menuitemradio', { name: 'Highest' }));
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
    await userEvent.click(
      within(await screen.findByRole('menu', { name: 'Priority of CLAIM-71' })).getByRole('menuitemradio', {
        name: 'High',
      }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(MOVE_PHRASES.not_allowed_by_jira);
  });

  it('a slice shown only as a lane has its control in the lane', async () => {
    await board(
      connected(),
      { ...boardColumns(), cards: [card('CLAIM-9', 'in-build', { tasks: [] })] },
      { cards: 'tasks' },
    );
    expect(await moveButton('CLAIM-9')).toBeVisible();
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
    await moveButton('QUOTE-2');
    await userEvent.click(screen.getByRole('button', { name: /Walk the board/ }));
    expect(screen.getByRole('button', { name: /Walk the board/ })).toHaveAttribute('aria-expanded', 'true');
  });
});

describe('no move on a stray key press', () => {
  it('nothing is asked for until an item of the list is chosen: letters, arrows and Escape move nothing', async () => {
    const routes = await board();
    const button = await moveButton('QUOTE-2');
    button.focus();
    // Typing on the button, as someone would who thought the keyboard was elsewhere.
    await userEvent.keyboard('irh{ArrowDown}{ArrowUp}');
    expect(routes.sent).toEqual([]);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    // Opened, the arrow keys move within the list and letters do nothing.
    await userEvent.keyboard('{Enter}');
    const menu = screen.getByRole('menu', { name: 'Move QUOTE-2 to' });
    const items = within(menu).getAllByRole('menuitem');
    expect(items[0]).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(items[1]).toHaveFocus();
    await userEvent.keyboard('{ArrowUp}{ArrowUp}');
    expect(items.at(-1)).toHaveFocus();
    await userEvent.keyboard('{Home}');
    expect(items[0]).toHaveFocus();
    await userEvent.keyboard('{End}irh');
    expect(items.at(-1)).toHaveFocus();
    expect(routes.sent).toEqual([]);
    // Escape closes it and gives the keyboard back to the button.
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(routes.sent).toEqual([]);
  });

  it('Enter on an item chooses it', async () => {
    const routes = await board();
    routes.on('POST', '/api/issues/QUOTE-2/move', now('QUOTE-2', 'in-testing'));
    (await moveButton('QUOTE-2')).focus();
    await userEvent.keyboard('{Enter}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{Enter}');
    expect(routes.sent).toEqual([
      {
        method: 'POST',
        path: '/api/issues/QUOTE-2/move',
        body: { toStage: 'in-testing' },
        contentType: 'application/json',
      },
    ]);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('a click elsewhere, or Tab, closes the list and chooses nothing', async () => {
    const routes = await board();
    await openMove('QUOTE-2');
    await userEvent.click(screen.getByRole('heading', { level: 1 }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    await openMove('QUOTE-2');
    await userEvent.tab();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(routes.sent).toEqual([]);
  });
});

describe('what the page does with what the server says', () => {
  it('a move that changes labels says exactly which, and waits to be told to go ahead', async () => {
    const routes = await board();
    routes.on(
      'POST',
      '/api/issues/QUOTE-2/move',
      refused(409, 'confirm_labels', {
        labels: { add: ['rf-committed'], remove: ['rf-proposed', 'rf-shaping'] },
      }),
      now('QUOTE-2', 'backlog'),
    );
    await chooseMove('QUOTE-2', 'Backlog');
    expect(
      await screen.findByText(
        'Moving QUOTE-2 to Backlog changes its labels in Jira: adds label rf-committed, removes label rf-proposed, removes label rf-shaping.',
      ),
    ).toBeVisible();
    expect(routes.sent).toHaveLength(1);
    const go = screen.getByRole('button', { name: 'Move and change the labels' });
    expect(go).toHaveFocus();
    await userEvent.click(go);
    expect(routes.sent.at(-1)?.body).toEqual({ toStage: 'backlog', confirmLabels: true });
  });

  it('and can be put away with nothing more sent', async () => {
    const routes = await board();
    routes.on(
      'POST',
      '/api/issues/QUOTE-2/move',
      refused(409, 'confirm_labels', { labels: { add: [], remove: ['rf-committed'] } }),
    );
    await chooseMove('QUOTE-2', 'In testing');
    await screen.findByText(/removes label rf-committed/);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(routes.sent).toHaveLength(1);
    expect(await moveButton('QUOTE-2')).toHaveFocus();
  });

  it('a move that was made and could not be read back is said as made, with what was written, and the board is read again', async () => {
    const routes = await board();
    routes.on(
      'POST',
      '/api/issues/QUOTE-2/move',
      jsonResponse(200, { now: null, written: 'The status was changed to "Code Review".' }),
    );
    await chooseMove('QUOTE-2', 'In testing');
    expect(
      await screen.findByText(
        'The move was made, but Rangefinder could not read the issue back from Jira. The status was changed to "Code Review". Refresh to see it.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(routes.asked.filter((path) => path === '/api/board/columns').length).toBe(2));
  });

  it('a refusal made before anything was written reads nothing again; one after a write does', async () => {
    const routes = await board();
    routes.on('POST', '/api/issues/QUOTE-2/move', refused(409, 'no_such_move', { changed: false }));
    await chooseMove('QUOTE-2', 'In testing');
    await screen.findByRole('alert');
    expect(routes.asked.filter((path) => path === '/api/board/columns')).toHaveLength(1);
    routes.on(
      'POST',
      '/api/issues/CLAIM-3/move',
      refused(502, 'move_partial', {
        changed: true,
        message: 'Only part of the move was made. The status was changed.',
      }),
    );
    await chooseMove('CLAIM-3', 'Proved');
    await waitFor(() => expect(routes.asked.filter((path) => path === '/api/board/columns').length).toBe(2));
    expect(await screen.findByText(/Only part of the move was made/)).toBeVisible();
  });

  it('a card the server says it would not move has no control and cannot be dragged', async () => {
    const body = boardColumns();
    const cards = body.cards.map((held) =>
      held.key === 'QUOTE-2'
        ? {
            ...held,
            movable: false as const,
            movableWhy: 'Stories shown together as one slice are not moved from here.',
          }
        : held,
    );
    await board(connected(), { ...body, cards });
    await moveButton('CLAIM-1');
    expect(screen.queryByRole('button', { name: 'Move QUOTE-2' })).not.toBeInTheDocument();
    expect(within(column('Planning')).getByRole('listitem')).not.toHaveAttribute('draggable');
  });

  it('one request at a time for a card: a second choice or drop while it is being moved asks for nothing', async () => {
    const routes = await board();
    let release: (response: Response) => void = () => undefined;
    routes.on(
      'POST',
      '/api/issues/QUOTE-2/move',
      () => new Promise<Response>((resolve) => (release = resolve)),
    );
    await chooseMove('QUOTE-2', 'In testing');
    expect(routes.sent).toHaveLength(1);
    // While it is in flight the button is busy and opens nothing.
    await userEvent.click(await moveButton('QUOTE-2'));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    fireEvent.dragStart(
      within(column('In testing')).getByRole('link', { name: 'QUOTE-2' }).closest('li') as HTMLElement,
    );
    fireEvent.drop(column('Handover').querySelector('.board-column-body') as HTMLElement);
    expect(routes.sent).toHaveLength(1);
    release(now('QUOTE-2', 'in-testing'));
    await waitFor(() => expect(routes.asked.filter((path) => path === '/api/board/columns').length).toBe(2));
  });

  it('a card never stays on "done": when the board has not been read again after a while, it says so', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify({ cards: 'slices' }));
      // The board answers once and then never again: the reading after the move does not arrive.
      let reads = 0;
      const body = boardColumns();
      const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
        const path = String(input);
        if (init?.method === 'POST') return now('QUOTE-2', 'in-testing');
        if (path === '/api/connection') return jsonResponse(200, connected());
        reads += 1;
        if (reads > 1) return new Promise<Response>(() => undefined);
        return jsonResponse(200, body);
      });
      globalThis.fetch = fetchMock;
      renderWithMoves(<ColumnBoardPage />);
      await screen.findByRole('heading', { level: 2, name: 'In build' });
      await chooseMove('QUOTE-2', 'In testing');
      expect(await screen.findByText(/done, reading the board again/)).toBeVisible();
      await vi.advanceTimersByTimeAsync(11_000);
      expect(
        await screen.findByText(
          'The move was made, but the board has not been read again yet: press Refresh.',
        ),
      ).toBeVisible();
      expect(screen.queryByText(/done, reading the board again/)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a move that breaks a gate', () => {
  const LIMIT = {
    id: 'column-limit',
    name: 'Column limit',
    reason: 'In testing already holds 3 of 3 tasks.',
  };
  const READY = {
    id: 'ready-conditions',
    name: 'Ready conditions',
    reason: 'This slice has no specification, so none of its ready conditions is met.',
  };
  const MOVE = '/api/issues/QUOTE-2/move';
  const asks = (...gates: unknown[]) => refused(409, 'comment_needed', { gates });
  const ask = () => screen.findByRole('group', { name: 'Moving QUOTE-2 to In testing breaks a gate' });

  it('shows each gate and its reason with a comment box, and moves nothing until why is written', async () => {
    const routes = await board();
    routes.on('POST', MOVE, asks(LIMIT), now('QUOTE-2', 'in-testing'));
    await chooseMove('QUOTE-2', 'In testing');
    const group = await ask();
    expect(within(group).getByText(/Column limit/)).toBeVisible();
    expect(within(group).getByText(/In testing already holds 3 of 3 tasks\./)).toBeVisible();
    // It says that the move goes ahead with the comment: nothing here refuses it.
    expect(within(group).getByText(/Say why, and the move goes ahead/)).toBeVisible();
    const box = within(group).getByRole('textbox', { name: 'Why this move is made all the same' });
    const go = within(group).getByRole('button', { name: 'Move with this comment' });
    expect(go).toBeDisabled();
    await userEvent.type(box, '   ');
    expect(go).toBeDisabled();
    expect(routes.sent).toHaveLength(1);
    await userEvent.type(box, 'The call is tomorrow.');
    expect(go).toBeEnabled();
    await userEvent.click(go);
    // The same request again, with the words and the gates they answer.
    expect(routes.sent.at(-1)?.body).toEqual({
      toStage: 'in-testing',
      comment: '   The call is tomorrow.',
      gates: ['column-limit'],
    });
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: /breaks a gate/ })).not.toBeInTheDocument(),
    );
  });

  it('Cancel sends nothing more, and gives the keyboard back to the card', async () => {
    const routes = await board();
    routes.on('POST', MOVE, asks(LIMIT));
    await chooseMove('QUOTE-2', 'In testing');
    await userEvent.click(within(await ask()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('group', { name: /breaks a gate/ })).not.toBeInTheDocument();
    expect(routes.sent).toHaveLength(1);
    expect(await moveButton('QUOTE-2')).toHaveFocus();
  });

  it('a gate broken since is shown as well, and what was written is kept', async () => {
    const routes = await board();
    routes.on('POST', MOVE, asks(LIMIT), asks(LIMIT, READY), now('QUOTE-2', 'in-testing'));
    await chooseMove('QUOTE-2', 'In testing');
    await userEvent.type(within(await ask()).getByRole('textbox'), 'Because.');
    await userEvent.click(within(await ask()).getByRole('button', { name: 'Move with this comment' }));
    const again = await screen.findByRole('group', { name: 'Moving QUOTE-2 to In testing breaks 2 gates' });
    expect(within(again).getByText(/none of its ready conditions is met/)).toBeVisible();
    expect(within(again).getByRole('textbox')).toHaveValue('Because.');
    await userEvent.click(within(again).getByRole('button', { name: 'Move with this comment' }));
    expect(routes.sent.at(-1)?.body).toEqual({
      toStage: 'in-testing',
      comment: 'Because.',
      gates: ['column-limit', 'ready-conditions'],
    });
  });

  it('a move that changes labels and breaks a gate is confirmed once, for both', async () => {
    const routes = await board();
    routes.on(
      'POST',
      MOVE,
      refused(409, 'confirm_labels', { labels: { add: ['rf-review'], remove: [] }, gates: [LIMIT] }),
      now('QUOTE-2', 'in-testing'),
    );
    await chooseMove('QUOTE-2', 'In testing');
    expect(await screen.findByText(/changes its labels in Jira: adds label rf-review/)).toBeVisible();
    expect(screen.getByText(/In testing already holds 3 of 3 tasks\./)).toBeVisible();
    const go = screen.getByRole('button', { name: 'Move and change the labels' });
    expect(go).toBeDisabled();
    await userEvent.type(screen.getByRole('textbox', { name: 'Why this move is made all the same' }), 'ok');
    await userEvent.click(go);
    expect(routes.sent.at(-1)?.body).toEqual({
      toStage: 'in-testing',
      confirmLabels: true,
      comment: 'ok',
      gates: ['column-limit'],
    });
    expect(routes.sent).toHaveLength(2);
  });

  it('a drop on the board goes the same way', async () => {
    const routes = await board();
    routes.on('POST', MOVE, asks(LIMIT));
    await moveButton('QUOTE-2');
    fireEvent.dragStart(within(column('Planning')).getByRole('listitem'));
    fireEvent.drop(column('In testing').querySelector('.board-column-body') as HTMLElement);
    expect(await ask()).toBeVisible();
    expect(routes.sent).toHaveLength(1);
  });

  it('a move that was made says what could not be written beside it, and is not shown as refused', async () => {
    const routes = await board();
    const beside =
      'The move was made, but your comment could not be written on QUOTE-2 (Jira answered 403). Add it to the ticket in Jira.';
    routes.on(
      'POST',
      MOVE,
      asks(LIMIT),
      jsonResponse(200, {
        now: { key: 'QUOTE-2', stage: 'in-testing', status: 'x', priority: null, rank: null },
        beside: [beside],
      }),
    );
    await chooseMove('QUOTE-2', 'In testing');
    await userEvent.type(within(await ask()).getByRole('textbox'), 'ok');
    await userEvent.click(within(await ask()).getByRole('button', { name: 'Move with this comment' }));
    expect(await screen.findByText(beside)).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says how long a comment may be, and shows the plain reason when the server refuses a body', async () => {
    const routes = await board();
    routes.on(
      'POST',
      MOVE,
      asks(LIMIT),
      jsonResponse(400, {
        error: 'bad_request',
        reason: 'A comment can be at most 1,000 characters: this one is 1,001.',
      }),
    );
    await chooseMove('QUOTE-2', 'In testing');
    const group = await ask();
    expect(within(group).getByText('At most 1,000 characters.')).toBeVisible();
    expect(within(group).getByRole('textbox')).toHaveAttribute('maxlength', '1000');
    await userEvent.type(within(group).getByRole('textbox'), 'ok');
    await userEvent.click(within(group).getByRole('button', { name: 'Move with this comment' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The move was not made: A comment can be at most 1,000 characters: this one is 1,001.',
    );
  });

  it('a comment of nothing that can be seen does not make the button ready', async () => {
    const routes = await board();
    routes.on('POST', MOVE, asks(LIMIT));
    await chooseMove('QUOTE-2', 'In testing');
    const group = await ask();
    await userEvent.type(within(group).getByRole('textbox'), '\u3164\u2800');
    expect(within(group).getByRole('button', { name: 'Move with this comment' })).toBeDisabled();
  });
});

describe('right-sizing at the pull', () => {
  const MOVE = '/api/issues/QUOTE-2/move';
  const QUESTION = 'Is this small enough to finish in a few days?';
  const RIGHT = {
    question: QUESTION,
    offer: 'If it is not, mark the slice card too big on the slice’s page.',
  };
  const LIMIT = { id: 'column-limit', name: 'Column limit', reason: 'In build already holds 4 of 4 tasks.' };
  const asks = (gates: unknown[] = [], more: Record<string, unknown> = { rightSize: RIGHT }) =>
    refused(409, 'comment_needed', { gates, ...more });
  const ask = (name: string | RegExp = 'Moving QUOTE-2 to In build: one question first') =>
    screen.findByRole('group', { name });

  it('asks the one question with yes, no and not sure; "yes" moves with no comment, and sends the answer', async () => {
    const routes = await board();
    routes.on('POST', MOVE, asks(), now('QUOTE-2', 'in-build'));
    await chooseMove('QUOTE-2', 'In build');
    const group = await ask();
    const question = within(group).getByRole('radiogroup', { name: QUESTION });
    expect(
      within(question)
        .getAllByRole('radio')
        .map((radio) => radio.getAttribute('value')),
    ).toEqual(['yes', 'no', 'not-sure']);
    // No comment is asked for while nothing says it is too big, and nothing is sent until it is answered.
    expect(within(group).queryByRole('textbox')).not.toBeInTheDocument();
    const go = within(group).getByRole('button', { name: 'Move' });
    expect(go).toBeDisabled();
    await userEvent.click(within(question).getByRole('radio', { name: 'Yes' }));
    expect(go).toBeEnabled();
    await userEvent.click(go);
    expect(routes.sent.at(-1)?.body).toEqual({ toStage: 'in-build', rightSize: 'yes' });
  });

  it('"no" or "not sure" asks for the comment as the too-big gate does, offers to mark the card too big, and still moves', async () => {
    const routes = await board();
    routes.on('POST', MOVE, asks(), now('QUOTE-2', 'in-build'));
    await chooseMove('QUOTE-2', 'In build');
    const group = await ask();
    await userEvent.click(within(group).getByRole('radio', { name: 'Not sure' }));
    expect(within(group).getByText(RIGHT.offer)).toBeVisible();
    const box = within(group).getByRole('textbox', { name: 'Why this move is made all the same' });
    const go = within(group).getByRole('button', { name: 'Move with this comment' });
    expect(go).toBeDisabled();
    await userEvent.type(box, 'We will slice it on Monday.');
    await userEvent.click(go);
    expect(routes.sent.at(-1)?.body).toEqual({
      toStage: 'in-build',
      rightSize: 'not-sure',
      comment: 'We will slice it on Monday.',
      gates: ['too-big'],
    });
  });

  it('with another gate broken it is one confirmation for both, never a second one', async () => {
    const routes = await board();
    routes.on('POST', MOVE, asks([LIMIT]), now('QUOTE-2', 'in-build'));
    await chooseMove('QUOTE-2', 'In build');
    const group = await ask('Moving QUOTE-2 to In build breaks a gate');
    expect(within(group).getByRole('radiogroup', { name: QUESTION })).toBeVisible();
    const go = within(group).getByRole('button', { name: 'Move with this comment' });
    await userEvent.type(within(group).getByRole('textbox'), 'The call is tomorrow.');
    // The comment alone is not enough: the question is part of the same confirmation.
    expect(go).toBeDisabled();
    await userEvent.click(within(group).getByRole('radio', { name: 'Yes' }));
    await userEvent.click(go);
    expect(routes.sent.at(-1)?.body).toEqual({
      toStage: 'in-build',
      rightSize: 'yes',
      comment: 'The call is tomorrow.',
      gates: ['column-limit'],
    });
    expect(routes.sent).toHaveLength(2);
  });

  it('a card dragged into In build is asked the same question, in the same confirmation, and its answer is sent', async () => {
    const routes = await board();
    routes.on('POST', MOVE, asks(), now('QUOTE-2', 'in-build'));
    await moveButton('QUOTE-2');
    const item = within(column('Planning')).getByRole('listitem');
    fireEvent.dragStart(item);
    const target = column('In build').querySelector('.board-column-body') as HTMLElement;
    fireEvent.dragOver(target);
    fireEvent.drop(target);
    const group = await ask();
    await userEvent.click(within(group).getByRole('radio', { name: 'Yes' }));
    await userEvent.click(within(group).getByRole('button', { name: 'Move' }));
    expect(routes.sent.at(-1)?.body).toEqual({ toStage: 'in-build', rightSize: 'yes' });
    expect(routes.sent).toHaveLength(2);
  });
});

describe('claiming a slice from Committed', () => {
  const claimBoard = async () => {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ cards: 'slices' }));
    localStorage.setItem('rangefinder.team', 'claims');
    const routes = routedFetch({
      '/api/board/columns?team=claims': () => sliceBoardColumns(),
      '/api/connection': connected(),
    });
    renderWithMoves(
      <TeamProvider>
        <ColumnBoardPage />
      </TeamProvider>,
    );
    await screen.findByRole('heading', { level: 2, name: 'In build' });
    return routes;
  };

  it('asks first, says the owner is the person, and sends only the team to the claim route', async () => {
    const routes = await claimBoard();
    routes.on('POST', '/api/slices/QUOTE-1/claim', now('QUOTE-1', 'shaping'));
    await chooseMove('QUOTE-1', 'Shaping');
    expect(routes.sent).toEqual([]);
    expect(screen.getByText(/claims/)).toBeInTheDocument();
    expect(screen.getByText(/you as the slice owner/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Claim it' }));
    await waitFor(() => expect(routes.sent).toHaveLength(1));
    expect(routes.sent[0]).toMatchObject({ path: '/api/slices/QUOTE-1/claim', body: { team: 'claims' } });
    expect(routes.sent[0]?.body).not.toHaveProperty('toStage');
  });

  it('a slice that already has a team is moved as before', async () => {
    const routes = await claimBoard();
    routes.on('POST', '/api/issues/CLAIM-3/move', now('CLAIM-3', 'in-build'));
    await chooseMove('CLAIM-3', 'In build');
    await waitFor(() => expect(routes.sent[0]?.path).toBe('/api/issues/CLAIM-3/move'));
  });

  it('shows the team that already has it, and writes nothing, when the server says so', async () => {
    const routes = await claimBoard();
    routes.on(
      'POST',
      '/api/slices/QUOTE-1/claim',
      refused(409, 'owning_team_taken', {
        message:
          'sales has already claimed this slice in Jira, so it was not written over. Nothing was changed.',
        taken: { team: 'sales', by: null, at: null },
      }),
    );
    await chooseMove('QUOTE-1', 'Shaping');
    await userEvent.click(screen.getByRole('button', { name: 'Claim it' }));
    expect(await screen.findByText(/sales has already claimed/)).toBeInTheDocument();
  });
});
