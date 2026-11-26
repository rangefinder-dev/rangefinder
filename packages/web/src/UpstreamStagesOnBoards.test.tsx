import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { teamColumns } from './board-columns';
import { unseen } from './board-counts';
import { stageInWords } from './board-shared';
import { ColumnBoardPage } from './ColumnBoardPage';
import { ReleasePage, releaseLine } from './ReleasePage';
import { stageLabel } from './stage-label';
import { boardColumns, boardTask, card, release, releaseSlice } from './test/board-fixtures';
import { jsonResponse, mockFetch } from './test/fixtures';

const VIEW_KEY = 'rangefinder.board-view';

/** The sample board with a slice at each upstream stage before ready, counted by the server at its own stage. */
const withUpstream = () => {
  const board = boardColumns();
  return {
    ...board,
    columns: [
      {
        stage: 'backlog' as const,
        count: 1,
        defects: 0,
        defectsNotCounted: 0,
        defectsUrgent: 0,
        limit: null,
        state: 'under' as const,
      },
      {
        stage: 'proposed' as const,
        count: 2,
        defects: 0,
        defectsNotCounted: 0,
        defectsUrgent: 0,
        limit: null,
        state: 'under' as const,
      },
      {
        stage: 'being-sliced' as const,
        count: 0,
        defects: 0,
        defectsNotCounted: 0,
        defectsUrgent: 0,
        limit: null,
        state: 'under' as const,
      },
      {
        stage: 'committed' as const,
        count: 1,
        defects: 0,
        defectsNotCounted: 0,
        defectsUrgent: 0,
        limit: null,
        state: 'under' as const,
      },
      ...board.columns.filter((column) => column.stage !== 'backlog'),
    ],
    cards: [
      ...board.cards,
      card('RENEW-4', 'proposed', {
        title: 'Renew two at once',
        tasks: [boardTask('RENEW-41', 'proposed'), boardTask('RENEW-42', 'proposed')],
      }),
      card('RENEW-3', 'being-sliced', { title: 'Say why the price changed' }),
      card('CLAIM-20', 'committed', {
        title: 'Photos of the damage',
        tasks: [boardTask('CLAIM-21', 'committed'), boardTask('CLAIM-22', 'backlog')],
      }),
    ],
  };
};

async function renderBoard(view: Record<string, unknown>) {
  localStorage.setItem(VIEW_KEY, JSON.stringify(view));
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === '/api/teams') return jsonResponse(200, { teams: ['claims'], defaultTeam: null });
    if (url.startsWith('/api/board/columns')) return jsonResponse(200, withUpstream());
    return jsonResponse(404, { error: 'not_found' });
  });
  render(
    <MemoryRouter>
      <ColumnBoardPage />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { level: 2, name: 'In build' });
}
const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('the new stages in words', () => {
  it('each has a label, and a lower-case form inside a sentence', () => {
    expect(
      (['proposed', 'being-sliced', 'committed', 'closed'] as const).map((stage) => [
        stageLabel(stage),
        stageInWords(stage),
      ]),
    ).toEqual([
      ['Proposed', 'proposed'],
      ['Being shaped', 'being shaped'],
      ['Committed', 'committed'],
      ['Closed', 'closed'],
    ]);
  });
});

describe('the Team board and the upstream stages', () => {
  it('its columns are unchanged: Ready to Ready for release, and none of the upstream stages', async () => {
    await renderBoard({ cards: 'slices' });
    expect(headings()).toEqual([
      'Ready',
      'In build',
      'In review',
      'Handover',
      'In testing',
      'Ready for release',
    ]);
    for (const key of ['OPS-7', 'RENEW-4', 'RENEW-3', 'CLAIM-20']) {
      expect(screen.queryByRole('link', { name: key })).not.toBeInTheDocument();
    }
  });

  it('"Show backlog" adds one Backlog column holding every stage before ready', async () => {
    await renderBoard({ cards: 'slices', showBacklog: true });
    expect(headings()).toEqual([
      'Backlog',
      'Ready',
      'In build',
      'In review',
      'Handover',
      'In testing',
      'Ready for release',
    ]);
    const backlog = screen.getByRole('region', { name: 'Backlog' });
    expect(
      within(backlog)
        .getAllByRole('link')
        .map((a) => a.textContent)
        .filter((text) => /^[A-Z]+-\d+$/.test(text ?? '')),
    ).toEqual(['OPS-7', 'RENEW-4', 'RENEW-3', 'CLAIM-20']);
    expect(within(backlog).getByText('4 slices')).toBeVisible();
  });

  it('in Slices mode a card there says which stage it is at, when it is not plain backlog', async () => {
    await renderBoard({ cards: 'slices', showBacklog: true });
    const item = (key: string) => screen.getByRole('link', { name: key }).closest('li') as HTMLElement;
    expect(within(item('RENEW-4')).getByText('Proposed')).toBeVisible();
    expect(within(item('RENEW-3')).getByText('Being shaped')).toBeVisible();
    expect(within(item('CLAIM-20')).getByText('Committed')).toBeVisible();
    expect(item('OPS-7').querySelector('.board-card-stage')).toBeNull();
    // A card in any other column never says a stage: the column does.
    expect(item('CLAIM-1').querySelector('.board-card-stage')).toBeNull();
  });

  it("in Tasks mode the lane heading's words say it, and the tasks sit in the one Backlog column", async () => {
    await renderBoard({ cards: 'tasks', showBacklog: true });
    const lane = (name: RegExp) => screen.getByRole('region', { name });
    expect(within(lane(/RENEW-4/)).getByText('Slice proposed')).toBeVisible();
    expect(within(lane(/RENEW-3/)).getByText('Slice being shaped')).toBeVisible();
    expect(within(lane(/CLAIM-20/)).getByText('Slice committed')).toBeVisible();
    expect(within(lane(/OPS-7/)).getByText('Slice in backlog')).toBeVisible();
    const tasks = within(lane(/CLAIM-20/)).getByRole('list', { name: 'Backlog: CLAIM-20' });
    expect(within(tasks).getAllByRole('listitem')).toHaveLength(2);
    // A slice with no tasks is one card of its own, in Backlog whatever its upstream stage.
    expect(within(lane(/RENEW-3/)).getByRole('list', { name: 'Backlog: RENEW-3' })).toBeVisible();
  });

  it('the one Backlog column counts what the server counted at every stage before ready, with no limit', () => {
    const columns = teamColumns(withUpstream().columns, true);
    expect(columns[0]).toEqual({
      stage: 'backlog',
      count: 4,
      defects: 0,
      defectsNotCounted: 0,
      defectsUrgent: 0,
      limit: null,
      state: 'under',
    });
    expect(columns.map((column) => column.stage)).not.toContain('committed');
    expect(teamColumns(withUpstream().columns, false).map((column) => column.stage)).not.toContain('backlog');
  });

  it('nothing counted there is called out of sight while backlog is shown', () => {
    const board = withUpstream();
    const backlog = teamColumns(board.columns, true)[0];
    if (!backlog) throw new Error('no backlog column');
    // Four tasks at stages before ready, on cards the page draws: nothing is unseen.
    expect(unseen({ ...backlog, count: 4 }, board.cards, { countBy: 'task', showBacklog: true })).toBeNull();
    expect(unseen(backlog, board.cards, { countBy: 'slice', showBacklog: true })).toBeNull();
  });
});

describe('the Release board and a closed slice', () => {
  const withClosed = () => {
    const body = release();
    return {
      ...body,
      slices: [...body.slices, releaseSlice('QUOTE-7', 'closed', { title: 'Price before email' })],
    };
  };
  async function renderRelease() {
    mockFetch(jsonResponse(200, withClosed()));
    render(
      <MemoryRouter>
        <ReleasePage />
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { level: 2, name: 'Ready for release' });
  }

  it('keeps its three columns, and shows the closed slice in Released with "Closed" said on its card', async () => {
    await renderRelease();
    expect(headings()).toEqual(['Ready for release', 'In release testing', 'Released, last 14 days']);
    const released = screen.getByRole('region', { name: /^Released/ });
    expect(within(released).getByText('2 slices')).toBeVisible();
    const item = within(released).getByRole('link', { name: 'QUOTE-7' }).closest('li') as HTMLElement;
    expect(within(item).getByText('Closed')).toBeVisible();
    // Like any slice that has gone out, it promises no tasks to come.
    expect(within(item).getByText('No tasks recorded')).toBeVisible();
    const other = within(released).getByRole('link', { name: 'CLAIM-2' }).closest('li') as HTMLElement;
    expect(within(other).queryByText('Closed')).not.toBeInTheDocument();
  });

  it('counts it as released in the opening line, and never as waiting', () => {
    expect(releaseLine(withClosed())).toContain('2 slices released in the last 14 days.');
    expect(releaseLine(release())).toContain('1 slice released in the last 14 days.');
  });
});
