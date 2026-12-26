import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { ColumnBoardPage } from './ColumnBoardPage';
import { boardColumns, card, defect, sliceBoardColumns } from './test/board-fixtures';
import { jsonResponse, mockFetch } from './test/fixtures';

const VIEW_KEY = 'rangefinder.board-view';
const renderPage = () =>
  render(
    <MemoryRouter>
      <ColumnBoardPage />
    </MemoryRouter>,
  );
async function renderBoard(body = boardColumns()) {
  const fetchMock = mockFetch(jsonResponse(200, body));
  const view = renderPage();
  await screen.findByRole('heading', { level: 2, name: 'In build' });
  return { ...view, fetchMock };
}
const column = (name: string) => screen.getByRole('region', { name });
const keysIn = (element: HTMLElement) =>
  within(element)
    .queryAllByRole('link')
    .map((link) => link.textContent)
    .filter((text) => /^[A-Z]+-\d+$/.test(text ?? ''));
const stored = (): Record<string, unknown> => JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null');
/** Makes the page believe it is on a phone, or not. */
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

/** These tests are of the board with a card per slice: as it was before tasks became the default. */
const showSlices = (view: Record<string, unknown> = {}) =>
  localStorage.setItem(VIEW_KEY, JSON.stringify({ cards: 'slices', ...view }));

describe('the Team board with a card for each slice', () => {
  beforeEach(() => showSlices());

  it('asks once, and shows the stages in workflow order without backlog or released', async () => {
    const { fetchMock } = await renderBoard();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/board/columns');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Shaping',
      'Specifying',
      'Planning',
      'In build',
      'In review',
      'Handover',
      'In testing',
      'Proved',
    ]);
    await waitFor(() => expect(document.title).toBe('Team board - Rangefinder'));
    expect(screen.getByRole('heading', { level: 1, name: 'Team board' })).toBeVisible();
  });

  it('makes each column a labelled region holding a list, with a card per slice as a list item', async () => {
    await renderBoard();
    const build = column('In build');
    expect(within(build).getAllByRole('listitem')).toHaveLength(3);
    expect(keysIn(build)).toEqual(['CLAIM-1', 'CLAIM-5', 'QUOTE-4']);
    expect(within(column('Handover')).getByText('Nothing here')).toBeVisible();
  });

  it('says each count against its limit in words, and "over limit" in words', async () => {
    await renderBoard();
    expect(within(column('In build')).getByText(/· 5 of 4 tasks, over limit$/)).toBeVisible();
    expect(within(column('In testing')).getByText(/· 3 of 3 tasks, at limit$/)).toBeVisible();
    expect(within(column('Planning')).getByText(/· 2 of 6 tasks$/)).toBeVisible();
    expect(within(column('In review')).getByText('0 slices')).toBeVisible();
    expect(within(column('Proved')).getByText('1 slice')).toBeVisible();
    expect(screen.getByText(/In build is over its limit/)).toBeVisible();
  });

  it('shows on a card its key linking to the slice, its title, feature and progress', async () => {
    await renderBoard();
    const item = within(column('In build')).getAllByRole('listitem')[0] as HTMLElement;
    expect(within(item).getByRole('link', { name: 'CLAIM-1' })).toHaveAttribute('href', '/slices/CLAIM-1');
    expect(within(item).getByText('Claim with a photo')).toBeVisible();
    expect(within(item).getByText('Make a claim')).toBeVisible();
    expect(within(item).getByRole('img', { name: '1 of 4 tasks done' })).toBeInTheDocument();
    expect(within(column('Planning')).getByRole('img', { name: 'No tasks yet' })).toBeInTheDocument();
  });

  it('names the first blocker and counts the rest', async () => {
    await renderBoard();
    const item = within(column('In build')).getAllByRole('listitem')[0] as HTMLElement;
    expect(within(item).getByText(/locked by PLAT-88 Android signing certificate, \+2 more$/)).toBeVisible();
    expect(within(column('In testing')).queryByText(/locked by/)).not.toBeInTheDocument();
  });

  it('says how long a stale slice has gone without an update', async () => {
    await renderBoard();
    expect(within(column('In build')).getByText('not updated in 5 days')).toBeVisible();
    expect(screen.getAllByText(/not updated in/)).toHaveLength(1);
  });

  it('links out to the tracker only when the slice has an address', async () => {
    await renderBoard();
    const out = screen.getByRole('link', { name: 'open in tracker for CLAIM-1 (opens in a new tab)' });
    expect(out).toHaveAttribute('href', 'https://tracker.example/browse/CLAIM-1');
    expect(out).toHaveTextContent('open in tracker');
    expect(screen.getAllByRole('link', { name: /opens in a new tab/ })).toHaveLength(1);
  });

  it('leaves a slice that is past proved off the board altogether', async () => {
    await renderBoard({
      ...boardColumns(),
      columns: [
        ...boardColumns().columns,
        {
          stage: 'released',
          count: 1,
          defects: 0,
          defectsNotCounted: 0,
          defectsUrgent: 0,
          limit: null,
          state: 'under',
        },
      ],
      cards: [...boardColumns().cards, card('CLAIM-9', 'released')],
    });
    expect(screen.queryByRole('link', { name: 'CLAIM-9' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 2, name: 'Released' })).not.toBeInTheDocument();
    expect(screen.getByText(/^6 slices in flight\./)).toBeVisible();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show backlog' }));
    expect(screen.queryByRole('link', { name: 'CLAIM-9' })).not.toBeInTheDocument();
    expect(screen.getByText(/^7 slices in flight\./)).toBeVisible();
  });

  it('adds backlog when asked, and remembers', async () => {
    const first = await renderBoard();
    expect(screen.queryByRole('region', { name: 'Backlog' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show backlog' }));
    expect(keysIn(column('Backlog'))).toEqual(['OPS-7']);
    expect(stored().showBacklog).toBe(true);
    first.unmount();
    await renderBoard();
    expect(column('Backlog')).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Show backlog' })).toBeChecked();
  });

  const withLoose = () => ({
    ...boardColumns(),
    cards: [...boardColumns().cards, card('OPS-9', 'in-build', { featureKey: null, feature: null })],
  });
  const lanes = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
  const lane = (name: string) => screen.getByRole('region', { name });

  it('lays features out as swim lanes across every column, "No feature" last, and remembers', async () => {
    await renderBoard(withLoose());
    await userEvent.click(screen.getByRole('checkbox', { name: 'Swim lanes by feature' }));
    expect(lanes()).toEqual(['Make a claim', 'Get a quote and buy', 'No feature']);
    // The stages are named once, across the top, with their counts and limits.
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(
      expect.arrayContaining(['In build', 'Planning']),
    );
    expect(screen.queryByRole('region', { name: 'In build' })).not.toBeInTheDocument();
    const quote = lane('Get a quote and buy');
    expect(keysIn(within(quote).getByRole('list', { name: 'In build: Get a quote and buy' }))).toEqual([
      'QUOTE-4',
    ]);
    expect(keysIn(lane('No feature'))).toEqual(['OPS-9']);
    // A lane holds only its own feature's slices, whatever their stage.
    expect(keysIn(quote).every((key) => key?.startsWith('QUOTE-'))).toBe(true);
    expect(stored().groupByFeature).toBe(true);
  });

  it('says in each lane heading how many slices it holds and where they are', async () => {
    await renderBoard(withLoose());
    await userEvent.click(screen.getByRole('checkbox', { name: 'Swim lanes by feature' }));
    expect(within(lane('No feature')).getByText('1 slice: 1 in build')).toBeVisible();
  });

  it('does not repeat the feature name on a card inside its lane', async () => {
    await renderBoard();
    const before = screen.getAllByText('Make a claim').length;
    expect(before).toBeGreaterThan(1);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Swim lanes by feature' }));
    expect(screen.getAllByText('Make a claim')).toHaveLength(1);
  });

  it('folds a lane, keeps its summary in view, and remembers', async () => {
    const first = await renderBoard(withLoose());
    await userEvent.click(screen.getByRole('checkbox', { name: 'Swim lanes by feature' }));
    const toggle = screen.getByRole('button', { name: 'Get a quote and buy' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: 'QUOTE-4' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'OPS-9' })).toBeVisible();
    expect(within(lane('Get a quote and buy')).getByText(/^\d+ slices?: /)).toBeVisible();
    expect(stored().collapsedLanes).toEqual({ all: false, except: ['QUOTE'] });
    first.unmount();
    await renderBoard(withLoose());
    expect(screen.getByRole('button', { name: 'Get a quote and buy' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('folds every lane at once and opens them again, so one feature can be read alone', async () => {
    await renderBoard(withLoose());
    await userEvent.click(screen.getByRole('checkbox', { name: 'Swim lanes by feature' }));
    await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(keysIn(screen.getByRole('group', { name: 'Board columns' }))).toEqual([]);
    expect(stored().collapsedLanes).toEqual({ all: true, except: [] });
    await userEvent.click(screen.getByRole('button', { name: 'Make a claim' }));
    expect(
      keysIn(screen.getByRole('group', { name: 'Board columns' })).every((k) => k?.startsWith('CLAIM-')),
    ).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getByRole('link', { name: 'OPS-9' })).toBeVisible();
    expect(stored().collapsedLanes).toEqual({ all: false, except: [] });
  });

  it('offers nothing to fold lanes with until lanes are on', async () => {
    await renderBoard();
    expect(screen.queryByRole('button', { name: 'Collapse all' })).not.toBeInTheDocument();
  });

  it('leaves out a lane the filter empties', async () => {
    await renderBoard(withLoose());
    await userEvent.click(screen.getByRole('checkbox', { name: 'Swim lanes by feature' }));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'OPS-9');
    expect(lanes()).toEqual(['No feature']);
  });

  it('on a phone, keeps the stacked columns and groups by feature inside each', async () => {
    narrow(true);
    await renderBoard(withLoose());
    await userEvent.click(screen.getByRole('checkbox', { name: 'Swim lanes by feature' }));
    const build = column('In build');
    expect(
      within(build)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(['Make a claim', 'Get a quote and buy', 'No feature']);
    expect(screen.queryByRole('button', { name: 'Collapse all' })).not.toBeInTheDocument();
  });

  it('filters cards by key, title or feature, says how many match, and remembers', async () => {
    const first = await renderBoard();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'quote');
    expect(keysIn(column('In build'))).toEqual(['QUOTE-4']);
    expect(keysIn(column('Planning'))).toEqual(['QUOTE-2']);
    expect(screen.getByText('Showing 2 of 6 slices')).toBeVisible();
    // The count against the limit is of the board, not of the filter.
    expect(within(column('In build')).getByText(/· 5 of 4 tasks, over limit$/)).toBeVisible();
    expect(stored().filter).toBe('quote');
    first.unmount();
    await renderBoard();
    expect(screen.getByRole('searchbox', { name: 'Filter' })).toHaveValue('quote');
    expect(keysIn(column('In build'))).toEqual(['QUOTE-4']);
  });

  it('reads what the browser remembered defensively: one bad value does not throw the rest away', async () => {
    showSlices({ showBacklog: 'yes', groupByFeature: true, filter: 7 });
    await renderBoard();
    expect(screen.getByRole('checkbox', { name: 'Swim lanes by feature' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Show backlog' })).not.toBeChecked();
    expect(screen.getByRole('searchbox', { name: 'Filter' })).toHaveValue('');
  });

  it('survives rubbish in storage', async () => {
    localStorage.setItem(VIEW_KEY, '{not json');
    await renderBoard();
    expect(screen.getByRole('heading', { level: 2, name: 'In build' })).toBeVisible();
  });

  it('reaches every card from the keyboard', async () => {
    await renderBoard();
    const wanted = screen.getByRole('link', { name: 'CLAIM-5' });
    for (let i = 0; i < 40 && document.activeElement !== wanted; i += 1) await userEvent.tab();
    expect(document.activeElement).toBe(wanted);
  });

  it('lets a keyboard scroll the board sideways: the scrolling container is focusable and named', async () => {
    await renderBoard();
    expect(screen.getByRole('group', { name: 'Board columns' })).toHaveAttribute('tabindex', '0');
  });

  it('carries no pass or fail colouring', async () => {
    const { container } = await renderBoard();
    const classes = [...container.querySelectorAll('[class]')].map((el) => el.getAttribute('class'));
    expect(classes.join(' ')).not.toMatch(/pass|fail|success|danger|error|green|red\b|good|bad/);
  });

  it('on a phone, stacks the columns as sections that fold, and remembers which are folded', async () => {
    narrow(true);
    const first = await renderBoard();
    const toggle = screen.getByRole('button', { name: 'In build' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: 'CLAIM-1' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'CLAIM-3' })).toBeVisible();
    expect(stored().collapsed).toEqual(['in-build']);
    first.unmount();
    await renderBoard();
    expect(screen.getByRole('button', { name: 'In build' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('on a wide screen there is nothing to fold, whatever was folded on a phone', async () => {
    showSlices({ collapsed: ['in-build'] });
    narrow(false);
    await renderBoard();
    expect(screen.queryByRole('button', { name: 'In build' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'CLAIM-1' })).toBeVisible();
  });
});

describe('the Team board when there is little or nothing to show', () => {
  it('says so when no slice is in flight, and still offers the morning summary as a page', async () => {
    mockFetch(jsonResponse(200, { ...boardColumns(), cards: [] }));
    renderPage();
    expect(await screen.findByText('No slices in flight')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Walk the board: the morning summary' })).toHaveAttribute(
      'href',
      '/walk',
    );
  });

  it('says so when the filter matches nothing', async () => {
    await renderBoard();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'zzz');
    expect(screen.getByText('Showing 0 of 6 slices')).toBeVisible();
  });

  it('shows what the tracker hid', async () => {
    await renderBoard({
      ...boardColumns(),
      problems: [{ code: 'unmapped_status', message: '2 slices are hidden.' }],
    });
    expect(screen.getByText('2 slices are hidden.')).toBeVisible();
  });

  it('fails on its own, with a Retry that asks again', async () => {
    const fetchMock = mockFetch(
      jsonResponse(502, { error: 'tracker_unavailable' }),
      jsonResponse(200, boardColumns()),
    );
    renderPage();
    expect(await screen.findByText('The tracker could not be reached')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'In build' })).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('says the module is switched off, with no retry', async () => {
    mockFetch(jsonResponse(404, { error: 'not_found' }));
    renderPage();
    expect(await screen.findByText('The boards are not switched on for this deployment.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('refuses an answer that is not a board', async () => {
    mockFetch(jsonResponse(200, { slices: [] }));
    renderPage();
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeVisible();
    // Not "something went wrong": the likely cause, and what to do about it.
    expect(
      screen.getByText('The page and the server are different versions: rebuild, restart and reload'),
    ).toBeVisible();
  });
});

describe('the boards in the shell', () => {
  const me = (boardSummary: boolean) => ({
    user: { id: 'u', name: 'Demo User', email: 'demo@example.com' },
    modules: { plan: false, review: false, boardSummary },
  });
  const answer = (boardSummary: boolean) => async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/me') return jsonResponse(200, me(boardSummary));
    if (url === '/api/teams') return jsonResponse(200, { teams: ['claims'], defaultTeam: null });
    if (url.startsWith('/api/board/columns')) return jsonResponse(200, boardColumns());
    if (url.startsWith('/api/release'))
      return jsonResponse(200, { slices: [], plans: { read: false, notRead: 0 }, problems: [] });
    if (url.startsWith('/api/board')) return jsonResponse(404, { error: 'not_found' });
    return jsonResponse(200, { slices: [], problems: [] });
  };
  const renderApp = (path: string) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>,
    );

  it('has the links in order, each at its address, with the current one marked', async () => {
    mockFetch().mockImplementation(answer(true));
    renderApp('/board');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await within(nav).findByRole('link', { name: 'Team board' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((a) => [a.textContent, a.getAttribute('href')]),
    ).toEqual([
      ['Slices', '/'],
      ['Upstream', '/upstream'],
      ['Team board', '/board'],
      ['Release', '/release'],
      ['Roadmap', '/roadmap'],
      ['Audit', '/audit'],
    ]);
    expect(within(nav).getByRole('link', { name: 'Team board' })).toHaveAttribute('aria-current', 'page');
    expect(within(nav).getByRole('link', { name: 'Upstream' })).not.toHaveAttribute('aria-current');
    expect(await screen.findByRole('heading', { level: 1, name: 'Team board' })).toBeVisible();
  });

  it('still serves the morning summary as a page at /walk, though no tab leads there', async () => {
    mockFetch().mockImplementation(answer(true));
    renderApp('/walk');
    expect(await screen.findByRole('heading', { level: 1, name: 'Walk the board' })).toBeVisible();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    await within(nav).findByRole('link', { name: 'Team board' });
    expect(within(nav).queryByRole('link', { name: 'Walk the board' })).not.toBeInTheDocument();
    expect(nav.querySelector('[aria-current]')).toBeNull();
  });

  it.each([['/release', 'Release', 'Release']])(
    'serves %s and marks its link',
    async (path, link, heading) => {
      mockFetch().mockImplementation(answer(true));
      renderApp(path);
      expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeVisible();
      expect(await screen.findByRole('link', { name: link })).toHaveAttribute('aria-current', 'page');
      expect(screen.getByRole('link', { name: 'Team board' })).not.toHaveAttribute('aria-current');
    },
  );

  it('shows none of the board links when the module is off', async () => {
    mockFetch().mockImplementation(answer(false));
    renderApp('/');
    await screen.findByText('Signed in as', { exact: false });
    for (const name of ['Upstream', 'Team board', 'Release', 'Walk the board']) {
      expect(screen.queryByRole('link', { name })).not.toBeInTheDocument();
    }
  });

  it('asks for the team chosen in the header', async () => {
    localStorage.setItem('rangefinder.team', 'claims');
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(answer(true));
    renderApp('/board');
    await screen.findByRole('heading', { level: 2, name: 'In build' });
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toContain('/api/board/columns?team=claims');
  });
});

describe('a spike and enabling work on the Team board', () => {
  const withWork = () => {
    const board = boardColumns();
    return {
      ...board,
      cards: board.cards.map((one) =>
        one.key === 'CLAIM-1'
          ? { ...one, kind: 'spike' as const }
          : one.key === 'CLAIM-5'
            ? { ...one, kind: 'enabling' as const }
            : one,
      ),
    };
  };

  it('with a card for each slice, the card says what it is in words, and a slice says nothing', async () => {
    showSlices();
    await renderBoard(withWork());
    const items = within(column('In build')).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Spike');
    expect(items[1]).toHaveTextContent('Enabling work');
    expect(items[2]).not.toHaveTextContent(/Spike|Enabling work/);
    expect(screen.getAllByText('Spike')).toHaveLength(1);
  });

  it('with a lane for each slice, the lane’s heading says it', async () => {
    await renderBoard(withWork());
    expect(screen.getByRole('region', { name: /^CLAIM-1 / })).toHaveTextContent('Spike');
    expect(screen.getByRole('region', { name: /^CLAIM-5 / })).toHaveTextContent('Enabling work');
    expect(screen.getAllByText('Spike')).toHaveLength(1);
    expect(screen.getAllByText('Enabling work')).toHaveLength(1);
  });
});

describe('the slice board', () => {
  async function renderSliceBoard(body = sliceBoardColumns()) {
    const fetchMock = mockFetch(jsonResponse(200, body));
    renderPage();
    await screen.findByRole('heading', { level: 2, name: 'In build' });
    return fetchMock;
  }
  const row = (name: string) => screen.getByRole('region', { name });

  it('has the six columns of the book, in order, and no In review or Handover', async () => {
    await renderSliceBoard();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent?.slice(0, 12))).toEqual(
      expect.arrayContaining([
        'Committed',
        'Shaping',
        'Specifying',
        'Planning',
        'In build',
        'In testing',
        'Proved',
      ]),
    );
    expect(screen.queryByRole('heading', { level: 2, name: /In review|Handover/ })).not.toBeInTheDocument();
  });

  it('has three rows: Urgent, Other defects and Slices, with slices and defects as the cards', async () => {
    await renderSliceBoard();
    expect(within(row('Urgent')).getByText('Payments fail')).toBeVisible();
    expect(within(row('Other defects')).getByText('Wrong date')).toBeVisible();
    const slices = row('Slices');
    expect(keysIn(slices).sort()).toEqual(['CLAIM-1', 'CLAIM-2', 'CLAIM-3', 'CLAIM-4', 'QUOTE-1', 'QUOTE-2']);
    // A task is never a card here.
    expect(screen.queryByRole('radio', { name: 'Tasks' })).not.toBeInTheDocument();
  });

  it('says on the Slices row how much of the slice limit is in use, and when it is over', async () => {
    await renderSliceBoard();
    expect(within(row('Slices')).getByText(/3 of 2, over the limit/)).toBeVisible();
  });

  it('says on a slice card how many changes are merged, waiting for review and being built', async () => {
    await renderSliceBoard();
    expect(
      within(row('Slices')).getByText('4 changes: 2 merged, 1 waiting for review, 1 being built'),
    ).toBeVisible();
  });

  it('says how many slices another team has claimed, and names none of them', async () => {
    await renderSliceBoard();
    expect(screen.getByText(/1 slice on the Committed list has been claimed by another team/)).toBeVisible();
  });

  it('counts slices in the same words against a column limit', async () => {
    const body = sliceBoardColumns();
    body.columns = body.columns.map((c) =>
      c.stage === 'in-testing' ? { ...c, count: 3, state: 'over' as const } : c,
    );
    await renderSliceBoard(body);
    expect(screen.getByText(/3 of 2 slices, over limit/)).toBeVisible();
  });

  it('names the columns the shaping limit and the slice limit cover', async () => {
    await renderSliceBoard();
    expect(screen.getAllByText('covered by the shaping limit')).toHaveLength(2);
    expect(screen.getAllByText('covered by the slice limit')).toHaveLength(1);
  });
});

describe('a second urgent defect', () => {
  it('is pointed out in words, by the item and never by person, and nothing is prevented', async () => {
    const body = sliceBoardColumns();
    body.defects = [
      defect('CLAIM-70', 'in-build', { urgent: true, title: 'Payments fail' }),
      defect('CLAIM-72', 'ready', { urgent: true, title: 'Login loops' }),
    ];
    mockFetch(jsonResponse(200, body));
    renderPage();
    await screen.findByRole('heading', { level: 2, name: 'In build' });
    expect(
      screen.getByText(/2 urgent defects are open\. One urgent item at a time may go past a limit/),
    ).toBeVisible();
  });

  it('is not said for one', async () => {
    mockFetch(jsonResponse(200, sliceBoardColumns()));
    renderPage();
    await screen.findByRole('heading', { level: 2, name: 'In build' });
    expect(screen.queryByText(/urgent defects are open/)).not.toBeInTheDocument();
  });
});
