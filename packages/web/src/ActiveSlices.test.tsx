import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BoardPage } from './BoardPage';
import { ColumnBoardPage } from './ColumnBoardPage';
import { forgetEverything } from './cache';
import { boardColumns } from './test/board-fixtures';
import { jsonResponse, mockFetch } from './test/fixtures';

const over = { limit: 2, teams: [{ team: 'claims', count: 3, keys: ['CLAIM-1', 'CLAIM-5', 'CLAIM-9'] }] };
const SAID =
  '3 slices for claims are between Specifying and In testing. More than 2 active slices is too many for one team: finish one before starting another.';

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
  forgetEverything();
});

describe('active slices on the Team board', () => {
  const show = async (body: unknown) => {
    mockFetch(jsonResponse(200, body));
    render(
      <MemoryRouter>
        <ColumnBoardPage />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { level: 2, name: 'In build' });
  };

  it('points out a team with more slices in build than its number, in one line above the columns', async () => {
    await show({ ...boardColumns(), activeSlices: over });
    expect(screen.getByText(SAID)).toBeVisible();
  });

  it('says nothing when no team is over', async () => {
    await show(boardColumns());
    expect(screen.queryByText(/active slices is too many/)).not.toBeInTheDocument();
  });
});

describe('active slices in the walk of the board', () => {
  const walk = {
    summary: {
      asOf: '2026-11-23T00:00:00.000Z',
      countBy: 'task',
      staleAfterDays: 3,
      columns: [{ stage: 'in-build', count: 2, limit: 6, state: 'under' }],
      stuck: [],
      nearlyDone: [],
      startNothingNew: false,
      startNothingNewReasons: [],
      headline: 'Nothing to report.',
    },
    problems: [],
  };
  const show = (body: unknown) => {
    mockFetch(jsonResponse(200, body));
    render(
      <MemoryRouter>
        <BoardPage />
      </MemoryRouter>,
    );
  };

  it('has a part naming the team, how many, and the slices by key, and says that the gate asks at the move', async () => {
    show({ ...walk, activeSlices: over });
    const heading = await screen.findByRole('heading', { name: 'Active slices' });
    const part = heading.closest('section') as HTMLElement;
    expect(within(part).getByText(SAID, { exact: false })).toBeVisible();
    expect(within(part).getByRole('link', { name: 'CLAIM-5' })).toHaveAttribute('href', '/slices/CLAIM-5');
    expect(
      within(part).getByText(
        'This advises. A move into In build that would make one more asks for a comment, and nothing is prevented.',
      ),
    ).toBeVisible();
  });

  it('is not there when no team is over', async () => {
    show(walk);
    await screen.findByText('Nothing to report.');
    expect(screen.queryByRole('heading', { name: 'Active slices' })).not.toBeInTheDocument();
  });
});
