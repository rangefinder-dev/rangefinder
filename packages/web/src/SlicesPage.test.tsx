import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { SlicesPage } from './SlicesPage';
import { jsonResponse, mockFetch, sliceSummary } from './test/fixtures';

function renderPage() {
  return render(
    <MemoryRouter>
      <SlicesPage />
    </MemoryRouter>,
  );
}

describe('SlicesPage', () => {
  it('lists slices with stage label and progress', async () => {
    const fetchMock = mockFetch(jsonResponse(200, { slices: [sliceSummary], problems: [] }));
    renderPage();

    expect(screen.getByText('Loading slices')).toBeVisible();
    expect(await screen.findByText('Claim for one item with a photo of the receipt')).toBeVisible();
    expect(screen.getByText('In build')).toBeVisible();
    expect(screen.getByText('1 of 4 tasks done')).toBeVisible();
    expect(screen.getByText('Make a claim')).toBeVisible();
    expect(screen.getByRole('link', { name: 'CLAIM-1' })).toHaveAttribute('href', '/slices/CLAIM-1');
    expect(screen.getByRole('heading', { name: 'Slices in flight' })).toBeVisible();
    for (const name of ['Slice', 'Title', 'Feature', 'Stage', 'Progress']) {
      expect(screen.getByRole('columnheader', { name })).toBeVisible();
    }
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/slices');
  });

  it('shows "No slices in flight" and no table when the list is empty', async () => {
    mockFetch(jsonResponse(200, { slices: [], problems: [] }));
    renderPage();

    expect(await screen.findByText('No slices in flight')).toBeVisible();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('offers a retry when the tracker is unavailable, then shows the row', async () => {
    const fetchMock = mockFetch(
      jsonResponse(502, { error: 'tracker_unavailable' }),
      jsonResponse(200, { slices: [sliceSummary], problems: [] }),
    );
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('The tracker could not be reached');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('link', { name: 'CLAIM-1' })).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows "Something went wrong" on a 500', async () => {
    mockFetch(jsonResponse(500, { error: 'internal' }));
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
  });

  it('shows placeholders for a slice with no feature and no tasks', async () => {
    mockFetch(
      jsonResponse(200, {
        slices: [{ ...sliceSummary, featureKey: null, feature: null, progress: { total: 0, teamDone: 0 } }],
        problems: [],
      }),
    );
    renderPage();

    expect(await screen.findByText('None')).toBeVisible();
    expect(screen.getByText('No tasks yet')).toBeVisible();
  });
});
