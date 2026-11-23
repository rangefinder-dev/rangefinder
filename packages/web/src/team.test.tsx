import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { jsonResponse, mockFetch } from './test/fixtures';

const me = {
  user: { id: 'u', name: 'Demo User', email: 'demo@example.com' },
  modules: { plan: false, review: false, boardSummary: false },
};
const empty = { slices: [], problems: [] };

function start(teams: { teams: string[]; defaultTeam: string | null } | 'broken') {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url === '/api/me') return jsonResponse(200, me);
    if (url === '/api/teams')
      return teams === 'broken'
        ? jsonResponse(502, { error: 'tracker_unavailable' })
        : jsonResponse(200, teams);
    return jsonResponse(200, empty);
  });
  render(
    <MemoryRouter>
      <App />
    </MemoryRouter>,
  );
  const sliceCalls = () =>
    fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => u.startsWith('/api/slices'));
  return { sliceCalls };
}

describe('choosing a team', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  it('offers every team and "All teams", starting on the default', async () => {
    start({ teams: ['claims', 'sales'], defaultTeam: 'sales' });
    const picker = await screen.findByRole('combobox', { name: 'Team' });
    expect(picker).toHaveValue('sales');
    // The picker's own options: the header also holds the theme control, which has its own.
    expect(
      within(picker)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['All teams', 'claims', 'sales']);
  });

  it('starts on "All teams" when there is no default', async () => {
    start({ teams: ['claims', 'sales'], defaultTeam: null });
    expect(await screen.findByRole('combobox', { name: 'Team' })).toHaveValue('*');
  });

  it('reloads the list for the team chosen, and remembers the choice', async () => {
    const { sliceCalls } = start({ teams: ['claims', 'sales'], defaultTeam: null });
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Team' }), 'claims');
    await waitFor(() => expect(sliceCalls().at(-1)).toBe('/api/slices?team=claims'));
    expect(localStorage.getItem('rangefinder.team')).toBe('claims');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Team' }), 'All teams');
    await waitFor(() => expect(sliceCalls().at(-1)).toBe('/api/slices?team=*'));
  });

  it('comes back on the team chosen last time, even one with nothing in flight now', async () => {
    localStorage.setItem('rangefinder.team', 'night shift');
    const { sliceCalls } = start({ teams: ['claims', 'sales'], defaultTeam: 'sales' });
    const picker = await screen.findByRole('combobox', { name: 'Team' });
    expect(picker).toHaveValue('night shift');
    expect(sliceCalls().at(-1)).toBe('/api/slices?team=night%20shift');
  });

  it('is absent when the tracker records no teams, or cannot say', async () => {
    const first = start({ teams: [], defaultTeam: null });
    await screen.findByText('Demo User');
    await waitFor(() => expect(first.sliceCalls().length).toBeGreaterThan(0));
    expect(screen.queryByRole('combobox', { name: 'Team' })).not.toBeInTheDocument();
  });

  it('lets go of a remembered team when there are no teams to choose between, so the list is never stuck', async () => {
    localStorage.setItem('rangefinder.team', 'sales');
    const { sliceCalls } = start({ teams: [], defaultTeam: null });
    await waitFor(() => expect(sliceCalls().at(-1)).toBe('/api/slices'));
    expect(localStorage.getItem('rangefinder.team')).toBeNull();
  });

  it('ignores a remembered value that could not be a team name', async () => {
    localStorage.setItem('rangefinder.team', 'Claims ');
    const { sliceCalls } = start({ teams: ['claims'], defaultTeam: null });
    await screen.findByRole('combobox', { name: 'Team' });
    expect(sliceCalls().every((u) => u === '/api/slices')).toBe(true);
  });

  it('works where the browser will not keep anything', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const { sliceCalls } = start({ teams: ['claims', 'sales'], defaultTeam: null });
    await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Team' }), 'sales');
    await waitFor(() => expect(sliceCalls().at(-1)).toBe('/api/slices?team=sales'));
  });
});
