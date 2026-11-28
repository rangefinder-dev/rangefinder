import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { BoardTopRow } from './BoardTopRow';
import { ModulesContext } from './modules';

const row = {
  asOf: '2026-11-23T09:00:00.000Z',
  incidents: {
    recognised: true,
    count: 3,
    listed: [
      {
        key: 'OPS-1',
        title: 'Claims intake queue is backing up',
        url: null,
        stage: 'in-build',
        noTeam: false,
      },
      {
        key: 'OPS-4',
        title: 'Quotes are slow',
        url: 'https://tracker.example/browse/OPS-4',
        stage: null,
        noTeam: true,
      },
    ],
    notListed: 1,
    notes: [],
  },
  build: {
    state: 'red',
    asOf: '2026-11-23T08:58:00.000Z',
    words:
      'The build of the main line is red in insurer/b, since 21 Nov 2026 10:00 UTC. 1 merge was made while it was red. This is advice: nothing is prevented.',
    repos: [
      { repo: 'insurer/a', branch: 'main', state: 'green', mergedWhileRed: [] },
      {
        repo: 'insurer/b',
        branch: 'main',
        state: 'red',
        redSince: '2026-11-21T10:00:00.000Z',
        redSinceAtLeast: false,
        mergedWhileRed: [{ title: 'Add the receipt total', at: '2026-11-21T12:00:00.000Z' }],
      },
    ],
  },
};
const show = (given: unknown = row) =>
  render(
    <MemoryRouter>
      <BoardTopRow row={given as never} />
    </MemoryRouter>,
  );

describe('the Team board’s top row', () => {
  it('lists the open production incidents with their count, links each to its ticket, and says how many are not listed', async () => {
    show();
    const region = await screen.findByRole('region', { name: 'Production incidents and the build' });
    expect(region).toHaveTextContent('3 open production incidents');
    const list = within(region).getByRole('list', { name: 'Open production incidents' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    // An incident has no page here: its key opens its ticket where the tracker gave an address.
    expect(within(list).queryByRole('link', { name: /OPS-1/ })).toBeNull();
    expect(within(list).getByRole('link', { name: /OPS-4/ })).toHaveAttribute(
      'href',
      'https://tracker.example/browse/OPS-4',
    );
    expect(list).toHaveTextContent('No team: needs routing');
    expect(region).toHaveTextContent('1 more is not listed.');
    expect(region).toHaveTextContent('Read 23 Nov 2026 09:00 UTC.');
  });

  it('says the build is red, since when, and lists what was merged while red as advice', async () => {
    show();
    const region = await screen.findByRole('region', { name: 'Production incidents and the build' });
    expect(region).toHaveTextContent(row.build.words);
    // Commits, as the code host lists them: not called merges.
    const merged = within(region).getByRole('list', {
      name: 'Commits that reached the main line while red in insurer/b',
    });
    // The build states are held on the server for a short time: the row says as of when.
    expect(region).toHaveTextContent('Build as of 08:58 UTC.');
    expect(merged).toHaveTextContent('Add the receipt total (21 Nov 2026 12:00 UTC)');
  });

  it('says none are open, that incidents are not recognised, and that the build is not known, each in its own words', async () => {
    const { unmount } = show({
      ...row,
      incidents: {
        recognised: false,
        count: 0,
        listed: [],
        notListed: 0,
        notes: ['Incidents are not recognised here: tracker.incidents is not set.'],
      },
      build: {
        state: 'not-known',
        words: 'The state of the build is not known: source control is not connected.',
        repos: [],
      },
    });
    const region = await screen.findByRole('region', { name: 'Production incidents and the build' });
    expect(region).toHaveTextContent('Incidents are not recognised here: tracker.incidents is not set.');
    expect(region).not.toHaveTextContent('No open production incidents');
    expect(region).toHaveTextContent('The state of the build is not known: source control is not connected.');
    unmount();
    show({ ...row, incidents: { recognised: true, count: 0, listed: [], notListed: 0, notes: [] } });
    expect(await screen.findByText('No open production incidents.')).toBeVisible();
  });

  it('with no row in the board’s answer (an older server) nothing is drawn, and it is no heading among the columns', () => {
    const { container } = render(<BoardTopRow row={undefined} />);
    expect(container.textContent).toBe('');
    show();
    expect(screen.queryByRole('heading', { name: /incidents/i })).toBeNull();
  });

  it('with Operate on each incident opens its page in Rangefinder, and its ticket is still one link away; with it off there is no such page to open', () => {
    render(
      <ModulesContext.Provider
        value={{ plan: false, review: false, boardSummary: true, operate: true } as never}
      >
        <MemoryRouter>
          <BoardTopRow row={row as never} />
        </MemoryRouter>
      </ModulesContext.Provider>,
    );
    const list = screen.getByRole('list', { name: 'Open production incidents' });
    expect(within(list).getByRole('link', { name: 'OPS-1' })).toHaveAttribute('href', '/incidents/OPS-1');
    expect(within(list).getByRole('link', { name: 'OPS-4' })).toHaveAttribute('href', '/incidents/OPS-4');
    expect(
      within(list).getByRole('link', { name: 'Open OPS-4 in the tracker (opens in a new tab)' }),
    ).toHaveAttribute('href', 'https://tracker.example/browse/OPS-4');
  });
});
