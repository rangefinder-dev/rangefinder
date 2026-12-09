import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { BoardPage } from './BoardPage';
import { forgetEverything } from './cache';
import { ModulesContext } from './modules';
import { SlicePage } from './SlicePage';
import { jsonResponse, mockFetch, sliceDetail } from './test/fixtures';

beforeEach(() => forgetEverything());

const conditions = [
  'perspectives',
  'examples',
  'out-of-scope',
  'open-questions',
  'scenarios',
  'why',
  'design',
  'solution-design',
].map((id) => ({
  id,
  met: false,
  reason: 'Not yet.',
}));
const specifyPage = {
  canWrite: true,
  specification: null,
  revision: null,
  descriptionExamples: 1,
  conditions,
  gather: { available: false, agent: null, reason: null, documents: null, leftToday: null },
  notices: [],
};

const shownSpecification = {
  version: 1,
  sliceKey: 'CLAIM-1',
  examples: [
    { id: 'CLAIM-1-E1', title: '', given: 'g', when: 'w', then: 't', origin: { kind: 'description' } },
  ],
  outOfScope: [],
  openQuestions: [],
  decisions: [],
  sessions: [],
  activeSession: null,
  scenariosDrafted: null,
  counters: { example: 1, outOfScope: 0, question: 0, decision: 0 },
};

function renderSlice(specify: boolean | 'absent', answer: unknown = specifyPage) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith('/specify')) {
      return typeof answer === 'number'
        ? jsonResponse(answer, { error: 'tracker_unavailable' })
        : jsonResponse(200, answer);
    }
    if (url.endsWith('/gate-log')) return jsonResponse(200, { entries: [] });
    if (url.endsWith('/pull-requests')) return jsonResponse(200, { pullRequests: [], problems: [] });
    return jsonResponse(200, sliceDetail);
  });
  render(
    <ModulesContext.Provider
      value={{
        plan: false,
        review: false,
        boardSummary: false,
        ...(specify === 'absent' ? {} : { specify }),
      }}
    >
      <MemoryRouter initialEntries={['/slices/CLAIM-1']}>
        <Routes>
          <Route path="/slices/:key" element={<SlicePage />} />
        </Routes>
      </MemoryRouter>
    </ModulesContext.Provider>,
  );
  return fetchMock;
}

describe('the slice page', () => {
  it('with the module off is exactly as it was: the examples of the description, and no Specification', async () => {
    for (const off of [false, 'absent'] as const) {
      const fetchMock = renderSlice(off);
      expect(await screen.findByRole('heading', { level: 2, name: 'Examples' })).toBeVisible();
      expect(screen.queryByRole('heading', { name: 'Specification' })).not.toBeInTheDocument();
      expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('/specify'))).toBe(false);
      document.body.innerHTML = '';
    }
  });

  it('with the module on and a specification shown, the examples are in one place: the Specification section', async () => {
    renderSlice(true, {
      ...specifyPage,
      specification: shownSpecification,
      revision: 'a'.repeat(64),
      descriptionExamples: 0,
    });
    expect(await screen.findByRole('list', { name: 'Examples' })).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole('heading', { level: 2, name: 'Examples' })).not.toBeInTheDocument(),
    );
  });

  it('with no specification yet, the description\u2019s examples stay on the page', async () => {
    renderSlice(true);
    expect(await screen.findByText(/No specification yet\./)).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'Examples' })).toBeVisible();
    expect(screen.getByText('they submit one item with a receipt photo')).toBeVisible();
  });

  it('when the Specification section cannot be read, the examples never disappear', async () => {
    renderSlice(true, 502);
    expect(await screen.findByRole('heading', { level: 2, name: 'Specification' })).toBeVisible();
    const section = (await screen.findByRole('heading', { level: 2, name: 'Specification' })).closest(
      'section',
    );
    expect(await within(section as HTMLElement).findByRole('button', { name: 'Retry' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: 'Examples' })).toBeVisible();
    expect(screen.getByText('they submit one item with a receipt photo')).toBeVisible();
  });
});

const board = {
  summary: {
    asOf: '2026-11-23T00:00:00.000Z',
    countBy: 'task',
    staleAfterDays: 3,
    columns: [{ stage: 'ready', count: 2, limit: 6, state: 'under' }],
    stuck: [],
    nearlyDone: [],
    startNothingNew: false,
    startNothingNewReasons: [],
    headline: 'Nothing is over its limit.',
  },
  problems: [],
};
const renderBoard = () =>
  render(
    <MemoryRouter>
      <BoardPage />
    </MemoryRouter>,
  );

describe('the slice page, when the shape changes', () => {
  it('reads the specification again, so that the ready conditions under it are the ones that hold now', async () => {
    const unmet = {
      id: 'design',
      met: false,
      reason: 'No design is linked, and nothing says why none is needed.',
    };
    const met = {
      id: 'design',
      met: true,
      reason: 'No design is linked. The shape note says why none is needed: "No user interface."',
    };
    const other = { id: 'solution-design', met: false, reason: 'No solution design is linked.' };
    let shaped = false;
    const shapePage = () => ({
      canWrite: true,
      shape: shaped
        ? {
            version: 1,
            sliceKey: 'CLAIM-1',
            designNotNeeded: 'No user interface.',
            by: 'Ana Lima',
            at: '2026-11-25T09:00:00.000Z',
          }
        : null,
      conditions: [shaped ? met : unmet, other],
      feature: null,
      notices: [],
    });
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/shape')) {
        if (init?.method === 'POST') shaped = true;
        return jsonResponse(200, shapePage());
      }
      if (url.endsWith('/specify')) {
        return jsonResponse(200, {
          ...specifyPage,
          conditions: specifyPage.conditions.map((one) => (one.id === 'design' && shaped ? met : one)),
        });
      }
      if (url.endsWith('/gate-log')) return jsonResponse(200, { entries: [] });
      if (url.endsWith('/pull-requests')) return jsonResponse(200, { pullRequests: [], problems: [] });
      return jsonResponse(200, sliceDetail);
    });
    render(
      <ModulesContext.Provider value={{ plan: false, review: false, boardSummary: false, specify: true }}>
        <MemoryRouter initialEntries={['/slices/CLAIM-1']}>
          <Routes>
            <Route path="/slices/:key" element={<SlicePage />} />
          </Routes>
        </MemoryRouter>
      </ModulesContext.Provider>,
    );
    const ready = async () =>
      within(await screen.findByRole('list', { name: 'Ready to build?' })).getAllByRole('listitem')[6];
    expect(await ready()).toHaveTextContent('Not met: The slice has a design');
    await userEvent.click(await screen.findByRole('button', { name: 'Say why no design is needed' }));
    await userEvent.type(screen.getByLabelText('Why this slice needs no design'), 'No user interface.');
    await userEvent.click(screen.getByRole('button', { name: 'Keep this' }));
    await waitFor(async () => expect(await ready()).toHaveTextContent('Met: The slice has a design'));
  });
});

describe('the walk of the board, on slices shaped and not started', () => {
  it('says nothing when the server says nothing of them', async () => {
    mockFetch(jsonResponse(200, board));
    renderBoard();
    await screen.findByText(board.summary.headline);
    expect(screen.queryByRole('heading', { name: 'Shaped and not started' })).not.toBeInTheDocument();
  });

  it('points out a team with more than the limit, names the slices with links to their pages, and says it only advises', async () => {
    mockFetch(
      jsonResponse(200, {
        ...board,
        shaped: {
          limit: 2,
          teams: [{ team: 'sales', count: 3, keys: ['QUOTE-2', 'RENEW-1', 'RENEW-9'], over: true }],
          notLookedAt: 4,
        },
      }),
    );
    renderBoard();
    const heading = await screen.findByRole('heading', { name: 'Shaped and not started' });
    const section = heading.closest('section') as HTMLElement;
    expect(section).toHaveTextContent(
      '3 slices for sales are shaped and not started. More than 2 is shaping too far ahead: start one before shaping another.',
    );
    expect(
      Array.from(section.querySelectorAll('a')).map((link) => [link.textContent, link.getAttribute('href')]),
    ).toEqual([
      ['QUOTE-2', '/slices/QUOTE-2'],
      ['RENEW-1', '/slices/RENEW-1'],
      ['RENEW-9', '/slices/RENEW-9'],
    ]);
    expect(section).toHaveTextContent('4 more slices before Planning were not looked at.');
    expect(section).toHaveTextContent(
      'This advises: it is not a gate, and nothing is blocked or moved by it.',
    );
    expect(section.querySelector('button')).toBeNull();
  });
});

describe('the walk of the board', () => {
  it('says nothing of specifications when the server says nothing of them', async () => {
    mockFetch(jsonResponse(200, board));
    renderBoard();
    await screen.findByText(board.summary.headline);
    expect(
      screen.queryByRole('heading', { name: 'Not ready by their specification' }),
    ).not.toBeInTheDocument();
  });

  it('points out slices in Planning or later that are not ready, in words, with a link to each', async () => {
    mockFetch(
      jsonResponse(200, {
        ...board,
        specify: {
          notReady: [
            {
              key: 'CLAIM-2',
              title: 'See the status <b>of a claim</b>',
              stage: 'ready',
              why: '2 open questions would change what gets built',
            },
            {
              key: 'CLAIM-1',
              title: 'Claim for one item',
              stage: 'in-build',
              why: 'no three-perspectives session has been held',
            },
          ],
          notReadyMore: 3,
          unspecified: 4,
          notLookedAt: 2,
        },
      }),
    );
    renderBoard();
    const heading = await screen.findByRole('heading', { name: 'Not ready by their specification' });
    const section = heading.closest('section') as HTMLElement;
    const items = within(section).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent(
      'CLAIM-2 See the status <b>of a claim</b>: in Planning, but 2 open questions would change what gets built.',
    );
    expect(items[1]).toHaveTextContent('CLAIM-1 Claim for one item: in build, but no three-perspectives');
    expect(within(section).getByRole('link', { name: 'CLAIM-2' })).toHaveAttribute('href', '/slices/CLAIM-2');
    expect(section).toHaveTextContent('And 3 more.');
    expect(section).toHaveTextContent('4 slices in Planning or later have no specification.');
    expect(section).toHaveTextContent('2 more were not looked at.');
    expect(section).toHaveTextContent('This advises: nothing is blocked or moved by it.');
    expect(section.querySelector('b')).toBeNull();
    // It moves nothing: there is nothing to press in it.
    expect(within(section).queryByRole('button')).not.toBeInTheDocument();
  });

  it('with nothing to point out but slices with no specification, says only that', async () => {
    mockFetch(
      jsonResponse(200, {
        ...board,
        specify: { notReady: [], notReadyMore: 0, unspecified: 1, notLookedAt: 0 },
      }),
    );
    renderBoard();
    const heading = await screen.findByRole('heading', { name: 'Not ready by their specification' });
    expect(heading.closest('section')).toHaveTextContent(
      '1 slice in Planning or later has no specification.',
    );
    await waitFor(() => expect(screen.queryByText(/And \d+ more/)).not.toBeInTheDocument());
  });

  it('with everything ready says nothing at all', async () => {
    mockFetch(
      jsonResponse(200, {
        ...board,
        specify: { notReady: [], notReadyMore: 0, unspecified: 0, notLookedAt: 0 },
      }),
    );
    renderBoard();
    await screen.findByText(board.summary.headline);
    expect(
      screen.queryByRole('heading', { name: 'Not ready by their specification' }),
    ).not.toBeInTheDocument();
  });
});

describe('the walk of the board, of gates', () => {
  it('points out a slice sitting past a gate with no comment recorded, in words, with nothing to press', async () => {
    mockFetch(
      jsonResponse(200, {
        ...board,
        gates: {
          sitting: [
            {
              key: 'CLAIM-2',
              title: 'See the status <b>of a claim</b>',
              stage: 'ready',
              gate: {
                id: 'ready-conditions',
                name: 'Ready conditions',
                reason: 'This slice has no specification, so none of its ready conditions is met.',
              },
            },
            {
              key: 'CLAIM-1',
              title: 'Claim for one item',
              stage: 'in-build',
              gate: {
                id: 'column-limit',
                name: 'Column limit',
                reason: 'In build holds 5 of 4 tasks: over the limit the team set.',
              },
            },
          ],
          more: 2,
          notLookedAt: 3,
        },
      }),
    );
    renderBoard();
    const heading = await screen.findByRole('heading', { name: 'Past a gate with no comment recorded' });
    const section = heading.closest('section') as HTMLElement;
    const items = within(section).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent(
      'CLAIM-2 See the status <b>of a claim</b>: in Planning. Ready conditions: This slice has no specification, so none of its ready conditions is met.',
    );
    expect(items[1]).toHaveTextContent(
      'CLAIM-1 Claim for one item: in build. Column limit: In build holds 5 of 4 tasks: over the limit the team set.',
    );
    expect(within(section).getByRole('link', { name: 'CLAIM-2' })).toHaveAttribute('href', '/slices/CLAIM-2');
    expect(section).toHaveTextContent('And 2 more.');
    expect(section).toHaveTextContent('3 more slices were not looked at.');
    expect(section).toHaveTextContent(
      'A move made in Jira itself is not seen when it is made. This advises: nothing is blocked or moved by it.',
    );
    expect(section.querySelector('b')).toBeNull();
    expect(within(section).queryByRole('button')).not.toBeInTheDocument();
  });

  it('says nothing when no slice sits past a gate, and nothing where there are no gates', async () => {
    mockFetch(jsonResponse(200, { ...board, gates: { sitting: [], more: 0, notLookedAt: 0 } }));
    renderBoard();
    await screen.findByText(board.summary.headline);
    expect(screen.queryByRole('heading', { name: /Past a gate/ })).not.toBeInTheDocument();
  });

  it('says how many items in Planning are a spike or enabling work and were not asked the ready conditions', async () => {
    mockFetch(jsonResponse(200, { ...board, gates: { sitting: [], more: 0, notLookedAt: 0, exempt: 2 } }));
    renderBoard();
    expect(
      await screen.findByText(
        '2 items in Planning are a spike or enabling work: the ready conditions were not asked of them.',
      ),
    ).toBeInTheDocument();
    // Nothing sits past a gate, so that heading is not there, and there is nothing to press.
    expect(screen.queryByRole('heading', { name: /Past a gate/ })).not.toBeInTheDocument();
  });

  it('says it of one item in the singular, and nothing when there is none', async () => {
    mockFetch(jsonResponse(200, { ...board, gates: { sitting: [], more: 0, notLookedAt: 0, exempt: 1 } }));
    renderBoard();
    expect(
      await screen.findByText(
        '1 item in Planning is a spike or enabling work: the ready conditions were not asked of it.',
      ),
    ).toBeInTheDocument();
  });

  it('a column over its limit where nobody can be named is said as that, with no slice', async () => {
    mockFetch(
      jsonResponse(200, {
        ...board,
        gates: {
          sitting: [],
          unknown: [
            {
              stage: 'in-build',
              gate: {
                id: 'column-limit',
                name: 'Column limit',
                reason:
                  'In build holds 5 of 4 tasks: over the limit the team set. Which slice went past the gate is not known: this tracker keeps no record of when a slice entered a stage.',
              },
            },
          ],
          more: 0,
          notLookedAt: 0,
        },
      }),
    );
    renderBoard();
    const heading = await screen.findByRole('heading', { name: 'Past a gate with no comment recorded' });
    const section = heading.closest('section') as HTMLElement;
    expect(within(section).getAllByRole('listitem')).toHaveLength(1);
    expect(within(section).getByRole('listitem')).toHaveTextContent(
      'Column limit: In build holds 5 of 4 tasks: over the limit the team set. Which slice went past the gate is not known',
    );
    expect(within(section).queryByRole('link')).not.toBeInTheDocument();
  });
});
