import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ModulesContext } from './modules';
import { RequestPage } from './RequestPage';
import { jsonResponse, mockFetch } from './test/fixtures';

const summary = {
  draftedBy: 'the configured agent',
  summary: {
    whoAsked: 'The claims operations lead',
    outcome: 'Customers can claim for several items at once.',
    known: ['Most claims hold two items.'],
    notKnown: ['Whether a cap applies to the total.'],
  },
  notices: ['1 item the agent returned was left out: not in the form asked for, or more than are taken.'],
  leftToday: 4,
};
const overlap = {
  draftedBy: 'the configured agent',
  overlaps: [
    {
      id: 'o0',
      kind: 'slice',
      title: 'Make a claim, slice 1: claim for one item',
      why: 'Both are about claiming.',
    },
  ],
  given: { features: 3, slices: 12, notGiven: 0 },
  notices: [],
  leftToday: 3,
};

function start(handler: (url: string, init?: RequestInit) => Response, specify = true) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  const copied: string[] = [];
  vi.stubGlobal('navigator', { clipboard: { writeText: async (text: string) => void copied.push(text) } });
  render(
    <MemoryRouter>
      <ModulesContext.Provider value={{ plan: false, review: false, boardSummary: true, specify } as never}>
        <RequestPage />
      </ModulesContext.Provider>
    </MemoryRouter>,
  );
  const posts = () =>
    fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) }));
  return { posts, copied, fetchMock };
}
const paste = (text: string) => userEvent.type(screen.getByLabelText('The request, pasted'), text);

beforeEach(() => vi.unstubAllGlobals());

describe('a new request', () => {
  it('asks nothing until a button is pressed, and says what is sent and that nothing is created', async () => {
    const { fetchMock } = start(() => jsonResponse(200, summary));
    expect(screen.getByRole('heading', { level: 1, name: 'A new request' })).toBeVisible();
    expect(
      screen.getByText(
        /Only the text you paste, and for overlap the titles of the features and slices there are, is sent to the agent/,
      ),
    ).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Summarise on one page' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('summarises in the book’s shape: who asked, the outcome wanted, what is known, what is not; each part copied one at a time', async () => {
    const { posts, copied } = start(() => jsonResponse(200, summary));
    await paste('Ops asked: several items in one claim.');
    await userEvent.click(screen.getByRole('button', { name: 'Summarise on one page' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      url: '/api/requests/summary',
      body: { text: 'Ops asked: several items in one claim.' },
    });
    const part = (await screen.findByRole('heading', { level: 2, name: 'Summary' })).closest(
      'section',
    ) as HTMLElement;
    expect(
      within(part).getByText('Drafted by the configured agent. Nothing is kept: copy what you want.'),
    ).toBeVisible();
    expect(within(part).getByText('The claims operations lead')).toBeVisible();
    expect(within(part).getByText('Customers can claim for several items at once.')).toBeVisible();
    expect(within(part).getByText('Most claims hold two items.')).toBeVisible();
    expect(within(part).getByText('Whether a cap applies to the total.')).toBeVisible();
    expect(within(part).getByText(/1 item the agent returned was left out/)).toBeVisible();
    await userEvent.click(within(part).getByRole('button', { name: 'Copy: Most claims hold two items.' }));
    expect(copied).toEqual(['Most claims hold two items.']);
    await userEvent.click(within(part).getByRole('button', { name: 'Copy the whole summary' }));
    expect(copied[1]).toBe(
      [
        'Who asked: The claims operations lead',
        'The outcome wanted: Customers can claim for several items at once.',
        'What is known:',
        '- Most claims hold two items.',
        'What is not known:',
        '- Whether a cap applies to the total.',
      ].join('\n'),
    );
  });

  it('a part the request does not say is said to be not said, never filled in', async () => {
    start(() =>
      jsonResponse(200, {
        ...summary,
        summary: { whoAsked: null, outcome: null, known: [], notKnown: [] },
        notices: [],
      }),
    );
    await paste('Something vague.');
    await userEvent.click(screen.getByRole('button', { name: 'Summarise on one page' }));
    expect(await screen.findAllByText('The request does not say.')).toHaveLength(2);
    expect(screen.getAllByText('Nothing listed.')).toHaveLength(2);
  });

  it('looks for overlap with what exists, by title, as advice: each overlap names what it is with and why, and how much was looked at', async () => {
    const { posts } = start(() => jsonResponse(200, overlap));
    await paste('Ops asked: several items in one claim.');
    await userEvent.click(screen.getByRole('button', { name: 'Look for overlap' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.url).toBe('/api/requests/overlap');
    const part = (await screen.findByRole('heading', { level: 2, name: 'Overlap' })).closest(
      'section',
    ) as HTMLElement;
    expect(within(part).getByText('Slice: Make a claim, slice 1: claim for one item')).toBeVisible();
    expect(within(part).getByText('Both are about claiming.')).toBeVisible();
    expect(
      within(part).getByText(
        'The agent was given the titles of 3 features and 12 slices, and nothing else of them. This is advice: it has not read what they hold.',
      ),
    ).toBeVisible();
  });

  it('says so when no overlap was found, and what the server refuses in its words', async () => {
    let fail = false;
    start(() =>
      fail
        ? jsonResponse(429, {
            error: 'gather_daily_limit',
            reason: 'You have asked the agent 5 times today.',
          })
        : jsonResponse(200, { ...overlap, overlaps: [] }),
    );
    await paste('A request.');
    await userEvent.click(screen.getByRole('button', { name: 'Look for overlap' }));
    expect(await screen.findByText('The agent found no overlap with the titles it was given.')).toBeVisible();
    fail = true;
    await userEvent.click(screen.getByRole('button', { name: 'Summarise on one page' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You have asked the agent 5 times today.');
  });

  it('with the Specify module off the page says it is switched off and offers nothing', () => {
    start(() => jsonResponse(200, summary), false);
    expect(screen.getByText(/switched off/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Summarise on one page' })).not.toBeInTheDocument();
  });
});

describe('the way to it', () => {
  const show = async (specify: boolean) => {
    const { UpstreamPage } = await import('./UpstreamPage');
    const { upstream } = await import('./test/upstream-fixtures');
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) =>
      String(input).startsWith('/api/upstream')
        ? jsonResponse(200, upstream())
        : jsonResponse(200, { limit: 2, teams: [], notLookedAt: 0, shapes: {}, notRead: 0 }),
    );
    render(
      <MemoryRouter>
        <ModulesContext.Provider value={{ plan: false, review: false, boardSummary: true, specify } as never}>
          <UpstreamPage />
        </ModulesContext.Provider>
      </MemoryRouter>,
    );
    await screen.findByRole('heading', { level: 3, name: 'Make a claim' });
  };

  it('the Upstream board links to it where Specify is on, and says nothing of it where it is off', async () => {
    localStorage.clear();
    await show(true);
    expect(screen.getByRole('link', { name: 'Look at a new request' })).toHaveAttribute('href', '/request');
  });

  it('with Specify off there is no such link', async () => {
    localStorage.clear();
    await show(false);
    expect(screen.queryByRole('link', { name: 'Look at a new request' })).not.toBeInTheDocument();
  });
});
