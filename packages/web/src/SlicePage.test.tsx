import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { forgetEverything } from './cache';
import { SlicePage } from './SlicePage';
import { jsonResponse, mockFetch, sliceDetail } from './test/fixtures';

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/slices/CLAIM-1']}>
      <Routes>
        <Route path="/slices/:key" element={<SlicePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('SlicePage', () => {
  it('shows examples with Given, When, Then and the tasks table', async () => {
    const fetchMock = mockFetch(jsonResponse(200, sliceDetail));
    renderPage();

    expect(screen.getByText('Loading slice')).toBeVisible();
    expect(
      await screen.findByRole('heading', { name: /Claim for one item with a photo of the receipt/ }),
    ).toBeVisible();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/slices/CLAIM-1');
    expect(screen.getByText('CLAIM-1')).toBeVisible();
    expect(screen.getByRole('link', { name: 'All slices' })).toHaveAttribute('href', '/');
    expect(screen.getByText('Make a claim')).toBeVisible();
    expect(screen.getByText('In build')).toBeVisible();
    expect(screen.getByText('Claims')).toBeVisible();
    expect(
      screen.getByText('A member can claim for a single item by photographing the receipt.'),
    ).toBeVisible();

    expect(screen.getByText('Given')).toBeVisible();
    expect(screen.getByText('When')).toBeVisible();
    expect(screen.getByText('Then')).toBeVisible();
    expect(screen.getByText('a member with an active policy')).toBeVisible();
    expect(screen.getByText('they submit one item with a receipt photo')).toBeVisible();
    expect(screen.getByText('the claim is lodged and they see a reference number')).toBeVisible();

    const table = screen.getByRole('table');
    for (const name of ['Task', 'Title', 'Stage', 'Repo']) {
      expect(within(table).getByRole('columnheader', { name })).toBeVisible();
    }
    expect(within(table).getByText('CLAIM-2')).toBeVisible();
    expect(within(table).getByText('Receipt upload endpoint')).toBeVisible();
    expect(within(table).getByText('In review')).toBeVisible();
    expect(within(table).getByText('claims-api')).toBeVisible();
    expect(within(table).getByText('Claim form screen')).toBeVisible();
    expect(within(table).getByText('None')).toBeVisible();
  });

  it('shows the risk tier of each task in the task list, where any task carries one', async () => {
    const [first, second] = sliceDetail.tasks;
    mockFetch(
      jsonResponse(200, {
        ...sliceDetail,
        tasks: [{ ...first, risk: 'high' }, second],
      }),
    );
    renderPage();
    const table = await screen.findByRole('table');
    expect(within(table).getByRole('columnheader', { name: 'Risk' })).toBeVisible();
    const rows = within(table).getAllByRole('row').slice(1);
    expect(within(rows[0] as HTMLElement).getByText('High')).toBeVisible();
    // A task that carries no tier says so: it is not read as low.
    expect(within(rows[1] as HTMLElement).getByText('Not said')).toBeVisible();
  });

  it('has no risk column when no task carries a tier', async () => {
    mockFetch(jsonResponse(200, sliceDetail));
    renderPage();
    const table = await screen.findByRole('table');
    expect(within(table).queryByRole('columnheader', { name: 'Risk' })).not.toBeInTheDocument();
  });

  it('says what kind of work it is when it is a spike or enabling work, and nothing of that for a slice', async () => {
    mockFetch(jsonResponse(200, { ...sliceDetail, slice: { ...sliceDetail.slice, kind: 'spike' } }));
    const first = renderPage();
    await screen.findByRole('heading', { name: /Claim for one item with a photo of the receipt/ });
    expect(screen.getByText('Kind of work')).toBeVisible();
    expect(
      screen.getByText(
        'Spike: a time-boxed question. It is not held to the ready conditions, and it is on no roadmap.',
      ),
    ).toBeVisible();
    first.unmount();
    // Read again, not from what this tab holds.
    forgetEverything();
    mockFetch(jsonResponse(200, sliceDetail));
    renderPage();
    await screen.findByRole('heading', { name: /Claim for one item with a photo of the receipt/ });
    expect(screen.queryByText('Kind of work')).not.toBeInTheDocument();
  });

  it('shows placeholders for a slice with nothing recorded', async () => {
    mockFetch(
      jsonResponse(200, {
        slice: { ...sliceDetail.slice, featureKey: null, intent: '', examples: [], owningTeam: null },
        feature: null,
        tasks: [],
        problems: [],
      }),
    );
    renderPage();

    expect(await screen.findByText('No examples agreed yet')).toBeVisible();
    expect(screen.getByText('No feature')).toBeVisible();
    expect(screen.getByText('No intent recorded')).toBeVisible();
    expect(screen.getByText('Unassigned')).toBeVisible();
    expect(screen.getByText('No tasks yet')).toBeVisible();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  describe('a slice shown from several stories', () => {
    const browse = (key: string) => `https://example.atlassian.net/browse/${key}`;
    const member = (key: string, url: string | null) => ({ ...sliceDetail.tasks[0], key, url });

    it('lists the tasks under every story with the platform of each, and the story a task is under', async () => {
      mockFetch(
        jsonResponse(200, {
          ...sliceDetail,
          slice: { ...sliceDetail.slice, grouped: { from: ['CLAIM-1', 'CLAIM-7'] } },
          tasks: [
            { ...member('CLAIM-1', null), platform: 'ios' },
            { ...member('CLAIM-7', null), platform: 'android' },
            { ...member('CLAIM-40', null), title: 'Poll on Android', platform: 'android', under: 'CLAIM-7' },
          ],
        }),
      );
      renderPage();
      const table = await screen.findByRole('table');
      expect(within(table).getByRole('columnheader', { name: 'Platform' })).toBeVisible();
      const rows = within(table).getAllByRole('row').slice(1);
      expect(rows.map((row) => within(row).getAllByRole('cell')[4]?.textContent)).toEqual([
        'ios',
        'android',
        'android, under CLAIM-7',
      ]);
    });

    it('has no platform column for a slice whose tasks name none: the table is as it was', async () => {
      mockFetch(jsonResponse(200, sliceDetail));
      renderPage();
      const table = await screen.findByRole('table');
      expect(
        within(table)
          .getAllByRole('columnheader')
          .map((head) => head.textContent),
      ).toEqual(['Task', 'Title', 'Stage', 'Repo']);
    });

    it('says so in one sentence, each story linking out where its address is known', async () => {
      mockFetch(
        jsonResponse(200, {
          ...sliceDetail,
          slice: { ...sliceDetail.slice, grouped: { from: ['CLAIM-1', 'CLAIM-7', 'CLAIM-9'] } },
          tasks: [member('CLAIM-1', browse('CLAIM-1')), member('CLAIM-7', null), sliceDetail.tasks[1]],
        }),
      );
      renderPage();
      await screen.findByRole('heading', { level: 1, name: /^Claim for one item/ });

      const said = screen.getByText(/^Shown as one slice by Rangefinder/);
      expect(said).toHaveTextContent(
        'Shown as one slice by Rangefinder from 3 stories (CLAIM-1, CLAIM-7, CLAIM-9). In the tracker they are separate stories.',
      );
      const links = within(said).getAllByRole('link');
      expect(links).toHaveLength(1);
      expect(links[0]).toHaveAttribute('href', browse('CLAIM-1'));
      expect(links[0]).toHaveAccessibleName('CLAIM-1 in the tracker (opens in a new tab)');
      expect(links[0]).toHaveAttribute('rel', 'noreferrer noopener');
    });

    it('counts one story as one story', async () => {
      mockFetch(
        jsonResponse(200, {
          ...sliceDetail,
          slice: { ...sliceDetail.slice, grouped: { from: ['CLAIM-1'] } },
        }),
      );
      renderPage();
      expect(await screen.findByText(/^Shown as one slice by Rangefinder/)).toHaveTextContent(
        'Shown as one slice by Rangefinder from 1 story (CLAIM-1). In the tracker it is a story of its own.',
      );
    });

    it('says where its notes are kept when the server has something to say of it, as text', async () => {
      const lines = [
        'This slice holds notes on more than one of its stories. Its plan is on CLAIM-1, and an older one on CLAIM-7.',
        'This slice was CLAIM-7 when its plan was approved. <b>It is shown under CLAIM-1 now.</b>',
      ];
      mockFetch(
        jsonResponse(200, {
          ...sliceDetail,
          slice: { ...sliceDetail.slice, grouped: { from: ['CLAIM-1', 'CLAIM-7'] } },
          storyNotes: lines,
        }),
      );
      renderPage();
      for (const line of lines) expect(await screen.findByText(line)).toBeVisible();
    });

    it('offers the choice of which story\u2019s plan is the slice\u2019s, sends it only on the press, and reads the page again', async () => {
      const user = userEvent.setup();
      const grouped = {
        ...sliceDetail,
        slice: { ...sliceDetail.slice, grouped: { from: ['CLAIM-1', 'CLAIM-7'] } },
        storyNotes: ['Its plan is on CLAIM-7, and an older one on CLAIM-1.'],
        noteChoices: [
          { kind: 'plan', story: 'CLAIM-7', id: 'n-7', label: 'Use the plan on CLAIM-7' },
          { kind: 'plan', story: 'CLAIM-1', id: 'n-1', label: 'Use the plan on CLAIM-1' },
        ],
        sliceShown: { title: 'claim for one item', members: ['CLAIM-1', 'CLAIM-7'] },
      };
      const fetchMock = mockFetch();
      const sent: Array<{ url: string; body: unknown }> = [];
      const shown: string[] = [];
      fetchMock.mockImplementation(async (url, init) => {
        if (init?.method === 'POST') {
          sent.push({ url: String(url), body: JSON.parse(String(init.body)) });
          shown.push(
            decodeURIComponent(
              new Headers(init.headers as Record<string, string>).get('x-rangefinder-slice-shown') ?? '',
            ),
          );
          return jsonResponse(200, { kept: ['plan'] });
        }
        return jsonResponse(
          200,
          sent.length > 0 ? { ...grouped, noteChoices: undefined, storyNotes: [] } : grouped,
        );
      });
      renderPage();
      const button = await screen.findByRole('button', { name: 'Use the plan on CLAIM-1' });
      expect(sent).toEqual([]);
      await user.click(button);
      // Exactly the note that was offered, by its id, and what the page showed the slice to be.
      expect(sent).toEqual([
        { url: '/api/slices/CLAIM-1/notes/keep', body: { kind: 'plan', story: 'CLAIM-1', id: 'n-1' } },
      ]);
      expect(shown).toEqual([JSON.stringify(grouped.sliceShown)]);
      // The page is read again, and what it now says is what is shown.
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: /Use the plan/ })).not.toBeInTheDocument(),
      );
    });

    it('a choice that is refused says why, in the server\u2019s words, and changes nothing', async () => {
      const user = userEvent.setup();
      const fetchMock = mockFetch();
      fetchMock.mockImplementation(async (_url, init) =>
        init?.method === 'POST'
          ? jsonResponse(409, {
              error: 'no_such_note',
              reason: 'CLAIM-7 holds no note of this kind for this slice.',
            })
          : jsonResponse(200, {
              ...sliceDetail,
              slice: { ...sliceDetail.slice, grouped: { from: ['CLAIM-1', 'CLAIM-7'] } },
              storyNotes: [],
              noteChoices: [{ kind: 'plan', story: 'CLAIM-7', id: 'n-7', label: 'Use the plan on CLAIM-7' }],
            }),
      );
      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Use the plan on CLAIM-7' }));
      expect(await screen.findByText('CLAIM-7 holds no note of this kind for this slice.')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Use the plan on CLAIM-7' })).toBeVisible();
    });

    it('offers to take up the notes made under an edited title, sends that title only on the press, and reads the page again', async () => {
      const user = userEvent.setup();
      const offered = {
        ...sliceDetail,
        slice: { ...sliceDetail.slice, grouped: { from: ['CLAIM-1', 'CLAIM-7'] } },
        storyNotes: ['This slice’s stories hold notes made under the title ‘claim for one itme’.'],
        noteTakeUp: {
          title: 'claim for one itme',
          label: 'Take up the notes made under the title ‘claim for one itme’',
          says: 'Taking these up makes copies of them for this slice. The originals stay exactly as they are.',
          items: [
            'a plan on CLAIM-7, by Ana Lima on 2026-11-01',
            'the approval of its plan on CLAIM-7, by Ana Lima on 2026-11-02: not copied, an approval is never carried',
          ],
        },
      };
      const fetchMock = mockFetch();
      const sent: Array<{ url: string; body: unknown }> = [];
      fetchMock.mockImplementation(async (url, init) => {
        if (init?.method === 'POST') {
          sent.push({ url: String(url), body: JSON.parse(String(init.body)) });
          return jsonResponse(200, { taken: 4 });
        }
        return jsonResponse(
          200,
          sent.length > 0 ? { ...offered, noteTakeUp: undefined, storyNotes: [] } : offered,
        );
      });
      renderPage();
      const button = await screen.findByRole('button', {
        name: 'Take up the notes made under the title ‘claim for one itme’',
      });
      await user.click(button);
      // Nothing is sent yet: first what would be copied is shown, and that it is a copy.
      expect(sent).toEqual([]);
      expect(
        screen.getByText(/makes copies of them for this slice. The originals stay exactly as they are/),
      ).toBeVisible();
      const items = within(screen.getByRole('list', { name: 'What would be copied' })).getAllByRole(
        'listitem',
      );
      expect(items.map((item) => item.textContent)).toEqual([
        'a plan on CLAIM-7, by Ana Lima on 2026-11-01',
        'the approval of its plan on CLAIM-7, by Ana Lima on 2026-11-02: not copied, an approval is never carried',
      ]);
      await user.click(screen.getByRole('button', { name: 'Yes, copy them for this slice' }));
      expect(sent).toEqual([
        { url: '/api/slices/CLAIM-1/notes/take-up', body: { title: 'claim for one itme' } },
      ]);
      await waitFor(() => expect(screen.queryByRole('button', { name: /Take up/ })).not.toBeInTheDocument());
    });

    it('a taking up that is refused says why, in the server’s words', async () => {
      const user = userEvent.setup();
      const fetchMock = mockFetch();
      fetchMock.mockImplementation(async (_url, init) =>
        init?.method === 'POST'
          ? jsonResponse(409, { error: 'grouping_changed', reason: 'The stories of this slice changed.' })
          : jsonResponse(200, {
              ...sliceDetail,
              slice: { ...sliceDetail.slice, grouped: { from: ['CLAIM-1', 'CLAIM-7'] } },
              storyNotes: [],
              noteTakeUp: {
                title: null,
                label: 'Take up the notes written before stories were shown as one slice',
                says: 'It is a copy.',
                items: [],
              },
            }),
      );
      renderPage();
      await user.click(await screen.findByRole('button', { name: /Take up the notes/ }));
      // The person can step back before anything is sent.
      await user.click(screen.getByRole('button', { name: 'Not now' }));
      expect(screen.queryByRole('button', { name: 'Yes, copy them for this slice' })).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: /Take up the notes/ }));
      await user.click(screen.getByRole('button', { name: 'Yes, copy them for this slice' }));
      expect(await screen.findByText('The stories of this slice changed.')).toBeVisible();
    });

    it('shows the notice an answer carries when a gate-log line could not be written', async () => {
      const user = userEvent.setup();
      const fetchMock = mockFetch();
      fetchMock.mockImplementation(async (_url, init) => {
        if (init?.method !== 'POST') {
          return jsonResponse(200, {
            ...sliceDetail,
            slice: { ...sliceDetail.slice, grouped: { from: ['CLAIM-1', 'CLAIM-7'] } },
            storyNotes: [],
            noteChoices: [{ kind: 'plan', story: 'CLAIM-7', id: 'n-7', label: 'Use the plan on CLAIM-7' }],
          });
        }
        return new Response(JSON.stringify({ kept: ['plan'] }), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-rangefinder-notice': encodeURIComponent(
              'Recorded; its gate-log line could not be written: the tracker took too long.',
            ),
          },
        });
      });
      renderPage();
      await user.click(await screen.findByRole('button', { name: 'Use the plan on CLAIM-7' }));
      expect(
        await screen.findByText(
          'Recorded; its gate-log line could not be written: the tracker took too long.',
        ),
      ).toBeVisible();
    });

    it('with nothing to say of its notes, says nothing of them', async () => {
      mockFetch(
        jsonResponse(200, {
          ...sliceDetail,
          slice: { ...sliceDetail.slice, grouped: { from: ['CLAIM-1', 'CLAIM-7'] } },
          storyNotes: [],
        }),
      );
      renderPage();
      await screen.findByText(/^Shown as one slice by Rangefinder/);
      expect(screen.queryByText(/^This slice/)).not.toBeInTheDocument();
    });

    it('says nothing for a slice that is one ticket', async () => {
      mockFetch(jsonResponse(200, sliceDetail));
      renderPage();
      await screen.findByRole('heading', { level: 1, name: /^Claim for one item/ });
      expect(screen.queryByText(/Shown as one slice/)).not.toBeInTheDocument();
    });
  });

  describe('links out to the tracker', () => {
    const browse = (key: string) => `https://example.atlassian.net/browse/${key}`;
    const linked = {
      slice: {
        ...sliceDetail.slice,
        url: browse('CLAIM-1'),
        blockers: [
          { key: 'PLAT-88', title: 'Signing certificate', url: browse('PLAT-88') },
          { key: 'OPS-7', title: 'No address for this one', url: null },
          { key: null, title: 'Flagged in Jira', url: null },
        ],
      },
      feature: { key: 'CLAIM', title: 'Make a claim', url: browse('CLAIM') },
      tasks: [
        {
          ...sliceDetail.tasks[0],
          url: browse('CLAIM-2'),
          blockers: [{ key: 'PLAT-9', title: 'Firewall change', url: browse('PLAT-9') }],
        },
        sliceDetail.tasks[1],
      ],
      problems: [],
    };
    const outward = (name: string, href: string) => {
      const link = screen.getByRole('link', { name });
      expect(link).toHaveAttribute('href', href);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noreferrer noopener');
      return link;
    };

    it('links the slice, its feature, each task and each blocker, in a new tab', async () => {
      mockFetch(jsonResponse(200, linked));
      renderPage();
      await screen.findByRole('heading', { level: 1, name: /^Claim for one item/ });

      expect(outward('CLAIM-1 in the tracker (opens in a new tab)', browse('CLAIM-1'))).toHaveTextContent(
        'CLAIM-1',
      );
      expect(outward('Make a claim in the tracker (opens in a new tab)', browse('CLAIM'))).toHaveTextContent(
        'Make a claim',
      );
      const table = screen.getByRole('table');
      expect(
        within(table).getByRole('link', { name: 'CLAIM-2 in the tracker (opens in a new tab)' }),
      ).toHaveAttribute('href', browse('CLAIM-2'));
      outward('PLAT-88 in the tracker (opens in a new tab)', browse('PLAT-88'));
      expect(
        within(table).getByRole('link', { name: 'PLAT-9 in the tracker (opens in a new tab)' }),
      ).toHaveAttribute('href', browse('PLAT-9'));
    });

    it('says what is in the way of the slice and of a task, linked or not', async () => {
      mockFetch(jsonResponse(200, linked));
      renderPage();
      const list = await screen.findByRole('list', { name: 'Blocked by' });
      const items = within(list).getAllByRole('listitem');
      expect(items.map((item) => item.textContent)).toEqual([
        'PLAT-88 Signing certificate',
        'OPS-7 No address for this one',
        'Flagged in Jira',
      ]);
      expect(within(items[1] as HTMLElement).queryByRole('link')).not.toBeInTheDocument();
      expect(within(screen.getByRole('table')).getByText(/Firewall change/)).toBeVisible();
    });

    it('shows plain keys and no tracker links when there is nowhere to open', async () => {
      mockFetch(jsonResponse(200, sliceDetail));
      renderPage();
      await screen.findByRole('heading', { level: 1, name: /^Claim for one item/ });
      expect(screen.queryByRole('link', { name: /in the tracker/ })).not.toBeInTheDocument();
      expect(screen.getByText('CLAIM-1')).toBeVisible();
      expect(screen.queryByRole('list', { name: 'Blocked by' })).not.toBeInTheDocument();
    });

    it('refuses a reply whose address is not https, so it can never be an href', async () => {
      mockFetch(jsonResponse(200, { ...linked, slice: { ...linked.slice, url: 'javascript:alert(1)' } }));
      renderPage();
      expect(await screen.findByRole('alert')).toBeVisible();
      expect(document.querySelector('a[href^="javascript"]')).toBeNull();
    });

    it('keeps the page heading readable by its title', async () => {
      mockFetch(jsonResponse(200, linked));
      renderPage();
      const heading = await screen.findByRole('heading', { level: 1, name: /^Claim for one item/ });
      expect(heading).toHaveTextContent('Claim for one item with a photo of the receipt CLAIM-1');
    });
  });

  it('shows the intent with the structure the ticket gave it', async () => {
    mockFetch(
      jsonResponse(200, {
        ...sliceDetail,
        slice: {
          ...sliceDetail.slice,
          intentBlocks: [
            { type: 'heading', level: 2, text: 'Why' },
            { type: 'paragraph', text: 'Members lose receipts.' },
            { type: 'list', ordered: false, items: [{ text: 'one item', depth: 0 }] },
          ],
        },
      }),
    );
    renderPage();
    expect(await screen.findByRole('heading', { level: 3, name: 'Why' })).toBeVisible();
    expect(screen.getByText('Members lose receipts.')).toBeVisible();
    expect(screen.getByText('one item').tagName).toBe('LI');
    // The examples are a section of their own, as before.
    expect(screen.getByText('a member with an active policy')).toBeVisible();
  });

  it('shows "Slice not found" with a link back to the list on a 404', async () => {
    mockFetch(jsonResponse(404, { error: 'slice_not_found', key: 'CLAIM-1' }));
    renderPage();

    expect(await screen.findByText('Slice not found')).toBeVisible();
    expect(screen.getAllByRole('link').some((link) => link.getAttribute('href') === '/')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('offers a retry when the tracker is unavailable', async () => {
    mockFetch(jsonResponse(502, { error: 'tracker_unavailable' }));
    renderPage();

    expect(await screen.findByRole('alert')).toHaveTextContent('The tracker could not be reached');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
  });
});

describe('addresses in the free text of a slice', () => {
  const link = (address: string) => screen.getByRole('link', { name: `${address} (opens in a new tab)` });

  it('are links in the examples, the blockers, the task titles and what the tracker says is missing', async () => {
    mockFetch(
      jsonResponse(200, {
        ...sliceDetail,
        slice: {
          ...sliceDetail.slice,
          examples: [
            {
              id: 'ex-1',
              given: 'the policy at https://example.com/given',
              when: 'they open https://example.com/when',
              then: 'they see https://example.com/then',
              hash: '0123456789ab',
            },
          ],
          blockers: [{ key: 'OPS-1', title: 'Waiting on https://example.com/blocker', url: null }],
        },
        tasks: [
          {
            ...sliceDetail.tasks[0],
            title: 'Endpoint as in https://example.com/task',
            blockers: [{ key: null, title: 'Needs https://example.com/task-blocker', url: null }],
          },
        ],
        problems: [{ code: 'unmapped_status', message: 'Cut short, see https://example.com/problem' }],
      }),
    );
    renderPage();
    await screen.findByRole('heading', { level: 1 });
    for (const end of ['given', 'when', 'then', 'blocker', 'task', 'task-blocker', 'problem']) {
      const address = `https://example.com/${end}`;
      expect(link(address)).toHaveAttribute('href', address);
      expect(link(address)).toHaveAttribute('target', '_blank');
    }
    // No link sits inside another link or a button.
    expect(document.querySelector('a a, button a')).toBeNull();
  });

  it('leaves anything that is not an https address as words', async () => {
    mockFetch(
      jsonResponse(200, {
        ...sliceDetail,
        tasks: [{ ...sliceDetail.tasks[0], title: 'javascript:alert(1) http://example.com/x' }],
      }),
    );
    renderPage();
    expect(await screen.findByText('javascript:alert(1) http://example.com/x')).toBeVisible();
    expect(document.querySelector('a[href^="javascript"], a[href^="http:"]')).toBeNull();
  });
});
