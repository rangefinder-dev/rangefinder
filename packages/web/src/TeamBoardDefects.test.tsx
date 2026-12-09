import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ColumnBoardPage } from './ColumnBoardPage';
import { forgetEverything } from './cache';
import { boardColumns, defect, sliceBoardColumns } from './test/board-fixtures';
import { jsonResponse, mockFetch } from './test/fixtures';

const VIEW_KEY = 'rangefinder.board-view';
const URGENT = 'Urgent defects';
const OTHER = 'Other defects';

/** The usual board with defects of both kinds: counted by the server in the columns they stand in. */
function withDefects(defects = sample()) {
  const board = boardColumns();
  return {
    ...board,
    columns: board.columns.map((column) => {
      const here = defects.filter((d) => d.stage === column.stage).length;
      return { ...column, count: column.count + here, defects: here };
    }),
    defects,
  };
}
const sample = () => [
  defect('CLAIM-70', 'in-build', {
    title: 'Photo upload fails',
    priority: 'Highest',
    urgent: true,
    url: 'https://tracker.example/browse/CLAIM-70',
    blockers: [{ on: 'CLAIM-70', key: 'OPS-9', title: 'Test data' }],
    blockerCount: 2,
    staleDays: 5,
  }),
  defect('CLAIM-73', 'ready', { title: 'Crash on sign-in', priority: 'High', urgent: true }),
  defect('CLAIM-71', 'ready', { title: 'Wrong date after midnight', owningTeam: null }),
  defect('QUOTE-70', 'proved', { title: 'Total is rounded down', priority: null }),
  defect('CLAIM-72', 'backlog', { title: 'Typo in the footer', priority: 'Low' }),
];

async function renderBoard(body: unknown = withDefects()) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === '/api/teams') return jsonResponse(200, { teams: ['claims'], defaultTeam: null });
    if (url.startsWith('/api/board/columns')) return jsonResponse(200, body);
    return jsonResponse(404, { error: 'not_found' });
  });
  const view = render(
    <MemoryRouter>
      <ColumnBoardPage />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { level: 2, name: 'In build' });
  return view;
}
const remember = (view: Record<string, unknown>) => localStorage.setItem(VIEW_KEY, JSON.stringify(view));
const stored = (): Record<string, unknown> => JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null');
const lane = (name: string | RegExp) => screen.getByRole('region', { name });
const laneNames = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
const keysIn = (element: HTMLElement) =>
  within(element)
    .getAllByRole('listitem')
    .map((item) => item.querySelector('.board-key')?.textContent);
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
  forgetEverything();
  vi.unstubAllGlobals();
});

describe('the Team board: defect rows, with a card for each task', () => {
  it('puts urgent defects first and other defects next, above every slice', async () => {
    await renderBoard();
    expect(laneNames().slice(0, 3)).toEqual([URGENT, OTHER, 'CLAIM-1 Claim with a photo']);
  });

  it('has neither row when there are no defects, and only the row that has one', async () => {
    const first = await renderBoard(boardColumns());
    expect(laneNames()).not.toContain(URGENT);
    expect(laneNames()).not.toContain(OTHER);
    first.unmount();
    forgetEverything();
    const second = await renderBoard(withDefects([defect('CLAIM-71', 'ready')]));
    expect(laneNames().slice(0, 2)).toEqual([OTHER, 'CLAIM-1 Claim with a photo']);
    second.unmount();
    forgetEverything();
    await renderBoard(withDefects([defect('CLAIM-70', 'ready', { urgent: true })]));
    expect(laneNames().slice(0, 2)).toEqual([URGENT, 'CLAIM-1 Claim with a photo']);
  });

  it('reads an answer from a server that knows no defects as a board without them', async () => {
    const { defects: _none, ...old } = boardColumns();
    await renderBoard({ ...old, columns: old.columns.map(({ defects: _d, ...column }) => column) });
    expect(laneNames()[0]).toBe('CLAIM-1 Claim with a photo');
    expect(screen.getByText(/^6 slices in flight\./)).toBeVisible();
  });

  it('puts each defect in the column of its own stage', async () => {
    await renderBoard();
    expect(keysIn(within(lane(URGENT)).getByRole('list', { name: `In build: ${URGENT}` }))).toEqual([
      'CLAIM-70',
    ]);
    expect(keysIn(within(lane(URGENT)).getByRole('list', { name: `Planning: ${URGENT}` }))).toEqual([
      'CLAIM-73',
    ]);
    expect(keysIn(within(lane(OTHER)).getByRole('list', { name: `Planning: ${OTHER}` }))).toEqual([
      'CLAIM-71',
    ]);
    expect(keysIn(within(lane(OTHER)).getByRole('list', { name: `Proved: ${OTHER}` }))).toEqual(['QUOTE-70']);
    expect(within(lane(OTHER)).queryByRole('list', { name: `In build: ${OTHER}` })).not.toBeInTheDocument();
  });

  it('shows on a defect card its key as a tracker link, title, priority in words, what blocks it and how long since a change', async () => {
    await renderBoard();
    const [card] = within(
      within(lane(URGENT)).getByRole('list', { name: `In build: ${URGENT}` }),
    ).getAllByRole('listitem');
    const item = within(card as HTMLElement);
    const out = item.getByRole('link', { name: 'Open CLAIM-70 in the tracker (opens in a new tab)' });
    expect(out).toHaveAttribute('href', 'https://tracker.example/browse/CLAIM-70');
    expect(out).toHaveTextContent('CLAIM-70');
    expect(item.getByText('Photo upload fails')).toBeVisible();
    expect(item.getByText('Priority: Highest')).toBeVisible();
    expect(item.getByText('Blocked by OPS-9 Test data, +1 more')).toBeVisible();
    expect(item.getByText('not updated in 5 days')).toBeVisible();
    expect(item.queryByText(/No team/)).not.toBeInTheDocument();
  });

  it('says when a defect has no team and needs routing, and when it has no priority', async () => {
    await renderBoard();
    const [unrouted] = within(
      within(lane(OTHER)).getByRole('list', { name: `Planning: ${OTHER}` }),
    ).getAllByRole('listitem');
    expect(within(unrouted as HTMLElement).getByText('No team: needs routing')).toBeVisible();
    expect(within(unrouted as HTMLElement).getByText('Priority: Medium')).toBeVisible();
    expect(within(unrouted as HTMLElement).queryByRole('link')).not.toBeInTheDocument();
    expect(within(unrouted as HTMLElement).queryByText(/not updated|Blocked/)).not.toBeInTheDocument();
    const done = within(lane(OTHER)).getByRole('list', { name: `Proved: ${OTHER}` });
    expect(within(done).getByText('No priority')).toBeVisible();
  });

  it('heads each row with how many defects it holds and where they are', async () => {
    await renderBoard();
    expect(within(lane(URGENT)).getByText('2 defects: 1 planning, 1 in build, 1 blocked')).toBeVisible();
    // Every defect of the kind is counted, the one in backlog too, though backlog is hidden.
    expect(within(lane(OTHER)).getByText('3 defects: 1 planning, 1 proved, 1 with no team')).toBeVisible();
    expect(within(lane(OTHER)).getByText('1 in backlog, not shown')).toBeVisible();
  });

  it('shows a backlog defect only when backlog is shown', async () => {
    await renderBoard();
    expect(screen.queryByText('Typo in the footer')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show backlog' }));
    expect(keysIn(within(lane(OTHER)).getByRole('list', { name: `Backlog: ${OTHER}` }))).toEqual([
      'CLAIM-72',
    ]);
    expect(within(lane(OTHER)).getByText(/^3 defects: 1 in backlog, 1 planning,/)).toBeVisible();
  });

  it('treats a defect at any stage before ready as in backlog: hidden with it, and in its one column when shown', async () => {
    await renderBoard(
      withDefects([defect('CLAIM-80', 'proposed', { urgent: true, title: 'Raised, not looked at' })]),
    );
    expect(screen.queryByText('Raised, not looked at')).not.toBeInTheDocument();
    expect(within(lane(URGENT)).getByText('1 in backlog, not shown')).toBeVisible();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show backlog' }));
    expect(keysIn(within(lane(URGENT)).getByRole('list', { name: `Backlog: ${URGENT}` }))).toEqual([
      'CLAIM-80',
    ]);
  });

  it('folds a defect row with a named button, keeps its heading and count, and remembers', async () => {
    const first = await renderBoard();
    const fold = within(lane(URGENT)).getByRole('button', { name: URGENT });
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Photo upload fails')).not.toBeInTheDocument();
    expect(within(lane(URGENT)).getByText(/^2 defects:/)).toBeVisible();
    expect(screen.getByText('Wrong date after midnight')).toBeVisible();
    first.unmount();
    await renderBoard();
    expect(within(lane(URGENT)).getByRole('button', { name: URGENT })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('folds the defect rows with Collapse all and opens them with Expand all', async () => {
    await renderBoard();
    await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    for (const name of [URGENT, OTHER]) {
      expect(within(lane(name)).getByRole('button', { name })).toHaveAttribute('aria-expanded', 'false');
    }
    expect(screen.queryByText('Photo upload fails')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(screen.getByText('Photo upload fails')).toBeVisible();
    expect(screen.getByText('Wrong date after midnight')).toBeVisible();
  });

  it('filters defects by key and by title, drops a row left with none, and says how many match', async () => {
    await renderBoard();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'claim-73');
    expect(laneNames()).toContain(URGENT);
    expect(laneNames()).not.toContain(OTHER);
    expect(keysIn(lane(URGENT))).toEqual(['CLAIM-73']);
    expect(within(lane(URGENT)).getByText('1 of 2 defects matches the filter')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('1 of 5 defects');
    await userEvent.clear(screen.getByRole('searchbox', { name: 'Filter' }));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'MIDNIGHT');
    expect(laneNames()).toEqual([OTHER]);
    expect(keysIn(lane(OTHER))).toEqual(['CLAIM-71']);
  });

  it('keeps the Proved strip working: folded, the defects in that column are not drawn', async () => {
    await renderBoard();
    await userEvent.click(screen.getByRole('button', { name: 'Proved' }));
    expect(stored().releaseFolded).toBe(true);
    expect(screen.queryByText('Total is rounded down')).not.toBeInTheDocument();
    expect(screen.getByText('Wrong date after midnight')).toBeVisible();
    expect(within(lane(OTHER)).getByText(/1 proved/)).toBeVisible();
  });

  it('renders defect text as text', async () => {
    await renderBoard(
      withDefects([
        defect('CLAIM-70', 'ready', { title: '<img src=x onerror=alert(1)>', priority: '<b>High</b>' }),
      ]),
    );
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeVisible();
    expect(screen.getByText('Priority: <b>High</b>')).toBeVisible();
    expect(document.querySelector('img')).toBeNull();
  });
});

describe('the Team board: defects and the column counts', () => {
  it('says the defects below each heading, and that the count against the limit takes them in', async () => {
    await renderBoard();
    const head = (name: string) =>
      screen.getByRole('heading', { level: 2, name }).closest('.board-column-head') as HTMLElement;
    // Five counted by the server and one defect; the limit is four. The fixture lists one task fewer
    // than the server counted, which is said as it always was; the defect is not part of that.
    expect(head('In build')).toHaveTextContent(
      '1 defect, 4 tasks listed, 1 not listed · 6 of 4 tasks and defects, over limit',
    );
    expect(head('In build')).toHaveTextContent('1 more counted is not shown here');
    expect(head('Planning')).toHaveTextContent(
      '2 defects, 1 task listed, 1 not listed, 1 slice with no tasks · 4 of 6 tasks and defects',
    );
    // No limit: only what is below it. A defect that is drawn is never reported as out of sight.
    expect(head('Proved')).toHaveTextContent(/^Proved1 defect, 6 tasks$/);
  });

  it('leaves a column with no defects worded as it always was', async () => {
    await renderBoard();
    const head = screen.getByRole('heading', { level: 2, name: 'In testing' }).closest('.board-column-head');
    expect(head).toHaveTextContent('1 task listed, 2 not listed · 3 of 3 tasks, at limit');
    expect(head).not.toHaveTextContent('defect');
  });

  it('says in the lede how many defects there are and how many are urgent, and in the note that limits count them', async () => {
    await renderBoard();
    expect(screen.getByText(/^5 defects, 2 urgent\. 6 slices in flight\./)).toBeVisible();
    expect(screen.getByText(/Limits count tasks, and each defect once at its stage\./)).toBeVisible();
  });

  it('counts the lede’s defects and urgent ones from the server’s counts, not from the cards listed', async () => {
    // A list that was cut: one card, and columns that count more, more of them urgent.
    const board = withDefects([defect('CLAIM-71', 'ready')]);
    const columns = board.columns.map((column) =>
      column.stage === 'in-build'
        ? { ...column, count: column.count + 250, defects: 248, defectsNotCounted: 2, defectsUrgent: 240 }
        : column,
    );
    await renderBoard({ ...board, columns });
    expect(screen.getByText(/^251 defects, 240 urgent\. 6 slices in flight\./)).toBeVisible();
  });

  it('shows the board when there are defects and no slices at all', async () => {
    const board = withDefects([defect('CLAIM-71', 'ready', { owningTeam: null })]);
    await renderBoard({ ...board, cards: [] });
    expect(screen.queryByText('No slices in flight')).not.toBeInTheDocument();
    expect(keysIn(lane(OTHER))).toEqual(['CLAIM-71']);
  });
});

describe('the Team board: defect rows, with a card for each slice', () => {
  it('with swim lanes, puts the defect rows above every feature, and they fold with the rest', async () => {
    remember({ cards: 'slices', groupByFeature: true });
    await renderBoard();
    expect(laneNames()).toEqual([URGENT, OTHER, 'Make a claim', 'Get a quote and buy']);
    expect(keysIn(within(lane(URGENT)).getByRole('list', { name: `In build: ${URGENT}` }))).toEqual([
      'CLAIM-70',
    ]);
    await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(within(lane(OTHER)).getByRole('button', { name: OTHER })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.queryByText('Wrong date after midnight')).not.toBeInTheDocument();
    await userEvent.click(within(lane(OTHER)).getByRole('button', { name: OTHER }));
    expect(screen.getByText('Wrong date after midnight')).toBeVisible();
    expect(screen.queryByText('Photo upload fails')).not.toBeInTheDocument();
  });

  it('without swim lanes, puts the defects first in each column under a sub-heading for each kind', async () => {
    remember({ cards: 'slices' });
    await renderBoard();
    const ready = screen.getByRole('region', { name: 'Planning' });
    expect(
      within(ready)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual([URGENT, OTHER]);
    expect(keysIn(ready)).toEqual(['CLAIM-73', 'CLAIM-71', 'QUOTE-2']);
    const build = screen.getByRole('region', { name: 'In build' });
    expect(
      within(build)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual([URGENT]);
    expect(keysIn(build).slice(0, 2)).toEqual(['CLAIM-70', 'CLAIM-1']);
  });

  it('without swim lanes, a column with a defect and no slice is not called empty', async () => {
    remember({ cards: 'slices' });
    await renderBoard(withDefects([defect('CLAIM-71', 'handover')]));
    const handover = screen.getByRole('region', { name: 'Handover' });
    expect(within(handover).queryByText('Nothing here')).not.toBeInTheDocument();
    expect(keysIn(handover)).toEqual(['CLAIM-71']);
  });

  it('filters the defects in the columns by key and title', async () => {
    remember({ cards: 'slices', filter: 'crash' });
    await renderBoard();
    expect(keysIn(screen.getByRole('region', { name: 'Planning' }))).toEqual(['CLAIM-73']);
    expect(within(screen.getByRole('region', { name: 'In build' })).getByText('Nothing here')).toBeVisible();
  });
});

describe('the Team board on a phone: defects come first in each column', () => {
  it('with a card for each task, under a sub-heading for each kind, before the slices', async () => {
    narrow(true);
    await renderBoard();
    const ready = screen.getByRole('region', { name: 'Planning' });
    expect(
      within(ready)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent)
        .slice(0, 3),
    ).toEqual([URGENT, OTHER, 'CLAIM-5 Save a claim for later']);
    expect(keysIn(ready).slice(0, 2)).toEqual(['CLAIM-73', 'CLAIM-71']);
    expect(within(ready).getByText('No team: needs routing')).toBeVisible();
    // No lanes on a phone, so nothing to collapse all of.
    expect(screen.queryByRole('button', { name: 'Collapse all' })).not.toBeInTheDocument();
  });

  it('with a card for each slice and grouped by feature, still before the features', async () => {
    narrow(true);
    remember({ cards: 'slices', groupByFeature: true });
    await renderBoard();
    const build = screen.getByRole('region', { name: 'In build' });
    expect(
      within(build)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual([URGENT, 'Make a claim', 'Get a quote and buy']);
  });

  it('does not draw the defects of a column that is folded', async () => {
    narrow(true);
    remember({ collapsed: ['ready'] });
    await renderBoard();
    expect(screen.queryByText('Crash on sign-in')).not.toBeInTheDocument();
    expect(screen.getByText('Photo upload fails')).toBeVisible();
  });
});

describe('the Team board: a defect never vanishes', () => {
  const backlogOnly = () =>
    withDefects([
      defect('CLAIM-80', 'backlog', { title: 'Payments fail', urgent: true, priority: 'Highest' }),
      defect('CLAIM-81', 'backlog', { title: 'Sign-in loops', urgent: true, priority: 'High' }),
      defect('CLAIM-82', 'backlog', { title: 'Typo' }),
    ]);

  it('keeps the row of a kind whose defects are all in backlog while backlog is hidden, counts them and says where they are', async () => {
    await renderBoard(backlogOnly());
    expect(laneNames().slice(0, 2)).toEqual([URGENT, OTHER]);
    expect(within(lane(URGENT)).getByText('2 defects')).toBeVisible();
    expect(within(lane(URGENT)).getByText('2 in backlog, not shown')).toBeVisible();
    expect(within(lane(OTHER)).getByText('1 defect')).toBeVisible();
    expect(within(lane(OTHER)).getByText('1 in backlog, not shown')).toBeVisible();
    expect(screen.queryByText('Payments fail')).not.toBeInTheDocument();
  });

  it('has a Show backlog button beside that, which is the same setting as the tick box', async () => {
    await renderBoard(backlogOnly());
    await userEvent.click(within(lane(URGENT)).getByRole('button', { name: 'Show backlog' }));
    expect(stored().showBacklog).toBe(true);
    expect(screen.getByRole('checkbox', { name: 'Show backlog' })).toBeChecked();
    expect(keysIn(within(lane(URGENT)).getByRole('list', { name: `Backlog: ${URGENT}` }))).toEqual([
      'CLAIM-80',
      'CLAIM-81',
    ]);
    expect(within(lane(URGENT)).getByText('2 defects: 2 in backlog')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Show backlog' })).not.toBeInTheDocument();
    expect(screen.queryByText(/in backlog, not shown/)).not.toBeInTheDocument();
  });

  it('says in the opening line when an urgent defect is hidden in backlog, and not when only others are', async () => {
    const first = await renderBoard(backlogOnly());
    expect(
      screen.getByText(
        /^3 defects, 2 urgent\. 2 urgent defects are in backlog, not shown\. 6 slices in flight\./,
      ),
    ).toBeVisible();
    first.unmount();
    forgetEverything();
    const second = await renderBoard(withDefects([defect('CLAIM-80', 'backlog', { urgent: true })]));
    expect(
      screen.getByText(/^1 defect, 1 urgent\. 1 urgent defect is in backlog, not shown\./),
    ).toBeVisible();
    second.unmount();
    forgetEverything();
    await renderBoard(withDefects([defect('CLAIM-82', 'backlog')]));
    expect(screen.getByText(/^1 defect, 0 urgent\. 6 slices in flight\./)).toBeVisible();
  });

  it('with no slices at all, never says "Nothing here" while defects exist, in any view', async () => {
    for (const view of [{}, { cards: 'slices' }, { cards: 'slices', groupByFeature: true }]) {
      localStorage.clear();
      forgetEverything();
      remember(view);
      const rendered = await renderBoard({ ...backlogOnly(), cards: [] });
      expect(screen.queryByText('Nothing here')).not.toBeInTheDocument();
      expect(screen.queryByText('No slices in flight')).not.toBeInTheDocument();
      expect(screen.getAllByText(/2 in backlog, not shown/).length).toBeGreaterThan(0);
      rendered.unmount();
    }
  });

  it('in plain columns and on a phone, where there are no rows, says above the columns what is in backlog and offers to show it', async () => {
    remember({ cards: 'slices' });
    const wide = await renderBoard(backlogOnly());
    const said = screen.getByText('Urgent defects: 2 in backlog, not shown').closest('p') as HTMLElement;
    expect(screen.getByText('Other defects: 1 in backlog, not shown')).toBeVisible();
    await userEvent.click(within(said).getByRole('button', { name: 'Show backlog' }));
    expect(keysIn(screen.getByRole('region', { name: 'Backlog' })).slice(0, 3)).toEqual([
      'CLAIM-80',
      'CLAIM-81',
      'CLAIM-82',
    ]);
    expect(screen.queryByText(/in backlog, not shown/)).not.toBeInTheDocument();
    wide.unmount();
    localStorage.clear();
    forgetEverything();
    narrow(true);
    await renderBoard(backlogOnly());
    expect(screen.getByText('Urgent defects: 2 in backlog, not shown')).toBeVisible();
  });

  it('under a filter, says a match that is hidden in backlog and does not drop its row', async () => {
    await renderBoard(backlogOnly());
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'payments');
    expect(laneNames()).toEqual([URGENT]);
    expect(within(lane(URGENT)).getByText('1 of 2 defects matches the filter')).toBeVisible();
    expect(within(lane(URGENT)).getByText('1 in backlog, not shown')).toBeVisible();
  });

  it('says how many defects are past this board, from the server’s count, as a link to the Release board', async () => {
    const past = (words: string) => screen.getByRole('link', { name: words });
    const first = await renderBoard({ ...withDefects(), defectsPastBoard: 2 });
    expect(past('2 defects are past this board, with the release owner.')).toHaveAttribute(
      'href',
      '/release',
    );
    expect(document.querySelector('.board-lede')).toHaveTextContent(
      /^5 defects, 2 urgent\. 2 defects are past this board, with the release owner\. 6 slices in flight\./,
    );
    first.unmount();
    forgetEverything();
    const second = await renderBoard({ ...boardColumns(), defectsPastBoard: 1 });
    expect(past('1 defect is past this board, with the release owner.')).toHaveAttribute('href', '/release');
    expect(document.querySelector('.board-lede')).toHaveTextContent(
      /^1 defect is past this board, with the release owner\. 6 slices in flight\./,
    );
    second.unmount();
    forgetEverything();
    // With none past the board there is nothing to link to.
    const third = await renderBoard(withDefects());
    expect(screen.queryByRole('link', { name: /past this board/ })).not.toBeInTheDocument();
    third.unmount();
    forgetEverything();
    // Nothing on the board at all: the page that says so still says where the defects are.
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) =>
      String(input).startsWith('/api/board/columns')
        ? jsonResponse(200, { ...boardColumns(), cards: [], defectsPastBoard: 3 })
        : jsonResponse(200, { teams: [], defaultTeam: null }),
    );
    render(
      <MemoryRouter>
        <ColumnBoardPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('No slices in flight')).toBeVisible();
    expect(past('3 defects are past this board, with the release owner.')).toHaveAttribute(
      'href',
      '/release',
    );
  });
});

describe('the Team board: defects with no team and a team’s limits', () => {
  const head = (name: string) =>
    screen.getByRole('heading', { level: 2, name }).closest('.board-column-head') as HTMLElement;

  it('says in the column heading the defects with no team that are shown and not counted', async () => {
    const board = withDefects();
    await renderBoard({
      ...board,
      columns: board.columns.map((column) =>
        // One team's board: of the two defects in ready, the one with no team is not in the count.
        column.stage === 'ready' ? { ...column, count: 3, defects: 1, defectsNotCounted: 1 } : column,
      ),
    });
    expect(head('Planning')).toHaveTextContent(
      '2 defects (1 with no team, not counted), 1 task listed, 1 not listed, 1 slice with no tasks · 3 of 6 tasks and defects',
    );
    expect(head('In build')).not.toHaveTextContent('not counted');
    expect(
      screen.getByText(
        /A defect with no team is shown to every team and is not counted against one team’s limits\./,
      ),
    ).toBeVisible();
  });

  it('with every defect at a stage uncounted, does not say the count takes defects in', async () => {
    const board = withDefects([defect('CLAIM-71', 'ready', { owningTeam: null })]);
    await renderBoard({
      ...board,
      columns: board.columns.map((column) =>
        column.stage === 'ready' ? { ...column, count: 2, defects: 0, defectsNotCounted: 1 } : column,
      ),
    });
    expect(head('Planning')).toHaveTextContent(
      /1 defect \(1 with no team, not counted\), .* · 2 of 6 tasks(?! and defects)/,
    );
  });

  it('says so when the server counted more defects at a stage than it listed', async () => {
    const board = withDefects();
    await renderBoard({
      ...board,
      columns: board.columns.map((column) =>
        column.stage === 'ready' ? { ...column, count: 7, defects: 5 } : column,
      ),
    });
    expect(head('Planning')).toHaveTextContent('2 defects listed, 3 not listed, 1 task listed');
  });

  it('where the tracker knows no teams, calls no defect unrouted', async () => {
    await renderBoard({ ...withDefects(), teamsKnown: false });
    expect(screen.queryByText(/No team/)).not.toBeInTheDocument();
    expect(screen.queryByText(/with no team/)).not.toBeInTheDocument();
    expect(within(lane(OTHER)).getByText('3 defects: 1 planning, 1 proved')).toBeVisible();
  });
});

describe('the Team board: small things about defects', () => {
  it('gives a priority name its whole text as a title, for when the card cuts it', async () => {
    const long = `Sev 1 ${'very '.repeat(12)}urgent`;
    await renderBoard(
      withDefects([
        defect('CLAIM-70', 'ready', { priority: long }),
        defect('CLAIM-71', 'ready', { priority: null }),
      ]),
    );
    expect(screen.getByText(`Priority: ${long}`)).toHaveAttribute('title', `Priority: ${long}`);
    expect(screen.getByText('No priority')).not.toHaveAttribute('title');
  });

  it('says to reload when the answer holds something this page does not know, such as a new kind of problem', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) =>
      String(input).startsWith('/api/board/columns')
        ? jsonResponse(200, {
            ...withDefects(),
            problems: [{ code: 'a_code_from_a_newer_server', message: 'Something new.' }],
          })
        : jsonResponse(200, { teams: [], defaultTeam: null }),
    );
    render(
      <MemoryRouter>
        <ColumnBoardPage />
      </MemoryRouter>,
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'The page and the server are different versions: rebuild, restart and reload',
    );
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeVisible();
    expect(screen.queryByRole('heading', { level: 2, name: 'In build' })).not.toBeInTheDocument();
  });
});

describe('the routing offer and the defect-share advice', () => {
  const offered = () => {
    const board = withDefects();
    return {
      ...board,
      defects: board.defects.map((one) =>
        one.key === 'CLAIM-71'
          ? {
              ...one,
              suggestedTeam: {
                team: 'claims',
                repo: 'acme/<b>quote-service</b>',
                why: 'The title names the repo acme/<b>quote-service</b>, which only claims has tasks in.',
              },
            }
          : one,
      ),
    };
  };

  it('offers a team for a defect with none, with why, as text, and sets nothing', async () => {
    await renderBoard(offered());
    const [unrouted] = within(
      within(lane(OTHER)).getByRole('list', { name: `Planning: ${OTHER}` }),
    ).getAllByRole('listitem');
    const card = within(unrouted as HTMLElement);
    expect(card.getByText(/Suggested team: claims/)).toBeVisible();
    expect(card.getByText(/for a person to set in the tracker/)).toBeVisible();
    expect(card.getByText(/which only claims has tasks in/)).toHaveTextContent('<b>quote-service</b>');
    expect(unrouted?.querySelector('b')).toBeNull();
    expect(card.queryByRole('button', { name: /assign|set the team|apply/i })).toBeNull();
  });

  it('offers nothing where the server offered nothing', async () => {
    await renderBoard();
    expect(screen.queryByText(/Suggested team/)).toBeNull();
  });

  it('says defects in progress exceed slices in progress, as advice, where the server says so', async () => {
    await renderBoard({
      ...sliceBoardColumns(),
      defectShare: {
        defects: 3,
        slices: 1,
        advice: 'Defects in progress (3) exceed slices in progress (1). Look at where they come from.',
      },
    });
    expect(screen.getByText(/Defects in progress \(3\) exceed slices in progress \(1\)/)).toBeVisible();
  });

  it('says nothing of the share where there is no advice', async () => {
    await renderBoard({ ...sliceBoardColumns(), defectShare: { defects: 1, slices: 1, advice: null } });
    expect(screen.queryByText(/exceed slices in progress/)).toBeNull();
  });
});
