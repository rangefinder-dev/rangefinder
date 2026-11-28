import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { forgetEverything } from './cache';
import { ToilPage } from './ToilPage';
import { jsonResponse, mockFetch } from './test/fixtures';

const item = (
  key: string,
  title: string,
  team: string | null,
  last30: number,
  last90: number,
  more = {},
) => ({
  key,
  title,
  url: null,
  team,
  last30: { count: last30, atLeast: false },
  last90: { count: last90, atLeast: false },
  lastAt: last90 > 0 ? '2026-11-21T08:00:00.000Z' : null,
  unreadable: false,
  ...more,
});
const page = {
  asOf: '2026-11-23T09:00:00.000Z',
  team: null,
  windows: [30, 90],
  items: [
    item('TOIL-1', 'Restart the claims queue worker by hand', 'claims', 3, 5),
    item('TOIL-2', 'Re-run the nightly quote import', 'sales', 1, 2, {
      url: 'https://example.atlassian.net/browse/TOIL-2',
    }),
    item('TOIL-3', 'Rotate the test certificates', null, 0, 0),
  ],
  notLookedAt: 0,
  canRecord: true,
  create: {
    how: 'Rangefinder does not create toil items: make one in the tracker, of the issue type "Toil", and it is listed here. The text below is a start for it.',
    text: 'Toil: (what is done by hand, in a line)\nHow often it happens:',
  },
  notes: [],
};
const show = () =>
  render(
    <MemoryRouter>
      <ToilPage />
    </MemoryRouter>,
  );

afterEach(() => forgetEverything());

describe('the Toil page', () => {
  it('lists the toil items by team, the most often lately first, with the counts for the last 30 and 90 days, the window and when it was read; no person is on it', async () => {
    const fetchMock = mockFetch(jsonResponse(200, page));
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Toil' })).toBeVisible();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/toil');
    expect(
      screen.getByText(
        'How often each toil item was recorded as having happened again in the last 30 and the last 90 days, up to 23 Nov 2026 09:00 UTC, when this was read.',
      ),
    ).toBeVisible();
    const claims = screen.getByRole('region', { name: 'claims' });
    expect(within(claims).getAllByRole('listitem')).toHaveLength(1);
    expect(claims).toHaveTextContent(
      'TOIL-1 Restart the claims queue worker by hand: 3 times in the last 30 days, 5 in the last 90. Last happened 2026-11-21.',
    );
    const sales = screen.getByRole('region', { name: 'sales' });
    expect(
      within(sales).getByRole('link', { name: 'Open TOIL-2 in the tracker (opens in a new tab)' }),
    ).toHaveAttribute('href', 'https://example.atlassian.net/browse/TOIL-2');
    const none = screen.getByRole('region', { name: 'No team' });
    expect(none).toHaveTextContent(
      'TOIL-3 Rotate the test certificates: not recorded as having happened in the last 90 days.',
    );
    // How a new one is made: text to copy.
    expect(screen.getByText(page.create.how)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy the text for a new toil item' })).toBeVisible();
  });

  it('"Happened again" is one act: it sends what happened where that was typed, and the page then shows the counts the tracker holds', async () => {
    const after = { ...page, items: [item('TOIL-1', page.items[0]?.title ?? '', 'claims', 4, 6)] };
    const fetchMock = mockFetch(jsonResponse(200, page), jsonResponse(200, after));
    show();
    const claims = await screen.findByRole('region', { name: 'claims' });
    await userEvent.type(
      within(claims).getByLabelText('What happened to TOIL-1 (optional)'),
      'Stuck after the deploy.',
    );
    await userEvent.click(within(claims).getByRole('button', { name: 'TOIL-1 happened again' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const [path, init] = fetchMock.mock.calls[1] ?? [];
    expect(path).toBe('/api/toil/TOIL-1/occurrences');
    expect(JSON.parse(String(init?.body))).toEqual({ note: 'Stuck after the deploy.' });
    expect(await screen.findByText(/4 times in the last 30 days, 6 in the last 90\./)).toBeVisible();
  });

  it('says "at least" where older occurrences are no longer kept one by one, what could not be read, how many were not looked at, and offers nothing to press where nothing can be recorded', async () => {
    mockFetch(
      jsonResponse(200, {
        ...page,
        canRecord: false,
        notLookedAt: 20,
        notes: [
          '20 toil items were not looked at: the occurrences of the 40 most recently changed are read.',
        ],
        items: [
          item('TOIL-1', 'Restart the worker', 'claims', 120, 120, {
            last30: { count: 120, atLeast: true },
            last90: { count: 120, atLeast: true },
          }),
          item('TOIL-4', 'Clear the cache', 'claims', 0, 0, { unreadable: true }),
        ],
      }),
    );
    show();
    const claims = await screen.findByRole('region', { name: 'claims' });
    expect(claims).toHaveTextContent('at least 120 times in the last 30 days, at least 120 in the last 90.');
    expect(claims).toHaveTextContent(
      'TOIL-4 Clear the cache: its note of occurrences cannot be read, so how often it happened is not known.',
    );
    expect(
      screen.getByText(
        '20 toil items were not looked at: the occurrences of the 40 most recently changed are read.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: /happened again/ })).toBeNull();
  });

  it('a refusal is shown in the server’s words; with no toil item at all the page says so', async () => {
    mockFetch(
      jsonResponse(200, { ...page, items: [page.items[0]] }),
      jsonResponse(400, {
        error: 'occurrence_refused',
        reason: 'What happened is at most 200 characters. Nothing was recorded.',
      }),
    );
    const first = show();
    await userEvent.click(await screen.findByRole('button', { name: 'TOIL-1 happened again' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'What happened is at most 200 characters. Nothing was recorded.',
    );
    first.unmount();
    forgetEverything();
    mockFetch(jsonResponse(200, { ...page, items: [] }));
    show();
    expect(await screen.findByText('No open toil item is recognised here.')).toBeVisible();
  });
});
