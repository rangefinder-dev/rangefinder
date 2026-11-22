import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { SlicePage } from './SlicePage';
import { jsonResponse, mockFetch, sliceDetail } from './test/fixtures';

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/slices/CLAIM-1']}>
      <Routes>
        <Route path="/slices/:key" element={<SlicePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('SlicePage', () => {
  it('shows examples with Given, When, Then and the tasks table', async () => {
    const fetchMock = mockFetch(jsonResponse(200, sliceDetail));
    renderPage();

    expect(screen.getByText('Loading slice')).toBeVisible();
    expect(
      await screen.findByRole('heading', { name: /Claim for one item with a photo of the receipt/ }),
    ).toBeVisible();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/slices/CLAIM-1');
    expect(screen.getByText('CLAIM-1')).toBeVisible();
    expect(screen.getByRole('link', { name: 'All slices' })).toHaveAttribute('href', '/');
    expect(screen.getByText('Make a claim')).toBeVisible();
    expect(screen.getByText('In build')).toBeVisible();
    expect(screen.getByText('Claims')).toBeVisible();
    expect(
      screen.getByText('A member can claim for a single item by photographing the receipt.'),
    ).toBeVisible();

    expect(screen.getByText('Given')).toBeVisible();
    expect(screen.getByText('When')).toBeVisible();
    expect(screen.getByText('Then')).toBeVisible();
    expect(screen.getByText('a member with an active policy')).toBeVisible();
    expect(screen.getByText('they submit one item with a receipt photo')).toBeVisible();
    expect(screen.getByText('the claim is lodged and they see a reference number')).toBeVisible();

    const table = screen.getByRole('table');
    for (const name of ['Task', 'Title', 'Stage', 'Repo']) {
      expect(within(table).getByRole('columnheader', { name })).toBeVisible();
    }
    expect(within(table).getByText('CLAIM-2')).toBeVisible();
    expect(within(table).getByText('Receipt upload endpoint')).toBeVisible();
    expect(within(table).getByText('In review')).toBeVisible();
    expect(within(table).getByText('claims-api')).toBeVisible();
    expect(within(table).getByText('Claim form screen')).toBeVisible();
    expect(within(table).getByText('None')).toBeVisible();
  });

  it('shows placeholders for a slice with nothing recorded', async () => {
    mockFetch(
      jsonResponse(200, {
        slice: { ...sliceDetail.slice, featureKey: null, intent: '', examples: [], owningTeam: null },
        feature: null,
        tasks: [],
        problems: [],
      }),
    );
    renderPage();

    expect(await screen.findByText('No examples agreed yet')).toBeVisible();
    expect(screen.getByText('No feature')).toBeVisible();
    expect(screen.getByText('No intent recorded')).toBeVisible();
    expect(screen.getByText('Unassigned')).toBeVisible();
    expect(screen.getByText('No tasks yet')).toBeVisible();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('shows "Slice not found" with a link back to the list on a 404', async () => {
    mockFetch(jsonResponse(404, { error: 'slice_not_found', key: 'CLAIM-1' }));
    renderPage();

    expect(await screen.findByText('Slice not found')).toBeVisible();
    expect(screen.getAllByRole('link').some((link) => link.getAttribute('href') === '/')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('offers a retry when the tracker is unavailable', async () => {
    mockFetch(jsonResponse(502, { error: 'tracker_unavailable' }));
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('The tracker could not be reached');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
  });
});
