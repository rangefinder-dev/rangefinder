import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

const decision = {
  release: { key: 'REL-1', name: 'Claims pilot' },
  shownHash: 'ab'.repeat(32),
  decisions: [],
  madeOnDeployment: [
    {
      deployment: '2026.11',
      decision: 'release' as const,
      reason: 'The deployment was sound.',
      by: 'Ana Lima',
      at: '2026-11-28T10:00:00.000Z',
    },
  ],
  canDecide: true,
  whyNot: null,
  notes: [],
};

const removal = {
  title: 'Remove the release flag of Claims pilot',
  text: 'Remove the release flag of Claims pilot\nClose this task only after the review has been held, not when the code is merged.',
  canCreate: true,
  whyNot: null,
  task: null,
};

function show(path: string, withDecision: Record<string, unknown> = decision) {
  mockFetch().mockImplementation(async (url) =>
    String(url).endsWith('/flag-removal')
      ? jsonResponse(200, { ...withDecision, flagRemoval: { ...removal, task: 'CLAIM-99' } })
      : String(url).endsWith('/flag')
        ? jsonResponse(200, flag)
        : String(url).endsWith('/decision')
          ? jsonResponse(200, withDecision)
          : jsonResponse(200, page),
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
    // The decision is the release's; one made before on the fix version is shown as the deployment's.
    expect(await screen.findByText('Decision to release')).toBeVisible();
    expect(screen.getByRole('list', { name: 'Decisions made on the deployment' })).toHaveTextContent(
      'Release 2026.11, by Ana Lima on 2026-11-28: The deployment was sound.',
    );
    expect(screen.getByRole('button', { name: 'Decide to release' })).toBeVisible();
  });
});

describe('removing the release flag', () => {
  it('offers a button, and after a click names the task raised', async () => {
    show('/release-records/REL-1', { ...decision, flagRemoval: removal });
    expect(await screen.findByText('Remove the release flag')).toBeVisible();
    expect(screen.getByText(/Close this task only after the review has been held/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Raise the removal task' }));
    expect(await screen.findByText('Raised as CLAIM-99.')).toBeVisible();
  });

  it('says why where the task cannot be raised here, and offers no button', async () => {
    show('/release-records/REL-1', {
      ...decision,
      flagRemoval: { ...removal, canCreate: false, whyNot: 'Writing to the tracker is switched off here.' },
    });
    expect(await screen.findByText('Writing to the tracker is switched off here.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Raise the removal task' })).toBeNull();
  });
});
