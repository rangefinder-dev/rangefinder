import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { lastUpdatedText, ReleasePage } from './ReleasePage';
import { release, releaseSlice } from './test/board-fixtures';
import { jsonResponse, mockFetch } from './test/fixtures';

const VIEW_KEY = 'rangefinder.release-view';
const renderPage = () =>
  render(
    <MemoryRouter>
      <ReleasePage />
    </MemoryRouter>,
  );
async function renderRelease(body = release()) {
  const fetchMock = mockFetch(jsonResponse(200, body));
  const view = renderPage();
  await screen.findByRole('heading', { level: 2, name: /Ready for release/ });
  return { ...view, fetchMock };
}
const column = (name: string | RegExp) => screen.getByRole('region', { name });
const lane = (name: string) => screen.getByRole('region', { name });
const laneNames = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
const keysIn = (within_: HTMLElement) =>
  within(within_)
    .queryAllByRole('link')
    .map((link) => link.textContent)
    .filter((text) => /^[A-Z]+-\d$/.test(text ?? ''));
const item = (key: string, inside: HTMLElement = document.body) => {
  const found = within(inside).getByRole('link', { name: key }).closest('li');
  if (!found) throw new Error(`no slice ${key}`);
  return found as HTMLElement;
};
const stored = (): Record<string, unknown> => JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null');
const tick = (name: string) => screen.getByRole('checkbox', { name });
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

describe('the release board', () => {
  it('asks once and has three columns, each saying how many slices it holds', async () => {
    const { fetchMock } = await renderRelease();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/release');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Ready for release',
      'In release testing',
      'Released, last 14 days',
    ]);
    expect(within(column('Ready for release')).getByText('3 slices')).toBeVisible();
    expect(within(column('In release testing')).getByText('2 slices')).toBeVisible();
    expect(within(column('Released, last 14 days')).getByText('1 slice')).toBeVisible();
    expect(keysIn(column('Ready for release'))).toEqual(['CLAIM-4', 'CLAIM-6', 'CLAIM-8']);
    expect(keysIn(column('In release testing'))).toEqual(['CLAIM-3', 'QUOTE-5']);
    expect(keysIn(column(/^Released/))).toEqual(['CLAIM-2']);
    await waitFor(() => expect(document.title).toBe('Release - Rangefinder'));
  });

  it('opens with a line in words: ready for release, then in release testing, then released', async () => {
    await renderRelease();
    expect(
      screen.getByText(
        '3 slices ready for release across 2 repos; 1 is blocked. 2 slices in release testing. 1 slice released in the last 14 days.',
      ),
    ).toBeVisible();
  });

  it.each([
    [[releaseSlice('A-1', 'ready-for-release')], 14, '1 slice ready for release; none is blocked.'],
    [
      [releaseSlice('A-1', 'released'), releaseSlice('A-2', 'released')],
      1,
      'No slice is ready for release. 2 slices released in the last day.',
    ],
    [
      [releaseSlice('A-1', 'in-release-testing'), releaseSlice('A-2', 'ready-for-release')],
      14,
      '1 slice ready for release; none is blocked. 1 slice in release testing.',
    ],
    [
      [releaseSlice('A-1', 'in-release-testing'), releaseSlice('A-2', 'in-release-testing')],
      14,
      'No slice is ready for release. 2 slices in release testing.',
    ],
    [
      [
        releaseSlice('A-1', 'ready-for-release', {
          repos: [{ repo: 'insurer/a', tasks: [] }],
          blockerCount: 1,
          blockers: [{ on: 'A-1', key: null, title: 'Flagged' }],
        }),
        releaseSlice('A-2', 'ready-for-release', { repos: [{ repo: null, tasks: [] }], blockerCount: 1 }),
      ],
      14,
      '2 slices ready for release across 1 repo; 2 are blocked.',
    ],
  ])('words that line for what there is', async (slices, withinDays, line) => {
    await renderRelease({ ...release(), slices, released: { withinDays, notListed: 0 } });
    expect(screen.getByText(line)).toBeVisible();
  });

  it('says how many are in testing as coming next, with the way to the Team board', async () => {
    await renderRelease();
    const next = screen.getByText(/^Coming next: 1 slice in testing/);
    expect(within(next).getByRole('link', { name: 'the Team board' })).toHaveAttribute('href', '/board');
  });

  it('says nothing is coming next when nothing is in testing', async () => {
    await renderRelease({ ...release(), comingNext: { inTesting: 0 } });
    expect(screen.queryByText(/Coming next/)).not.toBeInTheDocument();
  });

  it('shows each slice with its key linking to its page, its title, its feature and its ticket', async () => {
    await renderRelease();
    const first = item('CLAIM-4');
    expect(within(first).getByRole('link', { name: 'CLAIM-4' })).toHaveAttribute('href', '/slices/CLAIM-4');
    expect(within(first).getByText('Claim receipt')).toBeVisible();
    expect(within(first).getByText('Make a claim')).toBeVisible();
    expect(
      within(first).getByRole('link', { name: 'Open CLAIM-4 in the tracker (opens in a new tab)' }),
    ).toHaveAttribute('href', 'https://tracker.example/browse/CLAIM-4');
    expect(within(item('QUOTE-5')).getByText('No feature')).toBeVisible();
  });

  it("groups a slice's tasks by repo, each task with its stage in words", async () => {
    await renderRelease();
    const first = item('CLAIM-4');
    const api = within(first).getByRole('list', { name: 'Tasks in insurer/claims-service' });
    expect(within(api).getByRole('listitem')).toHaveTextContent('CLAIM-41Task CLAIM-41Ready for release');
    const ios = within(first).getByRole('list', { name: 'Tasks in insurer/ios-app' });
    expect(
      within(ios).getByRole('link', { name: 'CLAIM-42 in the tracker (opens in a new tab)' }),
    ).toHaveAttribute('href', 'https://tracker.example/browse/CLAIM-42');
    expect(within(item('CLAIM-3')).getByRole('list', { name: 'Tasks with no repo' })).toHaveTextContent(
      'In release testing',
    );
    // No tasks: it says so once, and lists nothing.
    expect(within(item('CLAIM-8')).getByText('No tasks yet')).toBeVisible();
    expect(within(item('CLAIM-8')).queryByRole('list')).not.toBeInTheDocument();
  });

  it('says how far the tasks are, in words', async () => {
    await renderRelease();
    expect(within(item('CLAIM-4')).getByText('2 of 2 tasks done')).toBeVisible();
    expect(within(item('CLAIM-4')).getByRole('img', { name: '2 of 2 tasks done' })).toBeVisible();
    expect(within(item('CLAIM-8')).getByText('No tasks yet')).toBeVisible();
  });

  it('names the first blocker and counts the rest', async () => {
    await renderRelease();
    expect(within(item('CLAIM-6')).getByText('Blocked by OPS-3 Release window, +1 more')).toBeVisible();
    expect(within(item('CLAIM-4')).queryByText(/Blocked/)).not.toBeInTheDocument();
  });

  it('says what keeps a slice dark and whether every task says it merges dark', async () => {
    await renderRelease();
    expect(within(item('CLAIM-4')).getByText('claims.receipt')).toBeVisible();
    expect(item('CLAIM-4')).toHaveTextContent(
      'Dark behind claims.receipt: Hides the receipt screen. Both planned tasks say they merge dark.',
    );
    expect(item('CLAIM-6')).toHaveTextContent(
      'The plan names no flag. 1 of 3 planned tasks says it merges dark.',
    );
  });

  it('says when there is no flag detail, and why, counting only what is not yet released', async () => {
    await renderRelease();
    expect(within(item('CLAIM-8')).getByText('No plan is kept on this slice.')).toBeVisible();
    expect(within(item('CLAIM-3')).getByText('The plan could not be read.')).toBeVisible();
    expect(within(item('QUOTE-5')).getByText('The plan was not read.')).toBeVisible();
    expect(
      screen.getByText('Plans were read for 4 slices, nearest to release first; 1 more was not read.'),
    ).toBeVisible();
  });

  it('says nothing about a plan on a released slice, and when the tracker last changed it', async () => {
    await renderRelease();
    const out = item('CLAIM-2');
    expect(within(out).queryByText(/plan/i)).not.toBeInTheDocument();
    expect(lastUpdatedText('2026-11-20T12:00:00.000Z')).toMatch(/^last updated \d{1,2} Nov 2026$/);
    expect(within(out).getByText(lastUpdatedText('2026-11-20T12:00:00.000Z') ?? '')).toBeVisible();
    // Only a released slice is dated: for the others the date says nothing about the release.
    expect(within(item('CLAIM-4')).queryByText(/last updated/)).not.toBeInTheDocument();
    expect(lastUpdatedText(null)).toBeNull();
    expect(lastUpdatedText('not a time')).toBeNull();
  });

  it('says nothing about plans when the plan module is off', async () => {
    await renderRelease({
      ...release(),
      slices: release().slices.map((s) => ({ ...s, plan: null })),
      plans: { read: false, notRead: 0 },
    });
    expect(screen.queryByText(/plan/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/dark/i)).not.toBeInTheDocument();
  });

  it('says when released slices were left off the list', async () => {
    await renderRelease({ ...release(), released: { withinDays: 14, notListed: 3 } });
    expect(
      screen.getByText('Only the most recently updated released slices are listed; 3 more are not.'),
    ).toBeVisible();
    expect(screen.getByText(/4 slices released in the last 14 days\.$/)).toBeVisible();
  });

  it('says a column is empty instead of leaving it out', async () => {
    await renderRelease({ ...release(), slices: [releaseSlice('A-1', 'ready-for-release')] });
    expect(within(column('In release testing')).getByText('Nothing here')).toBeVisible();
    expect(within(column(/^Released/)).getByText('Nothing here')).toBeVisible();
  });

  it('renders ticket text as text', async () => {
    await renderRelease({
      ...release(),
      slices: [releaseSlice('A-1', 'ready-for-release', { title: '<img src=x onerror=alert(1)>' })],
    });
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeVisible();
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('reaches every slice from the keyboard', async () => {
    await renderRelease();
    const wanted = screen.getByRole('link', { name: 'CLAIM-2' });
    for (let i = 0; i < 60 && document.activeElement !== wanted; i += 1) await userEvent.tab();
    expect(document.activeElement).toBe(wanted);
  });

  it('carries no pass or fail colouring, and no control that releases anything', async () => {
    const { container } = await renderRelease();
    const classes = [...container.querySelectorAll('[class]')].map((el) => el.getAttribute('class'));
    expect(classes.join(' ')).not.toMatch(/pass|fail|success|danger|error|green|red\b|good|bad/);
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(screen.getByText(/nothing on this page releases anything or moves a ticket/)).toBeVisible();
  });

  it('shows what the tracker hid', async () => {
    await renderRelease({
      ...release(),
      problems: [{ code: 'unmapped_status', message: '2 slices are hidden.' }],
    });
    expect(screen.getByText('2 slices are hidden.')).toBeVisible();
  });

  it('fails on its own, with a Retry that asks again', async () => {
    mockFetch(jsonResponse(502, { error: 'tracker_unavailable' }), jsonResponse(200, release()));
    renderPage();
    expect(await screen.findByText('The tracker could not be reached')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { level: 2, name: /Ready for release/ })).toBeVisible();
  });

  it('says the module is switched off, with no retry', async () => {
    mockFetch(jsonResponse(404, { error: 'not_found' }));
    renderPage();
    expect(await screen.findByText('The boards are not switched on for this deployment.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });
});

describe('the release board, filtered', () => {
  it('narrows the cards by key, title or feature, and says how many match', async () => {
    await renderRelease();
    const filter = screen.getByRole('searchbox', { name: 'Filter' });
    await userEvent.type(filter, 'receipt');
    expect(keysIn(document.body)).toEqual(['CLAIM-4']);
    expect(screen.getByRole('status')).toHaveTextContent('Showing 1 of 6 slices');
    await userEvent.clear(filter);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    await userEvent.type(filter, 'quote-5');
    expect(keysIn(document.body)).toEqual(['QUOTE-5']);
    await userEvent.clear(filter);
    await userEvent.type(filter, 'make a claim');
    expect(screen.getByRole('status')).toHaveTextContent('Showing 5 of 6 slices');
    // The headings still count what is there, not what the filter lets through.
    expect(within(column('Ready for release')).getByText('3 slices')).toBeVisible();
  });
});

describe('the release board with the released column hidden', () => {
  it('shows released by default, and hides it with a tick box that is remembered', async () => {
    const { unmount } = await renderRelease();
    expect(tick('Show released')).toBeChecked();
    await userEvent.click(tick('Show released'));
    expect(screen.queryByRole('region', { name: /^Released/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'CLAIM-2' })).not.toBeInTheDocument();
    expect(stored().showReleased).toBe(false);
    // The opening line still says what went out: hiding a column does not change what is true.
    expect(screen.getByText(/1 slice released in the last 14 days\.$/)).toBeVisible();
    unmount();
    await renderRelease();
    expect(tick('Show released')).not.toBeChecked();
    expect(screen.queryByRole('region', { name: /^Released/ })).not.toBeInTheDocument();
  });

  it('counts a filter against the columns that are showing', async () => {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ showReleased: false, filter: 'claim' }));
    await renderRelease();
    expect(screen.getByRole('status')).toHaveTextContent('Showing 4 of 5 slices');
  });
});

describe('the release board grouped by repo', () => {
  it('is off by default, and remembered once ticked', async () => {
    const { unmount } = await renderRelease();
    expect(tick('Group by repo')).not.toBeChecked();
    expect(screen.queryByRole('button', { name: 'Collapse all' })).not.toBeInTheDocument();
    await userEvent.click(tick('Group by repo'));
    expect(stored().groupByRepo).toBe(true);
    unmount();
    await renderRelease();
    expect(tick('Group by repo')).toBeChecked();
  });

  it('has a lane per repo in name order, with No repo last, under the same three headings', async () => {
    await renderRelease();
    await userEvent.click(tick('Group by repo'));
    expect(laneNames()).toEqual(['insurer/claims-service', 'insurer/ios-app', 'No repo']);
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Ready for release',
      'In release testing',
      'Released, last 14 days',
    ]);
    expect(keysIn(lane('insurer/claims-service'))).toEqual(['CLAIM-4', 'CLAIM-6', 'CLAIM-2']);
    expect(keysIn(lane('insurer/ios-app'))).toEqual(['CLAIM-4']);
    // A slice with no tasks at all has no repo either.
    expect(keysIn(lane('No repo'))).toEqual(['CLAIM-8', 'CLAIM-3', 'QUOTE-5']);
    expect(
      within(lane('insurer/claims-service')).getByText(
        '3 slices: 2 ready for release, 1 released, 1 blocked',
      ),
    ).toBeVisible();
  });

  it('shows a slice with tasks in two repos in both lanes, each with its own tasks, and says so', async () => {
    await renderRelease();
    await userEvent.click(tick('Group by repo'));
    const inService = item('CLAIM-4', lane('insurer/claims-service'));
    expect(within(inService).getByText('Also in insurer/ios-app')).toBeVisible();
    expect(within(inService).getByRole('list', { name: 'Tasks in insurer/claims-service' })).toBeVisible();
    expect(
      within(inService).queryByRole('list', { name: 'Tasks in insurer/ios-app' }),
    ).not.toBeInTheDocument();
    const inApp = item('CLAIM-4', lane('insurer/ios-app'));
    expect(within(inApp).getByText('Also in insurer/claims-service')).toBeVisible();
    expect(within(inApp).getByRole('link', { name: /^CLAIM-42/ })).toBeVisible();
    // One repo only: nothing to add.
    expect(within(item('CLAIM-6')).queryByText(/Also in/)).not.toBeInTheDocument();
  });

  it('folds one lane, or all of them, and remembers which', async () => {
    const { unmount } = await renderRelease();
    await userEvent.click(tick('Group by repo'));
    const fold = screen.getByRole('button', { name: 'insurer/ios-app' });
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(keysIn(lane('insurer/ios-app'))).toEqual([]);
    // Folded, the lane still says what it holds.
    expect(within(lane('insurer/ios-app')).getByText('1 slice: 1 ready for release')).toBeVisible();
    expect(stored().collapsedLanes).toEqual(['insurer/ios-app']);

    await userEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(keysIn(document.body)).toEqual([]);
    expect(stored().collapsedLanes).toEqual(['insurer/claims-service', 'insurer/ios-app', '']);
    unmount();
    await renderRelease();
    expect(keysIn(document.body)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(keysIn(lane('No repo'))).toEqual(['CLAIM-8', 'CLAIM-3', 'QUOTE-5']);
    expect(stored().collapsedLanes).toEqual([]);
  });

  it('leaves the released out of the lanes when that column is hidden', async () => {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ groupByRepo: true, showReleased: false }));
    await renderRelease();
    expect(keysIn(lane('insurer/claims-service'))).toEqual(['CLAIM-4', 'CLAIM-6']);
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(2);
  });

  it('says so when the filter leaves no lane', async () => {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ groupByRepo: true, filter: 'nothing like this' }));
    await renderRelease();
    expect(screen.getByText('Nothing here')).toBeVisible();
  });
});

describe('what the release board remembers', () => {
  it('is read defensively: one bad value does not throw the rest away', async () => {
    localStorage.setItem(
      VIEW_KEY,
      JSON.stringify({ groupByRepo: true, showReleased: 'no', filter: 7, collapsedLanes: 'all' }),
    );
    await renderRelease();
    expect(tick('Group by repo')).toBeChecked();
    expect(tick('Show released')).toBeChecked();
    expect(screen.getByRole('searchbox', { name: 'Filter' })).toHaveValue('');
    expect(keysIn(lane('insurer/ios-app'))).toEqual(['CLAIM-4']);
  });

  it('survives rubbish, and a list far too long', async () => {
    localStorage.setItem(VIEW_KEY, '{not json');
    const { unmount } = await renderRelease();
    expect(column('Ready for release')).toBeVisible();
    unmount();
    localStorage.setItem(
      VIEW_KEY,
      JSON.stringify({ groupByRepo: true, collapsedLanes: Array.from({ length: 5000 }, (_, i) => `r${i}`) }),
    );
    await renderRelease();
    expect(keysIn(lane('insurer/ios-app'))).toEqual(['CLAIM-4']);
  });
});

describe('the release board on a phone', () => {
  it('stacks the columns as sections that fold, and remembers which are folded', async () => {
    narrow(true);
    const { unmount } = await renderRelease();
    const fold = screen.getByRole('button', { name: 'Ready for release' });
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: 'CLAIM-4' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'CLAIM-3' })).toBeVisible();
    expect(within(column('Ready for release')).getByText('3 slices')).toBeVisible();
    expect(stored().collapsed).toEqual(['ready-for-release']);
    unmount();
    await renderRelease();
    expect(screen.getByRole('button', { name: 'Ready for release' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  it('puts the repos inside each column as sub-headings when grouped, with nothing to collapse all at once', async () => {
    narrow(true);
    localStorage.setItem(VIEW_KEY, JSON.stringify({ groupByRepo: true }));
    await renderRelease();
    expect(screen.queryByRole('button', { name: 'Collapse all' })).not.toBeInTheDocument();
    const ready = column('Ready for release');
    expect(
      within(ready)
        .getAllByRole('heading', { level: 3 })
        .map((h) => h.textContent),
    ).toEqual(['insurer/claims-service', 'insurer/ios-app', 'No repo']);
    expect(
      keysIn(within(ready).getByRole('list', { name: 'Ready for release: insurer/claims-service' })),
    ).toEqual(['CLAIM-4', 'CLAIM-6']);
  });

  it('on a wide screen there is nothing to fold, whatever was folded on a phone', async () => {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ collapsed: ['ready-for-release'] }));
    narrow(false);
    await renderRelease();
    expect(screen.queryByRole('button', { name: 'Ready for release' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'CLAIM-4' })).toBeVisible();
  });
});
