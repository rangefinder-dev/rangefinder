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
    // The slice, then its pull requests, its gate log and why it is where it is.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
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

describe('where each review stands', () => {
  const review = (parts: Record<string, unknown>) => ({
    state: 'current',
    modelPass: 'ran',
    findings: 0,
    mustFix: 0,
    undecided: 0,
    undecidedHigh: 0,
    dismissed: 0,
    ...parts,
  });
  const pr = (number: number, standing: unknown) => ({ ...pulls.pullRequests[0], number, review: standing });
  const answer = (rows: unknown[], reviewTotals: unknown) => ({
    configured: true,
    pullRequests: rows,
    notes: [],
    reviewTotals,
  });
  const show = (body: unknown, reviewModule = true) => {
    mockFetch().mockImplementation(async (url) =>
      String(url).endsWith('/pull-requests') ? jsonResponse(200, body) : jsonResponse(200, sliceDetail),
    );
    render(
      <ModulesContext.Provider value={{ plan: false, review: reviewModule, boardSummary: false }}>
        <MemoryRouter initialEntries={['/slices/CLAIM-1']}>
          <Routes>
            <Route path="/slices/:key" element={<SlicePage />} />
          </Routes>
        </MemoryRouter>
      </ModulesContext.Provider>,
    );
  };
  const linkFor = (number: number) =>
    screen.findByRole('link', { name: new RegExp(`review of insurer/claims-service #${number}$`) });

  it('says it in words on each pull request, and each links to the review screen', async () => {
    show(
      answer(
        [
          pr(41, review({ state: 'none', modelPass: null })),
          pr(42, review({ state: 'out-of-date', findings: 4, mustFix: 1 })),
          pr(43, review({ findings: 3, mustFix: 2, undecided: 1, undecidedHigh: 1 })),
          pr(44, review({})),
          pr(45, review({ findings: 1 })),
          pr(46, review({ findings: 2, undecided: 2, undecidedHigh: 2 })),
          pr(47, null),
        ],
        null,
      ),
    );
    expect(await linkFor(41)).toHaveTextContent(/^Not reviewed$/);
    expect(await linkFor(41)).toHaveAttribute('href', '/reviews/insurer/claims-service/41');
    expect(await linkFor(42)).toHaveTextContent(/^Reviewed, out of date$/);
    expect(await linkFor(43)).toHaveTextContent(/^3 findings: 2 must fix, 1 undecided \(1 high\)$/);
    expect(await linkFor(43)).toHaveAttribute('href', '/reviews/insurer/claims-service/43');
    expect(await linkFor(44)).toHaveTextContent(/^No findings$/);
    expect(await linkFor(45)).toHaveTextContent(/^1 finding$/);
    expect(await linkFor(46)).toHaveTextContent(/^2 findings: 2 undecided \(2 high\)$/);
    // A review that could not be read: the way to the screen is still there, with nothing claimed.
    expect(screen.getByRole('link', { name: 'Review insurer/claims-service #47' })).toHaveTextContent(
      /^Review$/,
    );
  });

  it('sums the slice up in one line above the table', async () => {
    show(
      answer([pr(41, review({ state: 'none', modelPass: null }))], {
        pullRequests: 3,
        reviewed: 2,
        outOfDate: 1,
        findings: 6,
        mustFix: 2,
        undecided: 4,
        undecidedHigh: 1,
      }),
    );
    expect(
      await screen.findByText(
        '3 pull requests: 2 reviewed, 1 out of date. 2 must fix, 4 findings undecided (1 high).',
      ),
    ).toBeVisible();
  });

  it('leaves out of the line what there is none of', async () => {
    show(
      answer([pr(41, review({ state: 'none', modelPass: null }))], {
        pullRequests: 1,
        reviewed: 0,
        outOfDate: 0,
        findings: 0,
        mustFix: 0,
        undecided: 0,
        undecidedHigh: 0,
      }),
    );
    expect(await screen.findByText('1 pull request: none reviewed.')).toBeVisible();
  });

  it('counts undecided findings at every risk level, in the plural and the singular', async () => {
    show(
      answer([pr(41, review({ findings: 2, undecided: 2, undecidedHigh: 0 }))], {
        pullRequests: 1,
        reviewed: 1,
        outOfDate: 0,
        findings: 2,
        mustFix: 0,
        undecided: 2,
        undecidedHigh: 0,
      }),
    );
    // Not only the high ones: two low findings nobody has answered are counted.
    expect(await screen.findByText('1 pull request: 1 reviewed. 2 findings undecided.')).toBeVisible();
  });

  it('counts one undecided finding in the singular', async () => {
    show(
      answer([pr(41, review({ findings: 1, undecided: 1, undecidedHigh: 1 }))], {
        pullRequests: 1,
        reviewed: 1,
        outOfDate: 0,
        findings: 1,
        mustFix: 0,
        undecided: 1,
        undecidedHigh: 1,
      }),
    );
    expect(
      await screen.findByText('1 pull request: 1 reviewed. 1 finding undecided (1 high).'),
    ).toBeVisible();
  });

  it('says nothing of reviews when the module is off', async () => {
    show(
      answer([pr(41, review({ findings: 3 }))], {
        pullRequests: 1,
        reviewed: 1,
        outOfDate: 0,
        findings: 3,
        mustFix: 0,
        undecided: 0,
        undecidedHigh: 0,
      }),
      false,
    );
    await screen.findByText('Merged');
    expect(screen.queryByText(/reviewed/)).not.toBeInTheDocument();
    expect(screen.queryByText(/findings/)).not.toBeInTheDocument();
  });
});

describe('the way to the review screen from a project in a subgroup', () => {
  it('names the whole project path, one part at a time, and the number last', async () => {
    const nested = {
      ...pulls,
      pullRequests: pulls.pullRequests.map((one: { repo: string }) => ({
        ...one,
        repo: 'insurer/mobile/ios-app',
      })),
    };
    mockFetch().mockImplementation(async (url) =>
      String(url).endsWith('/pull-requests') ? jsonResponse(200, nested) : jsonResponse(200, sliceDetail),
    );
    render(
      <ModulesContext.Provider value={{ plan: false, review: true, boardSummary: false }}>
        <MemoryRouter initialEntries={['/slices/CLAIM-1']}>
          <Routes>
            <Route path="/slices/:key" element={<SlicePage />} />
          </Routes>
        </MemoryRouter>
      </ModulesContext.Provider>,
    );
    expect(await screen.findByRole('link', { name: 'Review insurer/mobile/ios-app #41' })).toHaveAttribute(
      'href',
      '/reviews/insurer/mobile/ios-app/41',
    );
  });
});
