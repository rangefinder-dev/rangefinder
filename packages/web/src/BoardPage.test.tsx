import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { BoardPage } from './BoardPage';
import { jsonResponse, mockFetch } from './test/fixtures';

const board = {
  summary: {
    asOf: '2026-11-23T00:00:00.000Z',
    countBy: 'task',
    staleAfterDays: 3,
    columns: [
      { stage: 'ready', count: 2, limit: 6, state: 'under' },
      { stage: 'in-build', count: 4, limit: 4, state: 'at' },
      { stage: 'in-review', count: 1, limit: null, state: 'under' },
      { stage: 'handover', count: 0, limit: null, state: 'under' },
      { stage: 'in-testing', count: 5, limit: 3, state: 'over' },
    ],
    stuck: [{ key: 'CLAIM-2', title: 'See the status of a claim', stage: 'in-build', daysSinceUpdate: 5 }],
    nearlyDone: [
      {
        key: 'CLAIM-1',
        title: 'Claim for one item',
        stage: 'in-testing',
        progress: { total: 4, teamDone: 3 },
      },
    ],
    startNothingNew: true,
    startNothingNewReasons: ['In testing is over its limit (5 tasks, limit 3).'],
    headline: 'In testing is over its limit (5 tasks, limit 3): start nothing new and help clear it.',
  },
  problems: [],
};
const me = (boardSummary: boolean) => ({
  user: { id: 'u', name: 'Demo User', email: 'demo@example.com' },
  modules: { plan: false, review: false, boardSummary },
});
const renderBoard = () =>
  render(
    <MemoryRouter>
      <BoardPage />
    </MemoryRouter>,
  );

describe('walk the board', () => {
  it('leads with the headline, then the columns read from the right', async () => {
    mockFetch(jsonResponse(200, board));
    renderBoard();
    expect(await screen.findByText(board.summary.headline)).toBeVisible();
    const cells = screen.getAllByRole('columnheader').map((c) => c.textContent);
    expect(cells).toEqual(['In testing', 'Handover', 'In review', 'In build', 'Ready']);
  });

  it('says in words when a column is at or over its limit, never by colour alone', async () => {
    mockFetch(jsonResponse(200, board));
    renderBoard();
    expect(await screen.findByText('5 of 3, over the limit')).toBeVisible();
    expect(screen.getByText('4 of 4, at the limit')).toBeVisible();
    expect(screen.getByText('2 of 6')).toBeVisible();
    expect(screen.getByText('1, no limit')).toBeVisible();
  });

  it('lists what is stuck and what is nearly done, each linking to its slice', async () => {
    mockFetch(jsonResponse(200, board));
    renderBoard();
    expect(await screen.findByRole('link', { name: 'CLAIM-2' })).toHaveAttribute('href', '/slices/CLAIM-2');
    expect(screen.getByText(/5 days/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'CLAIM-1' })).toHaveAttribute('href', '/slices/CLAIM-1');
    expect(screen.getByText(/3 of 4 tasks done/)).toBeVisible();
    expect(screen.getByText('In testing is over its limit (5 tasks, limit 3).')).toBeVisible();
  });

  it('is calm when nothing needs attention', async () => {
    mockFetch(
      jsonResponse(200, {
        ...board,
        summary: {
          ...board.summary,
          stuck: [],
          nearlyDone: [],
          startNothingNew: false,
          startNothingNewReasons: [],
          headline: 'Nothing needs attention today.',
        },
      }),
    );
    renderBoard();
    expect(await screen.findByText('Nothing needs attention today.')).toBeVisible();
    expect(screen.getByText('Nothing is stuck.')).toBeVisible();
    expect(screen.queryByText('Start nothing new')).not.toBeInTheDocument();
  });

  it('shows what the tracker hid, and titles the page', async () => {
    mockFetch(
      jsonResponse(200, {
        ...board,
        problems: [{ code: 'unmapped_status', message: '2 slices are hidden.' }],
      }),
    );
    renderBoard();
    expect(await screen.findByText('2 slices are hidden.')).toBeVisible();
    await waitFor(() => expect(document.title).toBe('Walk the board - Rangefinder'));
  });

  it('shows the tracker-unreachable message with Retry', async () => {
    mockFetch(jsonResponse(502, { error: 'tracker_unavailable' }));
    renderBoard();
    expect(await screen.findByText('The tracker could not be reached')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
  });

  it('says what is blocked and by what, and where the status is behind the work', async () => {
    mockFetch(
      jsonResponse(200, {
        ...board,
        summary: {
          ...board.summary,
          blocked: [
            {
              key: 'CLAIM-1',
              title: 'Claim for one item',
              stage: 'in-build',
              blockers: [
                { on: 'CLAIM-14', key: 'PLAT-88', title: 'Android signing certificate' },
                { on: 'CLAIM-1', key: null, title: 'Flagged in Jira' },
              ],
              blockersMore: 2,
            },
          ],
          blockedMore: 3,
          statusDisagrees: [
            {
              taskKey: 'CLAIM-13',
              sliceKey: 'CLAIM-1',
              title: 'iOS change',
              stage: 'in-review',
              pullRequests: [{ repo: 'insurer/ios-app', number: 17 }],
            },
          ],
        },
      }),
    );
    renderBoard();
    expect(await screen.findByRole('heading', { name: 'Blocked' })).toBeVisible();
    expect(
      screen.getByText(/its task CLAIM-14 is blocked by PLAT-88 Android signing certificate/),
    ).toBeVisible();
    expect(screen.getByText(/blocked by Flagged in Jira/)).toBeVisible();
    expect(screen.getByText(/and 2 more/)).toBeVisible();
    expect(screen.getByText('And 3 more blocked slices.')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Status disagrees with the evidence' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'CLAIM-13' })).toHaveAttribute('href', '/slices/CLAIM-1');
    expect(screen.getByRole('link', { name: 'CLAIM-13' }).closest('li')?.textContent).toMatch(
      /CLAIM-13 is in review, but insurer\/ios-app #17 is merged/,
    );
  });

  it('says nothing about evidence that was not looked at, and that all agrees when it was', async () => {
    mockFetch(jsonResponse(200, board));
    const first = renderBoard();
    await screen.findByText(board.summary.headline);
    expect(
      screen.queryByRole('heading', { name: 'Status disagrees with the evidence' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Blocked' })).not.toBeInTheDocument();
    first.unmount();
    mockFetch(jsonResponse(200, { ...board, summary: { ...board.summary, statusDisagrees: [] } }));
    renderBoard();
    expect(await screen.findByText('Every status agrees with its pull requests.')).toBeVisible();
  });

  it('says the module is switched off, with no retry, when the server has no board', async () => {
    mockFetch(jsonResponse(404, { error: 'not_found' }));
    renderBoard();
    expect(await screen.findByText('Walk the board is not switched on for this deployment.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('appears in the navigation only when the module is on', async () => {
    mockFetch().mockImplementation(async (url) =>
      url === '/api/me' ? jsonResponse(200, me(true)) : jsonResponse(200, { slices: [], problems: [] }),
    );
    const on = render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('link', { name: 'Walk the board' })).toHaveAttribute('href', '/board');
    on.unmount();
    mockFetch().mockImplementation(async (url) =>
      url === '/api/me' ? jsonResponse(200, me(false)) : jsonResponse(200, { slices: [], problems: [] }),
    );
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await screen.findByText('Signed in as', { exact: false });
    expect(screen.queryByRole('link', { name: 'Walk the board' })).not.toBeInTheDocument();
  });
});

describe('addresses on the board', () => {
  it('are links where free text from the tracker is shown, beside the link to the slice', async () => {
    mockFetch(
      jsonResponse(200, {
        ...board,
        summary: {
          ...board.summary,
          stuck: [
            {
              key: 'CLAIM-2',
              title: 'Stuck https://example.com/stuck',
              stage: 'in-build',
              daysSinceUpdate: 5,
            },
          ],
          nearlyDone: [
            {
              key: 'CLAIM-1',
              title: 'Near https://example.com/near',
              stage: 'in-testing',
              progress: { total: 4, teamDone: 3 },
            },
          ],
          blocked: [
            {
              key: 'CLAIM-3',
              title: 'Blocked https://example.com/blocked',
              stage: 'in-build',
              blockers: [{ on: 'CLAIM-3', key: 'OPS-1', title: 'Waiting on https://example.com/blocker' }],
            },
          ],
          statusDisagrees: [
            {
              taskKey: 'CLAIM-9',
              sliceKey: 'CLAIM-1',
              title: 'Task https://example.com/disagrees',
              stage: 'in-build',
              pullRequests: [{ repo: 'insurer/claims', number: 4 }],
            },
          ],
          startNothingNewReasons: ['Too much, see https://example.com/reason'],
        },
        problems: [{ code: 'unmapped_status', message: 'Cut short: https://example.com/problem' }],
      }),
    );
    renderBoard();
    await screen.findByText(board.summary.headline);
    for (const end of ['stuck', 'near', 'blocked', 'blocker', 'disagrees', 'reason', 'problem']) {
      const address = `https://example.com/${end}`;
      expect(screen.getByRole('link', { name: `${address} (opens in a new tab)` })).toHaveAttribute(
        'href',
        address,
      );
    }
    expect(screen.getByRole('link', { name: 'CLAIM-2' })).toHaveAttribute('href', '/slices/CLAIM-2');
    expect(document.querySelector('a a, button a')).toBeNull();
  });
});
