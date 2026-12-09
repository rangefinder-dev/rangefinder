import {
  ROADMAP_BARE_NOUN,
  ROADMAP_NEEDED_BY_NOTE,
  ROADMAP_SHARE_LINE,
  type RoadmapResponse,
} from '@rangefinder-dev/core/model';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { forgetEverything } from './cache';
import { ModulesContext } from './modules';
import { RoadmapPage } from './RoadmapPage';
import { jsonResponse, mockFetch } from './test/fixtures';

const evil = '<img src=x onerror=alert(1)>';
const roadmap = (more: Partial<RoadmapResponse> = {}): RoadmapResponse => ({
  drawnAt: '2026-11-26T03:04:00.000Z',
  team: null,
  order: { by: 'rank', note: null },
  now: {
    slices: [
      {
        key: 'QUOTE-5',
        title: `Save a quote ${evil}`,
        url: null,
        feature: { key: 'QUOTE', title: 'Get a quote and buy' },
        ranked: true,
        forecast: { likelyBy: '2026-12-13', safelyBy: '2027-01-10' },
        ofFeature: { released: 2, total: 5 },
      },
      {
        key: 'CLAIM-4',
        title: 'Confirm a claim by email',
        url: null,
        feature: { key: 'CLAIM', title: 'Make a claim' },
        ranked: true,
        undated: 'no forecast yet: only the ten slices furthest along are forecast',
      },
    ],
    datesNote: null,
  },
  next: {
    slices: [
      {
        key: 'QUOTE-2',
        title: 'Pay monthly for a quote',
        url: null,
        feature: { key: 'QUOTE', title: 'Get a quote and buy' },
        ranked: true,
      },
      { key: 'OPS-7', title: 'Rotate the signing keys', url: null, feature: null, ranked: true },
    ],
  },
  later: {
    slices: [
      {
        key: 'END-3',
        title: 'Cancel within the cooling-off period',
        url: null,
        feature: { key: 'END', title: 'Cancel a policy' },
        ranked: true,
      },
    ],
    features: [
      {
        key: 'END',
        title: 'Cancel a policy',
        url: null,
        slices: 2,
        othersReleased: false,
        firstSlice: { key: 'END-1', title: 'Cancel online, with the refund shown first' },
      },
      { key: 'MONTHLY', title: 'Pay monthly', url: null, slices: 0, othersReleased: false, firstSlice: null },
    ],
    notes: [
      '3 more slices have been asked for under features that are already under way, or under no feature.',
    ],
  },
  neededByNote: ROADMAP_NEEDED_BY_NOTE,
  problems: [],
  ...more,
});

function show(modules: Record<string, boolean> = { boardSummary: true }) {
  return render(
    <MemoryRouter initialEntries={['/roadmap']}>
      <ModulesContext.Provider value={{ plan: false, review: false, boardSummary: false, ...modules }}>
        <RoadmapPage />
      </ModulesContext.Provider>
    </MemoryRouter>,
  );
}
/** Answers each request by its address, however many times it is asked. */
function serve(answer: unknown = roadmap(), modules: Record<string, boolean> = { boardSummary: true }) {
  const asked: string[] = [];
  globalThis.fetch = vi.fn<typeof fetch>(async (input) => {
    const path = String(input);
    asked.push(path);
    if (path === '/api/me') {
      return jsonResponse(200, {
        user: { id: 'u', name: 'Demo User', email: 'demo@example.com' },
        modules: { plan: false, review: false, boardSummary: false, ...modules },
      });
    }
    if (path.startsWith('/api/teams'))
      return jsonResponse(200, { teams: ['claims', 'sales'], defaultTeam: null });
    if (path.startsWith('/api/roadmap')) return jsonResponse(200, answer);
    return jsonResponse(404, { error: 'not_found' });
  });
  return asked;
}
const band = (name: string) => screen.getByRole('region', { name });

afterEach(() => {
  forgetEverything();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('the Roadmap page', () => {
  it('says it is switched off, and asks the server for nothing, when it is', () => {
    const fetchMock = mockFetch();
    show({ boardSummary: true, roadmap: false });
    expect(
      screen.getByText(/The roadmap is switched off for this deployment \(modules\.roadmap\)/),
    ).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is on with the boards when the setting is left out, and off without them', async () => {
    const fetchMock = mockFetch();
    show({ boardSummary: false });
    expect(screen.getByText(/switched off for this deployment/)).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
    serve();
    show({ boardSummary: false, roadmap: true });
    expect(await screen.findByRole('heading', { level: 2, name: 'Now' })).toBeVisible();
  });

  it('draws three bands with plain headings and one line each, and says when it was drawn', async () => {
    serve();
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Roadmap' })).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Now',
      'Next',
      'Later',
    ]);
    expect(
      within(band('Now')).getByText(
        /^Being built, or deployed and waiting to be switched on, most important first\./,
      ),
    ).toBeVisible();
    expect(within(band('Next')).getByText(/^Agreed, and next in line when there is room/)).toBeVisible();
    expect(
      within(band('Later')).getByText(
        /^Cut into slices but not yet agreed, and features chosen or asked for\. Nothing has been promised/,
      ),
    ).toBeVisible();
    expect(screen.getByText(/Drawn on 26 Nov 2026 UTC\. All teams\./)).toBeVisible();
    expect(screen.getByText(/Nothing is kept: it is drawn from the tracker each time/)).toBeVisible();
    expect(screen.getByText(ROADMAP_NEEDED_BY_NOTE)).toBeVisible();
    expect(screen.getByText(ROADMAP_SHARE_LINE)).toBeVisible();
  });

  it('lists the slices in the order given, each with its feature beside it and its range as two dates together', async () => {
    serve();
    show();
    await screen.findByRole('heading', { level: 2, name: 'Now' });
    const now = within(band('Now')).getAllByRole('listitem');
    expect(now).toHaveLength(2);
    expect(now[0]).toHaveTextContent(`Save a quote ${evil}`);
    expect(now[0]).toHaveTextContent('Get a quote and buy');
    expect(now[0]).toHaveTextContent('likely by 13 Dec, safely by 10 Jan 2027');
    expect(now[1]).toHaveTextContent('Confirm a claim by email');
    expect(now[0]).toHaveTextContent('2 of 5 slices released');
    expect(now[1]).not.toHaveTextContent(/slices? released|released so far/);
    expect(now[1]).not.toHaveTextContent(/likely|safely|\bby \d/);
    expect(now[1]).toHaveTextContent('no forecast yet: only the ten slices furthest along are forecast');
    const next = within(band('Next')).getAllByRole('listitem');
    expect(next.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Pay monthly for a quote'),
      expect.stringContaining('Rotate the signing keys'),
    ]);
    // Text from a ticket is only ever text.
    expect(document.querySelector('img')).toBeNull();
  });

  it('is for people who do not read boards: no ticket keys, no stage names, no counts of tasks, nobody named', async () => {
    serve();
    show();
    await screen.findByRole('heading', { level: 2, name: 'Now' });
    const text = document.querySelector('main, section')?.textContent ?? document.body.textContent ?? '';
    expect(text).not.toMatch(/QUOTE-5|CLAIM-4|QUOTE-2|OPS-7|END-1/);
    expect(text).not.toMatch(
      /in build|in review|handover|in testing|proved|committed|being shaped|proposed/i,
    );
    expect(text).not.toMatch(/\btasks?\b|assignee|assigned/i);
    expect(text).not.toContain('—');
  });

  it('shows ticket keys only when asked, and remembers the choice', async () => {
    const user = userEvent.setup();
    serve();
    const first = show();
    const toggle = await screen.findByRole('checkbox', { name: 'Show ticket keys' });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    expect(within(band('Now')).getByRole('link', { name: 'QUOTE-5' })).toHaveAttribute(
      'href',
      '/slices/QUOTE-5',
    );
    expect(within(band('Later')).getByText('END')).toBeVisible();
    first.unmount();
    show();
    expect(await screen.findByRole('checkbox', { name: 'Show ticket keys' })).toBeChecked();
  });

  it('lists the sliced slices of Later first, numbered, each with its feature and no date, and says so when Later holds only features', async () => {
    serve();
    show();
    await screen.findByRole('heading', { level: 2, name: 'Later' });
    const sliced = within(band('Later')).getByRole('list', { name: 'Cut into slices, not yet agreed' });
    expect(sliced.tagName).toBe('OL');
    expect(within(sliced).getAllByRole('listitem')).toHaveLength(1);
    expect(sliced).toHaveTextContent('Cancel within the cooling-off period');
    expect(sliced).toHaveTextContent('Cancel a policy');
    expect(sliced).not.toHaveTextContent(/likely by|Needed by/);
    // The sliced slices come before the features, in the page as in the copies.
    const lists = within(band('Later')).getAllByRole('list');
    expect(lists.map((list) => list.getAttribute('aria-label'))).toEqual([
      'Cut into slices, not yet agreed',
      'Features asked for',
    ]);
  });

  it('sizes a feature in Later only by its slices so far, and points out a feature with no first slice', async () => {
    serve();
    show();
    await screen.findByRole('heading', { level: 2, name: 'Later' });
    const later = within(
      within(band('Later')).getByRole('list', { name: 'Features asked for' }),
    ).getAllByRole('listitem');
    expect(later[0]).toHaveTextContent('Cancel a policy');
    expect(later[0]).toHaveTextContent('2 slices so far');
    expect(later[0]).toHaveTextContent('First slice: Cancel online, with the refund shown first');
    expect(later[1]).toHaveTextContent('Pay monthly');
    expect(later[1]).toHaveTextContent('not sliced yet');
    expect(later[1]).toHaveTextContent(`${ROADMAP_BARE_NOUN}.`);
    expect(within(band('Later')).getByText(/3 more slices have been asked for/)).toBeVisible();
  });

  it('draws a needed-by point and a why where a slice has one, and puts nothing in their place where it has none', async () => {
    const base = roadmap();
    serve(
      roadmap({
        next: {
          slices: [
            {
              ...(base.next.slices[0] as RoadmapResponse['next']['slices'][number]),
              neededBy: { name: 'Renewal season', date: '2027-03-01' },
              why: 'The regulator asked for it.',
            },
            base.next.slices[1] as RoadmapResponse['next']['slices'][number],
          ],
        },
        neededByNote: null,
      }),
    );
    show();
    await screen.findByRole('heading', { level: 2, name: 'Next' });
    const [first, second] = within(band('Next')).getAllByRole('listitem');
    expect(first).toHaveTextContent('Needed by 1 Mar 2027: Renewal season');
    expect(first).toHaveTextContent('Why here: The regulator asked for it.');
    expect(second).not.toHaveTextContent(/Needed by|Why here/);
    expect(second?.textContent).toBe('Rotate the signing keys');
    expect(screen.queryByText(ROADMAP_NEEDED_BY_NOTE)).not.toBeInTheDocument();
  });

  it('sizes a roughly sliced feature in Later by its rough count, with weeks as a range at a named team’s rate where there are some, and never a date', async () => {
    const base = roadmap();
    serve(
      roadmap({
        later: {
          ...base.later,
          features: [
            {
              ...(base.later.features[0] as RoadmapResponse['later']['features'][number]),
              rough: { low: 3, high: 3 },
            },
            {
              ...(base.later.features[1] as RoadmapResponse['later']['features'][number]),
              rough: { low: 4, high: 7 },
              weeks: { low: 6, high: 14 },
              weeksTeam: 'claims',
            },
          ],
        },
      }),
    );
    show();
    await screen.findByRole('heading', { level: 2, name: 'Later' });
    const later = within(
      within(band('Later')).getByRole('list', { name: 'Features asked for' }),
    ).getAllByRole('listitem');
    expect(later[0]).toHaveTextContent('2 slices so far; roughly 3 slices');
    expect(later[1]).toHaveTextContent(
      'roughly 4 to 7 slices, 6 to 14 weeks at the claims team’s recent rate if it did nothing else (50% for 4 slices, 85% for 7)',
    );
    expect(later[1]).not.toHaveTextContent('not sliced yet');
  });

  it('with ticket keys shown, a feature’s key links to its page, where a rough count is written', async () => {
    const user = userEvent.setup();
    serve();
    show();
    await user.click(await screen.findByRole('checkbox', { name: 'Show ticket keys' }));
    expect(within(band('Later')).getByRole('link', { name: 'MONTHLY' })).toHaveAttribute(
      'href',
      '/features/MONTHLY',
    );
  });

  it('says where a slice stands against its needed-by point, in plain words under the slice: late, at risk, past, or not to be compared', async () => {
    const base = roadmap();
    serve(
      roadmap({
        now: {
          ...base.now,
          slices: [
            {
              ...(base.now.slices[0] as RoadmapResponse['now']['slices'][number]),
              neededBy: { name: 'Pilot start', date: '2027-03-01' },
              neededBySaid: 'at risk: needed by 1 Mar for Pilot start; likely by 21 Feb, safely by 14 Mar',
            },
            ...base.now.slices.slice(1),
          ],
        },
        neededByNote: null,
      }),
    );
    show();
    await screen.findByRole('heading', { level: 2, name: 'Now' });
    const [first, second] = within(band('Now')).getAllByRole('listitem');
    expect(first).toHaveTextContent('Needed by 1 Mar 2027: Pilot start');
    expect(first).toHaveTextContent(
      'At risk: needed by 1 Mar for Pilot start; likely by 21 Feb, safely by 14 Mar',
    );
    expect(first).not.toHaveTextContent('Later than needed');
    expect(second).not.toHaveTextContent(/At risk|Late:/);
  });

  it('says so when a band is empty, when the order is not one of priority, and when the tracker hid something', async () => {
    serve(
      roadmap({
        order: { by: 'key', note: 'The tracker gave no order of priority.' },
        now: { slices: [], datesNote: null },
        next: { slices: [] },
        later: { slices: [], features: [], notes: [] },
        problems: [{ code: 'rank_unavailable', message: 'The tracker is reordering its ranks.' }],
      }),
    );
    show();
    expect(await screen.findByText('Nothing is being built now.')).toBeVisible();
    expect(screen.getByText('Nothing is agreed and waiting.')).toBeVisible();
    expect(screen.getByText('Nothing else has been cut into slices or asked for.')).toBeVisible();
    expect(screen.getByText('The tracker gave no order of priority.')).toBeVisible();
    expect(screen.getByText('The tracker is reordering its ranks.')).toBeVisible();
  });

  it('copies the roadmap as Markdown and downloads it as a picture, both with the date, the team and the line about sharing', async () => {
    const user = userEvent.setup();
    serve(roadmap({ team: 'claims' }));
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const made: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      made.push(blob);
      return 'blob:roadmap';
    });
    URL.revokeObjectURL = vi.fn();
    let name = '';
    const clicked = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      name = this.download;
    });
    show();
    await user.click(await screen.findByRole('button', { name: 'Copy as Markdown' }));
    const copied = writeText.mock.calls[0]?.[0] ?? '';
    expect(copied).toContain('# Roadmap');
    expect(copied).toContain('Drawn on 26 Nov 2026 UTC. Team: claims.');
    expect(copied).toContain(ROADMAP_SHARE_LINE);
    expect(copied).not.toContain('QUOTE-5');
    expect(await screen.findByText('Copied.')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Download as a picture' }));
    expect(made[0]?.type).toBe('image/svg+xml');
    const svg = await (made[0] as Blob).text();
    expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('Drawn on 26 Nov 2026 UTC. Team: claims.');
    expect(svg).toContain(ROADMAP_SHARE_LINE);
    expect(svg).not.toContain('QUOTE-5');
    expect(name).toBe('roadmap-2026-11-26.svg');
    expect(clicked).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:roadmap');

    // With keys showing on the page, the copies carry them too.
    await user.click(screen.getByRole('checkbox', { name: 'Show ticket keys' }));
    await user.click(screen.getByRole('button', { name: 'Copy as Markdown' }));
    expect(writeText.mock.calls[1]?.[0]).toContain('QUOTE-5');
  });

  it('says so when it could not be copied', async () => {
    const user = userEvent.setup();
    serve();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(async () => Promise.reject(new Error('denied'))) },
      configurable: true,
    });
    show();
    await user.click(await screen.findByRole('button', { name: 'Copy as Markdown' }));
    expect(await screen.findByText(/It could not be copied/)).toBeVisible();
  });

  it('fails in words, with a way to try again', async () => {
    const user = userEvent.setup();
    mockFetch(jsonResponse(503, { error: 'tracker_unavailable' }), jsonResponse(200, roadmap()));
    show();
    expect(await screen.findByText('The tracker could not be reached')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Now' })).toBeVisible();
  });
});

describe('the Roadmap in the app', () => {
  const open = (path = '/roadmap') =>
    render(
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>,
    );

  it('has a tab where the boards are on, opens at /roadmap, and follows the team chosen in the header', async () => {
    localStorage.setItem('rangefinder.team', 'claims');
    const asked = serve(roadmap({ team: 'claims' }), { boardSummary: true });
    open();
    const tab = await screen.findByRole('link', { name: 'Roadmap' });
    expect(tab).toHaveAttribute('href', '/roadmap');
    expect(tab).toHaveAttribute('aria-current', 'page');
    expect(await screen.findByText(/Drawn on 26 Nov 2026 UTC\. Team: claims\./)).toBeVisible();
    expect(asked).toContain('/api/roadmap?team=claims');
  });

  it('has no tab where modules.roadmap is false, or where the boards are off and it is not asked for', async () => {
    const cases: Array<Record<string, boolean>> = [
      { boardSummary: true, roadmap: false },
      { boardSummary: false },
    ];
    for (const modules of cases) {
      forgetEverything();
      serve(roadmap(), modules);
      const shown = open('/');
      await screen.findByText('Demo User');
      await waitFor(() => expect(screen.getByRole('link', { name: 'Settings' })).toBeVisible());
      expect(screen.queryByRole('link', { name: 'Roadmap' })).not.toBeInTheDocument();
      shown.unmount();
    }
  });
});

describe('order and dates, said truthfully', () => {
  const item = (key: string, ranked: boolean, more: Record<string, unknown> = {}) => ({
    key,
    title: `Title of ${key}`,
    url: null,
    feature: null,
    ranked,
    ...more,
  });

  it('says the list is in order of importance and that the dates follow how far along each slice is', async () => {
    serve();
    show();
    await screen.findByRole('heading', { level: 2, name: 'Now' });
    expect(
      within(band('Now')).getByText(
        'Being built, or deployed and waiting to be switched on, most important first. The dates depend on how far along each slice is, so a slice lower down can be due sooner. Each pair of dates is a range worked out from how fast work has gone out lately. It is not a promise.',
      ),
    ).toBeVisible();
  });

  it('numbers only the slices with a place in the order, and each band counts its own that have none', async () => {
    serve(
      roadmap({
        now: { slices: [item('A-1', true), item('A-2', true), item('A-3', false)], datesNote: null },
        next: { slices: [item('B-1', true), item('B-2', false), item('B-3', false)] },
      }),
    );
    show();
    await screen.findByRole('heading', { level: 2, name: 'Now' });
    const [numbered, unnumbered] = within(band('Now')).getAllByRole('list');
    expect(numbered?.tagName).toBe('OL');
    expect(
      within(numbered as HTMLElement)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Title of A-1', 'Title of A-2']);
    expect(unnumbered?.tagName).toBe('UL');
    expect(
      within(unnumbered as HTMLElement)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['Title of A-3']);
    expect(
      within(band('Now')).getByText(
        '1 of these has no place in the order of importance and comes last, without a number.',
      ),
    ).toBeVisible();
    expect(
      within(band('Next')).getByText(
        '2 of these have no place in the order of importance and come last, without a number.',
      ),
    ).toBeVisible();
  });

  it('with no rank at all, numbers nothing and says the order of importance is not known', async () => {
    serve(
      roadmap({
        order: { by: 'key', note: 'The tracker gave no order of priority.' },
        now: { slices: [item('A-1', false), item('A-2', false)], datesNote: null },
        next: { slices: [item('B-1', false)] },
        later: { slices: [], features: [], notes: [] },
      }),
    );
    show();
    await screen.findByRole('heading', { level: 2, name: 'Now' });
    expect(document.querySelector('.roadmap ol')).toBeNull();
    expect(
      within(band('Now')).getByText(
        'Being built, or deployed and waiting to be switched on. The order of importance is not known here.',
      ),
    ).toBeVisible();
    expect(
      within(band('Next')).getByText(
        'Agreed, and next in line when there is room. The order of importance is not known here. No dates.',
      ),
    ).toBeVisible();
    expect(document.body.textContent).not.toMatch(/most important first/);
  });

  it('says in its own line why a slice has no dates, and says "still to do" of a feature partly released', async () => {
    const base = roadmap();
    serve(
      roadmap({
        now: {
          slices: [
            item('A-1', true, {
              undated: 'no forecast yet: only the ten slices furthest along are forecast',
            }),
            item('A-2', true, { forecast: { likelyBy: '2026-12-13', safelyBy: '2026-12-13' } }),
          ],
          datesNote: null,
        },
        later: {
          slices: [],
          features: [
            {
              ...(base.later.features[0] as RoadmapResponse['later']['features'][number]),
              slices: 1,
              othersReleased: true,
            },
          ],
          notes: [],
        },
      }),
    );
    show();
    await screen.findByRole('heading', { level: 2, name: 'Now' });
    const [first, second] = within(band('Now')).getAllByRole('listitem');
    expect(first).toHaveTextContent('no forecast yet: only the ten slices furthest along are forecast');
    expect(second).toHaveTextContent('by 13 Dec (both dates fall in the same week)');
    expect(within(band('Later')).getByRole('listitem')).toHaveTextContent(
      '1 slice still to do (others already released)',
    );
  });
});
