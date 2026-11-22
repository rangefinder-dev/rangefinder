import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ModulesContext } from './modules';
import { SlicePage } from './SlicePage';
import { jsonResponse, mockFetch, sliceDetail } from './test/fixtures';

const pulls = {
  configured: true,
  pullRequests: [
    {
      repo: 'insurer/claims-service',
      number: 41,
      title: 'CLAIM-11 Data change: claims table',
      state: 'merged',
      draft: false,
      url: 'https://git.insurer.example/insurer/claims-service/pull/41',
      updatedAt: '2026-11-17T02:30:00.000Z',
      mentions: ['CLAIM-11'],
    },
    {
      repo: 'insurer/claims-service',
      number: 42,
      title: 'CLAIM-12 Backend change: submit claim endpoint',
      state: 'open',
      draft: true,
      url: null,
      updatedAt: '2026-11-20T21:15:00.000Z',
      mentions: ['CLAIM-12'],
    },
  ],
  notes: ['insurer/ios-app is not a repo Rangefinder is set up to read, so its pull requests are not shown.'],
};

function renderWith(pullAnswer: () => Response) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (url) => {
    // The gate log is another section with its own load; here it has nothing to say.
    if (String(url).endsWith('/gate-log')) return jsonResponse(200, { entries: [] });
    return String(url).endsWith('/pull-requests') ? pullAnswer() : jsonResponse(200, sliceDetail);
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

describe('pull requests on a slice', () => {
  it('lists them with their state in words, linking only when there is a safe address', async () => {
    renderWith(() => jsonResponse(200, pulls));
    const link = await screen.findByRole('link', { name: 'insurer/claims-service #41' });
    expect(link).toHaveAttribute('href', pulls.pullRequests[0]?.url);
    expect(link).toHaveAttribute('rel', 'noreferrer');
    expect(screen.getByText('Merged')).toBeVisible();
    expect(screen.getByText('Draft')).toBeVisible();
    expect(screen.getByText('insurer/claims-service #42')).toBeVisible();
    expect(screen.queryByRole('link', { name: 'insurer/claims-service #42' })).not.toBeInTheDocument();
    expect(screen.getByText(/insurer\/ios-app is not a repo/)).toBeVisible();
  });

  it('is absent when no source control is configured', async () => {
    const fetchMock = renderWith(() => jsonResponse(200, { configured: false, pullRequests: [], notes: [] }));
    await screen.findByRole('heading', { name: 'Tasks' });
    // The slice, then its pull requests and its gate log.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole('heading', { name: 'Pull requests' })).not.toBeInTheDocument();
  });

  it('says so when none mention the slice', async () => {
    renderWith(() => jsonResponse(200, { configured: true, pullRequests: [], notes: [] }));
    expect(await screen.findByText('No pull request mentions this slice or its tasks yet')).toBeVisible();
  });

  it('fails on its own: the slice stays readable and the section offers a retry', async () => {
    let fail = true;
    renderWith(() =>
      fail ? jsonResponse(502, { error: 'source-control_unavailable' }) : jsonResponse(200, pulls),
    );
    expect(await screen.findByText('Source control could not be reached')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Tasks' })).toBeVisible();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Merged')).toBeVisible();
  });
});

describe('the way to the review screen', () => {
  const withModules = (review: boolean) => {
    mockFetch().mockImplementation(async (url) =>
      String(url).endsWith('/pull-requests') ? jsonResponse(200, pulls) : jsonResponse(200, sliceDetail),
    );
    render(
      <ModulesContext.Provider value={{ plan: false, review, boardSummary: false }}>
        <MemoryRouter initialEntries={['/slices/CLAIM-1']}>
          <Routes>
            <Route path="/slices/:key" element={<SlicePage />} />
          </Routes>
        </MemoryRouter>
      </ModulesContext.Provider>,
    );
  };

  it('is a link on each pull request when the review module is on', async () => {
    withModules(true);
    expect(await screen.findByRole('link', { name: 'Review insurer/claims-service #41' })).toHaveAttribute(
      'href',
      '/reviews/insurer/claims-service/41',
    );
  });

  it('is absent when the module is off', async () => {
    withModules(false);
    await screen.findByText('Merged');
    expect(screen.queryByRole('link', { name: /^Review / })).not.toBeInTheDocument();
  });
});
