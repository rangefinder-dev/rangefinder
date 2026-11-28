import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { refreshEverything } from './cache';
import { ModulesContext } from './modules';
import { quote } from './test/board-fixtures';
import { jsonResponse, mockFetch } from './test/fixtures';
import { card, rankedUpstream, sixColumns, upstream } from './test/upstream-fixtures';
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
  await screen.findByRole('heading', { level: 3, name: 'Make a claim' });
  return { ...view, fetchMock };
}
async function renderUpstreamAt(heading: string, body = upstream()) {
  mockFetch(jsonResponse(200, body));
  const view = renderPage();
  await screen.findByRole('heading', { level: 3, name: heading });
  return view;
}
const row = (name: RegExp | string) => {
  const section = screen.getByRole('heading', { level: 3, name }).closest('section');
  if (!section) throw new Error(`no row ${name}`);
  return section;
};
const hrefs = (list: HTMLElement) =>
  within(list)
    .getAllByRole('link')
    .map((a) => a.getAttribute('href'));

/** Makes the page believe it is on a phone. */
function narrow() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}
/** What the filter says it shows. The line that says the board's order is a status too. */
const shownSaid = () => document.querySelector('.board-shown');
const filterBy = (text: string) => userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), text);
const stored = (): Record<string, unknown> => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('the upstream board', () => {
  it('has one row per feature in key order, "No feature" last, from its own request', async () => {
    const { fetchMock } = await renderUpstream();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/upstream');
    expect(screen.getByRole('heading', { level: 1, name: 'Upstream' })).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Make a claim',
      'All out',
      'Get a quote and buy',
      'No feature',
    ]);
    await waitFor(() => expect(document.title).toBe('Upstream - Rangefinder'));
  });

  it('filters slices by key, title or feature, says how many match, leaves out rows with none, and remembers', async () => {
    const first = await renderUpstream();
    const all = screen.getAllByRole('heading', { level: 3 }).length;
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'quote');
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Get a quote and buy',
    ]);
    expect(shownSaid()).toHaveTextContent(/^Showing \d+ of \d+ slices$/);
    // The headings still count everything: the filter narrows what is drawn, never the counts.
    expect(all).toBeGreaterThan(1);
    expect(JSON.parse(localStorage.getItem('rangefinder.upstream-view') ?? '{}').filter).toBe('quote');
    first.unmount();
    await renderUpstreamAt('Get a quote and buy');
    expect(screen.getByRole('searchbox', { name: 'Filter' })).toHaveValue('quote');
  });

  it('says so when the filter matches nothing', async () => {
    await renderUpstream();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'zzzz');
    expect(screen.queryAllByRole('heading', { level: 3 })).toEqual([]);
    expect(screen.getByText('Nothing matches the filter')).toBeVisible();
  });

  it("heads exactly the book's six columns once, in order, each with its count; Released and Closed say their window", async () => {
    const { container } = await renderUpstream();
    const heads = [...container.querySelectorAll('.upstream-head')].map((head) => [
      head.querySelector('h2')?.textContent,
      head.querySelector('.board-count')?.textContent,
    ]);
    expect(heads).toEqual([
      ['Proposed', '1 slice'],
      ['Being shaped', '0 slices'],
      ['Committed', '1 slice'],
      ['In delivery', '7 slices'],
      ['Released, last 14 days', '2 slices'],
      ['Closed, last 14 days', '0 slices'],
    ]);
  });

  it('puts a slice at each upstream stage in its own column, and a closed one in Closed', async () => {
    const { container } = await renderUpstream(sixColumns());
    const counts = [...container.querySelectorAll('.upstream-head .board-count')].map((c) => c.textContent);
    expect(counts).toEqual(['2 slices', '1 slice', '2 slices', '7 slices', '2 slices', '1 slice']);
    const quote = within(row('Get a quote and buy'));
    expect(hrefs(quote.getByRole('list', { name: 'Proposed: Get a quote and buy' }))).toEqual([
      '/slices/RENEW-4',
    ]);
    expect(hrefs(quote.getByRole('list', { name: 'Being shaped: Get a quote and buy' }))).toEqual([
      '/slices/RENEW-3',
    ]);
    expect(hrefs(quote.getByRole('list', { name: 'Closed: Get a quote and buy' }))).toEqual([
      '/slices/QUOTE-7',
    ]);
    expect(hrefs(within(row('Make a claim')).getByRole('list', { name: 'Committed: Make a claim' }))).toEqual(
      ['/slices/CLAIM-20'],
    );
    // Backlog, where the tracker says no more than "not ready", is with what has been asked for.
    expect(hrefs(within(row('No feature')).getByRole('list', { name: 'Proposed: No feature' }))).toEqual([
      '/slices/OPS-7',
    ]);
    expect(
      screen.getByText(
        '4 features, 15 slices: 2 proposed, 1 being shaped, 2 committed, 7 in delivery, 2 released in the last 14 days, 1 closed in the last 14 days.',
      ),
    ).toBeVisible();
    expect(
      within(row('Get a quote and buy')).getByText(
        '5 slices: 1 proposed, 1 being shaped, 1 committed, 1 in delivery, 1 closed',
      ),
    ).toBeVisible();
  });

  it('Committed holds committed and ready, and only the chip at ready says which', async () => {
    await renderUpstream(sixColumns());
    expect(screen.getByRole('link', { name: /QUOTE-2 Pay monthly.*Ready/ })).toBeVisible();
    expect(screen.getByRole('link', { name: /CLAIM-20/ })).not.toHaveTextContent(/Committed|Ready/);
    expect(screen.getByRole('link', { name: /RENEW-4/ })).not.toHaveTextContent(/Proposed/);
    expect(screen.getByRole('link', { name: /OPS-7/ })).not.toHaveTextContent(/Backlog|Proposed/);
    expect(screen.getByRole('link', { name: /QUOTE-7/ })).not.toHaveTextContent(/Closed/);
  });

  it('says the window in the singular when it is one day', async () => {
    await renderUpstream({ ...upstream(), releasedWithinDays: 1 });
    expect(screen.getByRole('heading', { level: 2, name: 'Released, last 1 day' })).toBeVisible();
  });

  it('opens with how many slices there are and what they are, never "in flight"', async () => {
    await renderUpstream();
    expect(
      screen.getByText(
        '4 features, 11 slices: 1 proposed, 1 committed, 7 in delivery, 2 released in the last 14 days.',
      ),
    ).toBeVisible();
    expect(screen.queryByText(/in flight/)).not.toBeInTheDocument();
  });

  it('holds everything from in build to in release testing together in delivery, in key order, each chip saying which', async () => {
    await renderUpstream();
    const delivery = within(row('Make a claim')).getByRole('list', { name: 'In delivery: Make a claim' });
    expect(hrefs(delivery)).toEqual([
      '/slices/CLAIM-1',
      '/slices/CLAIM-3',
      '/slices/CLAIM-4',
      '/slices/CLAIM-5',
      '/slices/CLAIM-6',
      '/slices/CLAIM-10',
    ]);
    expect(
      within(delivery).getByRole('link', { name: /CLAIM-1 Claim with a photo.*In build/ }),
    ).toBeVisible();
    expect(within(delivery).getByRole('link', { name: /CLAIM-10 .*In review/ })).toBeVisible();
    expect(within(delivery).getByRole('link', { name: /CLAIM-3 .*In testing/ })).toBeVisible();
    expect(
      within(row('Get a quote and buy')).getByRole('link', { name: /QUOTE-4 .*Handover/ }),
    ).toBeVisible();
    expect(within(delivery).getByRole('link', { name: /CLAIM-4 .*Ready for release/ })).toBeVisible();
    expect(within(delivery).getByRole('link', { name: /CLAIM-6 .*In release testing/ })).toBeVisible();
    // Outside delivery the column already says the stage.
    expect(screen.getByRole('link', { name: /CLAIM-2/ })).not.toHaveTextContent(/Released/);
  });

  it("lays the rest of a feature's slices out under their columns, released ones included", async () => {
    await renderUpstream();
    const claims = within(row('Make a claim'));
    expect(hrefs(claims.getByRole('list', { name: 'Released: Make a claim' }))).toEqual(['/slices/CLAIM-2']);
    expect(
      hrefs(within(row('Get a quote and buy')).getByRole('list', { name: 'Committed: Get a quote and buy' })),
    ).toEqual(['/slices/QUOTE-2']);
    // A column the feature has nothing in has no list to read through.
    expect(claims.queryByRole('list', { name: /^Proposed/ })).not.toBeInTheDocument();
    expect(claims.queryByRole('list', { name: /^Closed/ })).not.toBeInTheDocument();
  });

  it('sums each feature up in words, left to right, with what is blocked', async () => {
    await renderUpstream();
    expect(
      within(row('Make a claim')).getByText('7 slices: 6 in delivery, 1 released, 1 blocked'),
    ).toBeVisible();
    expect(
      within(row('Get a quote and buy')).getByText('2 slices: 1 committed, 1 in delivery'),
    ).toBeVisible();
    expect(within(row('No feature')).getByText('1 slice: 1 proposed')).toBeVisible();
  });

  it('keeps the row of a feature whose every slice is released', async () => {
    await renderUpstream();
    const allOut = within(row('All out'));
    expect(allOut.getByText('1 slice: 1 released')).toBeVisible();
    expect(hrefs(allOut.getByRole('list', { name: 'Released: All out' }))).toEqual(['/slices/DONE-1']);
  });

  it('says blocked and not updated in words', async () => {
    await renderUpstream();
    expect(screen.getByRole('link', { name: /CLAIM-1 .*blocked/ })).toBeVisible();
    expect(screen.getByRole('link', { name: /CLAIM-5 .*not updated in 5 days/ })).toBeVisible();
    expect(screen.getByRole('link', { name: /CLAIM-3/ })).not.toHaveTextContent(/blocked|not updated/);
  });

  it('links a feature out to the tracker when it has an address, and not otherwise', async () => {
    await renderUpstream();
    expect(
      screen.getByRole('link', { name: 'Open Make a claim in the tracker (opens in a new tab)' }),
    ).toHaveAttribute('href', 'https://tracker.example/browse/CLAIM');
    expect(within(row('Get a quote and buy')).queryByRole('link', { name: /in the tracker/ })).toBeNull();
  });

  it('falls back to the key for a feature that could not be read', async () => {
    await renderUpstream({
      ...upstream(),
      cards: [...upstream().cards, card('RENEW-1', 'ready', { featureKey: 'RENEW', feature: null })],
    });
    expect(screen.getByRole('heading', { level: 3, name: 'RENEW' })).toBeVisible();
  });

  it('shows ticket text as text, whatever is in it', async () => {
    const { container } = await renderUpstream({
      ...upstream(),
      cards: [card('CLAIM-9', 'ready', { title: '<img src=x onerror=alert(1)> [x](javascript:alert(1))' })],
    });
    expect(screen.getByRole('link', { name: /CLAIM-9 <img src=x/ })).toBeVisible();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
  });

  describe('folding rows', () => {
    it('folds one row away, still saying what it holds, and remembers', async () => {
      const first = await renderUpstream();
      const fold = screen.getByRole('button', { name: 'Make a claim' });
      expect(fold).toHaveAttribute('aria-expanded', 'true');
      await userEvent.click(fold);
      expect(fold).toHaveAttribute('aria-expanded', 'false');
      expect(within(row('Make a claim')).queryByRole('list')).not.toBeInTheDocument();
      expect(within(row('Make a claim')).getByText(/^7 slices: 6 in delivery/)).toBeVisible();
      // The other rows are as they were.
      expect(within(row('All out')).getByRole('list', { name: 'Released: All out' })).toBeVisible();

      first.unmount();
      await renderUpstream();
      expect(screen.getByRole('button', { name: 'Make a claim' })).toHaveAttribute('aria-expanded', 'false');
      expect(screen.getByRole('button', { name: 'All out' })).toHaveAttribute('aria-expanded', 'true');
    });

    it('collapses and expands every row at once', async () => {
      await renderUpstream();
      await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
      for (const name of ['Make a claim', 'All out', 'Get a quote and buy', 'No feature']) {
        expect(screen.getByRole('button', { name })).toHaveAttribute('aria-expanded', 'false');
      }
      expect(screen.queryByRole('link', { name: /CLAIM-1/ })).not.toBeInTheDocument();
      // The column counts are of the board, not of what is unfolded.
      expect(screen.getByRole('heading', { level: 2, name: 'In delivery' })).toBeVisible();
      await userEvent.click(screen.getByRole('button', { name: 'Expand all' }));
      expect(screen.getByRole('button', { name: 'No feature' })).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('link', { name: /CLAIM-1 / })).toBeVisible();
    });

    it('folds from the keyboard', async () => {
      await renderUpstream();
      const fold = screen.getByRole('button', { name: 'All out' });
      fold.focus();
      await userEvent.keyboard('{Enter}');
      expect(fold).toHaveAttribute('aria-expanded', 'false');
    });
  });

  describe('hiding columns', () => {
    it('shows every column unless told otherwise; "Show proposed" hides Proposed and Being shaped, "Show released" Released and Closed, remembered', async () => {
      const first = await renderUpstream();
      expect(screen.queryByRole('checkbox', { name: 'Show backlog' })).not.toBeInTheDocument();
      const backlog = screen.getByRole('checkbox', { name: 'Show proposed' });
      const released = screen.getByRole('checkbox', { name: 'Show released' });
      expect(backlog).toBeChecked();
      expect(released).toBeChecked();

      await userEvent.click(backlog);
      expect(screen.queryByRole('heading', { level: 2, name: 'Proposed' })).not.toBeInTheDocument();
      expect(screen.queryByRole('heading', { level: 2, name: 'Being shaped' })).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 2, name: 'Committed' })).toBeVisible();
      expect(screen.queryByRole('link', { name: /OPS-7/ })).not.toBeInTheDocument();
      // The row is still there, and still says what it holds.
      expect(within(row('No feature')).getByText('1 slice: 1 proposed')).toBeVisible();

      await userEvent.click(released);
      expect(screen.queryByRole('heading', { level: 2, name: /^Released/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('heading', { level: 2, name: /^Closed/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('link', { name: /DONE-1/ })).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { level: 3, name: 'All out' })).toBeVisible();

      first.unmount();
      await renderUpstream();
      expect(screen.getByRole('checkbox', { name: 'Show proposed' })).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Show released' })).not.toBeChecked();
      expect(screen.getByRole('heading', { level: 2, name: 'In delivery' })).toBeVisible();
      expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
        'Committed',
        'In delivery',
      ]);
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
      await renderUpstream();
      expect(screen.getByRole('checkbox', { name: 'Show proposed' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Show released' })).toBeChecked();
      expect(screen.getByRole('button', { name: 'Make a claim' })).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(6);
    });

    it('keeps the settings that are sound when one is not', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ showProposed: false, collapsed: 'CLAIM' }));
      await renderUpstream();
      expect(screen.getByRole('checkbox', { name: 'Show proposed' })).not.toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Show released' })).toBeChecked();
    });

    it('works where nothing can be stored', async () => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = () => {
        throw new Error('denied');
      };
      try {
        await renderUpstream();
        await userEvent.click(screen.getByRole('button', { name: 'Make a claim' }));
        expect(screen.getByRole('button', { name: 'Make a claim' })).toHaveAttribute(
          'aria-expanded',
          'false',
        );
      } finally {
        Storage.prototype.setItem = setItem;
      }
    });
  });

  it('gives each cell its stage as a sub-heading, for when the rows stack', async () => {
    await renderUpstream();
    expect(
      within(row('Make a claim'))
        .getAllByRole('heading', { level: 4 })
        .map((h) => h.textContent),
    ).toEqual(['In delivery', 'Released, last 14 days']);
  });

  it('reaches every chip from the keyboard', async () => {
    await renderUpstream();
    const wanted = screen.getByRole('link', { name: /OPS-7/ });
    for (let i = 0; i < 60 && document.activeElement !== wanted; i += 1) await userEvent.tab();
    expect(document.activeElement).toBe(wanted);
  });

  it('carries no pass or fail colouring', async () => {
    const { container } = await renderUpstream();
    const classes = [...container.querySelectorAll('[class]')].map((el) => el.getAttribute('class'));
    expect(classes.join(' ')).not.toMatch(/pass|fail|success|danger|error|green|red\b|good|bad/);
  });

  it('says it is read-only, and no longer that rank is not read', async () => {
    await renderUpstream();
    expect(screen.getByText(/read-only/i)).toHaveTextContent(/nothing on this page moves a ticket/i);
    expect(document.body).not.toHaveTextContent(/rank is not read/i);
  });

  it('shows what the tracker hid or cut short', async () => {
    await renderUpstream({
      ...upstream(),
      problems: [{ code: 'too_many_released', message: 'Only the 50 most recent are shown.' }],
    });
    expect(screen.getByText('Only the 50 most recent are shown.')).toBeVisible();
  });

  it('says so when there is nothing, and still shows what the tracker hid', async () => {
    mockFetch(
      jsonResponse(200, {
        ...upstream(),
        cards: [],
        problems: [{ code: 'unmapped_status', message: '2 slices are hidden.' }],
      }),
    );
    renderPage();
    expect(
      await screen.findByText('No slices in flight, and none released in the last 14 days'),
    ).toBeVisible();
    expect(screen.getByText('2 slices are hidden.')).toBeVisible();
  });

  it('fails on its own, with a Retry that asks again', async () => {
    mockFetch(jsonResponse(502, { error: 'tracker_unavailable' }), jsonResponse(200, upstream()));
    renderPage();
    expect(await screen.findByText('The tracker could not be reached')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { level: 3, name: 'Make a claim' })).toBeVisible();
  });

  it('says the module is switched off, with no retry', async () => {
    mockFetch(jsonResponse(404, { error: 'not_found' }));
    renderPage();
    expect(await screen.findByText('The boards are not switched on for this deployment.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('refuses an answer that is not the shape it expects, says why, and offers Retry', async () => {
    mockFetch(jsonResponse(200, { ...upstream(), releasedWithinDays: 4000 }), jsonResponse(200, upstream()));
    renderPage();
    expect(
      await screen.findByText('The page and the server are different versions: rebuild, restart and reload'),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { level: 3, name: 'Make a claim' })).toBeVisible();
  });

  it('does not say the boards are off when the app says they are on and the server has no such board', async () => {
    mockFetch(jsonResponse(404, { error: 'not_found' }), jsonResponse(200, upstream()));
    render(
      <ModulesContext.Provider value={{ plan: false, review: false, boardSummary: true }}>
        <MemoryRouter>
          <UpstreamPage />
        </MemoryRouter>
      </ModulesContext.Provider>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /page and the server are different versions.*reload/i,
    );
    expect(screen.queryByText(/not switched on/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { level: 3, name: 'Make a claim' })).toBeVisible();
  });
});

describe('the order of commitment', () => {
  const rowNames = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
  const keysIn = (rowName: string, cell: string) =>
    within(within(row(rowName)).getByRole('list', { name: `${cell}: ${rowName}` }))
      .getAllByRole('link')
      .map((a) => a.querySelector('.board-key')?.textContent);
  const order = () => screen.getByRole('group', { name: 'Order' });
  const orderSaid = () => document.querySelector('.upstream-order')?.textContent;

  describe('the Committed column says which slice is first, and only where that is known', () => {
    const LINE = 'Committed is worked in rank order. The slice marked Next is first.';
    const UNRANKED = 'Some committed slices have no rank, so the order of work is not known here.';
    const headNotes = () =>
      [...document.querySelectorAll('.upstream-head')].map((head) => [
        head.querySelector('h2')?.textContent,
        head.querySelector('.upstream-head-note')?.textContent ?? null,
      ]);
    /** The keys of the chips marked Next. */
    const marked = () =>
      [...document.querySelectorAll('.upstream-chip-next')].map(
        (mark) => mark.closest('li')?.querySelector('.board-key')?.textContent,
      );
    /**
     * Feature A (Make a claim) comes first, for a slice in build that outranks everything, and
     * its committed slice ranks below feature B's: the top Committed chip on the page is not the
     * one that is next.
     */
    const twoFeatures = (over: { claim20?: string | null; quote2?: string | null } = {}) => ({
      ...upstream(),
      cards: [
        card('CLAIM-1', 'in-build', { title: 'Claim with a photo', rank: '0|a:' }),
        card('CLAIM-20', 'committed', {
          title: 'Photos of the damage',
          rank: over.claim20 === undefined ? '0|x:' : over.claim20,
        }),
        card('QUOTE-2', 'ready', {
          featureKey: 'QUOTE',
          feature: quote,
          title: 'Pay monthly',
          rank: over.quote2 === undefined ? '0|c:' : over.quote2,
        }),
      ],
    });

    it('marks the one best-ranked Committed slice Next, though another feature’s Committed slice is higher on the page', async () => {
      await renderUpstreamAt('Make a claim', twoFeatures());
      // Feature A's row is first, so its committed slice is the top one in the column.
      expect(rowNames()).toEqual(['Make a claim', 'Get a quote and buy']);
      expect(keysIn('Make a claim', 'Committed')).toEqual(['CLAIM-20']);
      // And it is feature B's that is next.
      expect(marked()).toEqual(['QUOTE-2']);
      expect(document.querySelector('.upstream-chip-next')?.textContent).toBe('Next');
      expect(headNotes()).toEqual([
        ['Proposed', null],
        ['Being shaped', null],
        ['Committed', LINE],
        ['In delivery', null],
        ['Released, last 14 days', null],
        ['Closed, last 14 days', null],
      ]);
      expect(screen.queryByText(/top is next/i)).toBeNull();
    });

    it('in key order says nothing and marks nothing; back in rank order it says it again', async () => {
      await renderUpstreamAt('Make a claim', twoFeatures());
      await userEvent.click(within(order()).getByRole('radio', { name: 'Key' }));
      expect(marked()).toEqual([]);
      expect(headNotes().every(([, note]) => note === null)).toBe(true);
      await userEvent.click(within(order()).getByRole('radio', { name: 'Rank' }));
      expect(marked()).toEqual(['QUOTE-2']);
      expect(screen.getByText(LINE)).toBeVisible();
    });

    it('with a Committed slice that has no rank, marks nothing and says the order of work is not known', async () => {
      await renderUpstreamAt('Make a claim', twoFeatures({ claim20: null }));
      expect(orderSaid()).toMatch(/^In the tracker's rank order/);
      expect(marked()).toEqual([]);
      expect(screen.queryByText(LINE)).toBeNull();
      expect(headNotes().find(([name]) => name === 'Committed')?.[1]).toBe(UNRANKED);
    });

    it('with no Committed slice, says nothing and marks nothing', async () => {
      const board = twoFeatures();
      await renderUpstreamAt('Make a claim', { ...board, cards: board.cards.slice(0, 1) });
      expect(orderSaid()).toBe("In the tracker's rank order");
      expect(marked()).toEqual([]);
      expect(headNotes().every(([, note]) => note === null)).toBe(true);
    });

    it('when the tracker gave no rank at all, says nothing and marks nothing', async () => {
      await renderUpstream();
      expect(marked()).toEqual([]);
      expect(headNotes().every(([, note]) => note === null)).toBe(true);
      expect(screen.queryByText(UNRANKED)).toBeNull();
    });

    it('with the Next slice left out by the filter, the line is not said: there is no slice marked to point at', async () => {
      await renderUpstreamAt('Make a claim', twoFeatures());
      await filterBy('damage');
      expect(marked()).toEqual([]);
      expect(screen.queryByText(LINE)).toBeNull();
    });

    it('on a phone the line is under the counts, and the chip is marked the same', async () => {
      narrow();
      mockFetch(jsonResponse(200, twoFeatures()));
      renderPage();
      await screen.findByRole('list', { name: 'Slices in each column' });
      expect(document.querySelector('.upstream-heads')).toBeNull();
      expect(screen.getByText(LINE)).toBeVisible();
      expect(marked()).toEqual(['QUOTE-2']);
    });

    it('on a phone with an unranked Committed slice, the same words say the order is not known', async () => {
      narrow();
      mockFetch(jsonResponse(200, twoFeatures({ quote2: null })));
      renderPage();
      await screen.findByRole('list', { name: 'Slices in each column' });
      expect(screen.getByText(UNRANKED)).toBeVisible();
      expect(marked()).toEqual([]);
    });
  });

  describe('when the tracker gave no rank', () => {
    it('is in key order, says so and why, and offers no choice of order', async () => {
      await renderUpstream();
      expect(orderSaid()).toBe('In key order: the tracker gave no rank');
      expect(screen.queryByRole('group', { name: 'Order' })).toBeNull();
      expect(screen.queryByRole('radio')).toBeNull();
      expect(rowNames()).toEqual(['Make a claim', 'All out', 'Get a quote and buy', 'No feature']);
      expect(keysIn('Make a claim', 'In delivery')).toEqual([
        'CLAIM-1',
        'CLAIM-3',
        'CLAIM-4',
        'CLAIM-5',
        'CLAIM-6',
        'CLAIM-10',
      ]);
      expect(screen.getByText(/read-only/i)).toHaveTextContent(
        /key order, which is not an order of priority/,
      );
    });

    it('a remembered choice of rank order changes nothing', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ order: 'rank' }));
      await renderUpstream();
      expect(orderSaid()).toBe('In key order: the tracker gave no rank');
      expect(rowNames()).toEqual(['Make a claim', 'All out', 'Get a quote and buy', 'No feature']);
    });
  });

  describe('when slices have a rank', () => {
    it("says it is in the tracker's rank order, and how many slices have no rank to be ordered by", async () => {
      await renderUpstreamAt('Make a claim', rankedUpstream());
      // CLAIM-10, CLAIM-4 and CLAIM-6 have none.
      expect(orderSaid()).toBe("In the tracker's rank order. 3 slices have no rank and come last");
      expect(screen.getByText(/read-only/i)).toHaveTextContent(
        /features are in the order of their highest-ranked slice that is not yet released/i,
      );
    });

    const allRankedBut = (unranked: readonly string[]) => {
      const board = rankedUpstream();
      board.cards.forEach((c, i) => {
        c.rank = unranked.includes(c.key) ? null : (c.rank ?? `0|x${i}:`);
      });
      return board;
    };

    it('says nothing of slices with no rank when every slice has one', async () => {
      await renderUpstreamAt('Make a claim', allRankedBut([]));
      expect(orderSaid()).toBe("In the tracker's rank order");
    });

    it('says "1 slice has no rank" of one', async () => {
      await renderUpstreamAt('Make a claim', allRankedBut(['CLAIM-10']));
      expect(orderSaid()).toBe("In the tracker's rank order. 1 slice has no rank and comes last");
    });

    it('counts the slices with no rank among those shown: not in a hidden column, not left out by the filter', async () => {
      const board = rankedUpstream();
      board.cards.push(card('CLAIM-8', 'backlog', { title: 'Not yet looked at' }));
      await renderUpstreamAt('Make a claim', board);
      expect(orderSaid()).toBe("In the tracker's rank order. 4 slices have no rank and come last");
      await userEvent.click(screen.getByRole('checkbox', { name: 'Show proposed' }));
      expect(orderSaid()).toBe("In the tracker's rank order. 3 slices have no rank and come last");
      await filterBy('phone');
      expect(orderSaid()).toBe("In the tracker's rank order. 1 slice has no rank and comes last");
      await userEvent.click(within(order()).getByRole('radio', { name: 'Key' }));
      expect(orderSaid()).toBe('In key order');
    });

    it('announces the order: the line is a status, so a change of order is read out', async () => {
      await renderUpstreamAt('Make a claim', rankedUpstream());
      const said = document.querySelector('.upstream-order');
      expect(said).toHaveAttribute('role', 'status');
      await userEvent.click(within(order()).getByRole('radio', { name: 'Key' }));
      // The same element, with new words: that is what a status announces.
      expect(document.querySelector('.upstream-order')).toBe(said);
      expect(said).toHaveTextContent('In key order');
    });

    it('orders the features by the slices in the columns shown: a hidden backlog slice lifts no feature', async () => {
      const board = rankedUpstream();
      // The best rank of any feature's slice in flight, and it is in the backlog.
      board.cards.push(card('CLAIM-8', 'backlog', { title: 'Not yet looked at', rank: '0|b:' }));
      await renderUpstreamAt('Make a claim', board);
      expect(rowNames()).toEqual(['Make a claim', 'Get a quote and buy', 'All out', 'No feature']);
      await userEvent.click(screen.getByRole('checkbox', { name: 'Show proposed' }));
      // With the backlog hidden, CLAIM's best slice on the page is CLAIM-5, below QUOTE-2.
      expect(rowNames()).toEqual(['Get a quote and buy', 'Make a claim', 'All out', 'No feature']);
      expect(screen.getByText(/read-only/i)).toHaveTextContent(/in a column that is shown/i);
      await userEvent.click(screen.getByRole('checkbox', { name: 'Show proposed' }));
      expect(rowNames()).toEqual(['Make a claim', 'Get a quote and buy', 'All out', 'No feature']);
    });

    it('a filter does not reorder the features: only hiding a column does', async () => {
      const board = rankedUpstream();
      board.cards.push(card('CLAIM-8', 'backlog', { title: 'Not yet looked at', rank: '0|b:' }));
      await renderUpstreamAt('Make a claim', board);
      // Matches QUOTE's slices and CLAIM-1 only: CLAIM is still first, for its backlog slice in a column shown.
      await filterBy('p');
      expect(rowNames().slice(0, 2)).toEqual(['Make a claim', 'Get a quote and buy']);
    });

    it('orders the features by their best slice not yet released; those with none after, by key; "No feature" last', async () => {
      await renderUpstreamAt('Make a claim', rankedUpstream());
      // QUOTE-2 outranks every CLAIM slice in flight. DONE's only slice is out, however high its rank.
      // OPS-7 has the best rank on the board and no feature: that row stays last.
      expect(rowNames()).toEqual(['Get a quote and buy', 'Make a claim', 'All out', 'No feature']);
    });

    it('a released slice does not lift its feature, whatever its rank', async () => {
      const board = rankedUpstream();
      const out = board.cards.find((c) => c.key === 'CLAIM-2');
      if (out) out.rank = '0|1:';
      await renderUpstreamAt('Make a claim', board);
      expect(rowNames()).toEqual(['Get a quote and buy', 'Make a claim', 'All out', 'No feature']);
    });

    it('features with nothing ranked in flight come after, in key order', async () => {
      const board = rankedUpstream();
      for (const c of board.cards) if (c.featureKey === 'CLAIM') c.rank = null;
      await renderUpstreamAt('Make a claim', board);
      expect(rowNames()).toEqual(['Get a quote and buy', 'Make a claim', 'All out', 'No feature']);
    });

    it('puts the chips of a cell in rank order, those with no rank last and by key', async () => {
      const board = rankedUpstream();
      board.cards.push({
        ...(board.cards.find((c) => c.key === 'CLAIM-10') ?? board.cards[0]),
        key: 'CLAIM-9',
      } as never);
      await renderUpstreamAt('Make a claim', board);
      expect(keysIn('Make a claim', 'In delivery')).toEqual([
        'CLAIM-5',
        'CLAIM-3',
        'CLAIM-1',
        'CLAIM-4',
        'CLAIM-6',
        'CLAIM-9',
        'CLAIM-10',
      ]);
      expect(keysIn('Get a quote and buy', 'In delivery')).toEqual(['QUOTE-4']);
    });

    it('compares ranks as plain strings, not as a locale would', async () => {
      const board = rankedUpstream();
      const set = (key: string, rank: string) => {
        const found = board.cards.find((c) => c.key === key);
        if (found) found.rank = rank;
      };
      // By code unit a capital comes before any small letter, and "10" before "9".
      set('CLAIM-1', '0|b:');
      set('CLAIM-3', '0|B:');
      set('CLAIM-5', '0|a:');
      await renderUpstreamAt('Make a claim', board);
      expect(keysIn('Make a claim', 'In delivery')).toEqual([
        'CLAIM-3',
        'CLAIM-5',
        'CLAIM-1',
        'CLAIM-4',
        'CLAIM-6',
        'CLAIM-10',
      ]);
    });

    it('offers the order as a choice, Rank first and chosen', async () => {
      await renderUpstreamAt('Make a claim', rankedUpstream());
      const radios = within(order()).getAllByRole('radio');
      expect(radios.map((radio) => radio.closest('label')?.textContent)).toEqual(['Rank', 'Key']);
      expect(within(order()).getByRole('radio', { name: 'Rank' })).toBeChecked();
      expect(within(order()).getByRole('radio', { name: 'Key' })).not.toBeChecked();
    });

    it('goes back to key order when asked, says so, and remembers', async () => {
      const first = await renderUpstreamAt('Make a claim', rankedUpstream());
      await userEvent.click(within(order()).getByRole('radio', { name: 'Key' }));
      expect(orderSaid()).toBe('In key order');
      expect(rowNames()).toEqual(['Make a claim', 'All out', 'Get a quote and buy', 'No feature']);
      expect(keysIn('Make a claim', 'In delivery')).toEqual([
        'CLAIM-1',
        'CLAIM-3',
        'CLAIM-4',
        'CLAIM-5',
        'CLAIM-6',
        'CLAIM-10',
      ]);
      expect(stored().order).toBe('key');
      first.unmount();

      await renderUpstreamAt('Make a claim', rankedUpstream());
      expect(within(order()).getByRole('radio', { name: 'Key' })).toBeChecked();
      expect(orderSaid()).toBe('In key order');
      await userEvent.click(within(order()).getByRole('radio', { name: 'Rank' }));
      expect(orderSaid()).toBe("In the tracker's rank order. 3 slices have no rank and come last");
      expect(rowNames()).toEqual(['Get a quote and buy', 'Make a claim', 'All out', 'No feature']);
      expect(stored().order).toBe('rank');
    });

    it('a remembered order that is none it knows is rank order, and the rest of the view is kept', async () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ order: 'updated', showProposed: false }));
      await renderUpstreamAt('Make a claim', rankedUpstream());
      expect(within(order()).getByRole('radio', { name: 'Rank' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Show proposed' })).not.toBeChecked();
    });

    it('keeps the order under a filter and on a phone', async () => {
      narrow();
      mockFetch(jsonResponse(200, rankedUpstream()));
      renderPage();
      await screen.findByRole('heading', { level: 2, name: 'Make a claim' });
      expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
        'Get a quote and buy',
        'Make a claim',
        'All out',
        'No feature',
      ]);
      await filterBy('claim');
      const list = within(row2('Make a claim')).getByRole('list', { name: 'In delivery: Make a claim' });
      expect(hrefs(list)).toEqual([
        '/slices/CLAIM-5',
        '/slices/CLAIM-3',
        '/slices/CLAIM-1',
        '/slices/CLAIM-4',
        '/slices/CLAIM-6',
        '/slices/CLAIM-10',
      ]);
    });
  });
});

const row2 = (name: string) => {
  const section = screen.getByRole('heading', { level: 2, name }).closest('section');
  if (!section) throw new Error(`no row ${name}`);
  return section;
};

describe('the upstream board, filtered', () => {
  it('filters what is in the columns shown: a hidden column is neither matched nor counted', async () => {
    await renderUpstream();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show released' }));
    await filterBy('make a claim');
    // Seven slices of the feature, one of them released and so not on the page; two released of eleven.
    expect(shownSaid()).toHaveTextContent('Showing 6 of 9 slices');
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Make a claim']);
  });

  it('leaves out a row whose only match is in a hidden column, and says nothing matches when none is left', async () => {
    await renderUpstream();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show proposed' }));
    // Only OPS-7 is about the export, and it is in the backlog.
    await filterBy('export');
    expect(screen.queryAllByRole('heading', { level: 3 })).toEqual([]);
    expect(screen.getByText('Nothing matches the filter')).toBeVisible();
    expect(shownSaid()).toHaveTextContent('Showing 0 of 10 slices');
  });

  it('keeps the summary of the whole feature and says how many of its slices match', async () => {
    await renderUpstream();
    await filterBy('photo');
    const claim = row('Make a claim');
    expect(within(claim).getByText(/^7 slices: 6 in delivery, 1 released, 1 blocked/)).toBeVisible();
    expect(within(claim).getByText('1 of 7 slices matches the filter')).toBeVisible();
    expect(hrefs(within(claim).getByRole('list', { name: 'In delivery: Make a claim' }))).toEqual([
      '/slices/CLAIM-1',
    ]);
  });

  it('says how many match of those in the columns shown when a column is hidden', async () => {
    await renderUpstream();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show released' }));
    await filterBy('claim s');
    // "Claim status" matches; the feature has seven slices, six of them in the columns shown.
    expect(
      within(row('Make a claim')).getByText('1 of the 6 slices in the columns shown matches the filter'),
    ).toBeVisible();
  });

  it('says nothing about matching when there is no filter', async () => {
    await renderUpstream();
    expect(screen.queryByText(/match/)).not.toBeInTheDocument();
  });

  it('Collapse all under a filter folds every row, and opens none that the filter left out', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ collapsed: ['DONE'] }));
    await renderUpstream();
    // What an older version kept, a plain list, is still read.
    expect(screen.getByRole('button', { name: 'All out' })).toHaveAttribute('aria-expanded', 'false');
    const filter = screen.getByRole('searchbox', { name: 'Filter' });
    await userEvent.type(filter, 'quote');
    await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    await userEvent.clear(filter);
    for (const name of ['Make a claim', 'All out', 'Get a quote and buy', 'No feature']) {
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-expanded', 'false');
    }
    // "All", not a list of the rows that were in view: nothing to cap, however many there are.
    expect(stored().collapsed).toEqual({ all: true, except: [] });
    await userEvent.click(screen.getByRole('button', { name: 'Make a claim' }));
    expect(stored().collapsed).toEqual({ all: true, except: ['CLAIM'] });
    expect(screen.getByRole('button', { name: 'All out' })).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('a very long cell on the upstream board', () => {
  const long = () => ({
    ...upstream(),
    cards: Array.from({ length: 30 }, (_, i) => card(`CLAIM-${i + 1}`, 'ready', { title: `Slice ${i + 1}` })),
  });

  it('shows the first twenty chips and a button for the rest, which is not remembered', async () => {
    const first = await renderUpstream(long());
    const cell = () => screen.getByRole('list', { name: 'Committed: Make a claim' });
    expect(within(cell()).getAllByRole('link')).toHaveLength(20);
    expect(hrefs(cell()).at(-1)).toBe('/slices/CLAIM-20');
    const more = screen.getByRole('button', { name: 'Show 10 more in Committed: Make a claim' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(more);
    expect(within(cell()).getAllByRole('link')).toHaveLength(30);
    // The same button stays, so the keyboard is not left nowhere, and puts the rest away again.
    const fewer = screen.getByRole('button', { name: 'Show first 20 only in Committed: Make a claim' });
    expect(fewer).toHaveAttribute('aria-expanded', 'true');
    expect(document.activeElement).toBe(fewer);
    expect(localStorage.getItem(STORAGE_KEY)).not.toMatch(/more|shown|CLAIM-2/);

    first.unmount();
    await renderUpstream(long());
    expect(within(cell()).getAllByRole('link')).toHaveLength(20);
  });

  it('has no such button on a cell of twenty or fewer', async () => {
    await renderUpstream({ ...long(), cards: long().cards.slice(0, 20) });
    expect(
      within(screen.getByRole('list', { name: 'Committed: Make a claim' })).getAllByRole('link'),
    ).toHaveLength(20);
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

describe('the upstream board on a phone', () => {
  it('keeps the headings in order: features under the page, stages under each feature', async () => {
    narrow();
    mockFetch(jsonResponse(200, upstream()));
    renderPage();
    await screen.findByRole('heading', { level: 2, name: 'Make a claim' });
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Make a claim',
      'All out',
      'Get a quote and buy',
      'No feature',
    ]);
    const claim = screen.getByRole('heading', { level: 2, name: 'Make a claim' }).closest('section');
    expect(
      within(claim as HTMLElement)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(['In delivery', 'Released, last 14 days']);
    expect(screen.queryAllByRole('heading', { level: 4 })).toEqual([]);
  });

  it('lists how many slices each column holds under the opening line', async () => {
    narrow();
    mockFetch(jsonResponse(200, upstream()));
    renderPage();
    const counts = await screen.findByRole('list', { name: 'Slices in each column' });
    expect(
      within(counts)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([
      'Proposed: 1 slice',
      'Being shaped: 0 slices',
      'Committed: 1 slice',
      'In delivery: 7 slices',
      'Released, last 14 days: 2 slices',
      'Closed, last 14 days: 0 slices',
    ]);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show proposed' }));
    expect(within(counts).queryByText(/^Proposed/)).not.toBeInTheDocument();
    expect(within(counts).queryByText(/^Being shaped/)).not.toBeInTheDocument();
    expect(within(counts).getByText(/^Committed/)).toBeVisible();
  });

  it('has no such list on a wide screen, where the column headings say it', async () => {
    await renderUpstream();
    expect(screen.queryByRole('list', { name: 'Slices in each column' })).not.toBeInTheDocument();
  });
});

describe('the upstream board: asking again', () => {
  it('reads the board again once on Refresh, keeping it in view meanwhile', async () => {
    const fetchMock = mockFetch(
      jsonResponse(200, upstream()),
      jsonResponse(200, { ...upstream(), cards: upstream().cards.slice(0, 3) }),
    );
    renderPage();
    await screen.findByRole('heading', { level: 3, name: 'Make a claim' });
    act(() => refreshEverything());
    // What was shown stays until the new answer is in: nothing says "Loading".
    expect(screen.getByRole('heading', { level: 3, name: 'Make a claim' })).toBeVisible();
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
    expect(screen.getByRole('heading', { level: 3, name: 'Make a claim' })).toBeVisible();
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
    await screen.findByRole('heading', { level: 3, name: 'Make a claim' });
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toContain('/api/upstream?team=claims');
  });
});

describe('the limit on In delivery', () => {
  const limited = (count: number, limit: number | null, state: 'under' | 'at' | 'over') => ({
    ...upstream(),
    inDelivery: { count, limit, state },
  });
  const count = () =>
    screen
      .getByRole('heading', { level: 2, name: 'In delivery' })
      .closest('.upstream-head')
      ?.querySelector('.board-count');
  const overLine = () => screen.queryByText(/In delivery is over its limit/);

  it('says nothing without a limit: the heading counts the slices, and no line is added', async () => {
    await renderUpstream();
    expect(count()).toHaveTextContent(/^7 slices$/);
    expect(count()).not.toHaveClass('board-count-warn');
    expect(overLine()).not.toBeInTheDocument();
    expect(screen.queryByText(/limit/)).not.toBeInTheDocument();
  });

  it('over the limit, the heading says so in words and a line under the opening line says the rule', async () => {
    await renderUpstream(limited(7, 4, 'over'));
    expect(count()).toHaveTextContent(/^7 of 4 slices, over limit$/);
    expect(count()).toHaveClass('board-count-warn');
    const line = screen.getByText(
      'In delivery is over its limit of 4: something leaves before something new starts.',
    );
    expect(line).toBeVisible();
    // Straight under the line the board opens with.
    expect(line.previousElementSibling).toHaveClass('board-lede');
  });

  it('at the limit, the heading says so and there is no line: nothing is over yet', async () => {
    await renderUpstream(limited(7, 7, 'at'));
    expect(count()).toHaveTextContent(/^7 of 7 slices, at limit$/);
    expect(count()).toHaveClass('board-count-warn');
    expect(overLine()).not.toBeInTheDocument();
  });

  it('under the limit, the heading gives the count against it and no more', async () => {
    await renderUpstream(limited(7, 9, 'under'));
    expect(count()).toHaveTextContent(/^7 of 9 slices$/);
    expect(count()).not.toHaveClass('board-count-warn');
    expect(overLine()).not.toBeInTheDocument();
  });

  it('says "1 slice" of a limit of one', async () => {
    await renderUpstream(limited(7, 1, 'over'));
    expect(count()).toHaveTextContent(/^7 of 1 slice, over limit$/);
  });

  it("the count is the server's, of the team shown: a filter and hidden columns do not change it", async () => {
    // The server counted nine; the page was given seven of them.
    await renderUpstream(limited(9, 4, 'over'));
    await filterBy('zzzz');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show proposed' }));
    expect(count()).toHaveTextContent(/^9 of 4 slices, over limit$/);
    expect(overLine()).toBeVisible();
  });

  it('on a phone the list of counts says it, and the line is there too', async () => {
    narrow();
    mockFetch(jsonResponse(200, limited(7, 4, 'over')));
    renderPage();
    const counts = await screen.findByRole('list', { name: 'Slices in each column' });
    expect(within(counts).getByText('In delivery: 7 of 4 slices, over limit')).toBeVisible();
    expect(overLine()).toBeVisible();
  });

  it('refuses an answer that does not say how many slices are in delivery', async () => {
    const { inDelivery: _gone, ...old } = upstream();
    mockFetch(jsonResponse(200, old));
    renderPage();
    expect(await screen.findByRole('alert')).toBeVisible();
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
    await screen.findByRole('heading', { level: 3, name: 'Make a claim' });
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
    await screen.findByRole('heading', { level: 3, name: 'Make a claim' });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show why each is here' }));
    expect(await screen.findByText('Why each slice is here could not be read just now.')).toBeVisible();
    expect(screen.getByRole('heading', { level: 3, name: 'Make a claim' })).toBeVisible();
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
    await screen.findByRole('heading', { level: 3, name: 'Make a claim' });
    return fetchMock;
  };
  const asked = (fetchMock: Awaited<ReturnType<typeof start>>, path: string) =>
    fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.startsWith(path));

  it('a slice in Being shaped says who its designer and its technical lead are, read beside the board for those slices only', async () => {
    const fetchMock = await start({ specify: true });
    expect(await screen.findByText('Designer: Dee Okafor. Technical lead: Sam Reyes.')).toBeVisible();
    expect(asked(fetchMock, '/api/shapes')).toEqual(['/api/shapes?keys=RENEW-3']);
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
    await screen.findByRole('heading', { level: 3, name: 'Make a claim' });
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
