import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ColumnBoardPage } from './ColumnBoardPage';
import { forgetEverything, refreshEverything } from './cache';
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

  it('marks a high-risk task with plain words, and says nothing of a medium or low one, to keep cards quiet', async () => {
    await renderBoard({
      ...boardColumns(),
      cards: [
        card('CLAIM-1', 'in-build', {
          title: 'Claim with a photo',
          tasks: [
            boardTask('CLAIM-11', 'in-build', { risk: 'high' }),
            boardTask('CLAIM-12', 'in-build', { risk: 'medium' }),
            boardTask('CLAIM-13', 'in-build', { risk: 'low' }),
            boardTask('CLAIM-14', 'in-build'),
          ],
        }),
      ],
    });
    const cards = itemsOf(within(lane(/^CLAIM-1 /)).getByRole('list', { name: 'In build: CLAIM-1' }));
    expect(cards.map((one) => /High risk/.test(one.textContent ?? ''))).toEqual([true, false, false, false]);
    expect(within(cards[0] as HTMLElement).getByText('High risk')).toBeVisible();
    // Words, not colour alone, and nobody's name: who reviews it is not on a board.
    expect(document.body.textContent).not.toMatch(/Medium risk|Low risk|Reviewer/);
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
        '4 tasks: 1 in backlog (hidden), 1 ready, 1 in build, 1 ready for release',
      ),
    ).toBeVisible();
    expect(
      within(lane('QUOTE-4 Quote for a second address')).getByText('4 tasks: 1 in build, 3 not listed'),
    ).toBeVisible();
  });

  it('shows the platform of each task of a slice shown from several stories, on its card and in the lane summary', async () => {
    const body = boardColumns();
    const card = body.cards.find((one) => one.key === 'CLAIM-1');
    if (!card) throw new Error('the fixture has no CLAIM-1');
    const platforms = ['ios', 'android', 'ios', 'web'];
    card.tasks = card.tasks.map((task, at) => ({ ...task, platform: platforms[at] }));
    await renderBoard(body);
    const claim = lane('CLAIM-1 Claim with a photo');
    expect(
      within(claim).getByText(
        '4 tasks: 2 in build, 1 in review, 1 ready for release. By platform: 2 ios, 1 android, 1 web',
      ),
    ).toBeVisible();
    const [first] = itemsOf(within(claim).getByRole('list', { name: 'In build: CLAIM-1' }));
    const shown = card.tasks.find((task) => (first as HTMLElement).textContent?.includes(task.key));
    expect(within(first as HTMLElement).getByText(String(shown?.platform))).toBeVisible();
    expect(platforms).toContain(shown?.platform);
    // A slice whose tasks name no platform says nothing of platforms.
    expect(
      within(lane('CLAIM-5 Save a claim for later')).getByText(
        '4 tasks: 1 in backlog (hidden), 1 ready, 1 in build, 1 ready for release',
      ),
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
    expect(stored().collapsedSlices).toEqual({ all: false, except: ['CLAIM-1'] });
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
    // Every lane, however many: what is kept is "all", not a list of them.
    expect(stored().collapsedSlices).toEqual({ all: true, except: [] });
    await userEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getByText('CLAIM-12')).toBeVisible();
    expect(stored().collapsedSlices).toEqual({ all: false, except: [] });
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
      'Ready1 task listed, 1 not listed, 1 slice with no tasks · 2 of 6 tasks1 more counted is not shown here: 1 beyond those listed for each slice',
      'In build4 tasks listed, 1 not listed · 5 of 4 tasks, over limit1 more counted is not shown here: 1 beyond those listed for each slice',
      'In review1 task',
      'Handover0 tasks',
      'In testing1 task listed, 2 not listed · 3 of 3 tasks, at limit2 more counted are not shown here: 2 beyond those listed for each slice',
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
    expect(ready.parentElement).toHaveTextContent(
      'Ready0 tasks listed, 2 not listed, 1 slice with no tasks · 2 of 6 tasks',
    );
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
    // With no lane heading to say it, each slice's own stage is said under its sub-heading.
    expect(within(build).getAllByText(/^Slice in /).length).toBeGreaterThan(0);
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
      // Folded, the heading is a strip of its own, and may be a new button: the keyboard is on it.
      const folded = screen.getByRole('button', { name: 'Ready for release' });
      expect(folded).toHaveAttribute('aria-expanded', 'false');
      expect(document.activeElement).toBe(folded);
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

/** One column's heading, count and note, as text. */
const head = (name: string) =>
  screen.getByRole('heading', { level: 2, name }).parentElement?.textContent ?? '';
/** A board of one column's worth: the server's count at one stage, and the cards given. */
const boardOf = (
  cards: ReturnType<typeof card>[],
  column: { stage: 'in-build' | 'ready'; count: number; limit: number | null; limitSuggested?: true },
  countBy: 'task' | 'slice' = 'task',
) => ({
  ...boardColumns(),
  countBy,
  columns: [
    {
      ...column,
      defects: 0,
      defectsNotCounted: 0,
      defectsUrgent: 0,
      state:
        column.limit === null || column.count < column.limit
          ? ('under' as const)
          : column.count === column.limit
            ? ('at' as const)
            : ('over' as const),
    },
  ],
  cards,
});

describe("the Team board: a limit the team did not set is the book's suggestion, and says so", () => {
  const two = [
    card('CLAIM-1', 'in-build', {
      tasks: [boardTask('T-1', 'in-build'), boardTask('T-2', 'in-build')],
    }),
  ];
  const NOTE =
    /A suggested limit is the book’s, shown because no limit is set for that column \(board\.limits\)\./;

  it.each([
    [3, 'In build2 tasks · 2 of 3 tasks, suggested limit'],
    [2, 'In build2 tasks · 2 of 2 tasks, at suggested limit'],
    [1, 'In build2 tasks · 2 of 1 task, over suggested limit'],
  ])('against a suggested limit of %i the heading reads %s', async (limit, text) => {
    await renderBoard(boardOf(two, { stage: 'in-build', count: 2, limit, limitSuggested: true }));
    expect(head('In build')).toBe(text);
    expect(screen.getByText(NOTE)).toBeVisible();
  });

  it('the line under the heading of the page says over, or at, its suggested limit', async () => {
    await renderBoard(boardOf(two, { stage: 'in-build', count: 2, limit: 1, limitSuggested: true }));
    expect(document.querySelector('.board-lede')?.textContent).toMatch(
      /In build is over its suggested limit: finish something before starting anything new\.$/,
    );
  });

  it('at a suggested limit the line says so; a limit the team set is its limit, as before', async () => {
    await renderBoard(boardOf(two, { stage: 'in-build', count: 2, limit: 2, limitSuggested: true }));
    expect(document.querySelector('.board-lede')?.textContent).toMatch(
      /In build is at its suggested limit: start nothing new there until it clears\.$/,
    );
  });

  it('a limit the team set is its limit in that line, as before', async () => {
    await renderBoard(boardOf(two, { stage: 'in-build', count: 2, limit: 1 }));
    expect(document.querySelector('.board-lede')?.textContent).toMatch(/In build is over its limit: finish/);
  });

  it('says nothing of suggestions where the team set the limit', async () => {
    await renderBoard(boardOf(two, { stage: 'in-build', count: 2, limit: 3 }));
    expect(head('In build')).toBe('In build2 tasks · 2 of 3 tasks');
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
    expect(screen.queryByText(/suggested/)).not.toBeInTheDocument();
  });
});

describe('the Team board: a limit that counts more than the page shows', () => {
  it('says nothing more when every task counted is drawn', async () => {
    await renderBoard(
      boardOf(
        [
          card('CLAIM-1', 'in-build', {
            tasks: [boardTask('T-1', 'in-build'), boardTask('T-2', 'in-build')],
          }),
        ],
        { stage: 'in-build', count: 2, limit: 1 },
      ),
    );
    expect(head('In build')).toBe('In build2 tasks · 2 of 1 task, over limit');
  });

  it('says how many counted tasks are in backlog slices while backlog is hidden, and stops saying so when it is shown', async () => {
    await renderBoard(
      boardOf(
        [
          card('CLAIM-1', 'in-build', { tasks: [boardTask('T-1', 'in-build')] }),
          // A slice still in backlog with work already started on it.
          card('CLAIM-2', 'backlog', { tasks: [boardTask('T-2', 'in-build'), boardTask('T-3', 'in-build')] }),
        ],
        { stage: 'in-build', count: 3, limit: 2 },
      ),
    );
    expect(head('In build')).toBe(
      'In build1 task listed, 2 not listed · 3 of 2 tasks, over limit2 more counted are not shown here: 2 in backlog slices while backlog is hidden',
    );
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show backlog' }));
    expect(head('In build')).toBe('In build3 tasks · 3 of 2 tasks, over limit');
  });

  it('says how many are in slices past this board, listed there or not in the answer at all', async () => {
    await renderBoard(
      boardOf(
        [
          card('CLAIM-1', 'in-build', { tasks: [boardTask('T-1', 'in-build')] }),
          card('CLAIM-2', 'released', { tasks: [boardTask('T-2', 'in-build')] }),
        ],
        // One more than any card accounts for: its slice is not in the answer.
        { stage: 'in-build', count: 3, limit: 2 },
      ),
    );
    expect(head('In build')).toBe(
      'In build1 task listed, 2 not listed · 3 of 2 tasks, over limit2 more counted are not shown here: 2 in slices past this board',
    );
  });

  it('says how many are beyond the tasks the server lists, and gives every reason that applies', async () => {
    await renderBoard(
      boardOf(
        [
          card('CLAIM-1', 'in-build', { tasks: [boardTask('T-1', 'in-build')], tasksMore: 9 }),
          card('CLAIM-2', 'backlog', { tasks: [boardTask('T-2', 'in-build')] }),
          card('CLAIM-3', 'released', { tasks: [boardTask('T-3', 'in-build')] }),
        ],
        { stage: 'in-build', count: 7, limit: 4 },
      ),
    );
    expect(head('In build')).toBe(
      'In build1 task listed, 6 not listed · 7 of 4 tasks, over limit6 more counted are not shown here: 1 in backlog slices while backlog is hidden; 1 in slices past this board; 4 beyond those listed for each slice',
    );
  });

  it('with slice cards under a count of tasks, reports only what is off the page, not tasks whose slice is in another column', async () => {
    remember({ cards: 'slices' });
    await renderBoard(
      boardOf(
        [
          card('CLAIM-1', 'in-build', { tasks: [boardTask('T-1', 'in-build')] }),
          // In sight, under Ready: the usual case when cards are slices, and nothing to remark on.
          card('CLAIM-2', 'ready', { tasks: [boardTask('T-2', 'in-build')] }),
        ],
        { stage: 'in-build', count: 2, limit: 1 },
      ),
    );
    expect(head('In build')).toBe('In build1 slice · 2 of 1 task, over limit');
  });

  it('with slice cards under a count of tasks, still says when counted tasks are in a hidden backlog slice', async () => {
    remember({ cards: 'slices' });
    await renderBoard(
      boardOf(
        [
          card('CLAIM-1', 'in-build', { tasks: [boardTask('T-1', 'in-build')] }),
          card('CLAIM-2', 'backlog', { tasks: [boardTask('T-2', 'in-build')] }),
        ],
        { stage: 'in-build', count: 2, limit: 1 },
      ),
    );
    expect(head('In build')).toBe(
      'In build1 slice · 2 of 1 task, over limit1 more counted is not shown here: 1 in backlog slices while backlog is hidden',
    );
  });

  it('when limits count slices, says so when a counted slice is not on the page', async () => {
    await renderBoard(
      boardOf(
        [
          card('CLAIM-1', 'in-build', { tasks: [boardTask('T-1', 'in-build')] }),
          // In build as a slice, with its only task already in review: its lane is in sight.
          card('CLAIM-2', 'in-build', { tasks: [boardTask('T-2', 'in-review')] }),
        ],
        { stage: 'in-build', count: 3, limit: 2 },
        'slice',
      ),
    );
    expect(head('In build')).toBe(
      'In build1 task · 3 of 2 slices, over limit1 more counted is not shown here: 1 not listed by the server',
    );
    await userEvent.click(screen.getByRole('radio', { name: 'Slices' }));
    expect(head('In build')).toBe(
      'In build2 slices listed, 1 not listed · 3 of 2 slices, over limit1 more counted is not shown here: 1 not listed by the server',
    );
  });

  it('a folded Ready for release strip keeps its count and leaves the reasons out', async () => {
    remember({ releaseFolded: true });
    await renderBoard({
      ...boardColumns(),
      columns: boardColumns().columns.map((c) => (c.stage === 'ready-for-release' ? { ...c, count: 9 } : c)),
    });
    expect(head('Ready for release')).toBe('Ready for release6 tasks listed, 4 not listed');
  });
});

describe('the Team board: the review of its lanes', () => {
  it("says the slice's own stage in words in its lane heading", async () => {
    await renderBoard();
    expect(within(lane('CLAIM-3 Claim status')).getByText('Slice in testing')).toBeVisible();
    expect(within(lane('QUOTE-2 Pay monthly')).getByText('Slice ready')).toBeVisible();
  });

  it('does not show a lane for a match that has no column on the page, and says the match is there', async () => {
    await renderBoard();
    // CLAIM-54 is in backlog, and backlog is hidden.
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'claim-54');
    expect(screen.queryAllByRole('heading', { level: 3 })).toHaveLength(0);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Showing 0 of 6 slices · 1 match in backlog, not shown',
    );
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show backlog' }));
    expect(laneNames()).toEqual(['CLAIM-5 Save a claim for later']);
    expect(screen.getByText('CLAIM-54')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent(/^Showing 1 of 7 slices$/);
  });

  it('gives a filtered lane a summary that agrees with the cards drawn', async () => {
    await renderBoard();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'claim-13');
    const claim = lane('CLAIM-1 Claim with a photo');
    expect(within(claim).getByText('1 of 4 tasks match')).toBeVisible();
    expect(within(claim).queryByText(/^4 tasks: /)).not.toBeInTheDocument();
    // A slice that matches by its own name keeps every task, and its usual summary.
    await userEvent.clear(screen.getByRole('searchbox', { name: 'Filter' }));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'photo');
    expect(within(lane('CLAIM-1 Claim with a photo')).getByText(/^4 tasks: /)).toBeVisible();
  });

  it('folds every lane with Collapse all however many there are, and folding one more never reopens another', async () => {
    const many = Array.from({ length: 620 }, (_, i) =>
      card(`BIG-${i + 1}`, 'in-build', { tasks: [boardTask(`BIG-${i + 1}-T`, 'in-build')] }),
    );
    remember({
      collapsedSlices: { all: false, except: Array.from({ length: 500 }, (_, i) => `BIG-${i + 1}`) },
    });
    await renderBoard({ ...boardColumns(), cards: many });
    // Asked of the document directly: with this many lanes, finding buttons by role is slow.
    const open = () => [...document.querySelectorAll('button.board-fold-icon[aria-expanded="true"]')];
    const fold = (key: string) =>
      document.querySelector(`button[aria-label="${key} Slice ${key}"]`) as HTMLElement;
    expect(open()).toHaveLength(120);
    // The list of folded lanes is full: one more is still folded, and none comes back.
    await userEvent.click(fold('BIG-501'));
    expect(open()).toHaveLength(119);
    expect(fold('BIG-1')).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(open()).toHaveLength(620);
    await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(open()).toHaveLength(0);
    expect(document.querySelectorAll('.board-card')).toHaveLength(0);
    expect(stored().collapsedSlices).toEqual({ all: true, except: [] });
    await userEvent.click(fold('BIG-7'));
    expect(open()).toHaveLength(1);
    expect(stored().collapsedSlices).toEqual({ all: true, except: ['BIG-7'] });
  }, 60_000);

  it('still reads the list of folded lanes an older version remembered', async () => {
    remember({ collapsedSlices: ['CLAIM-1'] });
    await renderBoard();
    expect(screen.getByRole('button', { name: 'CLAIM-1 Claim with a photo' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.getByRole('button', { name: 'CLAIM-3 Claim status' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });

  it('folds a lane whose key is longer than is kept, and still knows it after a reload', async () => {
    const long = `LONG-${'9'.repeat(260)}`;
    const body = {
      ...boardColumns(),
      cards: [
        card(long, 'in-build', { title: 'Long', tasks: [boardTask('L-1', 'in-build')] }),
        card('CLAIM-1', 'in-build', { title: 'Short', tasks: [boardTask('C-1', 'in-build')] }),
      ],
    };
    const first = await renderBoard(body);
    await userEvent.click(screen.getByRole('button', { name: 'CLAIM-1 Short' }));
    await userEvent.click(screen.getByRole('button', { name: `${long} Long` }));
    expect(screen.getByRole('button', { name: `${long} Long` })).toHaveAttribute('aria-expanded', 'false');
    first.unmount();
    await renderBoard(body);
    // Neither is lost: a key too long to keep does not throw the list away.
    expect(screen.getByRole('button', { name: `${long} Long` })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: 'CLAIM-1 Short' })).toHaveAttribute('aria-expanded', 'false');
  });

  it.each<[string, Record<string, unknown>]>([
    ['tasks', {}],
    ['slices in lanes by feature', { cards: 'slices', groupByFeature: true }],
  ])(
    'names what the Ready for release fold button controls in the lane layout (%s), and keeps the strip beside the lanes',
    async (_name, view) => {
      remember(view);
      await renderBoard();
      const toggle = screen.getByRole('button', { name: 'Ready for release' });
      const controlled = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
      expect(controlled).not.toBeNull();
      expect(controlled).toContainElement(
        screen.getByText(view.cards === 'slices' ? 'Claim receipt' : 'CLAIM-41'),
      );
      await userEvent.click(toggle);
      const folded = screen.getByRole('button', { name: 'Ready for release' });
      expect(document.getElementById(folded.getAttribute('aria-controls') ?? '')).not.toBeNull();
      // Folded, the strip is a column of its own beside the lanes, never inside the row of headings:
      // it is as long as its name and count, however short the lanes are.
      const strip = folded.closest('.board-lanes-strip');
      expect(strip).not.toBeNull();
      expect(strip?.parentElement).toHaveClass('board-lanes');
      expect(strip).toHaveTextContent(/Ready for release\d+ (task|slice)/);
      // With nothing matching, the strip and its count are still there.
      await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'zzz');
      expect(screen.getByText('Nothing here')).toBeVisible();
      expect(
        screen.getByRole('button', { name: 'Ready for release' }).closest('.board-lanes-strip'),
      ).toHaveTextContent(/Ready for release\d+ (task|slice)/);
    },
  );
});

describe('the Team board on a phone, with a card for each task', () => {
  it('gives each slice sub-heading the feature name and where its tasks are, with those not listed and those in hidden backlog', async () => {
    narrow(true);
    await renderBoard();
    const build = screen.getByRole('region', { name: 'In build' });
    const quote = within(build).getByRole('heading', { level: 3, name: 'QUOTE-4 Quote for a second address' })
      .parentElement as HTMLElement;
    expect(within(quote).getByText('Get a quote and buy')).toBeVisible();
    expect(within(quote).getByText('4 tasks: 1 in build, 3 not listed')).toBeVisible();
    const save = within(build).getByRole('heading', { level: 3, name: 'CLAIM-5 Save a claim for later' })
      .parentElement as HTMLElement;
    expect(within(save).getByText('Make a claim')).toBeVisible();
    expect(
      within(save).getByText('4 tasks: 1 in backlog (hidden), 1 ready, 1 in build, 1 ready for release'),
    ).toBeVisible();
  });

  it("shows a slice's blocked and not-updated notes once, in the first column it appears in", async () => {
    narrow(true);
    await renderBoard();
    // CLAIM-5 is stale and has tasks in ready, in build and ready for release.
    expect(screen.getAllByText('not updated in 5 days')).toHaveLength(1);
    expect(
      within(screen.getByRole('region', { name: 'Ready' })).getByText('not updated in 5 days'),
    ).toBeVisible();
    // CLAIM-1 is blocked and has tasks in build, in review and ready for release.
    const blocked = screen.getAllByText(/^CLAIM-14 blocked by PLAT-88/);
    expect(blocked).toHaveLength(1);
    expect(screen.getByRole('region', { name: 'In build' })).toContainElement(blocked[0] as HTMLElement);
    // With the first column folded away, the notes move to the next one in view.
    await userEvent.click(screen.getByRole('button', { name: 'Ready' }));
    expect(
      within(screen.getByRole('region', { name: 'In build' })).getByText('not updated in 5 days'),
    ).toBeVisible();
    expect(screen.getAllByText('not updated in 5 days')).toHaveLength(1);
  });
});

describe('the Team board: asking again', () => {
  it('reads the board and the open Walk panel again once each on Refresh, keeping both in view meanwhile', async () => {
    remember({ walkOpen: true });
    const { fetchMock } = await renderBoard();
    const panel = await screen.findByRole('complementary', { name: 'Walk the board' });
    expect(await within(panel).findByText(walk.summary.headline)).toBeVisible();
    expect(asked(fetchMock).sort()).toEqual(['/api/board', '/api/board/columns']);
    act(() => refreshEverything());
    await waitFor(() => expect(asked(fetchMock)).toHaveLength(4));
    expect(screen.getByText('CLAIM-12')).toBeVisible();
    expect(within(panel).getByText(walk.summary.headline)).toBeVisible();
    // Give anything else that might ask a chance to: nothing does.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(asked(fetchMock).sort()).toEqual([
      '/api/board',
      '/api/board',
      '/api/board/columns',
      '/api/board/columns',
    ]);
  });

  it('keeps the keyboard in the Walk panel after its Retry', async () => {
    let calls = 0;
    remember({ walkOpen: true });
    render(<main tabIndex={-1} />);
    await renderBoard(boardColumns(), () => {
      calls += 1;
      return calls === 1 ? jsonResponse(502, { error: 'tracker_unavailable' }) : jsonResponse(200, walk);
    });
    const panel = await screen.findByRole('complementary', { name: 'Walk the board' });
    await userEvent.click(await within(panel).findByRole('button', { name: 'Retry' }));
    expect(document.activeElement).toBe(panel);
    expect(await within(panel).findByText(walk.summary.headline)).toBeVisible();
    expect(document.activeElement).toBe(panel);
  });

  it('on a phone, keeps the keyboard in the Walk section after its Retry', async () => {
    narrow(true);
    let calls = 0;
    remember({ walkOpen: true });
    render(<main tabIndex={-1} />);
    await renderBoard(boardColumns(), () => {
      calls += 1;
      return calls === 1 ? jsonResponse(502, { error: 'tracker_unavailable' }) : jsonResponse(200, walk);
    });
    const section = screen.getByRole('region', { name: 'Walk the board' });
    await userEvent.click(await within(section).findByRole('button', { name: 'Retry' }));
    expect(section).toContainElement(document.activeElement as HTMLElement);
  });
});

describe('the Team board: a lane with work only in a folded column', () => {
  const laneFor = (key: string) => laneNames().filter((name) => name?.includes(key));

  it('leaves out a slice whose tasks are all in the folded Ready for release, says so, and brings it back', async () => {
    await renderBoard();
    expect(laneFor('CLAIM-4')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Ready for release' }));
    expect(laneFor('CLAIM-4')).toHaveLength(0);
    // A slice with work in an open column keeps its lane.
    expect(laneFor('CLAIM-3')).toHaveLength(1);
    expect(screen.getByText(/1 slice is only in Ready for release, which is folded away/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Ready for release' }));
    expect(laneFor('CLAIM-4')).toHaveLength(1);
    expect(screen.queryByText(/which is folded away/)).not.toBeInTheDocument();
  });

  it('leaves out a feature whose slices are all in the folded Ready for release', async () => {
    remember({ cards: 'slices', groupByFeature: true });
    const renew = { key: 'RENEW', title: 'Renew a policy', url: null };
    const body = boardColumns();
    await renderBoard({
      ...body,
      cards: [...body.cards, card('RENEW-9', 'ready-for-release', { featureKey: 'RENEW', feature: renew })],
    });
    expect(laneFor('Renew a policy')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Ready for release' }));
    expect(laneFor('Renew a policy')).toHaveLength(0);
    expect(screen.getByText(/1 feature is only in Ready for release, which is folded away/)).toBeVisible();
  });
});
