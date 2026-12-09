import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { SlicePage } from './SlicePage';
import { jsonResponse, mockFetch, sliceDetail } from './test/fixtures';

const whyWithCard = {
  canWrite: true,
  positionWhy: null,
  below: null,
  notices: [],
  card: {
    canWrite: true,
    card: {
      tier: 'must-have',
      by: 'Ana Lima',
      at: '2026-11-25T09:00:00.000Z',
      earlier: [],
    },
    neededBySaid: null,
    notices: [],
  },
};

describe('the slice card on the slice’s page', () => {
  it('comes with the why of the position, in that one request: the page asks for no card of its own', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url) => {
      const path = String(url);
      if (path.endsWith('/gate-log')) return jsonResponse(200, { entries: [] });
      if (path.includes('/position-why')) return jsonResponse(200, whyWithCard);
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
    expect(await screen.findByRole('heading', { level: 2, name: 'Slice card' })).toBeVisible();
    expect(screen.getByText('Must have: no reason given')).toBeVisible();
    const asked = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(asked).toContain('/api/slices/CLAIM-1/position-why?with=card');
    expect(asked.filter((path) => path.endsWith('/card'))).toEqual([]);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
  });

  it('shows the authority agreed at commitment from the same request, for a committed slice, with no request of its own', async () => {
    const fetchMock = mockFetch();
    const authority = {
      canWrite: true,
      note: {
        version: 1,
        sliceKey: 'CLAIM-1',
        ownerSettles: 'Wording.',
        goesUp: 'Payout rules.',
        decider: 'Raj Patel',
        by: 'Ana Lima',
        at: '2026-12-09T09:00:00.000Z',
      },
      advice: [],
      notices: [],
    };
    fetchMock.mockImplementation(async (url) => {
      const path = String(url);
      if (path.endsWith('/gate-log')) return jsonResponse(200, { entries: [] });
      if (path.includes('/position-why')) return jsonResponse(200, { ...whyWithCard, authority });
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
    expect(await screen.findByRole('heading', { level: 2, name: 'Authority at commitment' })).toBeVisible();
    expect(screen.getByText('Raj Patel')).toBeVisible();
    const asked = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(asked.filter((path) => path.endsWith('/authority'))).toEqual([]);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
  });

  it('links to the page of the slice’s feature, where its slices, its rough count and how it was funded are', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url) =>
      String(url).endsWith('/gate-log') ? jsonResponse(200, { entries: [] }) : jsonResponse(200, sliceDetail),
    );
    render(
      <MemoryRouter initialEntries={['/slices/CLAIM-1']}>
        <Routes>
          <Route path="/slices/:key" element={<SlicePage />} />
        </Routes>
      </MemoryRouter>,
    );
    const link = await screen.findByRole('link', { name: 'Its slices and notes' });
    expect(link).toHaveAttribute('href', `/features/${sliceDetail.feature?.key}`);
  });
});
