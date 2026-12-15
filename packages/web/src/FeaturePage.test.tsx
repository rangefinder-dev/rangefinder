import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthoringContext } from './authoring';
import { forgetEverything } from './cache';
import { FeaturePage } from './FeaturePage';
import { ModulesContext } from './modules';
import { jsonResponse, mockFetch, sliceSummary } from './test/fixtures';

const PATH = '/api/features/CLAIM-100/slicing';
const pageOf = (over: Record<string, unknown> = {}) => ({
  canWrite: true,
  feature: { key: 'CLAIM-100', title: 'Make a claim' },
  slices: [
    { key: 'CLAIM-1', title: 'Make a claim, slice 1: claim for one item', stage: 'in-build', ranked: true },
    { key: 'CLAIM-2', title: 'Make a claim, slice 2: see the status', stage: 'ready', ranked: true },
    { key: 'CLAIM-9', title: 'Try the photo library', stage: 'backlog', ranked: false, kind: 'spike' },
  ],
  slicesNotShown: 0,
  roughCount: null,
  fund: null,
  notices: [],
  ...over,
});
const rough = { low: 4, high: 7, by: 'Ana Lima', at: '2026-11-25T09:00:00.000Z', earlier: [] };
const fund = {
  range: '8 to 14 weeks of one team',
  assumptions: ['The pilot starts in March.'],
  stopConditions: ['Fewer than 1 in 10 claims use it after the second slice.'],
  by: 'Ana Lima',
  at: '2026-11-25T09:00:00.000Z',
  earlier: [],
};

function start(handler: (url: string, init?: RequestInit) => Response, specify = false, authoring = false) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  render(
    <MemoryRouter initialEntries={['/features/CLAIM-100']}>
      <AuthoringContext.Provider value={authoring}>
        <ModulesContext.Provider value={{ plan: false, review: false, boardSummary: true, specify } as never}>
          <Routes>
            <Route path="/features/:key" element={<FeaturePage />} />
          </Routes>
        </ModulesContext.Provider>
      </AuthoringContext.Provider>
    </MemoryRouter>,
  );
  const posts = () =>
    fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) }));
  return { fetchMock, posts };
}
const heading = () => screen.findByRole('heading', { level: 1, name: /Make a claim/ });

beforeEach(() => {
  vi.unstubAllGlobals();
  forgetEverything();
});

const summary = (key: string, over: Record<string, unknown> = {}) => ({
  ...sliceSummary,
  key,
  featureKey: 'CLAIM-100',
  ...over,
});
/** The feature's slices as the list of slices says them: outcome (intent) and Owning team. */
const slicesList = (list: unknown[] = []) => ({ slices: list, problems: [] });
/** Answers the slicing page, and the list of slices beside it. */
const answer =
  (page: unknown, list: unknown[] = []) =>
  (url: string) =>
    url.startsWith('/api/slices') ? jsonResponse(200, slicesList(list)) : jsonResponse(200, page);

describe('a feature’s page', () => {
  it('lists the feature’s slices in one table: key as a link, name, outcome, stage and owning team, with unowned ones in it', async () => {
    const { fetchMock } = start(
      answer(pageOf(), [
        summary('CLAIM-1', { intent: 'A member can claim for one item.', owningTeam: 'Claims' }),
        summary('CLAIM-2', { intent: '', owningTeam: null }),
      ]),
    );
    await heading();
    const table = await screen.findByRole('table', { name: 'Slices of this feature' });
    await within(table).findByText('Claims');
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual([PATH, '/api/slices?team=*']);
    const rows = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((row) =>
        within(row)
          .getAllByRole('cell')
          .map((cell) => cell.textContent),
      );
    expect(rows).toEqual([
      [
        'CLAIM-1',
        'Make a claim, slice 1: claim for one item',
        'A member can claim for one item.',
        'In build',
        'Claims',
      ],
      ['CLAIM-2', 'Make a claim, slice 2: see the status', 'Not written', 'Planning', 'No owning team'],
      ['CLAIM-9', 'Try the photo library Spike', 'Not known', 'Backlog No place in the order', 'Not known'],
    ]);
    expect(within(table).getByRole('link', { name: 'CLAIM-1' })).toHaveAttribute('href', '/slices/CLAIM-1');
    expect(within(table).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add a slice' })).not.toBeInTheDocument();
  });

  it('still lists every slice, with the stage, when the list of slices cannot be read', async () => {
    start((url) =>
      url.startsWith('/api/slices') ? jsonResponse(500, { error: 'x' }) : jsonResponse(200, pageOf()),
    );
    await heading();
    const table = await screen.findByRole('table', { name: 'Slices of this feature' });
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(await screen.findByText(/outcomes and owning teams could not be read/)).toBeVisible();
  });

  it('with authoring on, adds a slice and lists it under the feature at once', async () => {
    let added = false;
    const { posts } = start(
      (url, init) => {
        if (init?.method === 'POST') {
          added = true;
          return jsonResponse(200, { key: 'CLAIM-50' });
        }
        if (url.startsWith('/api/slices')) return jsonResponse(200, slicesList());
        // The tracker's search lags behind the write: the new slice is not in the reread yet.
        return jsonResponse(200, pageOf());
      },
      false,
      true,
    );
    await heading();
    await userEvent.click(screen.getByRole('button', { name: 'Add a slice' }));
    await userEvent.type(screen.getByLabelText('Name'), 'Claim by phone');
    await userEvent.type(screen.getByLabelText('Outcome, in one line'), 'A member can claim by phone.');
    await userEvent.click(screen.getByRole('button', { name: 'Save slice' }));
    const link = await screen.findByRole('link', { name: 'CLAIM-50' });
    expect(added).toBe(true);
    expect(posts()[0]).toMatchObject({
      url: '/api/features/CLAIM-100/slices',
      body: { title: 'Claim by phone', outcome: 'A member can claim by phone.' },
    });
    const row = link.closest('tr') as HTMLElement;
    expect(within(row).getByText('Claim by phone')).toBeVisible();
    expect(within(row).getByText('A member can claim by phone.')).toBeVisible();
  });

  describe('with authoring on, editing, deleting and ordering slices', () => {
    /** The page, then what each act answers; every act made is kept, in order. */
    function authored(acts: Record<string, () => Response> = {}) {
      const made: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
      const started = start(
        (url, init) => {
          const method = init?.method ?? 'GET';
          if (method !== 'GET') {
            made.push({ method, url, body: JSON.parse(String(init?.body)) });
            return (acts[`${method} ${url}`] ?? (() => jsonResponse(200, { key: 'CLAIM-1' })))();
          }
          if (url.startsWith('/api/slices'))
            return jsonResponse(
              200,
              slicesList([
                summary('CLAIM-1', { intent: 'A member can claim for one item.', owningTeam: 'Claims' }),
                summary('CLAIM-2', { intent: 'A member sees the status.', owningTeam: 'Claims' }),
              ]),
            );
          return jsonResponse(200, pageOf());
        },
        false,
        true,
      );
      return { ...started, made };
    }
    const rowKeys = () =>
      within(screen.getByRole('table', { name: 'Slices of this feature' }))
        .getAllByRole('row')
        .slice(1)
        .map((row) => within(row).getAllByRole('cell')[0]?.textContent);

    it('shows no edit, delete or move button where authoring is off', async () => {
      start(answer(pageOf()));
      await heading();
      expect(screen.queryByRole('button', { name: /Edit|Delete|Move/ })).not.toBeInTheDocument();
    });

    it('edits the name and the outcome in the row, saves them with PATCH and shows them at once', async () => {
      const { made } = authored();
      await heading();
      await screen.findByText('A member can claim for one item.');
      await userEvent.click(screen.getByRole('button', { name: 'Edit CLAIM-1' }));
      const name = screen.getByLabelText('Name of CLAIM-1');
      const outcome = screen.getByLabelText('Outcome of CLAIM-1');
      expect(name).toHaveValue('Make a claim, slice 1: claim for one item');
      expect(outcome).toHaveValue('A member can claim for one item.');
      await userEvent.clear(name);
      await userEvent.type(name, 'Claim for one thing');
      await userEvent.click(screen.getByRole('button', { name: 'Save CLAIM-1' }));
      await screen.findByText('Claim for one thing');
      expect(made).toEqual([
        { method: 'PATCH', url: '/api/slices/CLAIM-1', body: { title: 'Claim for one thing' } },
      ]);
      expect(screen.queryByLabelText('Name of CLAIM-1')).not.toBeInTheDocument();
    });

    it("says the server's reason when an edit is refused, and keeps the form open", async () => {
      authored({
        'PATCH /api/slices/CLAIM-1': () =>
          jsonResponse(403, {
            error: 'not_allowed',
            code: 'not_allowed',
            reason: 'The tracker says your account may not do this. Nothing was changed.',
          }),
      });
      await heading();
      await userEvent.click(await screen.findByRole('button', { name: 'Edit CLAIM-1' }));
      await userEvent.type(screen.getByLabelText('Name of CLAIM-1'), ' more');
      await userEvent.click(screen.getByRole('button', { name: 'Save CLAIM-1' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('your account may not do this');
      expect(screen.getByLabelText('Name of CLAIM-1')).toBeVisible();
    });

    it('deletes only after the key is typed exactly, sends it, and the row disappears', async () => {
      const { made } = authored();
      await heading();
      await userEvent.click(await screen.findByRole('button', { name: 'Delete CLAIM-1' }));
      const confirm = screen.getByRole('button', { name: 'Delete slice' });
      expect(confirm).toBeDisabled();
      await userEvent.type(screen.getByLabelText('Type CLAIM-1 to confirm'), 'claim-1');
      expect(confirm).toBeDisabled();
      await userEvent.clear(screen.getByLabelText('Type CLAIM-1 to confirm'));
      await userEvent.type(screen.getByLabelText('Type CLAIM-1 to confirm'), 'CLAIM-1');
      await userEvent.click(confirm);
      await waitFor(() => expect(rowKeys()).not.toContain('CLAIM-1'));
      expect(made).toEqual([
        { method: 'DELETE', url: '/api/slices/CLAIM-1', body: { confirmKey: 'CLAIM-1' } },
      ]);
      expect(rowKeys()).toContain('CLAIM-2');
    });

    it('keeps the row and says why when a delete is refused', async () => {
      authored({
        'DELETE /api/slices/CLAIM-1': () =>
          jsonResponse(409, {
            error: 'has_sub_tasks',
            code: 'has_sub_tasks',
            reason: 'The slice has tasks under it. Remove them in the tracker first; nothing was deleted.',
          }),
      });
      await heading();
      await userEvent.click(await screen.findByRole('button', { name: 'Delete CLAIM-1' }));
      await userEvent.type(screen.getByLabelText('Type CLAIM-1 to confirm'), 'CLAIM-1');
      await userEvent.click(screen.getByRole('button', { name: 'Delete slice' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('has tasks under it');
      expect(rowKeys()).toContain('CLAIM-1');
    });

    it('moves a slice up and down with buttons, disabled at the ends of the ordered slices, and shows the new order at once', async () => {
      const { made } = authored();
      await heading();
      await screen.findByText('A member sees the status.');
      expect(screen.getByRole('button', { name: 'Move up CLAIM-1' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Move down CLAIM-2' })).toBeDisabled();
      // A slice with no place in the order cannot be moved.
      expect(screen.queryByRole('button', { name: /Move .* CLAIM-9/ })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Move up CLAIM-2' }));
      await waitFor(() => expect(rowKeys()).toEqual(['CLAIM-2', 'CLAIM-1', 'CLAIM-9']));
      expect(made[0]).toEqual({
        method: 'POST',
        url: '/api/features/CLAIM-100/slices/order',
        body: { key: 'CLAIM-2', before: 'CLAIM-1' },
      });
      await userEvent.click(screen.getByRole('button', { name: 'Move down CLAIM-2' }));
      await waitFor(() => expect(rowKeys()).toEqual(['CLAIM-1', 'CLAIM-2', 'CLAIM-9']));
      expect(made[1]?.body).toEqual({ key: 'CLAIM-2', after: 'CLAIM-1' });
    });

    it('leaves the order alone and says why when a move is refused', async () => {
      authored({
        'POST /api/features/CLAIM-100/slices/order': () =>
          jsonResponse(409, {
            error: 'rank_unavailable',
            code: 'rank_unavailable',
            reason: 'Rank is not available just now, so nothing was reordered.',
          }),
      });
      await heading();
      await userEvent.click(await screen.findByRole('button', { name: 'Move up CLAIM-2' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('nothing was reordered');
      expect(rowKeys()).toEqual(['CLAIM-1', 'CLAIM-2', 'CLAIM-9']);
    });

    it('tells the add form which Owning team the new slice gets, and nothing when the feature has none', async () => {
      start(
        answer(pageOf({ feature: { key: 'CLAIM-100', title: 'Make a claim', owningTeam: 'Claims' } })),
        false,
        true,
      );
      await heading();
      await userEvent.click(screen.getByRole('button', { name: 'Add a slice' }));
      expect(screen.getByText('Owning team: Claims, the same as the feature.')).toBeVisible();
    });

    it('says no owning team when the feature has none', async () => {
      start(answer(pageOf()), false, true);
      await heading();
      await userEvent.click(screen.getByRole('button', { name: 'Add a slice' }));
      expect(screen.queryByText(/Owning team:/)).not.toBeInTheDocument();
    });
  });

  it('says so when a feature has no slices, how many are not listed, and when nothing is written yet', async () => {
    start(() => jsonResponse(200, pageOf({ slices: [], slicesNotShown: 0 })));
    await heading();
    expect(screen.getByText('This feature has no slices yet.')).toBeVisible();
    expect(screen.getByText('Nobody has written a rough count of slices for this feature.')).toBeVisible();
    expect(screen.getByText('Nobody has written how this feature was funded.')).toBeVisible();
  });

  it('shows the rough count and the fund note with who wrote each and when', async () => {
    start(() => jsonResponse(200, pageOf({ roughCount: rough, fund, slicesNotShown: 3 })));
    await heading();
    expect(screen.getByText('Roughly 4 to 7 slices, from a rough slicing.')).toBeVisible();
    expect(screen.getByText('Funded as a range: 8 to 14 weeks of one team.')).toBeVisible();
    expect(screen.getByText('The pilot starts in March.')).toBeVisible();
    expect(screen.getByText('Fewer than 1 in 10 claims use it after the second slice.')).toBeVisible();
    expect(screen.getByText('Read these again at each Learn checkpoint.')).toBeVisible();
    expect(screen.getAllByText('Written by Ana Lima on 2026-11-25.')).toHaveLength(2);
    expect(screen.getByText('3 more slices of this feature are not listed.')).toBeVisible();
  });

  it('writing a rough count sends a number as a range of one, or a range, as one act', async () => {
    const { posts } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(200, pageOf({ roughCount: rough }))
        : jsonResponse(200, pageOf()),
    );
    await heading();
    await userEvent.click(screen.getByRole('button', { name: 'Write a rough count' }));
    await userEvent.type(screen.getByLabelText('At least'), '4');
    await userEvent.type(screen.getByLabelText('At most'), '7');
    await userEvent.click(screen.getByRole('button', { name: 'Keep this count' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({ url: '/api/features/CLAIM-100/rough-count', body: { low: 4, high: 7 } });
    expect(await screen.findByText('Roughly 4 to 7 slices, from a rough slicing.')).toBeVisible();
  });

  it('writing the fund note sends the range and one line for each assumption and stop condition; no money figure is asked for', async () => {
    const { posts } = start((_url, init) =>
      init?.method === 'POST' ? jsonResponse(200, pageOf({ fund })) : jsonResponse(200, pageOf()),
    );
    await heading();
    await userEvent.click(screen.getByRole('button', { name: 'Write how it was funded' }));
    await userEvent.type(screen.getByLabelText('The funded range, in words'), '8 to 14 weeks of one team');
    await userEvent.type(
      screen.getByLabelText('Assumptions, one a line'),
      'The pilot starts in March.{enter}One team.',
    );
    await userEvent.type(
      screen.getByLabelText('Stop conditions, one a line'),
      'Fewer than 1 in 10 claims use it.',
    );
    expect(screen.queryByLabelText(/amount|cost|budget/i)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Keep this' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      url: '/api/features/CLAIM-100/fund',
      body: {
        range: '8 to 14 weeks of one team',
        assumptions: ['The pilot starts in March.', 'One team.'],
        stopConditions: ['Fewer than 1 in 10 claims use it.'],
      },
    });
  });

  it('with writing off the notes are read only; a refusal is said in the server’s words', async () => {
    start(() => jsonResponse(200, pageOf({ canWrite: false })));
    await heading();
    expect(screen.queryByRole('button', { name: 'Write a rough count' })).not.toBeInTheDocument();
    expect(
      screen.getByText('Writing to the tracker is switched off here, so nothing can be kept on the feature.'),
    ).toBeVisible();
  });

  it('with Specify on, candidate slices are asked for only when the button is pressed, come back as text to copy, and nothing is created', async () => {
    const copied: string[] = [];
    const { posts } = start((url, init) => {
      // With Specify on the page also reads the feature's decision records: answered as none linked.
      if (url === '/api/features/CLAIM-100/shape') {
        return jsonResponse(200, {
          canWrite: true,
          feature: { key: 'CLAIM-100', title: 'Make a claim' },
          shape: null,
          decisionRecords: [],
          notices: [],
        });
      }
      if (init?.method !== 'POST') return jsonResponse(200, pageOf());
      expect(url).toBe('/api/features/CLAIM-100/slice-candidates');
      return jsonResponse(200, {
        draftedBy: 'the configured agent',
        candidates: [
          {
            id: 'c0',
            title: 'Make a claim, slice 3: claim with a photo',
            outcome: 'A claim carries a photo.',
            why: 'The pilot asked.',
          },
        ],
        given: { slices: 3, notGiven: 0 },
        notices: [],
        leftToday: 4,
      });
    }, true);
    vi.stubGlobal('navigator', { clipboard: { writeText: async (text: string) => void copied.push(text) } });
    await heading();
    expect(posts()).toEqual([]);
    // D2: a prompt for drafting candidate slices in the person's own agent, to copy: no model is called.
    await userEvent.click(
      screen.getByRole('button', { name: 'Copy a prompt for this: drafting candidate slices' }),
    );
    expect(copied.at(-1)).toContain('<<<DATA candidate-slices>>>\nFeature: Make a claim\n');
    expect(copied.at(-1)).toContain('- Make a claim, slice 1: claim for one item');
    expect(copied.at(-1)).not.toContain('Try the photo library');
    expect(posts()).toEqual([]);
    copied.length = 0;
    await userEvent.type(
      screen.getByLabelText('What is known about the feature, pasted (optional)'),
      'Photos matter.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Suggest candidate slices' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body).toEqual({ description: 'Photos matter.' });
    expect(await screen.findByText('Make a claim, slice 3: claim with a photo')).toBeVisible();
    expect(screen.getByText('A claim carries a photo.')).toBeVisible();
    expect(
      screen.getByText(
        'Drafted by the configured agent from this feature’s title, its 3 slices and what you pasted. Rangefinder creates nothing: copy a candidate into the tracker if you want it.',
      ),
    ).toBeVisible();
    await userEvent.click(
      screen.getByRole('button', { name: 'Copy: Make a claim, slice 3: claim with a photo' }),
    );
    expect(copied).toEqual([
      'Make a claim, slice 3: claim with a photo\nA claim carries a photo.\nThe pilot asked.',
    ]);
  });

  it('with Specify off there is nothing about candidate slices', async () => {
    start(() => jsonResponse(200, pageOf()));
    await heading();
    expect(screen.queryByRole('button', { name: 'Suggest candidate slices' })).not.toBeInTheDocument();
  });
});

describe('suggested slices beside the slices', () => {
  const candidate = (id: string, title: string, outcome: string) => ({
    id,
    title,
    outcome,
    why: 'Asked for.',
  });
  const OFFERS = [
    candidate('c0', 'Claim with a photo', 'A claim carries a photo.'),
    candidate('c1', 'Claim by phone', 'A member can claim by phone.'),
  ];
  /** The page with Specify on: asks answer with two suggestions; every write made is kept, in order. */
  function suggesting(
    over: { page?: Record<string, unknown>; authoring?: boolean; refuse?: Record<string, number> } = {},
  ) {
    let page: Record<string, unknown> = pageOf(over.page);
    const made: Array<{ method: string; url: string; body: Record<string, unknown> }> = [];
    const started = start(
      (url, init) => {
        const method = init?.method ?? 'GET';
        if (url === '/api/features/CLAIM-100/shape') {
          return jsonResponse(200, {
            canWrite: true,
            feature: { key: 'CLAIM-100', title: 'Make a claim' },
            shape: null,
            decisionRecords: [],
            notices: [],
          });
        }
        if (method === 'GET') {
          return url.startsWith('/api/slices') ? jsonResponse(200, slicesList()) : jsonResponse(200, page);
        }
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        made.push({ method, url, body });
        const refused = over.refuse?.[url];
        if (refused) return jsonResponse(refused, { error: 'note_unreadable' });
        if (url.endsWith('/slice-candidates')) {
          return jsonResponse(200, {
            draftedBy: 'the configured agent',
            candidates: OFFERS,
            given: { slices: 2, notGiven: 0 },
            notices: [],
            leftToday: 3,
          });
        }
        if (url.endsWith('/dismissed-suggestions')) {
          const { dismiss = [], restore = [] } = body as { dismiss?: string[]; restore?: string[] };
          const norm = (one: string) => one.toLowerCase();
          page = {
            ...page,
            dismissed: [
              ...((page.dismissed as string[]) ?? []).filter((one) => !restore.map(norm).includes(one)),
              ...dismiss.map(norm),
            ],
          };
          return jsonResponse(200, page);
        }
        return jsonResponse(200, { key: 'CLAIM-77' });
      },
      true,
      over.authoring === true,
    );
    return { ...started, made };
  }
  const ask = async () => {
    await heading();
    await userEvent.click(screen.getByRole('button', { name: 'Suggest candidate slices' }));
    return screen.findByRole('list', { name: 'Suggested slices' });
  };

  it('are listed in their own panel, labelled as suggestions and not tickets, apart from the slices table, each with a name and a one-line outcome', async () => {
    const { made } = suggesting();
    const list = await ask();
    const panel = screen.getByRole('region', { name: 'Suggested slices' });
    expect(within(panel).getByText(/not tickets/i)).toBeVisible();
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getByText('Claim with a photo')).toBeVisible();
    expect(within(list).getByText('A claim carries a photo.')).toBeVisible();
    // Never in the real slices table.
    const table = screen.getByRole('table', { name: 'Slices of this feature' });
    expect(within(table).queryByText('Claim with a photo')).not.toBeInTheDocument();
    expect(table.closest('[aria-label="Suggested slices"], .suggestions')).toBeNull();
    // Asking created nothing: only the ask was posted.
    expect(made.map((one) => one.url)).toEqual(['/api/features/CLAIM-100/slice-candidates']);
  });

  it('have no "Use as a slice" where authoring is off', async () => {
    suggesting();
    await ask();
    expect(screen.queryByRole('button', { name: /Use as a slice/ })).not.toBeInTheDocument();
  });

  it('"Use as a slice" opens the add-slice form with that name and outcome; nothing is made until the person saves, and what is saved is what they edited', async () => {
    const { made } = suggesting({ authoring: true });
    await ask();
    await userEvent.click(screen.getByRole('button', { name: 'Use as a slice: Claim by phone' }));
    const name = screen.getByLabelText('Name');
    expect(name).toHaveValue('Claim by phone');
    expect(screen.getByLabelText('Outcome, in one line')).toHaveValue('A member can claim by phone.');
    expect(made.map((one) => one.url)).toEqual(['/api/features/CLAIM-100/slice-candidates']);
    await userEvent.type(name, ' or by post');
    await userEvent.click(screen.getByRole('button', { name: 'Save slice' }));
    await screen.findByText(/Added CLAIM-77/);
    expect(made.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/features/CLAIM-100/slices',
      body: { title: 'Claim by phone or by post', outcome: 'A member can claim by phone.' },
    });
    expect(made.filter((one) => one.url.endsWith('/slices'))).toHaveLength(1);
  });

  it('"Dismiss" is kept on the feature, hides the suggestion, says how many are hidden, and can be shown and restored', async () => {
    const { made } = suggesting();
    const list = await ask();
    await userEvent.click(within(list).getByRole('button', { name: 'Dismiss: Claim by phone' }));
    await waitFor(() => expect(screen.queryByText('Claim by phone')).not.toBeInTheDocument());
    expect(made.at(-1)).toEqual({
      method: 'POST',
      url: '/api/features/CLAIM-100/dismissed-suggestions',
      body: { dismiss: ['Claim by phone'] },
    });
    expect(screen.getByText('1 suggestion is hidden because it was dismissed.')).toBeVisible();
    expect(screen.getByText('Claim with a photo')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Show dismissed' }));
    expect(screen.getByText('Claim by phone')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Restore: Claim by phone' }));
    await waitFor(() =>
      expect(made.at(-1)).toEqual({
        method: 'POST',
        url: '/api/features/CLAIM-100/dismissed-suggestions',
        body: { restore: ['Claim by phone'] },
      }),
    );
    await waitFor(() =>
      expect(screen.queryByText(/is hidden because|are hidden because/)).not.toBeInTheDocument(),
    );
    expect(screen.getByText('Claim by phone')).toBeVisible();
  });

  it('what was dismissed before, on another device, is hidden at once on a later ask, matched by a normalised name', async () => {
    suggesting({ page: { dismissed: ['claim with a photo'] } });
    const list = await ask();
    expect(within(list).queryByText('Claim with a photo')).not.toBeInTheDocument();
    expect(within(list).getByText('Claim by phone')).toBeVisible();
    expect(screen.getByText('1 suggestion is hidden because it was dismissed.')).toBeVisible();
  });

  it('with writing off, a dismissal hides the suggestion for this page view only, writes nothing, and says so', async () => {
    const { made } = suggesting({ page: { canWrite: false } });
    const list = await ask();
    await userEvent.click(within(list).getByRole('button', { name: 'Dismiss: Claim by phone' }));
    expect(screen.queryByText('Claim by phone')).not.toBeInTheDocument();
    expect(made.map((one) => one.url)).toEqual(['/api/features/CLAIM-100/slice-candidates']);
    expect(
      screen.getByText(/only for this page view: writing to the tracker is switched off, so it is not kept/i),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Show dismissed' }));
    await userEvent.click(screen.getByRole('button', { name: 'Restore: Claim by phone' }));
    expect(screen.getByText('Claim by phone')).toBeVisible();
  });

  it('says why when the dismissal could not be kept, and the suggestion stays', async () => {
    suggesting({ refuse: { '/api/features/CLAIM-100/dismissed-suggestions': 409 } });
    const list = await ask();
    await userEvent.click(within(list).getByRole('button', { name: 'Dismiss: Claim by phone' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.getByText('Claim by phone')).toBeVisible();
  });
});
