import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { SlicePage } from './SlicePage';
import { jsonResponse, mockFetch, sliceDetail } from './test/fixtures';

const log = {
  entries: [
    {
      at: '2026-11-23T09:05:00.000Z',
      by: 'Ana Lima',
      what: 'Plan 0123456789ab approved: 2 tasks created, 0 already there',
    },
    { at: '2026-11-22T16:40:00.000Z', by: 'Demo User', what: 'Plan 0123456789ab submitted (2 tasks)' },
    // Two acts in one minute by one person read the same; both are shown.
    { at: '2026-11-22T16:40:00.000Z', by: 'Demo User', what: 'Plan 0123456789ab submitted (2 tasks)' },
  ],
};

function renderWith(answer: () => Response) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (url) => {
    const path = String(url);
    if (path.endsWith('/gate-log')) return answer();
    if (path.endsWith('/pull-requests'))
      return jsonResponse(200, { configured: false, pullRequests: [], notes: [] });
    return jsonResponse(200, sliceDetail);
  });
  render(
    <MemoryRouter initialEntries={['/slices/CLAIM-1']}>
      <Routes>
        <Route path="/slices/:key" element={<SlicePage />} />
      </Routes>
    </MemoryRouter>,
  );
  return fetchMock;
}

describe('the gate log on a slice', () => {
  it('lists what was recorded: when, who and what, as the server ordered it', async () => {
    const fetchMock = renderWith(() => jsonResponse(200, log));
    const region = await screen.findByRole('region', { name: 'Gate log' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('heading', { level: 2, name: 'Gate log' })).toBeVisible();
    expect(fetchMock.mock.calls.some(([url]) => url === '/api/slices/CLAIM-1/gate-log')).toBe(true);
    for (const name of ['When', 'Who', 'What']) {
      expect(within(region).getByRole('columnheader', { name })).toBeVisible();
    }
    const rows = within(region).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    const first = rows[0] as HTMLElement;
    expect(within(first).getByText('2026-11-23 09:05 UTC')).toHaveAttribute(
      'datetime',
      '2026-11-23T09:05:00.000Z',
    );
    expect(within(first).getByText('Ana Lima')).toBeVisible();
    expect(within(first).getByText(/approved: 2 tasks created/)).toBeVisible();
  });

  it('says so when nothing has been recorded', async () => {
    renderWith(() => jsonResponse(200, { entries: [] }));
    expect(await screen.findByText('Nothing has been recorded for this slice yet.')).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Gate log' })).not.toBeInTheDocument();
  });

  it('fails on its own: the slice stays readable and the section offers a retry', async () => {
    let fail = true;
    renderWith(() => (fail ? jsonResponse(502, { error: 'tracker_unavailable' }) : jsonResponse(200, log)));
    expect(await screen.findByText('The tracker could not be reached')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Gate log' })).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Tasks' })).toBeVisible();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Ana Lima')).toBeVisible();
  });

  it('shows what is recorded as text, never as markup', async () => {
    renderWith(() =>
      jsonResponse(200, {
        entries: [{ at: '2026-11-23T09:05:00.000Z', by: '<b>Eve</b>', what: '<img src=x onerror=alert(1)>' }],
      }),
    );
    expect(await screen.findByText('<b>Eve</b>')).toBeVisible();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeVisible();
    expect(document.querySelector('img')).toBeNull();
  });
});

describe('addresses in the gate log', () => {
  it('are links in what was recorded', async () => {
    renderWith(() =>
      jsonResponse(200, {
        entries: [
          {
            at: '2026-11-23T09:05:00.000Z',
            by: 'Ana Lima',
            what: 'Released, see https://example.com/notes.',
          },
        ],
      }),
    );
    const link = await screen.findByRole('link', { name: 'https://example.com/notes (opens in a new tab)' });
    expect(link).toHaveAttribute('href', 'https://example.com/notes');
    expect(link.closest('td')).toHaveTextContent('Released, see https://example.com/notes.');
  });
});

describe('a gate comment in the gate log', () => {
  it('is shown on the slice page like any other line: the gate, the reason, the words, who and when', async () => {
    const what =
      'Gate comment [column-limit] on the move to In build: In build already holds 4 of 4 tasks. That is the limit the team set. Comment: Agreed at the stand-up.';
    renderWith(() =>
      jsonResponse(200, { entries: [{ at: '2026-11-25T10:12:00.000Z', by: 'Ana Lima', what }] }),
    );
    const region = await screen.findByRole('region', { name: 'Gate log' });
    const cells = within(within(region).getAllByRole('row')[1] as HTMLElement).getAllByRole('cell');
    expect(cells.map((cell) => cell.textContent)).toEqual(['2026-11-25 10:12 UTC', 'Ana Lima', what]);
  });
});
