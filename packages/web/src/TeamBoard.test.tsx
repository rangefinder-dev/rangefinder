import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ColumnBoardPage } from './ColumnBoardPage';
import { forgetEverything } from './cache';
import { boardColumns, boardTask, card } from './test/board-fixtures';
import { jsonResponse, mockFetch } from './test/fixtures';

const VIEW_KEY = 'rangefinder.board-view';
const renderPage = () =>
  render(
    <MemoryRouter>
      <ColumnBoardPage />
    </MemoryRouter>,
  );

const walk = {
  summary: {
    asOf: '2026-11-23T00:00:00.000Z',
    countBy: 'task',
    staleAfterDays: 3,
    columns: [{ stage: 'in-build', count: 5, limit: 4, state: 'over' }],
    stuck: [],
    nearlyDone: [],
    startNothingNew: false,
    startNothingNewReasons: [],
    headline: 'In build is over its limit: start nothing new and help clear it.',
  },
  problems: [],
};

/** Answers by address: the board, and the morning summary when it is asked for. */
function answer(body = boardColumns(), summary: () => Response = () => jsonResponse(200, walk)) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === '/api/teams') return jsonResponse(200, { teams: ['claims'], defaultTeam: null });
    if (url.startsWith('/api/board/columns')) return jsonResponse(200, body);
    if (url.startsWith('/api/board')) return summary();
    return jsonResponse(404, { error: 'not_found' });
  });
  return fetchMock;
}
async function renderBoard(body = boardColumns(), summary?: () => Response) {
  const fetchMock = answer(body, summary);
  const view = renderPage();
  await screen.findByRole('heading', { level: 2, name: 'In build' });
  return { ...view, fetchMock };
}
const asked = (fetchMock: ReturnType<typeof mockFetch>) =>
  fetchMock.mock.calls.map((call) => String(call[0]));
const stored = (): Record<string, unknown> => JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null');
const remember = (view: Record<string, unknown>) => localStorage.setItem(VIEW_KEY, JSON.stringify(view));
const lane = (name: string | RegExp) => screen.getByRole('region', { name });
const laneNames = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
const itemsOf = (list: HTMLElement) => within(list).getAllByRole('listitem');
function narrow(matches: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('the Team board: choosing what a card is', () => {
  it('shows tasks unless asked otherwise, offers the choice as a named group of two radio buttons, and remembers', async () => {
    const first = await renderBoard();
    const choice = screen.getByRole('group', { name: 'Cards' });
    expect(within(choice).getByRole('radio', { name: 'Tasks' })).toBeChecked();
    expect(within(choice).getByRole('radio', { name: 'Slices' })).not.toBeChecked();
    await userEvent.click(within(choice).getByRole('radio', { name: 'Slices' }));
    expect(stored().cards).toBe('slices');
    expect(screen.getByRole('region', { name: 'In build' })).toBeVisible();
    first.unmount();
    await renderBoard();
    expect(screen.getByRole('radio', { name: 'Slices' })).toBeChecked();
  });

  it('offers swim lanes by feature only where the cards are slices', async () => {
    await renderBoard();
    expect(screen.queryByRole('checkbox', { name: 'Swim lanes by feature' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Slices' }));
    expect(screen.getByRole('checkbox', { name: 'Swim lanes by feature' })).toBeVisible();
  });

  it('falls back to tasks when what was remembered is not one of the two', async () => {
    remember({ cards: 'epics', showBacklog: true });
    await renderBoard();
    expect(screen.getByRole('radio', { name: 'Tasks' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Show backlog' })).toBeChecked();
  });
});

describe('the Team board with a card for each task', () => {
  it('names the six stages once across the top, and gives each slice a lane', async () => {
    await renderBoard();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Ready',
      'In build',
      'In review',
      'Handover',
      'In testing',
      'Ready for release',
    ]);
    // By feature key, then slice key: the claims before the quotes.
    expect(laneNames()).toEqual([
      'CLAIM-1 Claim with a photo',
      'CLAIM-3 Claim status',
      'CLAIM-4 Claim receipt',
      'CLAIM-5 Save a claim for later',
      'QUOTE-2 Pay monthly',
      'QUOTE-4 Quote for a second address',
    ]);
  });

  it('puts slices with no feature last, and only shows a backlog slice when backlog is shown', async () => {
    await renderBoard({
      ...boardColumns(),
      cards: [card('AAA-1', 'in-build', { featureKey: null, feature: null }), ...boardColumns().cards],
    });
    expect(laneNames().at(-1)).toBe('AAA-1 Slice AAA-1');
    expect(laneNames()).not.toContain('OPS-7 Look into the old export');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show backlog' }));
    expect(laneNames().slice(-2)).toEqual(['AAA-1 Slice AAA-1', 'OPS-7 Look into the old export']);
    expect(screen.getAllByRole('heading', { level: 2 })[0]).toHaveTextContent('Backlog');
  });

  it("puts each task in the column of the task's own stage", async () => {
    await renderBoard();
    const claim = lane('CLAIM-1 Claim with a photo');
    const keys = (list: string) =>
      itemsOf(within(claim).getByRole('list', { name: list })).map(
        (item) => item.querySelector('.board-key')?.textContent,
      );
    expect(keys('In build: CLAIM-1')).toEqual(['CLAIM-12', 'CLAIM-13']);
    expect(keys('In review: CLAIM-1')).toEqual(['CLAIM-14']);
    expect(within(claim).queryByRole('list', { name: 'Ready: CLAIM-1' })).not.toBeInTheDocument();
  });

  it('shows a task that is past ready for release in the Ready for release column: it is done for the team', async () => {
    await renderBoard();
    const done = within(lane('CLAIM-1 Claim with a photo')).getByRole('list', {
      name: 'Ready for release: CLAIM-1',
    });
    expect(within(done).getByText('CLAIM-11')).toBeVisible();
    expect(within(done).getByText('Upload endpoint')).toBeVisible();
  });

  it('shows on a task card its key, title, repo when known and what blocks it', async () => {
    await renderBoard();
    const claim = lane('CLAIM-1 Claim with a photo');
    const [android] = itemsOf(within(claim).getByRole('list', { name: 'In review: CLAIM-1' }));
    const item = within(android as HTMLElement);
    const out = item.getByRole('link', { name: 'Open CLAIM-14 in the tracker (opens in a new tab)' });
    expect(out).toHaveAttribute('href', 'https://tracker.example/browse/CLAIM-14');
    expect(out).toHaveTextContent('CLAIM-14');
    expect(item.getByText('Android build')).toBeVisible();
    expect(item.getByText('insurer/android-app')).toBeVisible();
    expect(item.getByText('Blocked by PLAT-88 Android signing certificate')).toBeVisible();
    // No address: the key is plain words. No repo, no blocker: nothing is said of either.
    const [camera] = itemsOf(within(claim).getByRole('list', { name: 'In build: CLAIM-1' }));
    expect(within(camera as HTMLElement).queryByRole('link')).not.toBeInTheDocument();
    expect(camera).toHaveTextContent(/^CLAIM-12Camera screen$/);
  });

  it('heads each lane with the slice: its key linking to its page, title, feature, progress, blockers and tracker link', async () => {
    await renderBoard();
    const claim = within(lane('CLAIM-1 Claim with a photo'));
    expect(claim.getByRole('link', { name: 'CLAIM-1' })).toHaveAttribute('href', '/slices/CLAIM-1');
    expect(claim.getByText('Make a claim')).toBeVisible();
    expect(claim.getByText('1 of 4 tasks done')).toBeVisible();
    expect(claim.getByText('CLAIM-14 blocked by PLAT-88 Android signing certificate, +2 more')).toBeVisible();
    expect(
      claim.getByRole('link', { name: 'Open CLAIM-1 in the tracker (opens in a new tab)' }),
    ).toHaveAttribute('href', 'https://tracker.example/browse/CLAIM-1');
    expect(claim.queryByText(/not updated in/)).not.toBeInTheDocument();
    expect(within(lane('CLAIM-5 Save a claim for later')).getByText('not updated in 5 days')).toBeVisible();
  });

  it('says in the lane summary how many tasks there are and where, and counts those the server did not list', async () => {
    await renderBoard();
    expect(
      within(lane('CLAIM-1 Claim with a photo')).getByText(
        '4 tasks: 2 in build, 1 in review, 1 ready for release',
      ),
    ).toBeVisible();
    // A task in backlog has no column while backlog is hidden: the summary still says it is there.
    expect(
      within(lane('CLAIM-5 Save a claim for later')).getByText(
        '4 tasks: 1 in backlog, 1 ready, 1 in build, 1 ready for release',
      ),
    ).toBeVisible();
    expect(
      within(lane('QUOTE-4 Quote for a second address')).getByText('4 tasks: 1 in build, 3 not listed'),
    ).toBeVisible();
  });

  it("shows a slice with no tasks as one card in the slice's own column, marked as such", async () => {
    await renderBoard();
    const pay = lane('QUOTE-2 Pay monthly');
    const [only] = itemsOf(within(pay).getByRole('list', { name: 'Ready: QUOTE-2' }));
    expect(within(only as HTMLElement).getByRole('link', { name: 'QUOTE-2' })).toHaveAttribute(
      'href',
      '/slices/QUOTE-2',
    );
    expect(within(only as HTMLElement).getByText('No tasks yet')).toBeVisible();
    expect(within(pay).getAllByRole('listitem')).toHaveLength(1);
  });

  it('folds a lane away with a named button, keeps its heading and summary, and remembers', async () => {
    const first = await renderBoard();
    const toggle = screen.getByRole('button', { name: 'CLAIM-1 Claim with a photo' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('CLAIM-12')).not.toBeInTheDocument();
    expect(within(lane('CLAIM-1 Claim with a photo')).getByText(/^4 tasks: /)).toBeVisible();
    expect(screen.getByText('CLAIM-52')).toBeVisible();
    expect(stored().collapsedSlices).toEqual(['CLAIM-1']);
    first.unmount();
    await renderBoard();
    expect(screen.getByRole('button', { name: 'CLAIM-1 Claim with a photo' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('folds every lane at once and opens them again', async () => {
    await renderBoard();
    await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(stored().collapsedSlices).toEqual([
      'CLAIM-1',
      'CLAIM-3',
      'CLAIM-4',
      'CLAIM-5',
      'QUOTE-2',
      'QUOTE-4',
    ]);
    await userEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getByText('CLAIM-12')).toBeVisible();
    expect(stored().collapsedSlices).toEqual([]);
  });

  it('filters by slice key, slice title or feature, keeping every task of a slice that matches', async () => {
    await renderBoard();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'receipt');
    expect(laneNames()).toEqual(['CLAIM-4 Claim receipt']);
    expect(itemsOf(lane('CLAIM-4 Claim receipt'))).toHaveLength(2);
    expect(screen.getByText('Showing 1 of 6 slices')).toBeVisible();
    await userEvent.clear(screen.getByRole('searchbox', { name: 'Filter' }));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'get a quote');
    expect(laneNames()).toEqual(['QUOTE-2 Pay monthly', 'QUOTE-4 Quote for a second address']);
  });

  it('filters by task key or task title too, leaving out the tasks and lanes that do not match', async () => {
    await renderBoard();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'claim-13');
    expect(laneNames()).toEqual(['CLAIM-1 Claim with a photo']);
    expect(itemsOf(lane('CLAIM-1 Claim with a photo'))).toHaveLength(1);
    await userEvent.clear(screen.getByRole('searchbox', { name: 'Filter' }));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'camera');
    expect(laneNames()).toEqual(['CLAIM-1 Claim with a photo']);
    expect(screen.getByText('CLAIM-12')).toBeVisible();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'zzz');
    expect(screen.queryAllByRole('heading', { level: 3 })).toHaveLength(0);
    expect(screen.getByText('Nothing here')).toBeVisible();
  });

  it("keeps the server's count against each limit, and says beside it what is below in this view", async () => {
    await renderBoard();
    const counts = screen.getAllByRole('heading', { level: 2 }).map((h) => h.parentElement?.textContent);
    expect(counts).toEqual([
      'Ready1 task, 1 slice with no tasks · 2 of 6 tasks',

      'In build4 tasks · 5 of 4 tasks, over limit',
      'In review1 task',
      'Handover0 tasks',
      'In testing1 task · 3 of 3 tasks, at limit',
      'Ready for release6 tasks',
    ]);
    await userEvent.click(screen.getByRole('radio', { name: 'Slices' }));
    expect(
      within(screen.getByRole('region', { name: 'In build' })).getByText(/^3 slices · 5 of 4 tasks/),
    ).toBeVisible();
  });

  it('says only what is there: a column holding nothing but slices with no tasks does not say "0 tasks"', async () => {
    await renderBoard({ ...boardColumns(), cards: [card('QUOTE-2', 'ready'), card('CLAIM-1', 'in-build')] });
    const ready = screen.getByRole('heading', { level: 2, name: 'Ready' });
    expect(ready.parentElement).toHaveTextContent('Ready1 slice with no tasks · 2 of 6 tasks');
  });

  it('renders ticket text as text', async () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const { container } = await renderBoard({
      ...boardColumns(),
      cards: [
        card('CLAIM-1', 'in-build', {
          title: hostile,
          tasks: [boardTask('CLAIM-11', 'in-build', { title: hostile, repo: hostile })],
        }),
      ],
    });
    expect(container.querySelector('img[src="x"]')).toBeNull();
    expect(screen.getAllByText(hostile).length).toBeGreaterThanOrEqual(3);
  });

  it('reaches a lane, its slice and its task links from the keyboard', async () => {
    await renderBoard();
    const wanted = screen.getByRole('link', { name: /^Open CLAIM-14 in the tracker/ });
    const seen: Element[] = [];
    for (let i = 0; i < 40 && document.activeElement !== wanted; i += 1) {
      await userEvent.tab();
      if (document.activeElement) seen.push(document.activeElement);
    }
    expect(document.activeElement).toBe(wanted);
    expect(seen).toContain(screen.getByRole('button', { name: 'CLAIM-1 Claim with a photo' }));
    expect(seen).toContain(screen.getByRole('link', { name: 'CLAIM-1' }));
  });

  it('on a phone, stacks the columns and lists the task cards under a sub-heading for each slice', async () => {
    narrow(true);
    await renderBoard();
    const build = screen.getByRole('region', { name: 'In build' });
    expect(
      within(build)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual([
      'CLAIM-1 Claim with a photo',
      'CLAIM-5 Save a claim for later',
      'QUOTE-4 Quote for a second address',
    ]);
    expect(itemsOf(within(build).getByRole('list', { name: 'In build: CLAIM-1' }))).toHaveLength(2);
    expect(within(build).getByRole('link', { name: 'CLAIM-1' })).toHaveAttribute('href', '/slices/CLAIM-1');
    // A slice with no tasks is one card in its own column here too.
    expect(within(screen.getByRole('region', { name: 'Ready' })).getByText('No tasks yet')).toBeVisible();
    // Lanes need the width, so there is nothing to fold them with.
    expect(screen.queryByRole('button', { name: 'Collapse all' })).not.toBeInTheDocument();
    // The columns still fold, as they always did on a phone.
    await userEvent.click(screen.getByRole('button', { name: 'In build' }));
    expect(screen.queryByText('CLAIM-12')).not.toBeInTheDocument();
  });
});

describe('the Team board: Ready for release folds away', () => {
  it.each<[string, { cards?: 'slices'; groupByFeature?: boolean }]>([
    ['tasks', {}],
    ['slices', { cards: 'slices' }],
    ['slices in lanes by feature', { cards: 'slices', groupByFeature: true }],
  ])(
    'is open at first, folds to its name and count with nothing rendered, and remembers (%s)',
    async (_name, view) => {
      remember(view);
      const first = await renderBoard();
      const toggle = screen.getByRole('button', { name: 'Ready for release' });
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      const shown =
        view.cards === 'slices'
          ? () => screen.queryByRole('link', { name: 'CLAIM-4' })
          : () => screen.queryByText('CLAIM-41');
      expect(shown()).toBeVisible();
      await userEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(shown()).not.toBeInTheDocument();
      expect(document.querySelectorAll('[data-folded="true"] .board-card')).toHaveLength(0);
      // Its heading and count are still said.
      const heading = screen.getByRole('heading', { level: 2, name: 'Ready for release' });
      expect(heading.parentElement).toHaveTextContent(view.cards === 'slices' ? '1 slice' : '6 tasks');
      // The other columns are untouched.
      expect(screen.getByText(view.cards === 'slices' ? 'Claim status' : 'CLAIM-33')).toBeVisible();
      expect(stored().releaseFolded).toBe(true);
      first.unmount();
      await renderBoard();
      expect(screen.getByRole('button', { name: 'Ready for release' })).toHaveAttribute(
        'aria-expanded',
        'false',
      );
      await userEvent.click(screen.getByRole('button', { name: 'Ready for release' }));
      expect(shown()).toBeVisible();
    },
  );

  it('offers no other column to fold on a wide screen', async () => {
    await renderBoard();
    expect(screen.queryByRole('button', { name: 'In build' })).not.toBeInTheDocument();
  });

  it('on a phone the column folds like every other, whatever was folded on a wide screen', async () => {
    narrow(true);
    remember({ releaseFolded: true });
    await renderBoard();
    expect(screen.getByRole('button', { name: 'Ready for release' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByText('CLAIM-41')).toBeVisible();
  });
});

describe('the Team board: walk the board beside it', () => {
  it('is closed at first and asks for nothing until it is opened', async () => {
    const { fetchMock } = await renderBoard();
    const open = screen.getByRole('button', { name: 'Walk the board' });
    expect(open).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('complementary', { name: 'Walk the board' })).not.toBeInTheDocument();
    expect(asked(fetchMock)).toEqual(['/api/board/columns']);
  });

  it('opens as a panel holding the morning summary, with the board still beside it, and remembers', async () => {
    const first = await renderBoard();
    await userEvent.click(screen.getByRole('button', { name: 'Walk the board' }));
    const panel = await screen.findByRole('complementary', { name: 'Walk the board' });
    expect(await within(panel).findByText(walk.summary.headline)).toBeVisible();
    expect(asked(first.fetchMock)).toEqual(['/api/board/columns', '/api/board']);
    expect(screen.getByRole('button', { name: 'Walk the board' })).toHaveAttribute('aria-expanded', 'true');
    // The summary's own headings sit under the panel's, and the page still has one board.
    expect(within(panel).getByRole('heading', { level: 2, name: 'Walk the board' })).toBeVisible();
    expect(
      within(panel).getByRole('heading', { level: 3, name: 'Columns, nearest to done first' }),
    ).toBeVisible();
    expect(within(panel).getByRole('link', { name: 'Open as a page' })).toHaveAttribute('href', '/walk');
    expect(screen.getByText('CLAIM-12')).toBeVisible();
    expect(stored().walkOpen).toBe(true);
    first.unmount();
    // A new visit in a new tab: nothing is held from the last one.
    forgetEverything();
    const again = await renderBoard();
    expect(await screen.findByRole('complementary', { name: 'Walk the board' })).toBeVisible();
    await waitFor(() => expect(asked(again.fetchMock)).toContain('/api/board'));
  });

  it('comes after the board on a wide screen, and each scrolls on its own', async () => {
    remember({ walkOpen: true });
    await renderBoard();
    const panel = await screen.findByRole('complementary', { name: 'Walk the board' });
    const board = screen.getByRole('group', { name: 'Board columns' });
    expect(board.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(board.parentElement).toBe(panel.parentElement);
    // Scrolled by keyboard like the board: focusable and named.
    expect(panel).toHaveAttribute('tabindex', '0');
  });

  it('closes from the panel or from the button, and puts the keyboard back on the button', async () => {
    remember({ walkOpen: true });
    await renderBoard();
    const panel = await screen.findByRole('complementary', { name: 'Walk the board' });
    await userEvent.click(within(panel).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('complementary', { name: 'Walk the board' })).not.toBeInTheDocument();
    expect(stored().walkOpen).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Walk the board' }));
  });

  it('fails on its own, with a Retry of its own, and the board carries on', async () => {
    let calls = 0;
    await renderBoard(boardColumns(), () => {
      calls += 1;
      return calls === 1 ? jsonResponse(502, { error: 'tracker_unavailable' }) : jsonResponse(200, walk);
    });
    await userEvent.click(screen.getByRole('button', { name: 'Walk the board' }));
    const panel = await screen.findByRole('complementary', { name: 'Walk the board' });
    expect(await within(panel).findByText('The tracker could not be reached')).toBeVisible();
    expect(screen.getByText('CLAIM-12')).toBeVisible();
    await userEvent.click(within(panel).getByRole('button', { name: 'Retry' }));
    expect(await within(panel).findByText(walk.summary.headline)).toBeVisible();
  });

  it('asks for the same team as the board', async () => {
    localStorage.setItem('rangefinder.team', 'claims');
    remember({ walkOpen: true });
    const fetchMock = answer();
    const { TeamProvider } = await import('./team');
    render(
      <MemoryRouter>
        <TeamProvider>
          <ColumnBoardPage />
        </TeamProvider>
      </MemoryRouter>,
    );
    await screen.findByRole('complementary', { name: 'Walk the board' });
    await waitFor(() => expect(asked(fetchMock)).toContain('/api/board?team=claims'));
  });

  it('on a phone, is a section above the board that folds', async () => {
    narrow(true);
    const { fetchMock } = await renderBoard();
    const toggle = screen.getByRole('button', { name: 'Walk the board' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const board = screen.getByRole('group', { name: 'Board columns' });
    expect(toggle.compareDocumentPosition(board) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(asked(fetchMock)).toEqual(['/api/board/columns']);
    await userEvent.click(toggle);
    const section = screen.getByRole('region', { name: 'Walk the board' });
    expect(await within(section).findByText(walk.summary.headline)).toBeVisible();
    expect(section.compareDocumentPosition(board) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(toggle);
    expect(screen.queryByText(walk.summary.headline)).not.toBeInTheDocument();
  });
});
