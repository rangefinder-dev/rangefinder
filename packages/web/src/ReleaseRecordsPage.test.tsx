import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { forgetEverything } from './cache';
import { ModulesContext } from './modules';
import { ReleaseRecordsPage } from './ReleaseRecordsPage';
import { jsonResponse, mockFetch } from './test/fixtures';

const page = {
  drawn: { at: '2026-12-08T10:00:00.000Z', from: 'the release issues in the tracker' },
  deploymentMeaning: 'deployment' as const,
  typeSet: true,
  releases: [
    {
      key: 'REL-1',
      name: 'Claims pilot',
      url: null,
      outcome: 'Pilot customers can claim from the new form.',
      owner: 'Priya Nair',
      neededBy: '2026-12-15',
      status: 'In progress',
      done: false,
      slices: [
        {
          key: 'CLAIM-1',
          title: 'Claim with a photo',
          url: null,
          stage: 'deployed',
          team: 'claims',
          read: true,
        },
        { key: 'CLAIM-2', title: 'Claim by phone', url: null, stage: 'proved', team: 'claims', read: true },
      ],
      proved: 1,
      forecast: {
        total: 2,
        remaining: 1,
        whose: ['claims'],
        unowned: 0,
        provedInWindow: 8,
        weeksOfHistory: 10,
        smallSample: true,
        range: null,
        words: 'No forecast: Reporting has no history for the claims team.',
        against: null,
        question: null,
      },
    },
  ],
  said: [],
  notes: [],
};
const flag = {
  release: { key: 'REL-1', name: 'Claims pilot' },
  level: 'gradual' as const,
  rungs: ['off', 'testers', 'group', 'everyone'] as const,
  source: 'recorded',
  steps: [],
  recordable: true,
  dropped: 0,
  slices: { total: 2, proved: 1 },
  out: false,
  notes: [],
};

function show(path: string) {
  mockFetch().mockImplementation(async (url) =>
    String(url).endsWith('/flag') ? jsonResponse(200, flag) : jsonResponse(200, page),
  );
  return render(
    <ModulesContext.Provider
      value={{ plan: false, review: false, boardSummary: true, release: true } as never}
    >
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/release-records" element={<ReleaseRecordsPage />} />
          <Route path="/release-records/:key" element={<ReleaseRecordsPage />} />
        </Routes>
      </MemoryRouter>
    </ModulesContext.Provider>,
  );
}

afterEach(() => {
  cleanup();
  forgetEverything();
});

describe('the release page', () => {
  it('shows a release as its own thing: owner, needed-by, slices and a forecast that says what it rests on', async () => {
    show('/release-records');
    expect(await screen.findByRole('heading', { name: /Claims pilot/ })).toBeVisible();
    expect(screen.getByText(/Owner: Priya Nair/)).toBeVisible();
    expect(screen.getByText(/1 of 2 slices proved/)).toBeVisible();
    expect(screen.getByText(/No forecast: Reporting has no history for the claims team/)).toBeVisible();
    expect(screen.getByRole('list', { name: 'Slices of Claims pilot' })).toBeVisible();
  });

  it('on one release, shows where its flag stands and lets a person record a step', async () => {
    show('/release-records/REL-1');
    expect(await screen.findByText(/No step of the release flag is recorded/)).toBeVisible();
    await waitFor(() => expect(screen.getByText('Record a step of the release flag')).toBeVisible());
  });
});
