import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { forgetEverything } from './cache';
import { ModulesContext } from './modules';
import { DarkOn, ReleaseMarksProvider, ReleaseModuleNotes } from './ReleaseMarks';
import { jsonResponse, mockFetch } from './test/fixtures';

const versions = {
  versions: [{ id: 'rel-2026-11', name: '2026.11', released: false, releaseDate: null, description: '' }],
  notes: [],
};
const marks = {
  dark: ['QUOTE-3', 'QUOTE-31'],
  mismatches: [
    { key: 'QUOTE-6', message: 'The stage is Released, but the flag is recorded as on for testers.' },
  ],
  notes: [],
};

function show(modules: Record<string, boolean> | null) {
  return render(
    <ModulesContext.Provider value={modules as never}>
      <MemoryRouter>
        <ReleaseMarksProvider teamQuery="?team=sales">
          <ReleaseModuleNotes />
          <p>
            QUOTE-3 <DarkOn ticket="QUOTE-3" />
          </p>
          <p>
            QUOTE-4 <DarkOn ticket="QUOTE-4" />
          </p>
        </ReleaseMarksProvider>
      </MemoryRouter>
    </ModulesContext.Provider>,
  );
}

afterEach(() => forgetEverything());

describe('what the release module adds to the Release board', () => {
  it('nothing at all, and no request, with the module off', () => {
    const fetchMock = mockFetch();
    const { container } = show({ plan: false, review: false, boardSummary: true });
    expect(container.textContent).toBe('QUOTE-3 QUOTE-4 ');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('the dark marker on the tickets that carry the label, the releases to open, and status against flag', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (url) =>
      jsonResponse(200, String(url).startsWith('/api/release/marks') ? marks : versions),
    );
    show({ plan: false, review: false, boardSummary: true, release: true });
    expect(await screen.findByText('Dark')).toBeVisible();
    expect(screen.getAllByText('Dark')).toHaveLength(1);
    expect(fetchMock.mock.calls.map(([url]) => url).sort()).toEqual([
      '/api/release/marks?team=sales',
      '/api/releases',
    ]);
    const list = await screen.findByRole('list', { name: 'Releases' });
    expect(within(list).getByRole('link', { name: '2026.11' })).toHaveAttribute(
      'href',
      '/releases/rel-2026-11',
    );
    expect(
      await screen.findByText(/The stage is Released, but the flag is recorded as on for testers/),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'QUOTE-6' })).toHaveAttribute('href', '/slices/QUOTE-6');
  });

  it('a failure to read them costs only them: the board is not disturbed', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async () => jsonResponse(502, { error: 'tracker_unavailable' }));
    show({ plan: false, review: false, boardSummary: true, release: true });
    expect(await screen.findByText(/dark labels and flags could not be read/)).toBeVisible();
    expect(screen.queryByText('Dark')).toBeNull();
  });
});
