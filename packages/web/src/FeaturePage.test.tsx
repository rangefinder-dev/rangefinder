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
