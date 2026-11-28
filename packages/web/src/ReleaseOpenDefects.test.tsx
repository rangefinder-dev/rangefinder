import type { OpenReleaseDefects } from '@rangefinder-dev/core/model';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { forgetEverything } from './cache';
import { ModulesContext } from './modules';
import { ReleaseMarksProvider, ReleaseModuleNotes } from './ReleaseMarks';
import { OpenReleaseDefectsColumn, ReleaseOpenDefectsNote } from './ReleaseOpenDefects';
import { jsonResponse, mockFetch } from './test/fixtures';

const card = (key: string, over: Record<string, unknown> = {}) => ({
  key,
  title: `Defect ${key}`,
  stage: 'in-build' as const,
  url: null,
  priority: 'Medium',
  urgent: false,
  owningTeam: 'claims',
  featureKey: null,
  blockers: [],
  blockerCount: 0,
  releases: ['2026.11'],
  ...over,
});
const open: OpenReleaseDefects = {
  count: 12,
  urgent: 1,
  byPriority: [
    { priority: 'Highest', count: 1 },
    { priority: null, count: 11 },
  ],
  defects: [card('D-2', { priority: 'Highest', urgent: true }), card('D-1', { priority: null })],
  notListed: 10,
  unreadable: false,
};

afterEach(() => forgetEverything());

describe('the Release board’s Open release defects column', () => {
  it('lists them by priority and counted, says which release each was raised against, and says how many are not listed', () => {
    render(
      <MemoryRouter>
        <OpenReleaseDefectsColumn open={open} />
      </MemoryRouter>,
    );
    const column = screen.getByRole('region', { name: 'Open release defects' });
    expect(within(column).getByRole('heading', { name: 'Open release defects' })).toBeVisible();
    expect(column).toHaveTextContent('12 defects raised against a release are still open, 1 urgent.');
    expect(column).toHaveTextContent('By priority: Highest 1, No priority 11.');
    const items = within(column).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('D-2');
    expect(items[0]).toHaveTextContent('Priority: Highest');
    expect(items[0]).toHaveTextContent('Raised against 2026.11');
    expect(column).toHaveTextContent('10 more are counted and not listed.');
  });

  it('says there are none where defects are read, and is not there at all where they are not', () => {
    const { container, rerender } = render(
      <OpenReleaseDefectsColumn
        open={{ count: 0, urgent: 0, byPriority: [], defects: [], notListed: 0, unreadable: false }}
      />,
    );
    expect(screen.getByRole('region', { name: 'Open release defects' })).toHaveTextContent(
      'No defect raised against a release is open.',
    );
    rerender(<OpenReleaseDefectsColumn open={undefined} />);
    expect(container.textContent).toBe('');
  });
});

describe('the four rows of the Release board', () => {
  it('are drawn from the marks, each with its count and its slices; what is in neither released row is said', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url) =>
      jsonResponse(
        200,
        String(url).startsWith('/api/release/marks')
          ? {
              dark: [],
              mismatches: [],
              notes: [
                '1 released slice is in neither released row: its flag is off, not recorded, or not read.',
              ],
              rows: [
                {
                  id: 'in-release-testing',
                  title: 'In release testing',
                  count: 1,
                  keys: ['A-1'],
                  notListed: 0,
                },
                { id: 'ready-for-release', title: 'Ready for release', count: 0, keys: [], notListed: 0 },
                {
                  id: 'released-on-for-some',
                  title: 'Released, on for some',
                  count: 3,
                  keys: ['A-2'],
                  notListed: 2,
                },
                {
                  id: 'released-on-for-everyone',
                  title: 'Released, on for everyone',
                  count: 1,
                  keys: ['A-3'],
                  notListed: 0,
                },
              ],
              releasedInNeither: 1,
            }
          : { versions: [], notes: [] },
      ),
    );
    render(
      <ModulesContext.Provider value={{ boardSummary: true, release: true } as never}>
        <MemoryRouter>
          <ReleaseMarksProvider teamQuery="">
            <ReleaseModuleNotes />
          </ReleaseMarksProvider>
        </MemoryRouter>
      </ModulesContext.Provider>,
    );
    const table = await screen.findByRole('table', { name: 'The four rows' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getByRole('rowheader').textContent)).toEqual([
      'In release testing',
      'Ready for release',
      'Released, on for some',
      'Released, on for everyone',
    ]);
    expect(rows[0]).toHaveTextContent('1 slice');
    expect(within(rows[0] as HTMLElement).getByRole('link', { name: 'A-1' })).toHaveAttribute(
      'href',
      '/slices/A-1',
    );
    expect(rows[1]).toHaveTextContent('None');
    expect(rows[2]).toHaveTextContent('3 slices');
    expect(rows[2]).toHaveTextContent('2 more not listed');
    expect(screen.getByText(/in neither released row/)).toBeVisible();
  });
});

describe('a release with open defects raised against it', () => {
  it('is pointed out on its page in one line with the defects, and nothing is said when there are none or it cannot be read', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async () =>
      jsonResponse(200, {
        ...open,
        count: 2,
        notListed: 0,
        release: '2026.11',
        words:
          '2 defects raised against 2026.11 are still open, 1 of them urgent. This is advice: nothing is prevented.',
      }),
    );
    const { unmount } = render(<ReleaseOpenDefectsNote versionId="rel-2026-11" />);
    expect(
      await screen.findByText(
        '2 defects raised against 2026.11 are still open, 1 of them urgent. This is advice: nothing is prevented.',
      ),
    ).toBeVisible();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/releases/rel-2026-11/open-defects');
    expect(
      within(screen.getByRole('list', { name: 'Open defects raised against 2026.11' })).getAllByRole(
        'listitem',
      ),
    ).toHaveLength(2);
    unmount();
    fetchMock.mockImplementation(async () => jsonResponse(502, { error: 'tracker_unavailable' }));
    const { container } = render(<ReleaseOpenDefectsNote versionId="rel-2026-12" />);
    await new Promise((done) => setTimeout(done, 20));
    expect(container.textContent).toBe('');
  });

  it('says so when the defects could not be read, on the page and in the column: never the same as none open', async () => {
    const none = { count: 0, urgent: 0, byPriority: [], defects: [], notListed: 0, unreadable: true };
    mockFetch(
      jsonResponse(200, {
        ...none,
        release: '2026.11',
        words:
          'The defects could not be read, so it is not known whether any raised against 2026.11 is still open.',
      }),
    );
    render(<ReleaseOpenDefectsNote versionId="rel-2026-11" />);
    expect(
      await screen.findByText(
        'The defects could not be read, so it is not known whether any raised against 2026.11 is still open.',
      ),
    ).toBeVisible();
    render(<OpenReleaseDefectsColumn open={none} />);
    const column = screen.getByRole('region', { name: 'Open release defects' });
    expect(column).toHaveTextContent(
      'The defects could not be read, so it is not known whether any is open.',
    );
    expect(column).not.toHaveTextContent('No defect raised against a release is open.');
  });
});
