import type { ReleaseResponse } from '@rangefinder-dev/core/model';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetEverything } from './cache';
import { ReleasePage, releaseLine } from './ReleasePage';
import { release, releaseDefect } from './test/board-fixtures';
import { jsonResponse, mockFetch } from './test/fixtures';

const URGENT = 'Urgent defects';
const OTHER = 'Other defects';
const VIEW_KEY = 'rangefinder.release-view';

/** Every defect at each stage and how many are urgent, as the server counts them: listed or not. */
const counts = (ready: number, readyUrgent: number, testing: number, testingUrgent: number) => ({
  readyForRelease: { count: ready, urgent: readyUrgent },
  inReleaseTesting: { count: testing, urgent: testingUrgent },
});

/** The release board of the fixtures with defects in both of the columns that hold them. */
const withDefects = (over: Partial<ReleaseResponse> = {}): ReleaseResponse => ({
  ...release(),
  defects: [
    releaseDefect('CLAIM-72', 'in-release-testing', {
      title: 'Payout is sent twice',
      url: 'https://tracker.example/browse/CLAIM-72',
      priority: 'Highest',
      urgent: true,
      owningTeam: null,
      blockers: [{ on: 'CLAIM-72', key: 'OPS-9', title: 'Test data' }],
      blockerCount: 2,
    }),
    releaseDefect('CLAIM-73', 'in-release-testing', { title: 'Typo on the receipt screen', priority: null }),
    releaseDefect('QUOTE-71', 'ready-for-release', { title: 'Quote total is rounded down', updatedAt: null }),
  ],
  defectCounts: counts(1, 0, 2, 1),
  ...over,
});

async function renderRelease(body: ReleaseResponse = withDefects()) {
  mockFetch(jsonResponse(200, body));
  const view = render(
    <MemoryRouter>
      <ReleasePage />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { level: 2, name: /Ready for release/ });
  return view;
}
const column = (name: string | RegExp) => screen.getByRole('region', { name });
const lane = (name: string) => screen.getByRole('region', { name });
const headings = (level: number, inside: HTMLElement = document.body) =>
  within(inside)
    .queryAllByRole('heading', { level })
    .map((h) => h.textContent);
/** Every card's key in the order drawn, a defect's and a slice's alike. */
const keysIn = (inside: HTMLElement) =>
  [...inside.querySelectorAll('.board-card > :first-child .board-key')].map((key) => key.textContent);
const card = (key: string, inside: HTMLElement = document.body) => {
  const found = within(inside).getByText(key, {
    selector: '.board-defect .board-key, .board-defect .board-key a',
  });
  return found.closest('li') as HTMLElement;
};
const tick = (name: string) => screen.getByRole('checkbox', { name });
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

describe('defects on the release board', () => {
  it('come first in their column, under a sub-heading for each kind that is there, then the slices', async () => {
    await renderRelease();
    expect(headings(3, column('In release testing'))).toEqual([URGENT, OTHER]);
    expect(keysIn(column('In release testing'))).toEqual(['CLAIM-72', 'CLAIM-73', 'CLAIM-3', 'QUOTE-5']);
    // Only the kind that is there has a heading.
    expect(headings(3, column('Ready for release'))).toEqual([OTHER]);
    expect(keysIn(column('Ready for release'))).toEqual(['QUOTE-71', 'CLAIM-4', 'CLAIM-6', 'CLAIM-8']);
    expect(
      within(column('In release testing')).getByRole('list', { name: 'In release testing: Urgent defects' }),
    ).toBeVisible();
    // Released defects are not shown: that column holds slices only.
    expect(headings(3, column(/^Released/))).toEqual([]);
  });

  it('has no sub-heading at all in a board without defects', async () => {
    await renderRelease(release());
    expect(headings(3)).toEqual([]);
    expect(screen.queryByText(/defect/)).not.toBeInTheDocument();
  });

  it('shows a defect with its key linking to its ticket, its title, its priority in words, what blocks it, that it needs routing and when it was last updated', async () => {
    await renderRelease();
    const urgent = card('CLAIM-72');
    expect(within(urgent).getByRole('link', { name: /^Open CLAIM-72 in the tracker/ })).toHaveAttribute(
      'href',
      'https://tracker.example/browse/CLAIM-72',
    );
    expect(within(urgent).getByText('Payout is sent twice')).toBeVisible();
    expect(within(urgent).getByText('Priority: Highest')).toBeVisible();
    expect(within(urgent).getByText('Blocked by OPS-9 Test data, +1 more')).toBeVisible();
    expect(within(urgent).getByText('No team: needs routing')).toBeVisible();
    expect(urgent).toHaveTextContent('last updated 22 Nov 2026 UTC');
    expect(urgent).toHaveAttribute('data-urgent', 'true');
    const other = card('CLAIM-73');
    expect(within(other).getByText('No priority')).toBeVisible();
    expect(within(other).queryByText(/Blocked|No team/)).not.toBeInTheDocument();
    // With no address there is no link, and with no time nothing is said of one.
    const plain = card('QUOTE-71');
    expect(within(plain).queryByRole('link')).not.toBeInTheDocument();
    expect(plain).not.toHaveTextContent('last updated');
  });

  it('does not say a defect needs routing where the tracker knows no teams', async () => {
    await renderRelease(withDefects({ teamsKnown: false }));
    expect(screen.queryByText('No team: needs routing')).not.toBeInTheDocument();
  });

  it('says slices and defects apart in the column headings, and how many defects are not listed', async () => {
    const view = await renderRelease();
    expect(within(column('Ready for release')).getByText('1 defect, 3 slices')).toBeVisible();
    expect(within(column('In release testing')).getByText('2 defects, 2 slices')).toBeVisible();
    expect(within(column(/^Released/)).getByText('1 slice')).toBeVisible();
    view.unmount();
    forgetEverything();
    await renderRelease(withDefects({ defectCounts: counts(1, 0, 5, 1) }));
    expect(
      within(column('In release testing')).getByText('2 defects listed, 3 not listed, 2 slices'),
    ).toBeVisible();
  });

  it('counts them in the opening line, by stage, with how many are urgent', () => {
    expect(releaseLine(withDefects())).toBe(
      '3 slices ready for release across 2 repos; 1 is blocked. 1 defect ready for release, 0 urgent. 2 slices in release testing. 2 defects in release testing, 1 urgent. 1 slice released in the last 14 days.',
    );
    // Every defect at the stage is counted, listed or not, and never fewer than are listed.
    expect(releaseLine(withDefects({ slices: [], defectCounts: counts(0, 0, 5, 1) }))).toBe(
      'No slice is ready for release. 1 defect ready for release, 0 urgent. 5 defects in release testing, 1 urgent.',
    );
    // How many are urgent is the server's count of every defect there, not a count of the cards listed.
    expect(releaseLine(withDefects({ slices: [], defectCounts: counts(4, 3, 9, 6) }))).toBe(
      'No slice is ready for release. 4 defects ready for release, 3 urgent. 9 defects in release testing, 6 urgent.',
    );
    expect(releaseLine(withDefects({ slices: [], defects: [], defectCounts: counts(0, 0, 2, 2) }))).toBe(
      'No slice is ready for release. 2 defects in release testing, 2 urgent.',
    );
    expect(releaseLine(release())).not.toMatch(/defect/);
  });

  it('is found by the filter, by key or by title, and the page says how many match', async () => {
    await renderRelease();
    const filter = screen.getByRole('searchbox', { name: 'Filter' });
    await userEvent.type(filter, 'payout');
    expect(keysIn(document.body)).toEqual(['CLAIM-72']);
    expect(headings(3)).toEqual([URGENT]);
    expect(screen.getByRole('status')).toHaveTextContent('Showing 0 of 6 slices · 1 of 3 defects');
    expect(within(column('Ready for release')).getByText('Nothing matches the filter')).toBeVisible();
    expect(within(column('In release testing')).queryByText(/Nothing/)).not.toBeInTheDocument();
    await userEvent.clear(filter);
    await userEvent.type(filter, 'quote-71');
    expect(keysIn(document.body)).toEqual(['QUOTE-71']);
    // The headings still count what is there, not what the filter lets through.
    expect(within(column('In release testing')).getByText('2 defects, 2 slices')).toBeVisible();
  });

  it('does not call a column empty that holds only defects', async () => {
    await renderRelease(withDefects({ slices: [] }));
    expect(within(column('In release testing')).queryByText('Nothing here')).not.toBeInTheDocument();
    expect(within(column(/^Released/)).getByText('Nothing here')).toBeVisible();
  });

  it('never says "Nothing here" of a column whose defects are counted and not listed: it says how many are not listed', async () => {
    await renderRelease(withDefects({ slices: [], defects: [], defectCounts: counts(3, 1, 0, 0) }));
    const ready = column('Ready for release');
    expect(within(ready).queryByText('Nothing here')).not.toBeInTheDocument();
    expect(within(ready).getByText('0 defects listed, 3 not listed, 0 slices')).toBeVisible();
    expect(within(ready).getByText('3 defects are not listed')).toBeVisible();
    // A column with none at all is still empty, and says so.
    expect(within(column('In release testing')).getByText('Nothing here')).toBeVisible();
    // Under a filter the cards that are not listed cannot be looked through, and the column still says they are there.
    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter' }), 'payout');
    expect(within(ready).getByText('Nothing matches the filter')).toBeVisible();
    expect(within(ready).getByText('3 defects are not listed')).toBeVisible();
  });

  it('says in a column how many defects are not listed, under those that are', async () => {
    await renderRelease(withDefects({ defectCounts: counts(1, 0, 3, 1) }));
    expect(within(column('In release testing')).getByText('1 defect is not listed')).toBeVisible();
    expect(within(column('Ready for release')).queryByText(/not listed/)).not.toBeInTheDocument();
  });

  it('says under the board that released defects are not shown', async () => {
    await renderRelease();
    expect(screen.getByText(/A defect is shown until it is released/)).toBeVisible();
  });
});

describe('defects on the release board grouped by repo', () => {
  it('sit in a lane of their own above the repo lanes, each in the column of its stage', async () => {
    await renderRelease();
    await userEvent.click(tick('Group by repo'));
    expect(headings(3)).toEqual(['Defects', 'insurer/claims-service', 'insurer/ios-app', 'No repo']);
    expect(keysIn(lane('Defects'))).toEqual(['QUOTE-71', 'CLAIM-72', 'CLAIM-73']);
    expect(headings(4, lane('Defects'))).toEqual([OTHER, URGENT, OTHER]);
    expect(
      within(lane('Defects')).getByText(
        '3 defects: 1 ready for release, 2 in release testing, 1 urgent, 1 blocked, 1 with no team',
      ),
    ).toBeVisible();
    // No repo lane holds a defect.
    expect(keysIn(lane('No repo'))).toEqual(['CLAIM-8', 'CLAIM-3', 'QUOTE-5']);
  });

  it('has no Defects lane when there are no defects', async () => {
    await renderRelease(release());
    await userEvent.click(tick('Group by repo'));
    expect(headings(3)).toEqual(['insurer/claims-service', 'insurer/ios-app', 'No repo']);
  });

  it('folds the Defects lane like any other, alone or with Collapse all, and remembers it', async () => {
    await renderRelease();
    await userEvent.click(tick('Group by repo'));
    const fold = screen.getByRole('button', { name: 'Defects' });
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(keysIn(lane('Defects'))).toEqual([]);
    // Folded, it still says what it holds.
    expect(within(lane('Defects')).getByText(/^3 defects: /)).toBeVisible();
    expect(JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null').collapsedLanes).toEqual({
      all: false,
      except: [':defects'],
    });
    await userEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(fold).toHaveAttribute('aria-expanded', 'false');
  });

  it('under a filter keeps the summary of all the lane holds and says how many match, and leaves the lane out when none does', async () => {
    await renderRelease();
    await userEvent.click(tick('Group by repo'));
    const filter = screen.getByRole('searchbox', { name: 'Filter' });
    await userEvent.type(filter, 'payout');
    expect(headings(3)).toEqual(['Defects']);
    expect(within(lane('Defects')).getByText(/^3 defects: /)).toBeVisible();
    expect(within(lane('Defects')).getByText('1 of 3 defects matches the filter')).toBeVisible();
    await userEvent.clear(filter);
    await userEvent.type(filter, 'release window');
    expect(headings(3)).not.toContain('Defects');
    await userEvent.clear(filter);
    await userEvent.type(filter, 'no such thing');
    expect(screen.getByText('Nothing matches the filter')).toBeVisible();
  });

  it('says in the Defects lane’s heading how many are not listed, and in each column of it', async () => {
    await renderRelease(withDefects({ defectCounts: counts(1, 0, 5, 2) }));
    await userEvent.click(tick('Group by repo'));
    expect(
      within(lane('Defects')).getByText(
        '6 defects: 1 ready for release, 5 in release testing, 2 urgent, 3 not listed; of those listed, 1 blocked, 1 with no team',
      ),
    ).toBeVisible();
    expect(within(lane('Defects')).getByText('3 defects are not listed')).toBeVisible();
    // Folded, the heading still says so.
    await userEvent.click(screen.getByRole('button', { name: 'Defects' }));
    expect(within(lane('Defects')).getByText(/3 not listed/)).toBeVisible();
  });

  it('draws the Defects lane when defects are counted and none is listed', async () => {
    await renderRelease(withDefects({ slices: [], defects: [], defectCounts: counts(0, 0, 4, 1) }));
    await userEvent.click(tick('Group by repo'));
    expect(headings(3)).toEqual(['Defects']);
    expect(screen.queryByText('Nothing here')).not.toBeInTheDocument();
    expect(
      within(lane('Defects')).getByText('4 defects: 4 in release testing, 1 urgent, 4 not listed'),
    ).toBeVisible();
    expect(within(lane('Defects')).getByText('4 defects are not listed')).toBeVisible();
  });

  it('keeps the Defects lane’s fold apart from that of a repo of any name', async () => {
    const base = withDefects();
    const [first, ...rest] = base.slices;
    if (!first) throw new Error('the fixture has slices');
    // Two repos named as the lane's own key might be: neither folds with it.
    const named = (repo: string, key: string) => ({
      ...first,
      key,
      repos: [{ repo, tasks: first.repos[0]?.tasks ?? [] }],
    });
    await renderRelease({
      ...base,
      slices: [named(':defects', 'CLAIM-90'), named('defects:', 'CLAIM-91'), first, ...rest],
    });
    await userEvent.click(tick('Group by repo'));
    await userEvent.click(screen.getByRole('button', { name: 'Defects' }));
    expect(screen.getByRole('button', { name: 'Defects' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: ':defects' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'defects:' })).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Defects' }));
    await userEvent.click(screen.getByRole('button', { name: ':defects' }));
    expect(screen.getByRole('button', { name: 'Defects' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: ':defects' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('draws the Defects lane when no slice is on the board at all', async () => {
    await renderRelease(withDefects({ slices: [] }));
    await userEvent.click(tick('Group by repo'));
    expect(headings(3)).toEqual(['Defects']);
    expect(screen.queryByText('Nothing here')).not.toBeInTheDocument();
  });

  it('on a phone puts the defects first in each column, under their kinds, before the repos', async () => {
    narrow(true);
    localStorage.setItem(VIEW_KEY, JSON.stringify({ groupByRepo: true }));
    await renderRelease();
    expect(headings(3, column('In release testing'))).toEqual([URGENT, OTHER, 'No repo']);
    expect(keysIn(column('In release testing'))).toEqual(['CLAIM-72', 'CLAIM-73', 'CLAIM-3', 'QUOTE-5']);
    expect(screen.queryByRole('region', { name: 'Defects' })).not.toBeInTheDocument();
  });
});
