import type { ChangesResponse } from '@rangefinder-dev/core/model';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChangesPage } from './ChangesPage';
import { forgetEverything, refreshEverything } from './cache';
import { ModulesContext } from './modules';
import { jsonResponse, mockFetch } from './test/fixtures';

const evil = '<img src=x onerror=alert(1)>';
const changes = (more: Partial<ChangesResponse> = {}): ChangesResponse => ({
  team: null,
  window: '24h',
  since: '2026-11-22T12:00:00.000Z',
  generatedAt: '2026-11-23T12:00:00.000Z',
  oldestReadingAt: '2026-11-23T12:00:00.000Z',
  historyHeldMinutes: null,
  lines: [
    {
      at: '2026-11-23T10:05:00.000Z',
      kind: 'merge',
      what: `Merged to main in insurer/claims: pull request #17, "${evil}"`,
      about: 'CLAIM-11, a task of Claim for one item (CLAIM-1), part of Make a claim',
      url: 'https://github.example.com/insurer/claims/pull/17',
    },
    {
      at: '2026-11-23T09:00:00.000Z',
      kind: 'flag-step',
      what: 'Flag recorded as on for everyone',
      about: 'Claim for one item (CLAIM-1), part of Make a claim',
      url: '/slices/CLAIM-1',
    },
    {
      at: '2026-11-23T00:00:00.000Z',
      dayOnly: true,
      kind: 'release',
      what: 'Release 2026.11 marked released in the tracker',
      about: null,
      url: '/releases/rel-1',
    },
  ],
  notShown: 0,
  cannotSee: ['Deployments: Rangefinder is told of none.', 'Configuration changed outside these systems.'],
  notes: [],
  ...more,
});
const on = { plan: false, review: false, boardSummary: true, operate: true };

function show(answer: (url: string) => Response, modules: Record<string, boolean> | null = on) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (url) => answer(String(url)));
  render(
    <ModulesContext.Provider value={modules as never}>
      <MemoryRouter initialEntries={['/changes']}>
        <ChangesPage />
      </MemoryRouter>
    </ModulesContext.Provider>,
  );
  return fetchMock;
}

afterEach(() => {
  cleanup();
  forgetEverything();
  vi.restoreAllMocks();
});

describe('What changed recently', () => {
  it('a release is shown on the day the tracker says, as a date, wherever in the list it is placed', async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void written.push(text) },
    });
    show(() =>
      jsonResponse(
        200,
        changes({
          lines: [
            {
              at: '2026-11-23T12:00:00.000Z',
              dayOnly: true,
              day: '2026-11-24',
              kind: 'release',
              what: 'Release 2026.12 marked released in the tracker on 2026-11-24',
              about: null,
              url: '/releases/rel-2',
            },
          ],
        }),
      ),
    );
    const item = within(await screen.findByRole('list', { name: 'Changes, newest first' })).getByRole(
      'listitem',
    );
    expect(item.querySelector('.key')).toHaveTextContent(/^2026-11-24$/);
    await userEvent.click(screen.getByRole('button', { name: 'Copy as Markdown' }));
    await waitFor(() => expect(written[0]).toContain('- 2026-11-24: Release 2026.12'));
  });

  it('says how fresh each kind is and when its oldest reading was made, and Refresh asks the server to read afresh', async () => {
    const fetchMock = show(() =>
      jsonResponse(200, changes({ oldestReadingAt: '2026-11-23T11:56:00.000Z', historyHeldMinutes: 5 })),
    );
    expect(
      await screen.findByText(
        "Oldest reading: 2026-11-23 11:56 UTC. Moves to Released come from the tracker's history of status changes, which is held for up to 5 minutes, so a move may be that much behind. Merges, releases and flag steps are read each time this page asks. Refresh reads all of it again, at most once a minute.",
      ),
    ).toBeVisible();
    expect(screen.queryByText(/each time this page is opened/)).toBeNull();
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/changes?window=24h');
    refreshEverything();
    await waitFor(() =>
      expect(fetchMock.mock.calls.map((call) => String(call[0]))).toContain(
        '/api/changes?window=24h&fresh=1',
      ),
    );
  });

  it('where the tracker holds no history, every kind is said to be read each time', async () => {
    show(() => jsonResponse(200, changes()));
    expect(
      await screen.findByText(
        'Oldest reading: 2026-11-23 12:00 UTC. Every kind is read each time this page asks. Refresh reads all of it again, at most once a minute.',
      ),
    ).toBeVisible();
  });

  it('lists each change newest first with when, what, what it is about and a link; text from outside is only ever text', async () => {
    show(() => jsonResponse(200, changes()));
    const list = await screen.findByRole('list', { name: 'Changes, newest first' });
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent('2026-11-23 10:05 UTC');
    expect(items[0]).toHaveTextContent('Merge');
    expect(items[0]).toHaveTextContent(evil);
    expect(document.querySelector('img')).toBeNull();
    expect(items[0]).toHaveTextContent(
      'CLAIM-11, a task of Claim for one item (CLAIM-1), part of Make a claim',
    );
    // A link out to source control opens there; a page of Rangefinder's own is a link within it.
    expect(within(items[0] as HTMLElement).getByRole('link', { name: /pull request/i })).toHaveAttribute(
      'href',
      'https://github.example.com/insurer/claims/pull/17',
    );
    expect(within(items[1] as HTMLElement).getByRole('link', { name: 'Open the slice' })).toHaveAttribute(
      'href',
      '/slices/CLAIM-1',
    );
    // Only the day of a release is known: no time is shown for it.
    expect(items[2]).toHaveTextContent('2026-11-23');
    expect(items[2]).not.toHaveTextContent('00:00');
  });

  it('says plainly what it cannot see, every time, and what made this reading less than whole', async () => {
    show(() =>
      jsonResponse(
        200,
        changes({
          lines: [],
          notes: ['Source control is not connected here, so merges are not listed.'],
          notShown: 4,
        }),
      ),
    );
    const cannot = await screen.findByRole('list', { name: 'What this page cannot see' });
    expect(cannot).toHaveTextContent('Deployments: Rangefinder is told of none.');
    expect(cannot).toHaveTextContent('Configuration changed outside these systems.');
    expect(screen.getByText('Source control is not connected here, so merges are not listed.')).toBeVisible();
    expect(screen.getByText('Nothing was found in this window.')).toBeVisible();
    expect(screen.getByText('4 older changes are not shown.')).toBeVisible();
  });

  it('the window is chosen from three, and choosing one asks again', async () => {
    const fetchMock = show((url) =>
      jsonResponse(200, changes({ window: url.includes('window=7d') ? '7d' : '24h' })),
    );
    await screen.findByRole('list', { name: 'Changes, newest first' });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/changes?window=24h');
    const group = screen.getByRole('group', { name: 'How far back' });
    expect(
      within(group)
        .getAllByRole('radio')
        .map((radio) => radio.getAttribute('value')),
    ).toEqual(['24h', '3d', '7d']);
    await userEvent.click(within(group).getByLabelText('7 days'));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((call) => String(call[0]) === '/api/changes?window=7d')).toBe(true),
    );
  });

  it('copies the list as Markdown', async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void written.push(text) },
    });
    show(() => jsonResponse(200, changes()));
    await userEvent.click(await screen.findByRole('button', { name: 'Copy as Markdown' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Copied.'));
    expect(written[0]).toContain('# What changed recently: the last 24 hours');
    expect(written[0]).toContain('<https://github.example.com/insurer/claims/pull/17>');
    expect(written[0]).toContain('What this cannot see:');
  });

  it('with the module off the page says so and asks for nothing', async () => {
    const fetchMock = show(() => jsonResponse(200, changes()), { ...on, operate: false });
    expect(screen.getByText(/switched off for this deployment \(modules\.operate\)/)).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
