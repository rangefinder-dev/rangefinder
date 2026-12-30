import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { BoardPage } from './BoardPage';
import { forgetEverything } from './cache';
import { jsonResponse, mockFetch } from './test/fixtures';

const board = {
  summary: {
    asOf: '2026-11-23T00:00:00.000Z',
    countBy: 'task',
    staleAfterDays: 3,
    columns: [
      { stage: 'ready', count: 2, limit: 6, state: 'under' },
      { stage: 'in-build', count: 4, limit: 4, state: 'at' },
      { stage: 'in-review', count: 1, limit: null, state: 'under' },
      { stage: 'handover', count: 0, limit: null, state: 'under' },
      { stage: 'in-testing', count: 5, limit: 3, state: 'over' },
    ],
    stuck: [{ key: 'CLAIM-2', title: 'See the status of a claim', stage: 'in-build', daysSinceUpdate: 5 }],
    nearlyDone: [
      {
        key: 'CLAIM-1',
        title: 'Claim for one item',
        stage: 'in-testing',
        progress: { total: 4, teamDone: 3 },
      },
    ],
    startNothingNew: true,
    startNothingNewReasons: ['In testing is over its limit (5 tasks, limit 3).'],
    headline: 'In testing is over its limit (5 tasks, limit 3): start nothing new and help clear it.',
  },
  problems: [],
};
const renderBoard = () =>
  render(
    <MemoryRouter>
      <BoardPage />
    </MemoryRouter>,
  );

describe('walk the board', () => {
  it('leads with the headline, then the columns read from the right', async () => {
    mockFetch(jsonResponse(200, board));
    renderBoard();
    expect(await screen.findByText(board.summary.headline)).toBeVisible();
    const cells = screen.getAllByRole('columnheader').map((c) => c.textContent);
    expect(cells).toEqual(['In testing', 'Handover', 'In review', 'In build', 'Planning']);
  });

  it('calls a limit nobody set the suggested limit: over it, at it, and under it', async () => {
    const columns = [
      { stage: 'in-testing', count: 5, limit: 3, state: 'over', limitSuggested: true },
      { stage: 'in-build', count: 4, limit: 4, state: 'at', limitSuggested: true },
      { stage: 'ready', count: 2, limit: 6, state: 'under', limitSuggested: true },
      { stage: 'in-review', count: 3, limit: 2, state: 'over' },
    ];
    mockFetch(jsonResponse(200, { ...board, summary: { ...board.summary, columns } }));
    renderBoard();
    expect(await screen.findByText('5 of 3, over the suggested limit')).toBeVisible();
    expect(screen.getByText('4 of 4, at the suggested limit')).toBeVisible();
    expect(screen.getByText('2 of 6, suggested limit')).toBeVisible();
    // A limit the team set is the limit, as before.
    expect(screen.getByText('3 of 2, over the limit')).toBeVisible();
  });

  it('says in words when a column is at or over its limit, never by colour alone', async () => {
    mockFetch(jsonResponse(200, board));
    renderBoard();
    expect(await screen.findByText('5 of 3, over the limit')).toBeVisible();
    expect(screen.getByText('4 of 4, at the limit')).toBeVisible();
    expect(screen.getByText('2 of 6')).toBeVisible();
    expect(screen.getByText('1, no limit')).toBeVisible();
  });

  it('lists what is stuck and what is nearly done, each linking to its slice', async () => {
    mockFetch(jsonResponse(200, board));
    renderBoard();
    expect(await screen.findByRole('link', { name: 'CLAIM-2' })).toHaveAttribute('href', '/slices/CLAIM-2');
    expect(screen.getByText(/5 days/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'CLAIM-1' })).toHaveAttribute('href', '/slices/CLAIM-1');
    expect(screen.getByText(/3 of 4 tasks done/)).toBeVisible();
    expect(screen.getByText('In testing is over its limit (5 tasks, limit 3).')).toBeVisible();
  });

  it('is calm when nothing needs attention', async () => {
    mockFetch(
      jsonResponse(200, {
        ...board,
        summary: {
          ...board.summary,
          stuck: [],
          nearlyDone: [],
          startNothingNew: false,
          startNothingNewReasons: [],
          headline: 'Nothing needs attention today.',
        },
      }),
    );
    renderBoard();
    expect(await screen.findByText('Nothing needs attention today.')).toBeVisible();
    expect(screen.getByText('Nothing is stuck.')).toBeVisible();
    expect(screen.queryByText('Start nothing new')).not.toBeInTheDocument();
  });

  it('shows what the tracker hid, and titles the page', async () => {
    mockFetch(
      jsonResponse(200, {
        ...board,
        problems: [{ code: 'unmapped_status', message: '2 slices are hidden.' }],
      }),
    );
    renderBoard();
    expect(await screen.findByText('2 slices are hidden.')).toBeVisible();
    await waitFor(() => expect(document.title).toBe('Walk the board - Rangefinder'));
  });

  it('shows the tracker-unreachable message with Retry', async () => {
    mockFetch(jsonResponse(502, { error: 'tracker_unavailable' }));
    renderBoard();
    expect(await screen.findByText('The tracker could not be reached')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
  });

  it('says what is blocked and by what, and where the status is behind the work', async () => {
    mockFetch(
      jsonResponse(200, {
        ...board,
        summary: {
          ...board.summary,
          blocked: [
            {
              key: 'CLAIM-1',
              title: 'Claim for one item',
              stage: 'in-build',
              blockers: [
                { on: 'CLAIM-14', key: 'PLAT-88', title: 'Android signing certificate' },
                { on: 'CLAIM-1', key: null, title: 'Flagged in Jira' },
              ],
              blockersMore: 2,
            },
          ],
          blockedMore: 3,
          statusDisagrees: [
            {
              taskKey: 'CLAIM-13',
              sliceKey: 'CLAIM-1',
              title: 'iOS change',
              stage: 'in-review',
              pullRequests: [{ repo: 'insurer/ios-app', number: 17 }],
            },
          ],
        },
      }),
    );
    renderBoard();
    expect(await screen.findByRole('heading', { name: 'Blocked' })).toBeVisible();
    expect(
      screen.getByText(/its task CLAIM-14 is blocked by PLAT-88 Android signing certificate/),
    ).toBeVisible();
    expect(screen.getByText(/blocked by Flagged in Jira/)).toBeVisible();
    expect(screen.getByText(/and 2 more/)).toBeVisible();
    expect(screen.getByText('And 3 more blocked slices.')).toBeVisible();
    // Read only: a blocked slice keeps its slot, and nothing here moves it.
    expect(
      screen.getByText(
        'A blocked slice keeps its slot. It is freed only by a decision: someone unblocks it or drops it. Rangefinder moves nothing.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Status disagrees with the evidence' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'CLAIM-13' })).toHaveAttribute('href', '/slices/CLAIM-1');
    expect(screen.getByRole('link', { name: 'CLAIM-13' }).closest('li')?.textContent).toMatch(
      /CLAIM-13 is in review, but insurer\/ios-app #17 is merged/,
    );
  });

  it('says nothing about evidence that was not looked at, and that all agrees when it was', async () => {
    mockFetch(jsonResponse(200, board));
    const first = renderBoard();
    await screen.findByText(board.summary.headline);
    expect(
      screen.queryByRole('heading', { name: 'Status disagrees with the evidence' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Blocked' })).not.toBeInTheDocument();
    first.unmount();
    // A new visit in a new tab: nothing is held from the last one.
    forgetEverything();
    mockFetch(jsonResponse(200, { ...board, summary: { ...board.summary, statusDisagrees: [] } }));
    renderBoard();
    expect(await screen.findByText('Every status agrees with its pull requests.')).toBeVisible();
  });

  it('says the module is switched off, with no retry, when the server has no board', async () => {
    mockFetch(jsonResponse(404, { error: 'not_found' }));
    renderBoard();
    expect(await screen.findByText('Walk the board is not switched on for this deployment.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });
});

describe('addresses on the board', () => {
  it('are links where free text from the tracker is shown, beside the link to the slice', async () => {
    mockFetch(
      jsonResponse(200, {
        ...board,
        summary: {
          ...board.summary,
          stuck: [
            {
              key: 'CLAIM-2',
              title: 'Stuck https://example.com/stuck',
              stage: 'in-build',
              daysSinceUpdate: 5,
            },
          ],
          nearlyDone: [
            {
              key: 'CLAIM-1',
              title: 'Near https://example.com/near',
              stage: 'in-testing',
              progress: { total: 4, teamDone: 3 },
            },
          ],
          blocked: [
            {
              key: 'CLAIM-3',
              title: 'Blocked https://example.com/blocked',
              stage: 'in-build',
              blockers: [{ on: 'CLAIM-3', key: 'OPS-1', title: 'Waiting on https://example.com/blocker' }],
            },
          ],
          statusDisagrees: [
            {
              taskKey: 'CLAIM-9',
              sliceKey: 'CLAIM-1',
              title: 'Task https://example.com/disagrees',
              stage: 'in-build',
              pullRequests: [{ repo: 'insurer/claims', number: 4 }],
            },
          ],
          startNothingNewReasons: ['Too much, see https://example.com/reason'],
        },
        problems: [{ code: 'unmapped_status', message: 'Cut short: https://example.com/problem' }],
      }),
    );
    renderBoard();
    await screen.findByText(board.summary.headline);
    for (const end of ['stuck', 'near', 'blocked', 'blocker', 'disagrees', 'reason', 'problem']) {
      const address = `https://example.com/${end}`;
      expect(screen.getByRole('link', { name: `${address} (opens in a new tab)` })).toHaveAttribute(
        'href',
        address,
      );
    }
    expect(screen.getByRole('link', { name: 'CLAIM-2' })).toHaveAttribute('href', '/slices/CLAIM-2');
    expect(document.querySelector('a a, button a')).toBeNull();
  });
});

describe('walk the board: defects', () => {
  const withDefects = {
    ...board,
    summary: {
      ...board.summary,
      columns: board.summary.columns.map((column) =>
        column.stage === 'in-build'
          ? { ...column, count: 4, defects: 2, defectsNotCounted: 1 }
          : column.stage === 'ready'
            ? { ...column, defectsNotCounted: 1 }
            : column,
      ),
      stuck: [
        {
          key: 'CLAIM-70',
          title: 'Photo upload fails',
          stage: 'in-build',
          daysSinceUpdate: 6,
          defect: { urgent: true, url: 'https://tracker.example/browse/CLAIM-70' },
        },
        ...board.summary.stuck,
      ],
      blocked: [
        {
          key: 'CLAIM-71',
          title: 'Wrong date after midnight',
          stage: 'ready',
          blockers: [{ on: 'CLAIM-71', key: 'OPS-9', title: 'Test data' }],
          blockersMore: 0,
          defect: { urgent: false, url: null },
        },
      ],
      blockedMore: 2,
    },
  };

  it('says which entries are defects, and links a defect to its ticket in the tracker, never to a slice page', async () => {
    mockFetch(jsonResponse(200, withDefects));
    renderBoard();
    const out = await screen.findByRole('link', {
      name: 'Open CLAIM-70 in the tracker (opens in a new tab)',
    });
    expect(out).toHaveAttribute('href', 'https://tracker.example/browse/CLAIM-70');
    expect(out.closest('li')).toHaveTextContent(
      'Urgent defect CLAIM-70 Photo upload fails (in build, 6 days)',
    );
    // No address in the tracker: the key is plain words, and still not a link to a slice that is not there.
    expect(screen.queryByRole('link', { name: /CLAIM-71/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Defect CLAIM-71/).closest('li')).toHaveTextContent(
      'Defect CLAIM-71 Wrong date after midnight (planning)',
    );
    expect(screen.getByRole('link', { name: 'CLAIM-2' })).toHaveAttribute('href', '/slices/CLAIM-2');
    expect(screen.getByText('And 2 more blocked slices or defects.')).toBeVisible();
  });

  it('says in each column how many of the count are defects and how many are not counted, as the Team board does', async () => {
    mockFetch(jsonResponse(200, withDefects));
    renderBoard();
    expect(
      await screen.findByText('4 of 4, at the limit (2 defects; 1 with no team, not counted)'),
    ).toBeVisible();
    expect(screen.getByText('2 of 6 (1 defect with no team, not counted)')).toBeVisible();
    expect(screen.getByText('5 of 3, over the limit')).toBeVisible();
    expect(screen.getByText('Counting tasks, and each defect once at its stage.')).toBeVisible();
  });

  it('is worded as it always was when no column holds a defect', async () => {
    mockFetch(jsonResponse(200, board));
    renderBoard();
    expect(await screen.findByText('Counting tasks.')).toBeVisible();
    expect(screen.queryByText(/defect/i)).not.toBeInTheDocument();
  });
});

describe('released and not decided, in the walk', () => {
  const learn = {
    passed: [
      { key: 'QUOTE-1', title: 'Quote by postcode', team: 'sales', reviewOn: '2026-11-01', days: 27 },
      { key: 'QUOTE-6', title: 'Save a quote', team: 'sales', reviewOn: '2026-11-28', days: 0 },
    ],
    more: 1,
    counts: { notReached: 2, passed: 3, noDate: 1 },
    notRead: 0,
  };

  it('lists the slices released and past their review date with no decision, oldest first, each linking to its slice', async () => {
    mockFetch(jsonResponse(200, { ...board, learn }));
    renderBoard();
    const section = (await screen.findByRole('heading', { name: 'Released and not decided' })).closest(
      'section',
    );
    if (!section) throw new Error('no section');
    expect(
      within(section)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'QUOTE-1 Quote by postcode: the review date, 2026-11-01, passed 27 days ago.',
      'QUOTE-6 Save a quote: the review date, 2026-11-28, is today.',
    ]);
    expect(within(section).getByRole('link', { name: 'QUOTE-1' })).toHaveAttribute('href', '/slices/QUOTE-1');
    expect(
      within(section).getByText(
        'And 1 more. 6 slices are released with no Learn decision: 3 at or past the review date, 2 not yet at it, 1 with no review date. Released is not done: look, and decide to continue, change or stop. This advises: nothing is moved or closed by it.',
      ),
    ).toBeVisible();
  });

  it('says nothing where the answer carries none, or nothing is released and undecided', async () => {
    mockFetch(jsonResponse(200, board));
    const first = renderBoard();
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('heading', { name: 'Released and not decided' })).toBeNull();
    first.unmount();
    mockFetch(
      jsonResponse(200, {
        ...board,
        learn: { passed: [], more: 0, counts: { notReached: 0, passed: 0, noDate: 0 }, notRead: 0 },
      }),
    );
    renderBoard();
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('heading', { name: 'Released and not decided' })).toBeNull();
  });

  it('lists the incidents closed in the last 30 days that left nothing recorded, oldest first, each opening its page; says the count, how many are not listed and how many were not looked at', async () => {
    mockFetch(
      jsonResponse(200, {
        ...board,
        incidents: {
          days: 30,
          count: 12,
          listed: [
            {
              key: 'OPS-3',
              title: 'Quote page timed out',
              closedAt: '2026-11-12T22:30:00.000Z',
              unreadable: false,
            },
            { key: 'OPS-8', title: 'Login failed', closedAt: null, unreadable: true },
          ],
          more: 10,
          notLookedAt: 5,
          notes: ['Only the 200 most recently updated incidents were read.'],
        },
      }),
    );
    renderBoard();
    const section = (
      await screen.findByRole('heading', { name: 'Incidents closed with nothing left behind' })
    ).closest('section') as HTMLElement;
    expect(section).toHaveTextContent(
      '12 incidents closed in the last 30 days have nothing recorded of what they left behind.',
    );
    const rows = within(section).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent)).toEqual([
      'OPS-3 Quote page timed out: closed 2026-11-12.',
      'OPS-8 Login failed: closed on a day not known. Its note of what it left behind cannot be read.',
    ]);
    expect(within(section).getByRole('link', { name: 'OPS-3' })).toHaveAttribute('href', '/incidents/OPS-3');
    expect(section).toHaveTextContent('And 10 more.');
    expect(section).toHaveTextContent('5 more closed incidents were not looked at.');
    expect(section).toHaveTextContent('Only the 200 most recently updated incidents were read.');
    expect(section).toHaveTextContent('This advises: nothing is moved or reopened by it.');
  });

  it('with none closed with nothing recorded the walk says nothing of incidents, unless some were not looked at', async () => {
    const none = { days: 30, count: 0, listed: [], more: 0, notLookedAt: 0, notes: [] };
    mockFetch(jsonResponse(200, { ...board, incidents: none }));
    const first = renderBoard();
    await screen.findByText(board.summary.headline);
    expect(screen.queryByRole('heading', { name: 'Incidents closed with nothing left behind' })).toBeNull();
    first.unmount();
    forgetEverything();
    mockFetch(jsonResponse(200, { ...board, incidents: { ...none, notLookedAt: 3 } }));
    renderBoard();
    const section = (
      await screen.findByRole('heading', { name: 'Incidents closed with nothing left behind' })
    ).closest('section') as HTMLElement;
    expect(section).toHaveTextContent('3 more closed incidents were not looked at.');
  });
});

describe('linked documents not checked lately, in the walk', () => {
  const links = {
    days: 90,
    lines: [
      {
        key: 'CLAIM-1',
        on: 'slice',
        what: 'design',
        name: 'Receipt screens',
        checkedOn: null,
        linkedDaysAgo: 400,
      },
      {
        key: 'CLAIM',
        on: 'feature',
        what: 'decision record',
        name: 'ADR 7',
        checkedOn: '2026-06-01',
        linkedDaysAgo: 200,
      },
    ],
    fresh: [
      {
        key: 'CLAIM-2',
        on: 'slice',
        what: 'solution design',
        name: 'Photo upload',
        checkedOn: null,
        linkedDaysAgo: 3,
      },
    ],
    more: 2,
    freshMore: 1,
    notLookedAt: 3,
  };

  it('lists the overdue links, each saying how long ago it was linked, and under a quieter heading of their own the new links not yet checked; says how many more and how many were not looked at', async () => {
    mockFetch(jsonResponse(200, { ...board, links }));
    renderBoard();
    const section = (
      await screen.findByRole('heading', { name: 'Linked documents not checked lately' })
    ).closest('section');
    if (!section) throw new Error('no section');
    const overdue = within(section).getByRole('list', { name: 'Links overdue for a check' });
    expect(
      within(overdue)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'CLAIM-1: the design, Receipt screens, linked 400 days ago, was never checked against the code or the system.',
      'CLAIM (a feature): the decision record, ADR 7, linked 200 days ago, was last checked on 2026-06-01.',
    ]);
    expect(within(section).getByRole('link', { name: 'CLAIM-1' })).toHaveAttribute('href', '/slices/CLAIM-1');
    expect(within(section).getByRole('link', { name: 'CLAIM' })).toHaveAttribute('href', '/features/CLAIM');
    // The new ones are apart, under a smaller heading, and are not among the overdue.
    const quiet = within(section).getByRole('heading', { name: 'New links not yet checked' });
    expect(quiet.tagName).toBe('H3');
    const fresh = within(section).getByRole('list', { name: 'New links not yet checked' });
    expect(
      within(fresh)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['CLAIM-2: the solution design, Photo upload, linked 3 days ago, never checked.']);
    expect(within(section).getByText('And 1 more new link.')).toBeVisible();
    expect(
      within(section).getByText(
        'And 2 more. The links of 3 slices or features were not looked at. A link is overdue when it was last checked more than 90 days ago, or was linked more than 90 days ago and never checked. A person records a check on the slice\u2019s page. This advises: nothing is blocked by it.',
      ),
    ).toBeVisible();
  });

  it('lists the links that do not answer, in the words the server gave, with how many were read, and nothing when all answered', async () => {
    const reach = {
      read: 4,
      notRead: 2,
      problems: [
        {
          key: 'CLAIM-1',
          on: 'slice',
          what: 'solution design',
          name: 'Photo upload',
          state: 'dead',
          words: 'The link no longer answers: the page is not there.',
        },
        {
          key: 'CLAIM',
          on: 'feature',
          what: 'journey',
          name: 'wiki.example.com',
          state: 'redirected',
          words: 'The link has moved: it now answers from another address.',
        },
      ],
      more: 1,
    };
    mockFetch(
      jsonResponse(200, {
        ...board,
        links: { days: 90, lines: [], fresh: [], more: 0, freshMore: 0, notLookedAt: 0, reach },
      }),
    );
    renderBoard();
    const section = (
      await screen.findByRole('heading', { name: 'Linked documents not checked lately' })
    ).closest('section') as HTMLElement;
    const list = within(section).getByRole('list', { name: 'Links that do not answer' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual([
      'CLAIM-1: the solution design, Photo upload. The link no longer answers: the page is not there.',
      'CLAIM (a feature): the journey, wiki.example.com. The link has moved: it now answers from another address.',
    ]);
    expect(within(section).getByRole('link', { name: 'CLAIM-1' })).toHaveAttribute('href', '/slices/CLAIM-1');
    expect(section).toHaveTextContent('And 1 more.');
    expect(section).toHaveTextContent('Rangefinder read 4 links and left 2 unread');
  });

  it('says nothing where the answer carries none, or nothing is listed and everything was looked at', async () => {
    mockFetch(
      jsonResponse(200, {
        ...board,
        links: { days: 90, lines: [], fresh: [], more: 0, freshMore: 0, notLookedAt: 0 },
      }),
    );
    renderBoard();
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('heading', { name: 'Linked documents not checked lately' })).toBeNull();
  });
});

describe('improvement work that has waited near the top', () => {
  const improvement = {
    topN: 3,
    ageWeeks: 6,
    waiting: [{ key: 'CLAIM-9', title: 'Upgrade the claims library', position: 2, weeks: 9 }],
    ageUnknown: 1,
  };
  it('names it with its weeks, says what the agreed rule is, and moves nothing', async () => {
    mockFetch(jsonResponse(200, { ...board, improvement }));
    renderBoard();
    const heading = await screen.findByRole('heading', { name: 'Improvement work waiting' });
    const region = heading.closest('section') as HTMLElement;
    expect(
      within(region).getByText(/Upgrade the claims library is improvement work and has waited near the top/),
    ).toBeVisible();
    expect(within(region).getByText(/for 9 weeks, longer than the 6 weeks your team agreed/)).toBeVisible();
    expect(within(region).getByText(/The rule agreed says it goes to the top/)).toBeVisible();
    expect(within(region).getByText(/1 improvement slice near the top could not be dated/)).toBeVisible();
    expect(within(region).queryByRole('button')).toBeNull();
  });
  it('says nothing where none is waiting and none is unknown', async () => {
    mockFetch(jsonResponse(200, { ...board, improvement: { ...improvement, waiting: [], ageUnknown: 0 } }));
    renderBoard();
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('heading', { name: 'Improvement work waiting' })).toBeNull();
  });
});

describe('symptoms seen in your data', () => {
  const symptoms = {
    rows: [
      {
        id: 'over-limit',
        label: 'Work over its limit',
        state: 'seen',
        says: '1 column is over its limit.',
      },
      {
        id: 'unplanned-rising',
        label: 'Defects raised rising',
        state: 'n/a',
        says: 'n/a: the history is not read.',
      },
    ],
    note: 'These are what the numbers show, not a diagnosis.',
  };
  it('lists each row, says n/a where it is n/a, and names nobody', async () => {
    mockFetch(jsonResponse(200, { ...board, symptoms }));
    renderBoard();
    const heading = await screen.findByRole('heading', { name: 'Symptoms seen in your data' });
    const region = heading.closest('section') as HTMLElement;
    expect(within(region).getByText(/Work over its limit/)).toBeVisible();
    expect(within(region).getByText(/1 column is over its limit\./)).toBeVisible();
    expect(within(region).queryByText(/chapter/)).toBeNull();
    expect(within(region).getByText(/n\/a: the history is not read\./)).toBeVisible();
    expect(within(region).getByText(/not a diagnosis/)).toBeVisible();
  });
  it('is not there when the answer has none', async () => {
    mockFetch(jsonResponse(200, board));
    renderBoard();
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('heading', { name: 'Symptoms seen in your data' })).toBeNull();
  });
});
