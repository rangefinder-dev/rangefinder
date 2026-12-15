import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { forgetEverything } from './cache';
import { DeploymentBoardPage } from './DeploymentBoardPage';
import { ModulesContext } from './modules';
import { jsonResponse, mockFetch } from './test/fixtures';

const version = { id: 'rel-2026-11', name: '2026.11', released: false, releaseDate: null, description: '' };
const board = {
  drawn: { at: '2026-12-08T10:00:00.000Z', from: 'the fix version' },
  versions: [version],
  version,
  groupedBy: 'fix-version',
  groupedWords: 'Grouped by fix version: no deployment is recorded on the tickets here.',
  markerLabel: 'dark',
  cards: [
    {
      key: 'CLAIM-6',
      kind: 'task',
      title: 'Store the photo',
      url: null,
      stage: 'proved',
      column: 'ready-to-deploy',
      row: 'blocking',
      marker: 'dark',
      sliceKey: 'CLAIM-1',
      priority: null,
      blocked: { what: 'QUOTE-9 Legal sign-off', waitingOn: 'Legal', since: '2026-12-01T09:00:00.000Z' },
      deployment: null,
    },
  ],
  notOnBoard: 2,
  canGo: false,
  canGoWords: 'Not yet: 1 card blocks it. This is advice for the deployment owner; nothing is stopped.',
  deployments: [],
  notes: [],
};

afterEach(() => {
  cleanup();
  forgetEverything();
});

describe('the deployment board', () => {
  it('shows tasks and defects in the book’s columns and rows, a blocked card on top with who and since where the tracker says, and advice that stops nothing', async () => {
    mockFetch().mockImplementation(async () => jsonResponse(200, board));
    render(
      <ModulesContext.Provider
        value={{ plan: false, review: false, boardSummary: true, release: true } as never}
      >
        <MemoryRouter initialEntries={['/deployment']}>
          <Routes>
            <Route path="/deployment" element={<DeploymentBoardPage />} />
          </Routes>
        </MemoryRouter>
      </ModulesContext.Provider>,
    );
    expect(await screen.findByRole('heading', { name: 'Deployment board' })).toBeVisible();
    for (const name of [
      'Being fixed',
      'Ready to deploy',
      'In pre-production',
      'Passed pre-production',
      'Deployed',
    ]) {
      expect(screen.getByRole('region', { name: name })).toBeVisible();
    }
    // A row with nothing in a column is not drawn there: only the row that holds a card is headed.
    expect(screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual([
      'Blocking this deployment',
    ]);
    const cell = screen.getByRole('list', { name: 'Blocking this deployment, Ready to deploy' });
    expect(within(cell).getByText('CLAIM-6')).toBeVisible();
    expect(within(cell).getByText(/waiting on Legal, since 2026-12-01/)).toBeVisible();
    expect(screen.getByText(/nothing is stopped/)).toBeVisible();
    expect(screen.getByText(/Grouped by fix version/)).toBeVisible();
    expect(screen.getByText(/2 tasks are still being built/)).toBeVisible();
  });
});
