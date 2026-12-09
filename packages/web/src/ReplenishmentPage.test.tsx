import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { forgetEverything } from './cache';
import { ReplenishmentPage } from './ReplenishmentPage';
import { jsonResponse, mockFetch } from './test/fixtures';

const slice = (key: string, place: number | null, over: Record<string, unknown> = {}) => ({
  key,
  title: `Slice ${key}`,
  url: null,
  feature: { key: 'CLAIM', title: 'Make a claim' },
  place,
  ...over,
});
const view = {
  asOf: '2026-11-23T09:00:00.000Z',
  team: null,
  committed: {
    ranked: true,
    slices: [slice('A-9', 1, { claimable: true }), slice('A-2', 2, { kind: 'spike' })],
    notListed: 3,
    claimedByOthers: 2,
  },
  slots: { limit: 5, used: 3, free: 2 },
  words:
    '2 slots are free: 3 of 5 slices between Specifying and In testing. Next to claim from Committed, in rank order: A-9, A-2.',
  notes: ['A note from the tracker.'],
};
const show = () =>
  render(
    <MemoryRouter>
      <ReplenishmentPage />
    </MemoryRouter>,
  );

afterEach(() => forgetEverything());

describe('the replenishment view', () => {
  it('says what to claim and how many slots are free, and lists Committed in rank order with the first claimable slice marked; nothing on it can be moved', async () => {
    const fetchMock = mockFetch(jsonResponse(200, view));
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Replenishment' })).toBeVisible();
    expect(await screen.findByText(view.words)).toBeVisible();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/replenishment');
    const committed = screen.getByRole('region', { name: 'Committed, in rank order' });
    const rows = within(committed).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      '1. A-9 Slice A-9 Make a claim The first this team could claim',
      '2. A-2 Slice A-2 Make a claim Spike',
    ]);
    expect(within(committed).getByRole('link', { name: 'A-9' })).toHaveAttribute('href', '/slices/A-9');
    expect(committed).toHaveTextContent('3 more are not listed.');
    expect(committed).toHaveTextContent(
      '2 committed slices have been claimed by other teams and are not listed.',
    );
    const slots = screen.getByRole('region', { name: 'Slice slots' });
    expect(slots).toHaveTextContent('3 of 5 slices between Specifying and In testing. 2 slots free.');
    expect(screen.queryByRole('region', { name: 'Planning' })).toBeNull();
    expect(screen.getByText('A note from the tracker.')).toBeVisible();
    expect(screen.getByText('Read 23 Nov 2026 09:00 UTC. Nothing is moved from here.')).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the shaping state of a slice when it was read, and says nothing of it when it was not', async () => {
    mockFetch(
      jsonResponse(200, {
        ...view,
        shapedRead: true,
        committed: {
          ...view.committed,
          slices: [
            slice('A-9', 1, { shaping: 'ready' }),
            slice('A-2', 2, { shaping: 'not-ready', notReadyWhy: 'No design is linked' }),
            slice('A-3', 3, { shaping: 'no-specification' }),
          ],
        },
      }),
    );
    show();
    const committed = await screen.findByRole('region', { name: 'Committed, in rank order' });
    const text = within(committed)
      .getAllByRole('listitem')
      .map((row) => row.textContent);
    expect(text[0]).toContain('Meets the ready conditions');
    expect(text[1]).toContain('Not ready: No design is linked');
    expect(text[2]).toContain('No specification yet');
  });

  it('with no rank the list is not numbered and is not called an order; with no limit there are no free places to say', async () => {
    mockFetch(
      jsonResponse(200, {
        ...view,
        committed: {
          ranked: false,
          slices: [slice('A-2', null), slice('A-9', null)],
          notListed: 0,
          claimedByOthers: 0,
        },
        slots: { limit: null, used: 3, free: null },
        words:
          'No slice limit is set (board.sliceLimit), so there is no number of free slots. Some committed slices have no rank, so the order to claim in is not known here, and no slice is marked.',
      }),
    );
    show();
    const committed = await screen.findByRole('region', { name: 'Committed, in key order' });
    expect(within(committed).getAllByRole('listitem')[0]?.textContent).toBe('A-2 Slice A-2 Make a claim');
    expect(screen.getByRole('region', { name: 'Slice slots' })).toHaveTextContent(
      '3 slices. No limit is set.',
    );
  });

  it('a suggested limit is called suggested; and what is shaped before Planning is counted only when the box is ticked, which asks again saying so', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url) =>
      jsonResponse(200, {
        ...view,
        slots: { limit: 6, used: 3, free: 3, limitSuggested: true },
        shapedRead: String(url).includes('shaped=1'),
      }),
    );
    show();
    expect(await screen.findByRole('region', { name: 'Slice slots' })).toHaveTextContent(
      '3 of 6 slices between Specifying and In testing, the suggested limit. 3 slots free.',
    );
    const box = screen.getByRole('checkbox', {
      name: 'Also look at the slices before Planning for being shaped and not started (reads their specifications)',
    });
    expect(box).not.toBeChecked();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/replenishment']);
    await userEvent.click(box);
    await waitFor(() =>
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        '/api/replenishment',
        '/api/replenishment?shaped=1',
      ]),
    );
    expect(await screen.findByText(/The slices before Planning were looked at too/)).toBeVisible();
  });

  it('says how many slices before Planning were not looked at when the box is ticked and the reading was cut', async () => {
    mockFetch(jsonResponse(200, { ...view, shapedRead: true, shapedNotLookedAt: 12 }));
    show();
    expect(
      await screen.findByText(
        'The slices before Planning were looked at too: shaped and not started counts those that meet every ready condition. 12 slices before Planning were not looked at: at most 30 are read, nearest to Planning first, and a reading that fails stops there.',
      ),
    ).toBeVisible();
  });
});
