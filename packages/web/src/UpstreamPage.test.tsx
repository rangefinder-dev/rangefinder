import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { refreshEverything } from './cache';
import { ModulesContext } from './modules';
import { TeamProvider } from './team';
import { jsonResponse, mockFetch } from './test/fixtures';
import { card, featureCard, sixColumns, upstream, wholeBoard } from './test/upstream-fixtures';
import { UpstreamPage } from './UpstreamPage';

const STORAGE_KEY = 'rangefinder.upstream-view';

const renderPage = () =>
  render(
    <MemoryRouter>
      <UpstreamPage />
    </MemoryRouter>,
  );
async function renderUpstream(body = upstream()) {
  const fetchMock = mockFetch(jsonResponse(200, body));
  const view = renderPage();
  await screen.findByRole('heading', { level: 2, name: 'Discovery' });
  return { ...view, fetchMock };
}
/** A team's row of Delivery. */
const row = (name: RegExp | string) => {
  const section = screen.getByRole('heading', { level: 3, name }).closest('section');
  if (!section) throw new Error(`no row ${name}`);
  return section;
};
const section = (name: 'Discovery' | 'Delivery') => screen.getByRole('region', { name });
const hrefs = (list: HTMLElement) =>
  within(list)
    .getAllByRole('link')
    .map((a) => a.getAttribute('href'));
const keysOf = (list: HTMLElement) =>
  within(list)
    .getAllByRole('link')
    .map((a) => a.getAttribute('href')?.replace('/slices/', ''));

/** Every slice on the board given a rank, in key order. */
const rankedAll = (board: ReturnType<typeof wholeBoard>): ReturnType<typeof wholeBoard> => ({
  ...board,
  cards: board.cards.map((c, i) => ({ ...c, rank: c.rank ?? `0|z${String(i).padStart(2, '0')}:` })),
});

/** What the filter says it shows. The line that says the board's order is a status too. */
const shownSaid = () => document.querySelector('.board-shown');
const filterBy = (text: string) => userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), text);
const stored = (): Record<string, unknown> => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('the upstream board: two sections', () => {
  it('has Discovery and Delivery, and the book’s eight columns in order, each with its count; Released and Closed say their window', async () => {
    await renderUpstream(wholeBoard());
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Discovery',
      'Delivery',
    ]);
    const heads = (name: 'Discovery' | 'Delivery') =>
      [...section(name).querySelectorAll('.upstream-head')].map((head) => [
        head.querySelector('h3')?.textContent,
        head.querySelector('.board-count')?.textContent,
      ]);
    expect(heads('Discovery')).toEqual([
      ['Proposed', '1 feature, 1 request'],
      ['Selected', '1 of 2 features'],
      ['Sliced', '2 slices'],
      ['Committed', '2 slices'],
    ]);
    expect(heads('Delivery')).toEqual([
      ['Claimed', '7 of 3 slices, over limit'],
      ['Deployed', '1 slice'],
      ['Released, last 14 days', '2 slices'],
      ['Closed, last 14 days', '0 slices'],
    ]);
  });

  it('has no rows for teams in Discovery, and a row for each team in Delivery', async () => {
    await renderUpstream(wholeBoard());
    expect(section('Discovery').querySelector('.upstream-row')).toBeNull();
    const rows = [...section('Delivery').querySelectorAll('.upstream-row h3')].map((h) => h.textContent);
    expect(rows).toEqual(['claims', 'sales']);
  });

  it('opens with how many features and slices there are and what they are, never "in flight"', async () => {
    await renderUpstream(wholeBoard());
    expect(
      screen.getByText(
        '2 features in Discovery, 15 slices: 1 proposed, 2 sliced, 2 committed, 7 claimed, 1 deployed, 2 released in the last 14 days.',
      ),
    ).toBeVisible();
    expect(screen.queryByText(/in flight/)).not.toBeInTheDocument();
  });
});

describe('feature cards and slice cards', () => {
  it('draws a feature as a card with a dashed edge and the word Feature, and a slice from Sliced on with a solid one', async () => {
    await renderUpstream(wholeBoard());
    for (const name of ['Renew a policy', 'Pay monthly']) {
      const feature = screen.getByLabelText(`Feature: ${name}`);
      expect(feature).toHaveClass('upstream-card-dashed');
      // Said in words as well as drawn: the edge alone tells nobody.
      expect(within(feature).getByText('Feature')).toBeVisible();
    }
    const solid = (key: string) => screen.getByRole('link', { name: new RegExp(`^${key} `) }).closest('li');
    expect(solid('END-1')).not.toHaveClass('upstream-card-dashed');
    expect(solid('CLAIM-20')).not.toHaveClass('upstream-card-dashed');
    expect(solid('CLAIM-1')).not.toHaveClass('upstream-card-dashed');
    // A request, which is no feature and no slice yet, is dashed too.
    expect(solid('OPS-7')).toHaveClass('upstream-card-dashed');
  });

  it('puts a feature in Proposed or Selected; once it is sliced its card is gone and each slice is a solid card in Sliced, naming it', async () => {
    await renderUpstream(wholeBoard());
    const inColumn = (name: string) => screen.getByRole('list', { name: `${name}: features` });
    expect(within(inColumn('Proposed')).getByText('Renew a policy')).toBeVisible();
    expect(within(inColumn('Selected')).getByText('Pay monthly')).toBeVisible();
    // The sliced feature has no card anywhere, and Sliced has no list of features.
    expect(screen.queryByLabelText('Feature: Cancel a policy')).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Sliced: features' })).not.toBeInTheDocument();
    const sliced = screen.getByRole('list', { name: 'Sliced' });
    expect(keysOf(sliced)).toEqual(['END-1', 'END-2']);
    for (const link of within(sliced).getAllByRole('link')) {
      expect(within(link).getByText('Feature: Cancel a policy')).toBeVisible();
      expect(link.closest('li')).not.toHaveClass('upstream-card-dashed');
    }
    // One card each, never drawn twice.
    expect(screen.getAllByRole('link', { name: /^END-1 / })).toHaveLength(1);
  });

  it('says of a feature in Proposed or Selected that it is not sliced yet, or how many slices it has so far', async () => {
    const board = wholeBoard();
    const listed = card('MONTHLY-1', 'being-sliced', { featureKey: 'MONTHLY', title: 'Monthly by card' });
    board.features = [
      featureCard('RENEW', 'Renew a policy', 'proposed'),
      featureCard('MONTHLY', 'Pay monthly', 'being-sliced', [listed]),
    ];
    await renderUpstream(board);
    expect(
      within(screen.getByLabelText('Feature: Renew a policy')).getByText('Not sliced yet.'),
    ).toBeVisible();
    expect(
      within(screen.getByLabelText('Feature: Pay monthly')).getByText('1 slice so far, none promised.'),
    ).toBeVisible();
  });

  it('says how many slices a card does not list, and where the tracker could not say where a feature stands', async () => {
    const board = wholeBoard();
    board.features = [
      featureCard('END', 'Cancel a policy', 'being-sliced', [], {
        sliceCount: 23,
        slicesMore: 23,
        basis: 'slices',
      }),
    ];
    await renderUpstream(board);
    const feature = screen.getByLabelText('Feature: Cancel a policy');
    expect(within(feature).getByText('23 more slices not listed here.')).toBeVisible();
    expect(
      within(feature).getByText(
        'The tracker does not say where this feature stands: it is here for its slices.',
      ),
    ).toBeVisible();
  });

  it('links a feature to its page and shows its name as text, whatever is in it', async () => {
    const board = wholeBoard();
    board.features = [featureCard('RENEW', '<img src=x onerror=alert(1)> Renew', 'proposed')];
    const { container } = await renderUpstream(board);
    expect(screen.getByRole('link', { name: '<img src=x onerror=alert(1)> Renew' })).toHaveAttribute(
      'href',
      '/features/RENEW',
    );
    expect(container.querySelector('img')).toBeNull();
  });

  it('says so when this tracker lists no features', async () => {
    await renderUpstream({ ...upstream(), featuresRead: 'not-listed' });
    expect(
      screen.getByText(
        'This tracker does not list features, so a feature nobody has sliced yet is not shown.',
      ),
    ).toBeVisible();
  });

  it('shows what the tracker hid or cut short, and what the board could not place', async () => {
    const board = wholeBoard();
    board.problems = [
      {
        code: 'features_unplaced',
        message: '2 open features are not drawn here: nothing says where they stand.',
      },
    ];
    await renderUpstream(board);
    expect(screen.getByText(/2 open features are not drawn here/)).toBeVisible();
  });
});

describe('Committed', () => {
  it('is one numbered list in the order of rank, the top the next, and no chip says which stage', async () => {
    await renderUpstream(wholeBoard());
    const list = screen.getByRole('list', { name: 'Committed' });
    expect(list.tagName).toBe('OL');
    // CLAIM-20 (d), then CLAIM-21 (e): one list across features and teams. QUOTE-2 is at Planning,
    // which is claimed, so it is in the Claimed row of its team and not here.
    expect(keysOf(list)).toEqual(['CLAIM-20', 'CLAIM-21']);
    expect(within(list).queryAllByText('Planning')).toHaveLength(0);
    expect(within(list).queryAllByText('Committed')).toHaveLength(0);
    // The first is marked Next, and the column says what the mark means.
    expect(within(list).getAllByText('Next')).toHaveLength(1);
    expect(within(within(list).getByRole('link', { name: /^CLAIM-20 / })).getByText('Next')).toBeVisible();
    expect(
      screen.getByText(/Committed is worked in rank order\. The slice marked Next is first\./),
    ).toBeVisible();
  });

  it('says that nothing is added to what is promised without something taken out, or a date or cost moving', async () => {
    await renderUpstream(wholeBoard());
    expect(
      screen.getByText(
        /Nothing is added to what is promised without something taken out, or a date or cost moving\./,
      ),
    ).toBeVisible();
  });

  it('numbers only the slices that have a place in the order, and puts the rest after them, unnumbered', async () => {
    const board = wholeBoard();
    board.cards.push(card('CLAIM-30', 'committed', { title: 'No place yet', rank: null }));
    await renderUpstream(board);
    const ordered = screen.getByRole('list', { name: 'Committed' });
    expect(ordered.tagName).toBe('OL');
    expect(keysOf(ordered)).toEqual(['CLAIM-20', 'CLAIM-21']);
    const apart = screen.getByRole('list', { name: 'Committed: no place in the order' });
    expect(apart.tagName).toBe('UL');
    expect(keysOf(apart)).toEqual(['CLAIM-30']);
    // With one of them unranked the order of work is not known, so nothing is marked Next.
    expect(screen.queryByText('Next')).not.toBeInTheDocument();
    expect(
      screen.getByText(/Some committed slices have no rank, so the order of work is not known here\./),
    ).toBeVisible();
  });

  it('in key order is a list in key order with nothing marked, and in rank order says it again', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ order: 'key' }));
    await renderUpstream(wholeBoard());
    expect(screen.queryByText('Next')).not.toBeInTheDocument();
    expect(keysOf(screen.getByRole('list', { name: 'Committed' }))).toEqual(['CLAIM-20', 'CLAIM-21']);
    await userEvent.click(screen.getByRole('radio', { name: 'Rank' }));
    expect(screen.getByText('Next')).toBeVisible();
  });

  it('with the Next slice left out by the filter, nothing is marked and the line is not said', async () => {
    await renderUpstream(wholeBoard());
    await filterBy('CLAIM-21');
    expect(screen.queryByText('Next')).not.toBeInTheDocument();
    expect(screen.queryByText(/The slice marked Next is first/)).not.toBeInTheDocument();
  });

  it('when the tracker gave no rank at all, says nothing and marks nothing, and offers no choice of order', async () => {
    const board = wholeBoard();
    board.cards = board.cards.map((c) => ({ ...c, rank: null }));
    board.features = board.features.map((f) => ({
      ...f,
      slices: f.slices.map((s) => ({ ...s, rank: null })),
    }));
    await renderUpstream(board);
    expect(screen.queryByText('Next')).not.toBeInTheDocument();
    expect(screen.getByText('In key order: the tracker gave no rank')).toBeVisible();
    expect(screen.queryByRole('radio', { name: 'Rank' })).not.toBeInTheDocument();
  });
});

describe('Selected, on a team’s page', () => {
  afterEach(() => localStorage.removeItem('rangefinder.team'));

  it('says its count covers only the features that team has slices in', async () => {
    localStorage.setItem('rangefinder.team', 'sales');
    mockFetch(jsonResponse(200, upstream()));
    render(
      <MemoryRouter>
        <TeamProvider>
          <UpstreamPage />
        </TeamProvider>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { level: 2, name: 'Discovery' });
    expect(
      screen.getByText(
        'On this page Selected counts only the features sales has slices in, not every feature on the board.',
      ),
    ).toBeVisible();
  });

  it('says nothing of the kind when no team is chosen', async () => {
    await renderUpstream();
    expect(screen.queryByText(/counts only the features/)).toBeNull();
  });
});

describe('Claimed, team by team', () => {
  it('gives each team its row, with its limit and what it uses, said in words', async () => {
    await renderUpstream(wholeBoard());
    expect(within(row('claims')).getByText('6 of 2 slices claimed, over limit')).toBeVisible();
    expect(within(row('sales')).getByText('1 of 1 slice claimed, at limit')).toBeVisible();
  });

  it('says what a team has claimed with no limit set for it', async () => {
    const board = wholeBoard();
    board.claimed = {
      teams: [
        { team: 'claims', count: 6, limit: null, state: null },
        { team: 'sales', count: 1, limit: null, state: null },
      ],
      total: { count: 7, limit: null, state: null, source: 'none', teamsWithoutLimit: 0 },
    };
    board.inDelivery = { count: 7, limit: null, state: 'under' };
    await renderUpstream(board);
    expect(within(row('claims')).getByText('6 slices claimed, no limit is set for this team')).toBeVisible();
    expect(screen.getByText('7 slices claimed. No limit is set.')).toBeVisible();
  });

  it('puts only a team’s own slices in its row, and the slices no team owns in the last row', async () => {
    const board = wholeBoard();
    board.cards.push(card('OPS-9', 'in-build', { team: null, featureKey: null, feature: null }));
    await renderUpstream(board);
    expect(keysOf(within(row('sales')).getByRole('list', { name: 'Claimed: sales' }))).toEqual([
      'QUOTE-2',
      'QUOTE-4',
    ]);
    expect([...section('Delivery').querySelectorAll('.upstream-row h3')].map((h) => h.textContent)).toEqual([
      'claims',
      'sales',
      'No team',
    ]);
    expect(within(row('No team')).getByRole('link', { name: /^OPS-9 / })).toBeVisible();
  });

  it('says the board’s total, and that it is the sum of the teams’ limits', async () => {
    await renderUpstream(wholeBoard());
    expect(
      screen.getByText('7 of 3 slices claimed. The 3 is the sum of the teams’ limits (claims 2, sales 1).'),
    ).toBeVisible();
  });

  it('where only the single board limit is set, says that it is one limit for the whole board', async () => {
    const board = wholeBoard();
    board.claimed = {
      teams: [
        { team: 'claims', count: 6, limit: null, state: null },
        { team: 'sales', count: 1, limit: null, state: null },
      ],
      total: { count: 7, limit: 9, state: 'under', source: 'upstreamLimit', teamsWithoutLimit: 0 },
    };
    board.inDelivery = { count: 7, limit: 9, state: 'under' };
    await renderUpstream(board);
    expect(
      screen.getByText(
        '7 of 9 slices claimed. The 9 is one limit for the whole board (board.upstreamLimit): no team has a limit of its own.',
      ),
    ).toBeVisible();
  });

  it('on a team’s page under the board’s one limit, says the limit is the whole board’s and shows the board’s count beside the team’s', async () => {
    const board = wholeBoard();
    board.claimed = {
      teams: [{ team: 'sales', count: 2, limit: null, state: null }],
      total: {
        count: 3,
        limit: 5,
        state: 'under',
        source: 'upstreamLimit',
        teamsWithoutLimit: 0,
        thisTeam: 2,
      },
    };
    board.inDelivery = { count: 3, limit: 5, state: 'under' };
    await renderUpstream(board);
    expect(
      screen.getByText(
        '3 of 5 slices claimed across the whole board, 2 of them by this team. The 5 is one limit for the whole board (board.upstreamLimit), not for this team.',
      ),
    ).toBeVisible();
  });

  it('over its limit says so in words, for the board and for the team, and says the rule', async () => {
    await renderUpstream(wholeBoard());
    expect(
      screen.getByText('Claimed is over its limit of 3: something leaves before something new starts.'),
    ).toBeVisible();
    expect(
      screen.getByText(
        'The team claims has claimed 6 of its limit of 2: something leaves before something new starts.',
      ),
    ).toBeVisible();
  });

  it('at or under its limit adds no line', async () => {
    const board = wholeBoard();
    board.inDelivery = { count: 3, limit: 3, state: 'at' };
    board.claimed = {
      teams: [
        { team: 'claims', count: 2, limit: 2, state: 'at' },
        { team: 'sales', count: 1, limit: 1, state: 'at' },
      ],
      total: { count: 3, limit: 3, state: 'at', source: 'teams', teamsWithoutLimit: 0 },
    };
    await renderUpstream(board);
    expect(screen.queryByText(/something leaves before something new starts/)).not.toBeInTheDocument();
  });

  it('the counts are the server’s: a filter and hidden columns do not change them', async () => {
    await renderUpstream(wholeBoard());
    await filterBy('CLAIM-1');
    expect(within(row('claims')).getByText('6 of 2 slices claimed, over limit')).toBeVisible();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show released' }));
    expect(within(row('claims')).getByText('6 of 2 slices claimed, over limit')).toBeVisible();
  });

  it('folds a team’s row away, still saying what it holds, and remembers', async () => {
    const first = await renderUpstream(wholeBoard());
    const fold = screen.getByRole('button', { name: 'claims' });
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(within(row('claims')).getByText('6 of 2 slices claimed, over limit')).toBeVisible();
    expect(screen.queryByRole('link', { name: /^CLAIM-1 / })).not.toBeInTheDocument();
    first.unmount();
    await renderUpstream(wholeBoard());
    expect(screen.getByRole('button', { name: 'claims' })).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(screen.getByRole('button', { name: 'Expand all teams' }));
    expect(screen.getByRole('button', { name: 'claims' })).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Collapse all teams' }));
    expect(screen.getByRole('button', { name: 'sales' })).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('Selected', () => {
  it('says slicing runs ahead of delivery when the features in Selected are over their limit', async () => {
    const board = wholeBoard();
    board.selected = { count: 3, limit: 2, suggested: false, state: 'over' };
    await renderUpstream(board);
    expect(
      screen.getByText('Selected holds 3 of 2 features, over its limit: slicing runs ahead of delivery.'),
    ).toBeVisible();
    expect(section('Discovery')).toHaveTextContent('3 of 2 features, over limit');
  });

  it('says nothing of it under the limit, and says that the book’s number is a suggestion while nobody has set one', async () => {
    await renderUpstream(wholeBoard());
    expect(screen.queryByText(/slicing runs ahead of delivery/)).not.toBeInTheDocument();
    expect(screen.getByText('The limit of 2 is the book’s suggestion: nobody has set one.')).toBeVisible();
  });

  it('says no such thing of a limit somebody set', async () => {
    const board = wholeBoard();
    board.selected = { count: 1, limit: 3, suggested: false, state: 'under' };
    await renderUpstream(board);
    expect(screen.queryByText(/the book’s suggestion/)).not.toBeInTheDocument();
  });
});

describe('the upstream board', () => {
  it('puts a slice at each upstream stage in its own column, and a closed one in Closed', async () => {
    await renderUpstream(sixColumns());
    const at = (name: string) => screen.getByRole('list', { name });
    expect(keysOf(at('Proposed: requests'))).toEqual(expect.arrayContaining(['OPS-7', 'RENEW-4']));
    expect(keysOf(at('Selected: requests'))).toEqual(['RENEW-3']);
    expect(keysOf(at('Committed'))).toEqual(expect.arrayContaining(['CLAIM-20']));
    expect(keysOf(at('Closed: sales'))).toEqual(['QUOTE-7']);
  });

  it('holds everything from specifying to proved together in Claimed, in key order, each chip saying which, and a deployed slice in Deployed', async () => {
    await renderUpstream(upstream());
    const claims = screen.getByRole('list', { name: 'Claimed: claims' });
    expect(keysOf(claims)).toEqual(['CLAIM-1', 'CLAIM-3', 'CLAIM-4', 'CLAIM-5', 'CLAIM-10']);
    expect(
      within(within(claims).getByRole('link', { name: /^CLAIM-1 / })).getByText('In build'),
    ).toBeVisible();
    expect(within(within(claims).getByRole('link', { name: /^CLAIM-4 / })).getByText('Proved')).toBeVisible();
    // Deployed is a column of its own, on the team's row: every part is in production, not yet switched on.
    const deployed = screen.getByRole('list', { name: 'Deployed: claims' });
    expect(keysOf(deployed)).toEqual(['CLAIM-6']);
    expect(row('claims')).toContainElement(deployed);
  });

  it('says the window in the singular when it is one day', async () => {
    await renderUpstream({ ...upstream(), releasedWithinDays: 1 });
    expect(screen.getByRole('heading', { level: 3, name: 'Released, last 1 day' })).toBeVisible();
  });

  it('says blocked and not updated in words', async () => {
    await renderUpstream(upstream());
    const blocked = screen.getByRole('link', { name: /^CLAIM-1 / });
    expect(within(blocked).getByText('blocked')).toBeVisible();
    expect(
      within(screen.getByRole('link', { name: /^CLAIM-5 / })).getByText('not updated in 5 days'),
    ).toBeVisible();
  });

  it('shows ticket text as text, whatever is in it', async () => {
    const board = upstream();
    board.cards.push(card('CLAIM-99', 'committed', { title: '<script>window.x = 1</script> Hostile' }));
    const { container } = await renderUpstream(board);
    expect(screen.getByText('<script>window.x = 1</script> Hostile')).toBeVisible();
    expect(container.querySelector('script')).toBeNull();
  });

  it('says it is read-only, and no longer that rank is not read', async () => {
    await renderUpstream();
    expect(screen.getByText(/nothing on this page moves a ticket/)).toBeVisible();
    expect(screen.queryByText(/rank is not read/i)).not.toBeInTheDocument();
  });

  it('gives each cell its stage as a sub-heading, for when the sections stack', async () => {
    await renderUpstream(wholeBoard());
    const labels = [...document.querySelectorAll('.upstream-cell-label')].map((h) => h.textContent);
    expect(labels).toEqual(
      expect.arrayContaining([
        'Proposed',
        'Selected',
        'Sliced',
        'Committed',
        'Claimed',
        'Released, last 14 days',
      ]),
    );
  });

  it('reaches every chip from the keyboard', async () => {
    await renderUpstream(wholeBoard());
    for (const link of screen.getAllByRole('link', { name: /^[A-Z]+-\d+ / })) {
      expect(link).not.toHaveAttribute('tabindex', '-1');
    }
  });

  it('carries no pass or fail colouring', async () => {
    const { container } = await renderUpstream(wholeBoard());
    expect(container.innerHTML).not.toMatch(/\b(pass|fail|green|red)\b/i);
  });

  it('says so when there is nothing, and still shows what the tracker hid', async () => {
    mockFetch(
      jsonResponse(200, {
        ...upstream(),
        cards: [],
        inDelivery: { count: 0, limit: null, state: 'under' },
        problems: [{ code: 'too_many_slices', message: 'The tracker cut the list.' }],
      }),
    );
    renderPage();
    expect(
      await screen.findByText(/No slices in flight, and none released in the last 14 days/),
    ).toBeVisible();
    expect(screen.getByText('The tracker cut the list.')).toBeVisible();
  });

  it('fails on its own, with a Retry that asks again', async () => {
    const fetchMock = mockFetch(jsonResponse(500, { error: 'boom' }), jsonResponse(200, upstream()));
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await screen.findByRole('heading', { level: 2, name: 'Discovery' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('says the module is switched off, with no retry', async () => {
    mockFetch(jsonResponse(404, { error: 'not_found' }));
    renderPage();
    expect(await screen.findByText('The boards are not switched on for this deployment.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('refuses an answer that is not the shape it expects, says why, and offers Retry', async () => {
    mockFetch(jsonResponse(200, { cards: 'many' }));
    renderPage();
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeVisible();
  });
});

describe('hiding columns', () => {
  it('shows every column unless told otherwise; "Show proposed, selected and sliced" hides those three, "Show released" Released and Closed, remembered', async () => {
    const first = await renderUpstream(wholeBoard());
    const names = () => [...document.querySelectorAll('.upstream-head h3')].map((h) => h.textContent);
    expect(names()).toHaveLength(8);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show proposed, selected and sliced' }));
    expect(names()).toEqual([
      'Committed',
      'Claimed',
      'Deployed',
      'Released, last 14 days',
      'Closed, last 14 days',
    ]);
    // A hidden feature card is off the page; the count in the opening line is of what is held.
    expect(screen.queryByLabelText('Feature: Cancel a policy')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show released' }));
    expect(names()).toEqual(['Committed', 'Claimed', 'Deployed']);
    expect(stored()).toMatchObject({ showProposed: false, showReleased: false });
    first.unmount();
    await renderUpstream(wholeBoard());
    expect(names()).toEqual(['Committed', 'Claimed', 'Deployed']);
  });
});

describe('the filter', () => {
  it('filters slices by key, title or feature, says how many match, and remembers', async () => {
    await renderUpstream(wholeBoard());
    await filterBy('photo');
    expect(keysOf(screen.getByRole('list', { name: 'Committed' }))).toEqual(['CLAIM-20']);
    expect(shownSaid()).toHaveTextContent(/^Showing 2 of 15 slices$/);
    expect(stored()).toMatchObject({ filter: 'photo' });
  });

  it('lets a feature card through by its own name, and by any slice of it that matches; a sliced feature’s slices by its name', async () => {
    const withListed = () => {
      const board = wholeBoard();
      const listed = card('MONTHLY-1', 'being-sliced', {
        featureKey: 'MONTHLY',
        title: 'Monthly by card',
        feature: { key: 'MONTHLY', title: 'Pay monthly', url: null },
      });
      board.features = [
        featureCard('RENEW', 'Renew a policy', 'proposed'),
        featureCard('MONTHLY', 'Pay monthly', 'being-sliced', [listed]),
      ];
      return board;
    };
    await renderUpstream(withListed());
    await filterBy('renew a');
    expect(screen.getByLabelText('Feature: Renew a policy')).toBeVisible();
    expect(screen.queryByLabelText('Feature: Pay monthly')).not.toBeInTheDocument();
    cleanup();
    localStorage.clear();
    await renderUpstream(withListed());
    await filterBy('by card');
    const feature = screen.getByLabelText('Feature: Pay monthly');
    expect(keysOf(within(feature).getByRole('list', { name: /Slices of/ }))).toEqual(['MONTHLY-1']);
    cleanup();
    localStorage.clear();
    // The slices of a feature that was sliced are let through by the feature's name, and by their own.
    await renderUpstream(wholeBoard());
    await filterBy('cancel a');
    expect(keysOf(screen.getByRole('list', { name: 'Sliced' }))).toEqual(['END-1', 'END-2']);
    cleanup();
    localStorage.clear();
    await renderUpstream(wholeBoard());
    await filterBy('refund');
    expect(keysOf(screen.getByRole('list', { name: 'Sliced' }))).toEqual(['END-2']);
  });

  it('filters what is in the columns shown: a hidden column is neither matched nor counted', async () => {
    await renderUpstream(wholeBoard());
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show proposed, selected and sliced' }));
    await filterBy('refund');
    expect(shownSaid()).toHaveTextContent(/^Showing 0 of /);
  });
});

describe('the order of commitment', () => {
  it("says it is in the tracker's rank order, and how many slices have no rank to be ordered by", async () => {
    const board = rankedAll(wholeBoard());
    board.cards.push(
      card('CLAIM-40', 'committed', { rank: null }),
      card('CLAIM-41', 'committed', { rank: null }),
    );
    await renderUpstream(board);
    expect(
      screen.getByText("In the tracker's rank order. 2 slices have no rank and come last"),
    ).toBeVisible();
  });

  it('says nothing of slices with no rank when every slice has one', async () => {
    await renderUpstream(rankedAll(wholeBoard()));
    expect(screen.getByText("In the tracker's rank order")).toBeVisible();
  });

  it('offers the order as a choice, Rank first and chosen; key order goes back, says so, and remembers', async () => {
    await renderUpstream(wholeBoard());
    expect(screen.getByRole('radio', { name: 'Rank' })).toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: 'Key' }));
    expect(screen.getByText('In key order')).toBeVisible();
    expect(stored()).toMatchObject({ order: 'key' });
  });

  it('puts the chips of a cell in rank order, those with no rank last and by key', async () => {
    const board = upstream();
    board.cards = [
      card('CLAIM-3', 'in-build', { rank: '0|b:' }),
      card('CLAIM-1', 'in-build', { rank: null }),
      card('CLAIM-2', 'in-build', { rank: '0|a:' }),
      card('CLAIM-4', 'in-build', { rank: null }),
    ];
    await renderUpstream(board);
    expect(keysOf(screen.getByRole('list', { name: 'Claimed: claims' }))).toEqual([
      'CLAIM-2',
      'CLAIM-3',
      'CLAIM-1',
      'CLAIM-4',
    ]);
  });

  it('compares ranks as plain strings, not as a locale would', async () => {
    const board = upstream();
    board.cards = [
      card('CLAIM-1', 'in-build', { rank: '0|B:' }),
      card('CLAIM-2', 'in-build', { rank: '0|a:' }),
    ];
    await renderUpstream(board);
    // "B" sorts before "a" by code unit.
    expect(keysOf(screen.getByRole('list', { name: 'Claimed: claims' }))).toEqual(['CLAIM-1', 'CLAIM-2']);
  });
});

describe('what the browser remembered', () => {
  it.each([
    ['not JSON', '{nope'],
    ['the wrong shape', JSON.stringify([1, 2])],
    ['wrong types', JSON.stringify({ showProposed: 'no', showReleased: 7, collapsed: 'CLAIM' })],
    // What a version before the six columns stored: its `showBacklog` is no setting any more.
    [
      'a view from before',
      JSON.stringify({ showBacklog: false, showReleased: true, filter: '', order: 'rank' }),
    ],
    ['far too much', JSON.stringify({ collapsed: Array.from({ length: 5000 }, (_, i) => `K-${i}`) })],
    ['an enormous key', JSON.stringify({ collapsed: ['x'.repeat(10_000)] })],
  ])('is read defensively: %s', async (_what, stored) => {
    localStorage.setItem(STORAGE_KEY, stored);
    await renderUpstream(wholeBoard());
    expect(screen.getByRole('checkbox', { name: 'Show proposed, selected and sliced' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Show released' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'claims' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(2);
  });

  it('keeps the settings that are sound when one is not', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ showProposed: false, collapsed: 'CLAIM' }));
    await renderUpstream(wholeBoard());
    expect(screen.getByRole('checkbox', { name: 'Show proposed, selected and sliced' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Show released' })).toBeChecked();
  });

  it('works where nothing can be stored', async () => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error('denied');
    };
    try {
      await renderUpstream(wholeBoard());
      await userEvent.click(screen.getByRole('button', { name: 'claims' }));
      expect(screen.getByRole('button', { name: 'claims' })).toHaveAttribute('aria-expanded', 'false');
    } finally {
      Storage.prototype.setItem = setItem;
    }
  });
});

describe('a very long cell on the upstream board', () => {
  const long = () => ({
    ...upstream(),
    cards: Array.from({ length: 30 }, (_, i) =>
      card(`CLAIM-${i + 1}`, 'committed', { title: `Slice ${i + 1}` }),
    ),
  });

  it('shows the first twenty chips and a button for the rest, which is not remembered', async () => {
    const first = await renderUpstream(long());
    const cell = () => screen.getByRole('list', { name: 'Committed' });
    expect(within(cell()).getAllByRole('link')).toHaveLength(20);
    expect(hrefs(cell()).at(-1)).toBe('/slices/CLAIM-20');
    const more = screen.getByRole('button', { name: 'Show 10 more in Committed' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(more);
    expect(within(cell()).getAllByRole('link')).toHaveLength(30);
    // The same button stays, so the keyboard is not left nowhere, and puts the rest away again.
    const fewer = screen.getByRole('button', { name: 'Show first 20 only in Committed' });
    expect(fewer).toHaveAttribute('aria-expanded', 'true');
    expect(document.activeElement).toBe(fewer);
    expect(localStorage.getItem(STORAGE_KEY)).not.toMatch(/more|shown|CLAIM-2/);

    first.unmount();
    await renderUpstream(long());
    expect(within(cell()).getAllByRole('link')).toHaveLength(20);
  });

  it('has no such button on a cell of twenty or fewer', async () => {
    await renderUpstream({ ...long(), cards: long().cards.slice(0, 20) });
    expect(within(screen.getByRole('list', { name: 'Committed' })).getAllByRole('link')).toHaveLength(20);
    expect(screen.queryByRole('button', { name: /^Show \d+ more/ })).not.toBeInTheDocument();
  });

  it('tells the stylesheet how tall the column headings are, so a row head can stay under them', async () => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        readonly #changed: () => void;
        constructor(changed: () => void) {
          this.#changed = changed;
        }
        observe() {
          this.#changed();
        }
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ height: 60.4 } as DOMRect);
    const { container } = await renderUpstream();
    await waitFor(() =>
      expect(
        container.querySelector<HTMLElement>('.upstream-board')?.style.getPropertyValue('--heads-height'),
      ).toBe('61px'),
    );
  });
});

describe('an upstream chip', () => {
  const sizes = (scroll: number, client: number) => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(scroll);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(client);
  };

  it('gives the whole title on hover or focus when it is cut', async () => {
    sizes(48, 32);
    await renderUpstream();
    const chip = screen.getByRole('link', { name: /CLAIM-5/ });
    expect(chip.querySelector('[title]')).toBeNull();
    await userEvent.hover(chip);
    expect(within(chip).getByText('Save a claim for later')).toHaveAttribute(
      'title',
      'Save a claim for later',
    );
    const other = screen.getByRole('link', { name: /CLAIM-10/ });
    act(() => other.focus());
    expect(within(other).getByText('Claim by phone')).toHaveAttribute('title', 'Claim by phone');
  });

  it('has no title when the whole of it shows', async () => {
    sizes(32, 32);
    await renderUpstream();
    const chip = screen.getByRole('link', { name: /CLAIM-5/ });
    await userEvent.hover(chip);
    expect(chip.querySelector('[title]')).toBeNull();
  });
});

describe('the upstream board: asking again', () => {
  it('reads the board again once on Refresh, keeping it in view meanwhile', async () => {
    const fetchMock = mockFetch(
      jsonResponse(200, upstream()),
      jsonResponse(200, { ...upstream(), cards: upstream().cards.slice(0, 3) }),
    );
    renderPage();
    await screen.findByRole('heading', { level: 2, name: 'Discovery' });
    act(() => refreshEverything());
    // What was shown stays until the new answer is in: nothing says "Loading".
    expect(screen.getByRole('heading', { level: 2, name: 'Discovery' })).toBeVisible();
    expect(screen.queryByText('Loading the upstream board')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('heading', { level: 3, name: 'All out' })).toBeNull());
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual(['/api/upstream', '/api/upstream']);
  });

  it('shows a second visit from what this tab already holds, at once and without asking', async () => {
    const first = await renderUpstream();
    first.unmount();
    const fetchMock = mockFetch();
    renderPage();
    // In the first frame: no loading state.
    expect(screen.getByRole('heading', { level: 2, name: 'Discovery' })).toBeVisible();
    expect(first.fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the upstream board in the app', () => {
  const answer = (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    const body = (): unknown => {
      if (url === '/api/me') {
        return {
          user: { id: 'u', name: 'Ada', email: 'ada@example.com' },
          modules: { plan: false, review: false, boardSummary: true },
        };
      }
      if (url === '/api/teams') return { teams: ['claims'], defaultTeam: null };
      if (url.startsWith('/api/upstream')) return upstream();
      return { slices: [], problems: [] };
    };
    return Promise.resolve(jsonResponse(200, body()));
  };
  const renderApp = (path: string) =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>,
    );

  it('sits second in the navigation, before the team board and the release', async () => {
    mockFetch().mockImplementation(answer);
    renderApp('/upstream');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    const link = await within(nav).findByRole('link', { name: 'Upstream' });
    expect(link).toHaveAttribute('href', '/upstream');
    expect(link).toHaveAttribute('aria-current', 'page');
    const addresses = within(nav)
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'));
    expect(addresses.slice(0, 4)).toEqual(['/', '/upstream', '/board', '/release']);
    expect(within(nav).queryByRole('link', { name: 'Features' })).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 1, name: 'Upstream' })).toBeVisible();
  });

  it('sends /features on to /upstream', async () => {
    mockFetch().mockImplementation(answer);
    renderApp('/features');
    expect(await screen.findByRole('heading', { level: 1, name: 'Upstream' })).toBeVisible();
    expect(await screen.findByRole('link', { name: 'Upstream' })).toHaveAttribute('aria-current', 'page');
  });

  it('asks for the team chosen in the header', async () => {
    localStorage.setItem('rangefinder.team', 'claims');
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(answer);
    renderApp('/upstream');
    await screen.findByRole('heading', { level: 2, name: 'Discovery' });
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toContain('/api/upstream?team=claims');
  });
});

describe('why each slice is where it is', () => {
  const whys = {
    whys: {
      'QUOTE-2': {
        why: `It pays for the rest: ${'monthly payers stay longer, '.repeat(6)}and that is the whole case.`,
        by: 'Ana Lima',
        at: '2026-11-25T09:00:00.000Z',
        above: 'CLAIM-1',
        orderChanged: false,
      },
      'CLAIM-5': {
        why: 'Half-finished claims are the top complaint.',
        by: 'Ben',
        at: '2026-11-25T09:00:00.000Z',
        above: 'CLAIM-10',
        orderChanged: true,
      },
    },
    notRead: 0,
  };
  const start = async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) =>
      String(input).startsWith('/api/position-whys')
        ? jsonResponse(200, whys)
        : jsonResponse(200, upstream()),
    );
    renderPage();
    await screen.findByRole('heading', { level: 2, name: 'Discovery' });
    return fetchMock;
  };
  const asked = (fetchMock: Awaited<ReturnType<typeof start>>) =>
    fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.startsWith('/api/position-whys'));

  it('is not read until asked for: the board is one request, and the whys are another, made when the box is ticked', async () => {
    const fetchMock = await start();
    expect(asked(fetchMock)).toEqual([]);
    expect(screen.queryByText(/Why here:/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show why each is here' }));
    await waitFor(() => expect(asked(fetchMock)).toHaveLength(1));
    // The slices that have not gone out, in the order of the page; what is released has no place to explain.
    const keys = new URL(asked(fetchMock)[0] ?? '', 'http://x').searchParams.get('keys')?.split(',') ?? [];
    expect(keys).toContain('QUOTE-2');
    expect(keys).toContain('OPS-7');
    expect(keys).not.toContain('CLAIM-2');
    expect(keys).not.toContain('DONE-1');
  });

  it('shows one line on the card, cut short, with the whole of it a press away on the slice’s page; and says when the order has changed', async () => {
    const fetchMock = await start();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show why each is here' }));
    await waitFor(() => expect(asked(fetchMock)).toHaveLength(1));
    const line = await screen.findByText(/^Why here: It pays for the rest/);
    expect(line.textContent?.length).toBeLessThanOrEqual('Why here: '.length + 90);
    expect(line.textContent?.endsWith('\u2026')).toBe(true);
    expect(line.closest('a')).toHaveAttribute('href', '/slices/QUOTE-2');
    expect(
      screen.getByText('Why here: Half-finished claims are the top complaint. (the order has changed since)'),
    ).toBeVisible();
    // A slice with none says nothing.
    expect(screen.getAllByText(/^Why here:/)).toHaveLength(2);
    // The choice is remembered, and unticking takes the lines away without another request.
    expect(stored().showWhys).toBe(true);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show why each is here' }));
    expect(screen.queryByText(/Why here:/)).not.toBeInTheDocument();
  });

  it('a board whose whys cannot be read says so in one line and stays as it was', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) =>
      String(input).startsWith('/api/position-whys')
        ? jsonResponse(502, { error: 'tracker_unavailable' })
        : jsonResponse(200, upstream()),
    );
    renderPage();
    await screen.findByRole('heading', { level: 2, name: 'Discovery' });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show why each is here' }));
    expect(await screen.findByText('Why each slice is here could not be read just now.')).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'Discovery' })).toBeVisible();
  });
});

describe('shape on the upstream board', () => {
  const shapes = {
    shapes: { 'RENEW-3': { designer: 'Dee Okafor', technicalLead: 'Sam Reyes' } },
    notRead: 0,
  };
  const over = (team: string | null) => ({
    limit: 2,
    teams: [{ team, count: 3, keys: ['QUOTE-2', 'RENEW-1', 'RENEW-9'], over: true }],
    notLookedAt: 0,
  });
  const start = async (
    options: { specify?: boolean; board?: ReturnType<typeof upstream>; ahead?: unknown } = {},
  ) => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.startsWith('/api/shapes')) return jsonResponse(200, shapes);
      if (url.startsWith('/api/shaped-ahead')) {
        return jsonResponse(200, options.ahead ?? { limit: 2, teams: [], notLookedAt: 0 });
      }
      return jsonResponse(200, options.board ?? sixColumns());
    });
    render(
      <ModulesContext.Provider
        value={{
          plan: false,
          review: false,
          boardSummary: true,
          ...(options.specify ? { specify: true } : {}),
        }}
      >
        <MemoryRouter>
          <UpstreamPage />
        </MemoryRouter>
      </ModulesContext.Provider>,
    );
    await screen.findByRole('heading', { level: 2, name: 'Discovery' });
    return fetchMock;
  };
  const asked = (fetchMock: Awaited<ReturnType<typeof start>>, path: string) =>
    fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.startsWith(path));

  it('a slice in Being shaped says who its designer and its technical lead are, read beside the board for those slices only', async () => {
    const fetchMock = await start({ specify: true });
    expect(await screen.findByText('Designer: Dee Okafor. Technical lead: Sam Reyes.')).toBeVisible();
    // Selected and Committed slices only: those two columns say who the designer and technical lead are.
    expect(asked(fetchMock, '/api/shapes')).toEqual(['/api/shapes?keys=RENEW-3,CLAIM-20']);
    // On that chip and no other.
    expect(screen.getAllByText(/Designer:/)).toHaveLength(1);
    expect(screen.getByRole('link', { name: /RENEW-3/ })).toHaveTextContent('Designer: Dee Okafor.');
  });

  it('with only one of the two named, only that one is said', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) =>
      String(input).startsWith('/api/shapes')
        ? jsonResponse(200, {
            shapes: { 'RENEW-3': { designer: null, technicalLead: 'Sam Reyes' } },
            notRead: 0,
          })
        : String(input).startsWith('/api/shaped-ahead')
          ? jsonResponse(200, { limit: 2, teams: [], notLookedAt: 0 })
          : jsonResponse(200, sixColumns()),
    );
    render(
      <ModulesContext.Provider value={{ plan: false, review: false, boardSummary: true, specify: true }}>
        <MemoryRouter>
          <UpstreamPage />
        </MemoryRouter>
      </ModulesContext.Provider>,
    );
    expect(await screen.findByText('Technical lead: Sam Reyes.')).toBeVisible();
    expect(screen.queryByText(/Designer:/)).not.toBeInTheDocument();
  });

  it('with the Specify module off, or with nothing in Being shaped, no names are asked for', async () => {
    const off = await start();
    expect(asked(off, '/api/shapes')).toEqual([]);
    expect(asked(off, '/api/shaped-ahead')).toEqual([]);
    expect(screen.queryByText(/Designer:/)).not.toBeInTheDocument();
  });

  it('says when a team has more slices shaped and not started than the limit: from the board’s own answer with Specify off', async () => {
    await start({ board: { ...sixColumns(), shaped: over('sales') } });
    expect(
      screen.getByText(
        '3 slices for sales are shaped and not started. More than 2 is shaping too far ahead: start one before shaping another.',
      ),
    ).toBeVisible();
  });

  it('and asked beside the board with Specify on, where it takes the notes of slices before Ready', async () => {
    const fetchMock = await start({ specify: true, ahead: over(null) });
    expect(
      await screen.findByText(
        '3 slices with no team are shaped and not started. More than 2 is shaping too far ahead: start one before shaping another.',
      ),
    ).toBeVisible();
    expect(asked(fetchMock, '/api/shaped-ahead')).toEqual(['/api/shaped-ahead']);
  });

  it('with nobody over the limit nothing is said', async () => {
    await start({ specify: true });
    await waitFor(() => expect(screen.getByText(/Designer:/)).toBeVisible());
    expect(screen.queryByText(/shaped and not started/)).not.toBeInTheDocument();
  });
});

describe('a spike and enabling work on the upstream board', () => {
  it('each chip says what it is, in words; a slice says nothing', async () => {
    const board = sixColumns();
    mockFetch(
      jsonResponse(200, {
        ...board,
        cards: [
          ...board.cards,
          {
            ...card('CLAIM-15', 'committed', { title: 'Can the photo store keep photos for seven years' }),
            kind: 'spike',
          },
          {
            ...card('CLAIM-16', 'proposed', { title: 'Move the emails to the shared service' }),
            kind: 'enabling',
          },
        ],
      }),
    );
    renderPage();
    await screen.findByRole('heading', { level: 2, name: 'Discovery' });
    expect(screen.getByRole('link', { name: /CLAIM-15/ })).toHaveTextContent('Spike');
    expect(screen.getByRole('link', { name: /CLAIM-16/ })).toHaveTextContent('Enabling work');
    expect(screen.getAllByText('Spike')).toHaveLength(1);
    expect(screen.getAllByText('Enabling work')).toHaveLength(1);
  });
});

describe('released and not decided, on the Released column', () => {
  const undecided = (teams: unknown[]) => ({
    team: null,
    generatedAt: '2026-11-28T09:00:00.000Z',
    teams,
    passed: [],
    more: 0,
    notRead: 0,
    notes: [],
  });
  const serve = (teams: unknown[], release = true) => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) =>
      String(input).startsWith('/api/learn/released')
        ? jsonResponse(200, {
            undecided: undecided(teams),
            due: { team: null, generatedAt: '2026-11-28T09:00:00.000Z', due: [], more: 0, notRead: 0 },
          })
        : jsonResponse(200, sixColumns()),
    );
    render(
      <ModulesContext.Provider value={{ plan: false, review: false, boardSummary: true, release }}>
        <MemoryRouter>
          <UpstreamPage />
        </MemoryRouter>
      </ModulesContext.Provider>,
    );
    return fetchMock;
  };

  it('says how many, split by the review date, counted for every team shown; read beside the board', async () => {
    const fetchMock = serve([
      { team: 'claims', notReached: 1, passed: 1, noDate: 0 },
      { team: 'sales', notReached: 0, passed: 1, noDate: 2 },
    ]);
    expect(
      await screen.findByText(
        'Released and not decided: 5 slices. 2 at or past the review date, 1 not yet at it, 2 with no review date.',
      ),
    ).toBeVisible();
    expect(
      fetchMock.mock.calls
        .map((call) => String(call[0]))
        // One call for everything the page shows of Learn: the server reads the released slices once.
        .filter((url) => url.startsWith('/api/learn')),
    ).toEqual(['/api/learn/released']);
  });

  it('says none when there is none, and asks nothing with the release module off', async () => {
    serve([]);
    expect(await screen.findByText('Released and not decided: none.')).toBeVisible();
    cleanup();
    const off = serve([], false);
    await screen.findByRole('heading', { level: 1, name: 'Upstream' });
    await screen.findAllByRole('heading', { level: 3 });
    expect(
      off.mock.calls.map((call) => String(call[0])).filter((url) => url.startsWith('/api/learn')),
    ).toEqual([]);
    expect(screen.queryByText(/Released and not decided/)).toBeNull();
  });
});

describe('due for review, on the Upstream page', () => {
  const due = (list: unknown[], more = 0) => ({
    team: null,
    generatedAt: '2026-11-28T09:00:00.000Z',
    due: list,
    more,
    notRead: 0,
  });
  const serve = (answer: unknown, release = true) => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) =>
      String(input).startsWith('/api/learn/released')
        ? jsonResponse(200, {
            undecided: {
              team: null,
              generatedAt: '2026-11-28T09:00:00.000Z',
              teams: [],
              passed: [],
              more: 0,
              notRead: 0,
              notes: [],
            },
            due: answer,
          })
        : jsonResponse(200, sixColumns()),
    );
    render(
      <ModulesContext.Provider value={{ plan: false, review: false, boardSummary: true, release }}>
        <MemoryRouter>
          <UpstreamPage />
        </MemoryRouter>
      </ModulesContext.Provider>,
    );
    return fetchMock;
  };

  it('lists the slices whose review date is today or past with no decision, oldest first, each with what it was expected to show', async () => {
    serve(
      due(
        [
          {
            key: 'QUOTE-1',
            title: 'Quote by postcode',
            team: 'sales',
            reviewOn: '2026-11-01',
            days: 27,
            lines: [{ expect: 'More quotes are finished.', number: '60%', measuredIn: 'Funnel report' }],
          },
          {
            key: 'QUOTE-6',
            title: 'Save a quote',
            team: 'sales',
            reviewOn: '2026-11-28',
            days: 0,
            lines: [{ expect: 'People come back to a saved quote.' }],
          },
        ],
        2,
      ),
    );
    const region = await screen.findByRole('region', { name: 'Due for review' });
    expect(
      within(region)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'QUOTE-1 Quote by postcode: the review date, 2026-11-01, passed 27 days ago. Expected: More quotes are finished. Number: 60%. Measured in: Funnel report.',
      'QUOTE-6 Save a quote: the review date, 2026-11-28, is today. Expected: People come back to a saved quote.',
    ]);
    expect(within(region).getByRole('link', { name: 'QUOTE-1' })).toHaveAttribute('href', '/slices/QUOTE-1');
    expect(within(region).getByText('And 2 more.')).toBeVisible();
    // The review dates as a calendar file, for a person to add to their own calendar.
    expect(
      within(region).getByRole('link', { name: 'Review dates as a calendar file (.ics)' }),
    ).toHaveAttribute('href', '/api/learn/reviews.ics');
    expect(
      within(region).getByText(
        'Rangefinder sends nothing by itself. The file has one all-day event for each slice, with no ticket keys and no people.',
      ),
    ).toBeVisible();
  });

  it('says so when nothing is due, and is not there with the release module off', async () => {
    serve(due([]));
    const region = await screen.findByRole('region', { name: 'Due for review' });
    expect(within(region).getByText('Nothing is due for review.')).toBeVisible();
    cleanup();
    serve(due([]), false);
    await screen.findAllByRole('heading', { level: 3 });
    expect(screen.queryByRole('region', { name: 'Due for review' })).toBeNull();
  });
});

describe('due for review says what it could not read', () => {
  it('says how many released slices could not be read and how many were not looked at', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) =>
      String(input).startsWith('/api/learn/released')
        ? jsonResponse(200, {
            undecided: {
              team: null,
              generatedAt: '2026-11-28T09:00:00.000Z',
              teams: [],
              passed: [],
              more: 0,
              notRead: 0,
              notes: [],
            },
            due: {
              team: null,
              generatedAt: '2026-11-28T09:00:00.000Z',
              due: [],
              more: 0,
              notRead: 3,
              unreadable: 1,
            },
          })
        : jsonResponse(200, sixColumns()),
    );
    render(
      <ModulesContext.Provider value={{ plan: false, review: false, boardSummary: true, release: true }}>
        <MemoryRouter>
          <UpstreamPage />
        </MemoryRouter>
      </ModulesContext.Provider>,
    );
    const region = await screen.findByRole('region', { name: 'Due for review' });
    expect(
      within(region).getByText(
        'The Learn notes of 1 released slice could not be read, so whether it is due is not known.',
      ),
    ).toBeVisible();
    expect(within(region).getByText('3 more released slices were not looked at.')).toBeVisible();
    // With something unknown, "nothing is due" is not said as if it were known.
    expect(within(region).queryByText('Nothing is due for review.')).toBeNull();
    expect(within(region).getByText('Nothing that could be read is due for review.')).toBeVisible();
  });
});
