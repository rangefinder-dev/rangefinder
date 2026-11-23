import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ReleasePage } from './ReleasePage';
import { release, releaseSlice } from './test/board-fixtures';
import { jsonResponse, mockFetch } from './test/fixtures';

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
const section = (name: RegExp) => screen.getByRole('region', { name });
const item = (key: string) => {
  const found = screen.getByRole('link', { name: key }).closest('li');
  if (!found) throw new Error(`no slice ${key}`);
  return found as HTMLElement;
};

describe('the release view', () => {
  it('asks once and has four sections, nearest to release first, each saying how many it holds', async () => {
    const { fetchMock } = await renderRelease();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/release');
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'In release testing · 0 slices',
      'Ready for release · 3 slices',
      'In testing · 1 slice',
      'Handed over, waiting for testing · 1 slice',
    ]);
    await waitFor(() => expect(document.title).toBe('Release - Rangefinder'));
  });

  it('opens with a line in words: how many are ready, across how many repos, and how many are blocked', async () => {
    await renderRelease();
    expect(screen.getByText('3 slices ready for release across 2 repos; 1 is blocked.')).toBeVisible();
  });

  it.each([
    [[releaseSlice('A-1', 'ready-for-release')], '1 slice ready for release; none is blocked.'],
    [[releaseSlice('A-1', 'in-testing')], 'No slice is ready for release.'],
    [
      [releaseSlice('A-1', 'in-release-testing'), releaseSlice('A-2', 'ready-for-release')],
      '1 slice ready for release; none is blocked. 1 slice in release testing.',
    ],
    [
      [releaseSlice('A-1', 'in-release-testing'), releaseSlice('A-2', 'in-release-testing')],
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
      '2 slices ready for release across 1 repo; 2 are blocked.',
    ],
  ])('words that line for what there is', async (slices, line) => {
    await renderRelease({ ...release(), slices });
    expect(screen.getByText(line)).toBeVisible();
  });

  it('shows each slice with its key linking to its page, its title and its feature', async () => {
    await renderRelease();
    const first = item('CLAIM-4');
    expect(within(first).getByRole('link', { name: 'CLAIM-4' })).toHaveAttribute('href', '/slices/CLAIM-4');
    expect(within(first).getByText('Claim receipt')).toBeVisible();
    expect(within(first).getByText('Make a claim')).toBeVisible();
    expect(
      within(first).getByRole('link', { name: 'Open CLAIM-4 in the tracker (opens in a new tab)' }),
    ).toHaveAttribute('href', 'https://tracker.example/browse/CLAIM-4');
    expect(within(section(/Handed over/)).getByText('No feature')).toBeVisible();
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
      'In testing',
    );
    expect(within(item('CLAIM-8')).getByText('No tasks recorded.')).toBeVisible();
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

  it('says when there is no flag detail, and why', async () => {
    await renderRelease();
    expect(within(item('CLAIM-8')).getByText('No plan is kept on this slice.')).toBeVisible();
    expect(within(item('CLAIM-3')).getByText('The plan could not be read.')).toBeVisible();
    expect(within(item('QUOTE-5')).getByText('The plan was not read.')).toBeVisible();
    expect(
      screen.getByText('Plans were read for 4 slices, nearest to release first; 1 more was not read.'),
    ).toBeVisible();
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

  it('says a section is empty instead of leaving it out', async () => {
    await renderRelease({ ...release(), slices: [releaseSlice('A-1', 'ready-for-release')] });
    expect(within(section(/In testing/)).getByText('Nothing here.')).toBeVisible();
    expect(within(section(/Handed over/)).getByText('Nothing here.')).toBeVisible();
  });

  it('reaches every slice from the keyboard', async () => {
    await renderRelease();
    const wanted = screen.getByRole('link', { name: 'QUOTE-5' });
    for (let i = 0; i < 40 && document.activeElement !== wanted; i += 1) await userEvent.tab();
    expect(document.activeElement).toBe(wanted);
  });

  it('carries no pass or fail colouring, and no control that releases anything', async () => {
    const { container } = await renderRelease();
    const classes = [...container.querySelectorAll('[class]')].map((el) => el.getAttribute('class'));
    expect(classes.join(' ')).not.toMatch(/pass|fail|success|danger|error|green|red\b|good|bad/);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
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
