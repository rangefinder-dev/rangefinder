import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { SlicePage } from './SlicePage';
import { SlicesPage } from './SlicesPage';
import { jsonResponse, mockFetch, sliceDetail, sliceSummary } from './test/fixtures';

const me = {
  user: { id: 'u', name: 'Demo User', email: 'demo@example.com' },
  modules: { plan: false, review: false, boardSummary: false },
};

function renderSlices() {
  return render(
    <MemoryRouter>
      <SlicesPage />
    </MemoryRouter>,
  );
}
function renderSlice() {
  return render(
    <MemoryRouter initialEntries={['/slices/CLAIM-1']}>
      <Routes>
        <Route path="/slices/:key" element={<SlicePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('review minors: messages and accessibility', () => {
  it('says Rangefinder, not the tracker, could not be reached when the server itself is down', async () => {
    mockFetch(new TypeError('Failed to fetch'));
    renderSlices();
    expect(await screen.findByText('Rangefinder could not be reached')).toBeVisible();
    expect(screen.queryByText('The tracker could not be reached')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
  });

  it('announces loading politely', () => {
    mockFetch(jsonResponse(200, { slices: [], problems: [] }));
    renderSlices();
    expect(screen.getByRole('status')).toHaveTextContent('Loading slices');
  });

  it('makes the scrolling slices table a labelled, focusable region', async () => {
    mockFetch(jsonResponse(200, { slices: [sliceSummary], problems: [] }));
    renderSlices();
    // Grouped by feature, each group's table is a region of its own, named after the group.
    const region = await screen.findByRole('region', { name: 'Slices: Make a claim (CLAIM)' });
    expect(region).toHaveAttribute('tabindex', '0');
  });

  it('makes the scrolling tasks table a labelled, focusable region', async () => {
    mockFetch(jsonResponse(200, sliceDetail));
    renderSlice();
    expect(await screen.findByRole('region', { name: 'Tasks' })).toHaveAttribute('tabindex', '0');
  });

  it('keeps a top-level heading while a slice is loading and when it is not found', async () => {
    mockFetch(jsonResponse(404, { error: 'slice_not_found', key: 'CLAIM-1' }));
    renderSlice();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('CLAIM-1');
    expect(await screen.findByText('Slice not found')).toBeVisible();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('CLAIM-1');
  });

  it('titles each page', async () => {
    mockFetch(jsonResponse(200, { slices: [], problems: [] }));
    const list = renderSlices();
    await waitFor(() => expect(document.title).toBe('Slices in flight - Rangefinder'));
    list.unmount();
    mockFetch(jsonResponse(200, sliceDetail));
    renderSlice();
    await waitFor(() => expect(document.title).toBe(`${sliceDetail.slice.title} (CLAIM-1) - Rangefinder`));
  });

  it('keeps keyboard focus on the page after Retry removes the button', async () => {
    let sliceCalls = 0;
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url) => {
      if (url === '/api/me') return jsonResponse(200, me);
      if (url === '/api/teams') return jsonResponse(200, { teams: [], defaultTeam: null });
      sliceCalls += 1;
      return sliceCalls === 1
        ? jsonResponse(502, { error: 'tracker_unavailable' })
        : jsonResponse(200, { slices: [sliceSummary], problems: [] });
    });
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('main')));
    expect(await screen.findByRole('link', { name: 'CLAIM-1' })).toBeVisible();
  });

  it('says who is signed in', async () => {
    mockFetch().mockImplementation(async (url) =>
      url === '/api/me' ? jsonResponse(200, me) : jsonResponse(200, { slices: [], problems: [] }),
    );
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getAllByRole('banner')[0]).toHaveTextContent('Signed in as Demo User'));
  });

  it('shows what the tracker says is hidden, above the slices', async () => {
    const message = '2 slices are hidden: the status "In UAT" is not mapped to a stage.';
    mockFetch(
      jsonResponse(200, { slices: [sliceSummary], problems: [{ code: 'unmapped_status', message }] }),
    );
    renderSlices();
    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.getByRole('heading', { name: 'This view is incomplete' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'CLAIM-1' })).toBeVisible();
  });

  it('shows problems even when no slice is left to show', async () => {
    const message = '5 slices are hidden: the status "Odd" is not mapped to a stage.';
    mockFetch(jsonResponse(200, { slices: [], problems: [{ code: 'unmapped_status', message }] }));
    renderSlices();
    expect(await screen.findByText(message)).toBeVisible();
    expect(screen.getByText('No slices in flight')).toBeVisible();
  });

  it('shows hidden tasks on the slice page', async () => {
    const message = '1 task is hidden: the status "Parked" is not mapped to a stage.';
    mockFetch(jsonResponse(200, { ...sliceDetail, problems: [{ code: 'unmapped_status', message }] }));
    renderSlice();
    expect(await screen.findByText(message)).toBeVisible();
  });

  it('shows no incomplete notice when there are no problems', async () => {
    mockFetch(jsonResponse(200, { slices: [sliceSummary], problems: [] }));
    renderSlices();
    await screen.findByRole('link', { name: 'CLAIM-1' });
    expect(screen.queryByText('This view is incomplete')).not.toBeInTheDocument();
  });

  it('keeps the heading outline in order: the warning on a slice sits under Tasks', async () => {
    const message = '1 task is hidden: the status "Parked" is not mapped to a stage.';
    mockFetch(jsonResponse(200, { ...sliceDetail, problems: [{ code: 'unmapped_status', message }] }));
    renderSlice();
    expect(await screen.findByRole('heading', { level: 3, name: 'This view is incomplete' })).toBeVisible();
  });
});

describe('what is switched on', () => {
  it('says so when it cannot be found out, instead of quietly hiding tabs', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) =>
      String(input).startsWith('/api/me')
        ? jsonResponse(500, { error: 'internal' })
        : jsonResponse(200, { slices: [], problems: [] }),
    );
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /could not find out what is switched on.*some tabs and sections may be missing/i,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(/the server answered 500 \(internal\)/);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
  });

  it('marks Slices as the page being shown on the list and on a slice', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) =>
      String(input).startsWith('/api/me')
        ? jsonResponse(200, me)
        : jsonResponse(200, { slices: [], problems: [] }),
    );
    for (const at of ['/', '/slices/CLAIM-1']) {
      const view = render(
        <MemoryRouter initialEntries={[at]}>
          <App />
        </MemoryRouter>,
      );
      expect(await screen.findByRole('link', { name: 'Slices' })).toHaveAttribute('aria-current', 'page');
      view.unmount();
    }
  });
});
