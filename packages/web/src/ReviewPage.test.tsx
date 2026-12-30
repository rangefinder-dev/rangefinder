import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ReviewPage } from './ReviewPage';
import { jsonResponse, mockFetch } from './test/fixtures';

const finding = (over: Record<string, unknown> = {}) => ({
  fingerprint: 'aaaaaaaaaaaaaaaa',
  id: 'H1',
  risk: 'high',
  lens: 'correctness',
  file: 'src/claims/submit.ts',
  lines: { start: 3, end: 5 },
  title: 'A claim can be saved and never queued',
  body: 'If the queue is down after the insert, the claim is saved but nobody sees it.\n<b>not markup</b>',
  action: 'Decide what happens when the queue refuses.',
  decision: null,
  ...over,
});
const low = finding({
  fingerprint: 'bbbbbbbbbbbbbbbb',
  id: 'L1',
  risk: 'low',
  lens: 'tests',
  title: 'A test name is vague',
  file: null,
  lines: null,
});
const page = (over: Record<string, unknown> = {}, reviewOver: Record<string, unknown> | null = {}) => ({
  pullRequest: {
    repo: 'insurer/claims-service',
    number: 42,
    title: 'CLAIM-12 Backend change: submit claim endpoint',
    url: 'https://git.insurer.example/insurer/claims-service/pull/42',
    state: 'open',
    draft: false,
  },
  canRunModel: true,
  review:
    reviewOver === null
      ? null
      : {
          upToDate: true,
          sliceKey: 'CLAIM-1',
          modelPass: 'ran',
          findings: [low, finding()],
          earlier: [],
          ...reviewOver,
        },
  ...over,
});
const BASE = '/api/reviews/insurer/claims-service/42';

function start(handler: (url: string, init?: RequestInit) => Response) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  render(
    <MemoryRouter initialEntries={['/reviews/insurer/claims-service/42']}>
      <Routes>
        <Route path="/reviews/:owner/:repo/:number" element={<ReviewPage />} />
      </Routes>
    </MemoryRouter>,
  );
  const posts = () =>
    fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) }));
  return { posts };
}

describe('the review screen', () => {
  it('shows what the change touches before the findings: counts, the files, and where to look first, as text', async () => {
    const preScan = {
      rows: [
        { id: 'contracts', label: 'Public contract or schema files changed', count: 1 },
        { id: 'guards-removed', label: 'Guards removed', count: 2 },
      ],
      size: { files: 12, changedLines: 450, large: true },
      lookFirst: ['A guard was removed in <b>src/claims/submit.ts</b>.'],
      lookFirstMore: 3,
      contracts: { files: ['src/claims/schema.ts'], more: 2 },
    };
    start(() => jsonResponse(200, page({}, { preScan })));
    const section = await screen.findByRole('region', { name: 'Pre-scan' });
    expect(
      within(section).getByRole('heading', { level: 2, name: 'Before you open the diff' }),
    ).toBeVisible();
    expect(within(section).getByText(/12 files, 450 changed lines/)).toBeVisible();
    expect(within(section).getByText(/large change for one review/)).toBeVisible();
    expect(within(section).getByRole('row', { name: /Guards removed 2/ })).toBeVisible();
    expect(within(section).getByText(/no model/)).toBeVisible();
    expect(within(section).getByText(/<b>src\/claims\/submit.ts<\/b>/)).toBeVisible();
    expect(section.querySelector('b')).toBeNull();
    expect(within(section).getByText('src/claims/schema.ts')).toBeVisible();
    expect(within(section).getByText(/And 3 more/)).toBeVisible();
    expect(within(section).getByText(/And 2 more/)).toBeVisible();
  });

  it('says nothing of a pre-scan for a review that was made before it was kept', async () => {
    start(() => jsonResponse(200, page()));
    await screen.findByRole('heading', { level: 1, name: /CLAIM-12 Backend change/ });
    expect(screen.queryByRole('region', { name: 'Pre-scan' })).toBeNull();
  });

  it('shows the findings most serious first, each with where it is and what to do, as plain text', async () => {
    start(() => jsonResponse(200, page()));
    expect(await screen.findByRole('heading', { level: 1, name: /CLAIM-12 Backend change/ })).toBeVisible();
    const titles = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(titles[0]).toContain('A claim can be saved and never queued');
    expect(titles[1]).toContain('A test name is vague');
    expect(screen.getByText('src/claims/submit.ts:3-5')).toBeVisible();
    expect(screen.getAllByText(/<b>not markup<\/b>/)).toHaveLength(2);
    expect(document.querySelector('b')).toBeNull();
    expect(screen.getAllByText('Decide what happens when the queue refuses.')[0]).toBeVisible();
    expect(screen.getByText('2 findings to decide')).toBeVisible();
    expect(screen.getByRole('link', { name: 'insurer/claims-service #42' })).toHaveAttribute(
      'rel',
      'noreferrer',
    );
  });

  it('says who is asked to look, by the risk tier of the task, and points out a named reviewer who is not among the reviewers', async () => {
    const route = {
      tier: 'high',
      taskKey: 'CLAIM-11',
      reviewer: 'Tom Okafor (tom-okafor)',
      reviewerMissing: true,
      lines: [
        'CLAIM-11 is a high-risk task: Tom Okafor (tom-okafor) is the person expected to review it, named when the plan was approved, before the work started.',
        'Tom Okafor (tom-okafor) is not among this pull request\u2019s reviewers (nobody has been asked, and nobody has reviewed). This is advice: nothing is blocked, and Rangefinder asks nobody for a review. Ask them in source control if they are to review it.',
      ],
    };
    start(() => jsonResponse(200, page({ route })));
    const heading = await screen.findByRole('heading', { name: 'Who is asked to look' });
    const section = heading.closest('section') as HTMLElement;
    expect(within(section).getByText(route.lines[0] as string)).toBeVisible();
    expect(within(section).getByText(route.lines[1] as string)).toBeVisible();
    // Advice in words: nothing to press, and nothing that asks anybody for a review.
    expect(within(section).queryByRole('button')).not.toBeInTheDocument();
  });

  it('says when the pull request could not be tied to a task, and nothing where the server says nothing of it', async () => {
    const line =
      'This pull request could not be tied to a task of an approved plan, so its risk tier is not known. It is treated as before: the findings are for the people reviewing to decide on.';
    start(() =>
      jsonResponse(
        200,
        page({ route: { tier: null, taskKey: null, reviewer: null, reviewerMissing: false, lines: [line] } }),
      ),
    );
    expect(await screen.findByText(line)).toBeVisible();
  });

  it('says it cannot tell for a reviewer typed as a bare name, without the warning it gives a reviewer known to be missing', async () => {
    const lines = [
      'CLAIM-11 is a high-risk task: Tom Okafor is the person expected to review it, named when the plan was approved, before the work started.',
      'Named reviewer: Tom Okafor. This pull request\u2019s reviewers in source control: tokafor. Rangefinder cannot tell whether that is the same person: the name was typed without an account. Nothing is blocked, and Rangefinder asks nobody for a review.',
    ];
    start(() =>
      jsonResponse(
        200,
        page({
          route: {
            tier: 'high',
            taskKey: 'CLAIM-11',
            reviewer: 'Tom Okafor',
            reviewerMissing: false,
            cannotTell: true,
            lines,
          },
        }),
      ),
    );
    const said = await screen.findByText(lines[1] as string);
    expect(said).toBeVisible();
    expect(said.closest('.notice-warning')).toBeNull();
    expect(document.body.textContent).not.toMatch(/is not among/);
  });

  it('shows no such part for a server that says nothing of a route', async () => {
    start(() => jsonResponse(200, page()));
    await screen.findByText('A claim can be saved and never queued');
    expect(screen.queryByRole('heading', { name: 'Who is asked to look' })).not.toBeInTheDocument();
  });

  it('has no way to decide everything at once', async () => {
    start(() => jsonResponse(200, page()));
    await screen.findByText('2 findings to decide');
    expect(screen.queryByRole('button', { name: /all/i })).not.toBeInTheDocument();
  });

  it('marks a finding as must fix, and shows who set it', async () => {
    const decided = page(
      {},
      {
        findings: [
          low,
          finding({
            decision: { decision: 'must-fix', note: '', by: 'Demo User', at: '2026-11-23T00:00:00.000Z' },
          }),
        ],
      },
    );
    const { posts } = start((_url, init) =>
      init?.method === 'POST' ? jsonResponse(200, decided) : jsonResponse(200, page()),
    );
    const card = (await screen.findByRole('heading', { level: 3, name: /never queued/ })).closest(
      'article',
    ) as HTMLElement;
    await userEvent.click(within(card).getByRole('button', { name: 'Must fix' }));
    expect(await screen.findByText('Must fix before merge, set by Demo User')).toBeVisible();
    expect(posts()).toEqual([
      { url: `${BASE}/decisions`, body: { fingerprint: 'aaaaaaaaaaaaaaaa', decision: 'must-fix', note: '' } },
    ]);
    expect(screen.getByText('1 finding to decide, 1 must fix before merge')).toBeVisible();
  });

  it('will not dismiss a finding without a reason', async () => {
    const dismissed = page(
      {},
      {
        findings: [
          low,
          finding({
            decision: {
              decision: 'dismissed',
              note: 'The queue retries for us.',
              by: 'Demo User',
              at: '2026-11-23T00:00:00.000Z',
            },
          }),
        ],
      },
    );
    const { posts } = start((_url, init) =>
      init?.method === 'POST' ? jsonResponse(200, dismissed) : jsonResponse(200, page()),
    );
    const card = (await screen.findByRole('heading', { level: 3, name: /never queued/ })).closest(
      'article',
    ) as HTMLElement;
    await userEvent.click(within(card).getByRole('button', { name: 'Dismiss' }));
    const reason = within(card).getByRole('textbox', { name: 'Why this does not need fixing' });
    await userEvent.click(within(card).getByRole('button', { name: 'Dismiss with this reason' }));
    expect(within(card).getByText('Say why: a finding is never dismissed without a reason.')).toBeVisible();
    expect(posts()).toEqual([]);
    await userEvent.type(reason, 'The queue retries for us.');
    await userEvent.click(within(card).getByRole('button', { name: 'Dismiss with this reason' }));
    expect(await screen.findByText(/Dismissed by Demo User: The queue retries for us\./)).toBeVisible();
    expect(posts()[0]?.body).toEqual({
      fingerprint: 'aaaaaaaaaaaaaaaa',
      decision: 'dismissed',
      note: 'The queue retries for us.',
    });
  });

  it('will not keep a finding as a comment without a reason, and a reason with nothing to see is no reason', async () => {
    const kept = page(
      {},
      {
        findings: [
          low,
          finding({
            decision: {
              decision: 'comment',
              note: 'A follow-up slice has it.',
              by: 'Demo User',
              at: '2026-11-23T00:00:00.000Z',
            },
          }),
        ],
      },
    );
    const { posts } = start((_url, init) =>
      init?.method === 'POST' ? jsonResponse(200, kept) : jsonResponse(200, page()),
    );
    const card = (await screen.findByRole('heading', { level: 3, name: /never queued/ })).closest(
      'article',
    ) as HTMLElement;
    await userEvent.click(within(card).getByRole('button', { name: 'Keep as a comment' }));
    // Nothing is sent by the press: the reason is asked for first.
    expect(posts()).toEqual([]);
    const reason = within(card).getByRole('textbox', { name: 'Why this is kept as a comment' });
    await userEvent.click(within(card).getByRole('button', { name: 'Keep as a comment with this reason' }));
    expect(
      within(card).getByText('Say why: a finding is never kept as a comment without a reason.'),
    ).toBeVisible();
    await userEvent.type(reason, '\u200b\u200b');
    await userEvent.click(within(card).getByRole('button', { name: 'Keep as a comment with this reason' }));
    expect(
      within(card).getByText('Say why: a finding is never kept as a comment without a reason.'),
    ).toBeVisible();
    expect(posts()).toEqual([]);
    await userEvent.clear(reason);
    await userEvent.type(reason, 'A follow-up slice has it.');
    await userEvent.click(within(card).getByRole('button', { name: 'Keep as a comment with this reason' }));
    expect(await screen.findByText(/Comment kept, by Demo User: A follow-up slice has it\./)).toBeVisible();
    expect(posts()[0]?.body).toEqual({
      fingerprint: 'aaaaaaaaaaaaaaaa',
      decision: 'comment',
      note: 'A follow-up slice has it.',
    });
  });

  it('refuses a dismissal whose reason has nothing that can be seen', async () => {
    const { posts } = start(() => jsonResponse(200, page()));
    const card = (await screen.findByRole('heading', { level: 3, name: /never queued/ })).closest(
      'article',
    ) as HTMLElement;
    await userEvent.click(within(card).getByRole('button', { name: 'Dismiss' }));
    await userEvent.type(
      within(card).getByRole('textbox', { name: 'Why this does not need fixing' }),
      '\u200b',
    );
    await userEvent.click(within(card).getByRole('button', { name: 'Dismiss with this reason' }));
    expect(within(card).getByText('Say why: a finding is never dismissed without a reason.')).toBeVisible();
    expect(posts()).toEqual([]);
  });

  it('counts what is undecided at every risk level, and says how many are high, medium and low', async () => {
    const medium = finding({
      fingerprint: 'cccccccccccccccc',
      id: 'M1',
      risk: 'medium',
      title: 'A medium one',
    });
    start(() => jsonResponse(200, page({}, { findings: [finding(), medium, low] })));
    expect(await screen.findByText('3 findings to decide')).toBeVisible();
    expect(screen.getByText('Undecided: 1 high, 1 medium, 1 low.')).toBeVisible();
  });

  it('counts a declined finding as answered, and still lists it', async () => {
    const declined = finding({
      decision: { decision: 'comment', note: 'Later.', by: 'Demo User', at: '2026-11-23T00:00:00.000Z' },
    });
    start(() => jsonResponse(200, page({}, { findings: [declined, low] })));
    expect(await screen.findByText('1 finding to decide')).toBeVisible();
    expect(screen.getByText('Undecided: 1 low.')).toBeVisible();
    expect(screen.getByText(/Comment kept, by Demo User: Later\./)).toBeVisible();
    expect(screen.getByRole('heading', { level: 3, name: /never queued/ })).toBeVisible();
  });

  it('lets a decision be taken back', async () => {
    const decided = page(
      {},
      {
        findings: [
          finding({
            decision: { decision: 'must-fix', note: '', by: 'Demo User', at: '2026-11-23T00:00:00.000Z' },
          }),
        ],
      },
    );
    const { posts } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(200, page({}, { findings: [finding()] }))
        : jsonResponse(200, decided),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Undo decision' }));
    await waitFor(() =>
      expect(posts()[0]?.body).toEqual({ fingerprint: 'aaaaaaaaaaaaaaaa', decision: null, note: '' }),
    );
    expect(await screen.findByText('1 finding to decide')).toBeVisible();
  });

  it('says when a decision could not be saved, and changes nothing', async () => {
    start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(502, { error: 'source-control_unavailable' })
        : jsonResponse(200, page()),
    );
    const card = (await screen.findByRole('heading', { level: 3, name: /never queued/ })).closest(
      'article',
    ) as HTMLElement;
    await userEvent.click(within(card).getByRole('button', { name: 'Must fix' }));
    expect(await within(card).findByRole('alert')).toHaveTextContent('Source control could not be reached');
    expect(screen.getByText('2 findings to decide')).toBeVisible();
  });

  it('offers to run the review when none has been left on the pull request', async () => {
    let ran = false;
    const { posts } = start((_url, init) => {
      if (init?.method === 'POST') ran = true;
      return jsonResponse(200, ran ? page() : page({}, null));
    });
    expect(await screen.findByText('No review has been left on this pull request yet.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Run the review' }));
    expect(await screen.findByText('2 findings to decide')).toBeVisible();
    expect(posts()).toEqual([{ url: `${BASE}/run`, body: { model: true } }]);
  });

  it('says when the pull request has moved on since the review', async () => {
    start(() => jsonResponse(200, page({}, { upToDate: false })));
    expect(await screen.findByText(/The pull request has changed since this review/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Run the review again' })).toBeVisible();
  });

  it('says when the model did not run, so nobody mistakes rules for a full review', async () => {
    start(() => jsonResponse(200, page({ canRunModel: false }, { modelPass: 'skipped', findings: [] })));
    expect(await screen.findByText(/Only the rule-based part ran/)).toBeVisible();
    expect(screen.getByText('Nothing to decide.')).toBeVisible();
  });

  it('shows a design finding like any other', async () => {
    start(() =>
      jsonResponse(
        200,
        page(
          {},
          { findings: [finding({ risk: 'design', id: 'D1', title: 'Two modules now know the queue' })] },
        ),
      ),
    );
    expect(
      await screen.findByRole('heading', { level: 3, name: /Design.*Two modules now know the queue/ }),
    ).toBeVisible();
  });

  it('offers another run when the model did not answer, even though the pull request has not changed', async () => {
    start(() => jsonResponse(200, page({}, { modelPass: 'failed', findings: [] })));
    expect(await screen.findByRole('button', { name: 'Run the review again' })).toBeVisible();
  });

  it('shows what a run had to say for itself', async () => {
    start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(
            200,
            page(
              {
                notices: ['The model did not answer, so the findings and decisions already there were kept.'],
              },
              { upToDate: false },
            ),
          )
        : jsonResponse(200, page({}, { upToDate: false })),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Run the review again' }));
    expect(await screen.findByText(/findings and decisions already there were kept/)).toBeVisible();
  });

  it('says the module is off, or the pull request unknown, in words', async () => {
    start(() => jsonResponse(404, { error: 'not_found' }));
    expect(await screen.findByText('Review is not switched on for this deployment.')).toBeVisible();
  });
});

describe('addresses in a review', () => {
  const link = (address: string) => screen.getByRole('link', { name: `${address} (opens in a new tab)` });

  it('are links in what a finding says, what it suggests, the notes on decisions and the notices', async () => {
    const decision = (note: string) => ({
      decision: 'dismissed',
      note,
      by: 'Ana Lima',
      at: '2026-11-23T09:05:00.000Z',
    });
    start(() =>
      jsonResponse(
        200,
        page(
          { notices: ['Kept, see https://example.com/notice'] },
          {
            findings: [
              finding({
                title: 'As https://example.com/title says',
                body: 'See https://example.com/body.\n<b>not markup</b>',
                action: 'Follow https://example.com/action',
                decision: decision('Agreed in https://example.com/note'),
              }),
            ],
            earlier: [
              {
                title: 'Old https://example.com/earlier',
                decision: decision('per https://example.com/earlier-note'),
              },
            ],
          },
        ),
      ),
    );
    await screen.findByRole('heading', { level: 1 });
    for (const end of ['notice', 'title', 'body', 'action', 'note', 'earlier', 'earlier-note']) {
      const address = `https://example.com/${end}`;
      expect(link(address)).toHaveAttribute('href', address);
    }
    expect(document.querySelector('b')).toBeNull();
    expect(document.querySelector('a a, button a')).toBeNull();
  });
});

describe('the review screen for a project in a subgroup (GitLab)', () => {
  const open = (address: string) => {
    const asked: string[] = [];
    mockFetch().mockImplementation(async (input) => {
      asked.push(String(input));
      return jsonResponse(200, page());
    });
    render(
      <MemoryRouter initialEntries={[address]}>
        <Routes>
          <Route path="/reviews/:owner/:repo/:number" element={<ReviewPage />} />
          <Route path="/reviews/*" element={<ReviewPage />} />
        </Routes>
      </MemoryRouter>,
    );
    return asked;
  };

  it('asks for the project whole, with the number last, whatever the depth', async () => {
    const asked = open('/reviews/insurer/mobile/apps/ios-app/17');
    await screen.findByRole('heading', { level: 1, name: /CLAIM-12 Backend change/ });
    expect(asked[0]).toBe('/api/reviews/insurer/mobile/apps/ios-app/17');
  });

  it('keeps the address of a GitHub repository exactly as it was', async () => {
    const asked = open('/reviews/insurer/claims-service/42');
    await screen.findByRole('heading', { level: 1, name: /CLAIM-12 Backend change/ });
    expect(asked[0]).toBe(BASE);
  });

  it('encodes each part, so a hostile one cannot smuggle in a query or a fragment', async () => {
    const asked = open('/reviews/insurer/mobile/ios-app%3Fx%23y/17');
    await screen.findByRole('heading', { level: 1, name: /CLAIM-12 Backend change/ });
    expect(asked[0]).toBe('/api/reviews/insurer/mobile/ios-app%3Fx%23y/17');
  });
});
