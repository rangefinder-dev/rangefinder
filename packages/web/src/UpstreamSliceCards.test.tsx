import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { jsonResponse, mockFetch } from './test/fixtures';
import { card, featureCard, upstream } from './test/upstream-fixtures';
import { UpstreamPage } from './UpstreamPage';

const why = {
  why: 'Half-finished claims are the top complaint.',
  by: 'Ben',
  at: '2026-11-25T09:00:00.000Z',
  above: 'CLAIM-10',
  orderChanged: false,
};
const cards = (over: Record<string, unknown> = {}) => ({
  cards: {
    'QUOTE-2': {
      tier: 'must-have',
      tierWhy: 'It pays for the rest.',
      neededBy: { name: 'Pilot start', date: '2027-03-01' },
      size: 'too-big',
    },
    'CLAIM-5': { tier: 'must-have', size: 'medium' },
    'OPS-7': { tier: 'nice-to-have', size: 'small' },
  },
  whys: { 'CLAIM-5': why },
  neededBySaid: {
    'QUOTE-2': 'late: needed by 1 Mar for Pilot start; likely by 14 Mar',
    'CLAIM-5': 'needed by 1 Jun for Public launch; there is no forecast to compare it with',
  },
  atRisk: ['QUOTE-2'],
  notRead: 0,
  ...over,
});

async function start(answer: unknown = cards(), status = 200) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input) =>
    String(input).startsWith('/api/slice-cards')
      ? jsonResponse(status, answer)
      : jsonResponse(200, upstream()),
  );
  render(
    <MemoryRouter>
      <UpstreamPage />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { level: 2, name: 'Discovery' });
  const asked = (prefix: string) =>
    fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.startsWith(prefix));
  return { asked };
}
/** The view tick boxes live in the View menu: open it (once), then tick. */
const tick = async (name: string) => {
  const menu = screen.getByRole('button', { name: /^View/ });
  if (menu.getAttribute('aria-expanded') !== 'true') await userEvent.click(menu);
  await userEvent.click(screen.getByRole('checkbox', { name }));
};

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('slice cards on the upstream board', () => {
  it('are not read until asked for; ticked, one request reads the cards of the slices that have not gone out', async () => {
    const { asked } = await start();
    expect(asked('/api/slice-cards')).toEqual([]);
    await tick('Show tier and needed-by');
    await waitFor(() => expect(asked('/api/slice-cards')).toHaveLength(1));
    const keys =
      new URL(asked('/api/slice-cards')[0] ?? '', 'http://x').searchParams.get('keys')?.split(',') ?? [];
    expect(keys).toContain('QUOTE-2');
    expect(keys).not.toContain('DONE-1');
    expect(JSON.parse(localStorage.getItem('rangefinder.upstream-view') ?? '{}').showCards).toBe(true);
  });

  it('shows the tier and the needed-by point as quiet marks, the size only when too big, and "no reason given" on a must-have with no why', async () => {
    await start();
    await tick('Show tier and needed-by');
    expect(await screen.findByText('Must have: It pays for the rest.')).toBeVisible();
    expect(screen.getByText('Needed by 1 Mar 2027: Pilot start')).toBeVisible();
    expect(screen.getByText('Too big: slice it again')).toBeVisible();
    expect(screen.getByText('Must have: no reason given')).toBeVisible();
    expect(screen.getByText('Nice to have')).toBeVisible();
    expect(screen.queryByText(/Medium|Small/)).not.toBeInTheDocument();
    // The why of a position is shown only when its own box is ticked.
    expect(screen.queryByText(/Why here:/)).not.toBeInTheDocument();
  });

  it('says where each slice stands against its needed-by point on the card, and names in one line above the board those that are late, at risk or past', async () => {
    await start();
    await tick('Show tier and needed-by');
    expect(await screen.findByText('Late: needed by 1 Mar for Pilot start; likely by 14 Mar')).toBeVisible();
    expect(
      screen.getByText('Needed by 1 Jun for Public launch; there is no forecast to compare it with'),
    ).toBeVisible();
    // Only what is late, at risk or past is named above the board: what cannot be compared is not.
    expect(screen.getByText('1 slice is late, at risk or past its needed-by date: QUOTE-2.')).toBeVisible();
  });

  it('with both boxes ticked the whys come from the same request: the whys are not asked for apart', async () => {
    const { asked } = await start();
    await tick('Show tier and needed-by');
    await tick('Show why each is here');
    expect(await screen.findByText('Why here: Half-finished claims are the top complaint.')).toBeVisible();
    expect(asked('/api/slice-cards')).toHaveLength(1);
    expect(asked('/api/position-whys')).toEqual([]);
  });

  it('says how many slices’ cards were not read, and says so in one line when none could be read', async () => {
    await start(cards({ notRead: 4 }));
    await tick('Show tier and needed-by');
    expect(
      await screen.findByText('The cards of 4 slices were not read: only so many are read for one view.'),
    ).toBeVisible();
  });

  it('a board whose cards cannot be read says so in one line and stays as it was', async () => {
    await start({ error: 'tracker_unavailable' }, 502);
    await tick('Show tier and needed-by');
    expect(await screen.findByText('The slice cards could not be read just now.')).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'Discovery' })).toBeVisible();
  });
});

describe('slices with no owning team on the board', () => {
  it('are a marked group, and a feature whose slices have none says so', async () => {
    const loose = card('LOOSE-1', 'proposed', {
      featureKey: null,
      feature: null,
      team: null,
      title: 'Loose end',
    });
    const flagged = featureCard('F-NOBODY', 'Nobody has this feature', 'proposed', [], { unowned: true });
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) =>
      String(input).startsWith('/api/slice-cards')
        ? jsonResponse(200, cards())
        : jsonResponse(200, { ...upstream(), cards: [...upstream().cards, loose], features: [flagged] }),
    );
    render(
      <MemoryRouter>
        <UpstreamPage />
      </MemoryRouter>,
    );
    const group = await screen.findByRole('list', { name: 'Proposed: no owning team' });
    expect(group.textContent).toContain('Loose end');
    expect(screen.getAllByText(/No owning team: set Owning team in Jira/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Its slices have no owning team/)).toBeTruthy();
  });
});
