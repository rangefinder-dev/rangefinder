import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ModulesContext } from './modules';
import { SliceShape } from './SliceShape';
import { jsonResponse, mockFetch } from './test/fixtures';

const PATH = '/api/slices/CLAIM-2/shape';
const AT = '2026-11-25T09:00:00.000Z';
const link = (url: string, label?: string) => ({ url, ...(label ? { label } : {}), by: 'Ana Lima', at: AT });
const unmet = [
  { id: 'design', met: false, reason: 'No design is linked, and nothing says why none is needed.' },
  {
    id: 'solution-design',
    met: false,
    reason: 'No solution design is linked, and nothing says why none is needed.',
  },
];
const featureOf = (shape: Record<string, unknown> | null = null, canWrite = true) => ({
  canWrite,
  feature: { key: 'CLAIM-101', title: 'Make a claim' },
  shape: shape === null ? null : { version: 1, featureKey: 'CLAIM-101', by: 'Ana Lima', at: AT, ...shape },
  notices: [],
});
const pageOf = (over: Record<string, unknown> = {}) => ({
  canWrite: true,
  shape: null,
  conditions: unmet,
  feature: featureOf(),
  notices: [],
  ...over,
});
const shaped = (over: Record<string, unknown> = {}) => ({
  version: 1,
  sliceKey: 'CLAIM-2',
  by: 'Ana Lima',
  at: AT,
  ...over,
});

function start(handler: (url: string, init?: RequestInit) => Response, on = true) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  let recorded = 0;
  render(
    <ModulesContext.Provider
      value={{ plan: false, review: false, boardSummary: false, ...(on ? { specify: true } : {}) }}
    >
      <SliceShape sliceKey="CLAIM-2" onRecorded={() => (recorded += 1)} />
    </ModulesContext.Provider>,
  );
  const posts = () =>
    fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) }));
  return { fetchMock, posts, recorded: () => recorded };
}
const heading = () => screen.findByRole('heading', { level: 2, name: 'Shape' });

describe("a slice's shape, on its page", () => {
  it('says what is not there yet, in plain words, and what each would take', async () => {
    const { fetchMock } = start(() => jsonResponse(200, pageOf()));
    await heading();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(PATH);
    expect(screen.getByText('No design is linked, and nothing says why none is needed.')).toBeVisible();
    expect(
      screen.getByText('No solution design is linked, and nothing says why none is needed.'),
    ).toBeVisible();
    expect(screen.getByText('Designer: not named. Technical lead: not named.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Link the design' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Say why no design is needed' })).toBeVisible();
  });

  it('shows each link as a link that opens in a new tab and says so, with who set it; the names as typed; and a line that none is needed', async () => {
    start(() =>
      jsonResponse(
        200,
        pageOf({
          shape: shaped({
            design: link('https://design.example/claim-photo', 'Claim photo <b>screens</b>'),
            solutionDesignNotNeeded: 'It reuses the upload service as it is.',
            designer: 'Dee Okafor',
            technicalLead: 'Raj Patel',
          }),
        }),
      ),
    );
    await heading();
    const design = screen.getByRole('link', { name: 'Claim photo <b>screens</b> (opens in a new tab)' });
    expect(design).toHaveAttribute('href', 'https://design.example/claim-photo');
    expect(design).toHaveAttribute('target', '_blank');
    expect(design).toHaveAttribute('rel', 'noreferrer noopener');
    // A label is text, never markup.
    expect(document.querySelector('b')).toBeNull();
    expect(screen.getByText(/Set by Ana Lima on 2026-11-25\./)).toBeVisible();
    expect(
      screen.getByText('No solution design is needed: It reuses the upload service as it is.'),
    ).toBeVisible();
    expect(screen.getByText('Designer: Dee Okafor. Technical lead: Raj Patel.')).toBeVisible();
  });

  it('a link with no label is named by its address', async () => {
    start(() => jsonResponse(200, pageOf({ shape: shaped({ design: link('https://design.example/x') }) })));
    await heading();
    expect(screen.getByRole('link', { name: 'https://design.example/x (opens in a new tab)' })).toBeVisible();
  });

  it('linking the design is one act: the address and the label, and nothing as they are typed', async () => {
    const { posts, recorded } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(
            200,
            pageOf({ shape: shaped({ design: link('https://design.example/a', 'Screens') }) }),
          )
        : jsonResponse(200, pageOf()),
    );
    await heading();
    await userEvent.click(screen.getByRole('button', { name: 'Link the design' }));
    await userEvent.type(
      screen.getByLabelText('Address of the design (https)'),
      ' https://design.example/a ',
    );
    await userEvent.type(screen.getByLabelText('Short label (optional)'), 'Screens');
    expect(posts()).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Keep this link' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      url: PATH,
      body: { type: 'set-link', what: 'design', url: 'https://design.example/a', label: 'Screens' },
    });
    expect(await screen.findByRole('link', { name: 'Screens (opens in a new tab)' })).toBeVisible();
    expect(recorded()).toBe(1);
  });

  it('an address that is not https is said before anything is sent', async () => {
    const { posts } = start(() => jsonResponse(200, pageOf()));
    await heading();
    await userEvent.click(screen.getByRole('button', { name: 'Link the solution design' }));
    await userEvent.type(
      screen.getByLabelText('Address of the solution design (https)'),
      'http://wiki.example/a',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Keep this link' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'A link is an https address, such as https://example.com/page.',
    );
    expect(posts()).toEqual([]);
  });

  it('saying why none is needed, and naming the designer and the technical lead, are each one act', async () => {
    const { posts } = start(() => jsonResponse(200, pageOf()));
    await heading();
    await userEvent.click(screen.getByRole('button', { name: 'Say why no design is needed' }));
    await userEvent.type(screen.getByLabelText('Why this slice needs no design'), 'No user interface.');
    await userEvent.click(screen.getByRole('button', { name: 'Keep this' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: 'Name the designer' }));
    await userEvent.type(screen.getByLabelText('Designer, as a name'), 'Dee Okafor');
    await userEvent.click(screen.getByRole('button', { name: 'Keep this name' }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    await userEvent.click(screen.getByRole('button', { name: 'Name the technical lead' }));
    await userEvent.type(screen.getByLabelText('Technical lead, as a name'), 'Raj Patel');
    await userEvent.click(screen.getByRole('button', { name: 'Keep this name' }));
    await waitFor(() => expect(posts()).toHaveLength(3));
    expect(posts().map((post) => post.body)).toEqual([
      { type: 'none-needed', what: 'design', why: 'No user interface.' },
      { type: 'set-name', role: 'designer', name: 'Dee Okafor' },
      { type: 'set-name', role: 'technical-lead', name: 'Raj Patel' },
    ]);
  });

  it('lists the links that were replaced, as they were set', async () => {
    start(() =>
      jsonResponse(
        200,
        pageOf({
          shape: shaped({
            design: link('https://design.example/v2'),
            earlier: [
              {
                what: 'design',
                url: 'https://design.example/v1',
                label: 'First go',
                by: 'Ben Okoro',
                at: AT,
                until: '2026-11-26T09:00:00.000Z',
              },
            ],
          }),
        }),
      ),
    );
    await heading();
    const earlier = screen.getByRole('list', { name: 'Earlier links' });
    expect(earlier).toHaveTextContent('Design until 2026-11-26: First go, set by Ben Okoro on 2026-11-25');
    expect(within(earlier).getByRole('link', { name: 'First go (opens in a new tab)' })).toHaveAttribute(
      'href',
      'https://design.example/v1',
    );
  });

  it('a refusal is shown in the server’s words, and what was typed is kept', async () => {
    start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(409, {
            error: 'note_unreadable',
            reason: 'There is a shape note on the ticket that Rangefinder could not read.',
          })
        : jsonResponse(200, pageOf()),
    );
    await heading();
    await userEvent.click(screen.getByRole('button', { name: 'Name the designer' }));
    await userEvent.type(screen.getByLabelText('Designer, as a name'), 'Dee Okafor');
    await userEvent.click(screen.getByRole('button', { name: 'Keep this name' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'There is a shape note on the ticket that Rangefinder could not read.',
    );
    expect(screen.getByLabelText('Designer, as a name')).toHaveValue('Dee Okafor');
  });

  it('where nothing can be kept it says so and offers no act', async () => {
    start(() => jsonResponse(200, pageOf({ canWrite: false, feature: featureOf(null, false) })));
    await heading();
    expect(
      screen.getByText('Writing to the tracker is switched off here, so the shape cannot be kept.'),
    ).toBeVisible();
    // Nothing here acts on the tracker. The one button left copies a prompt, and writes nothing.
    expect(screen.queryAllByRole('button').map((button) => button.textContent)).toEqual([
      'Copy a prompt for this: a solution design outline',
    ]);
  });

  it('with the Specify module off it renders nothing and asks for nothing', () => {
    const { fetchMock } = start(() => jsonResponse(200, pageOf()), false);
    expect(screen.queryByRole('heading', { name: 'Shape' })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('when it cannot be read, the section is not there at all', async () => {
    start(() => jsonResponse(404, { error: 'not_found' }));
    await waitFor(() => expect(document.body).not.toHaveTextContent('Shape'));
    expect(screen.queryByRole('heading', { name: 'Shape' })).not.toBeInTheDocument();
  });
});

describe("the feature's links, on a slice's page", () => {
  it('shows the journey and the decision records of the slice’s feature, and adds a record with one act on the feature', async () => {
    const records = [link('https://wiki.example/adr/7', 'ADR 7: photos are kept for a year')];
    const { posts } = start((url, init) => {
      if (url === '/api/features/CLAIM-101/shape' && init?.method === 'POST') {
        return jsonResponse(
          200,
          featureOf({
            journey: link('https://wiki.example/journey', 'Claim journey'),
            decisionRecords: [...records, link('https://wiki.example/adr/9')],
          }),
        );
      }
      return jsonResponse(
        200,
        pageOf({
          feature: featureOf({
            journey: link('https://wiki.example/journey', 'Claim journey'),
            decisionRecords: records,
          }),
        }),
      );
    });
    await heading();
    expect(screen.getByRole('heading', { level: 3, name: 'The feature: Make a claim' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Claim journey (opens in a new tab)' })).toHaveAttribute(
      'href',
      'https://wiki.example/journey',
    );
    const list = screen.getByRole('list', { name: 'Decision records' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Add a decision record' }));
    await userEvent.type(
      screen.getByLabelText('Address of the decision record (https)'),
      'https://wiki.example/adr/9',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Keep this link' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      url: '/api/features/CLAIM-101/shape',
      body: { type: 'add-decision-record', url: 'https://wiki.example/adr/9' },
    });
    await waitFor(() =>
      expect(
        within(screen.getByRole('list', { name: 'Decision records' })).getAllByRole('listitem'),
      ).toHaveLength(2),
    );
  });

  it('a slice with no feature says nothing of one', async () => {
    start(() => jsonResponse(200, pageOf({ feature: null })));
    await heading();
    expect(screen.queryByRole('heading', { name: /^The feature/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Journey|decision record/i)).not.toBeInTheDocument();
  });
});

// B2: a linked document cannot be read here, so a person records when it was last checked.
describe('when a linked document was last checked against the code or the system', () => {
  const DESIGN = 'https://design.example.com/receipt';
  const JOURNEY = 'https://wiki.example.com/journey';
  const page = (over: Record<string, unknown> = {}) =>
    pageOf({
      shape: shaped({ design: link(DESIGN, 'Receipt screens') }),
      checks: {},
      feature: { ...featureOf({ journey: link(JOURNEY, 'The journey') }), checks: {} },
      ...over,
    });

  it('each link says when it was last checked and by whom, or that it never was; recording a check is one explicit act, sent to the ticket that holds the link', async () => {
    const { posts } = start((url, init) => {
      if (init?.method !== 'POST') return jsonResponse(200, page());
      if (url === '/api/slices/CLAIM-2/link-checks') {
        return jsonResponse(
          200,
          page({ checks: { [DESIGN]: { checkedOn: '2026-11-01', checkedBy: 'Raj Patel' } } }),
        );
      }
      return jsonResponse(200, {
        ...featureOf({ journey: link(JOURNEY, 'The journey') }),
        checks: { [JOURNEY]: { checkedOn: '2026-11-02', checkedBy: 'Ana Lima' } },
      });
    });
    await heading();
    expect(screen.getAllByText('Never checked against the code or the system.')).toHaveLength(2);
    const design = screen.getByRole('group', { name: 'Record a check of Receipt screens' });
    await userEvent.clear(within(design).getByLabelText('Checked on'));
    await userEvent.type(within(design).getByLabelText('Checked on'), '2026-11-01');
    await userEvent.type(within(design).getByLabelText('By (left empty: you)'), 'Raj Patel');
    expect(posts()).toEqual([]);
    await userEvent.click(within(design).getByRole('button', { name: 'Record this check' }));
    expect(
      await screen.findByText('Last checked against the code or the system on 2026-11-01 by Raj Patel.'),
    ).toBeVisible();
    const journey = screen.getByRole('group', { name: 'Record a check of The journey' });
    await userEvent.clear(within(journey).getByLabelText('Checked on'));
    await userEvent.type(within(journey).getByLabelText('Checked on'), '2026-11-02');
    await userEvent.click(within(journey).getByRole('button', { name: 'Record this check' }));
    expect(
      await screen.findByText('Last checked against the code or the system on 2026-11-02 by Ana Lima.'),
    ).toBeVisible();
    expect(posts()).toEqual([
      {
        url: '/api/slices/CLAIM-2/link-checks',
        body: { type: 'record-link-check', url: DESIGN, checkedOn: '2026-11-01', checkedBy: 'Raj Patel' },
      },
      {
        url: '/api/features/CLAIM-101/link-checks',
        body: { type: 'record-link-check', url: JOURNEY, checkedOn: '2026-11-02' },
      },
    ]);
    expect(
      screen.getAllByText(
        'Rangefinder does not read this link, so it cannot check the document itself: this is what a person recorded.',
      ).length,
    ).toBeGreaterThan(0);
  });

  it('with writing off the line is shown and there is nothing to record with', async () => {
    start(() => jsonResponse(200, page({ canWrite: false, feature: null })));
    await heading();
    expect(screen.getByText('Never checked against the code or the system.')).toBeVisible();
    expect(screen.queryByRole('group', { name: /Record a check/ })).toBeNull();
  });
});

// D2: the book-aligned prompt for outlining a solution design, to copy.
describe('a prompt to copy for the solution design', () => {
  it('is offered where the solution design is linked, filled with the slice, its feature and the labels of its decision records; nothing is sent', async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
    const { posts } = start(() =>
      jsonResponse(
        200,
        pageOf({
          feature: featureOf({ decisionRecords: [link('https://wiki.example.com/adr/7', 'ADR 7')] }),
        }),
      ),
    );
    await heading();
    await userEvent.click(
      screen.getByRole('button', { name: 'Copy a prompt for this: a solution design outline' }),
    );
    expect(copied[0]).toContain('<<<DATA solution-design>>>\nSlice: CLAIM-2\nFeature: Make a claim\n');
    expect(copied[0]).toContain('- ADR 7 https://wiki.example.com/adr/7');
    expect(posts()).toEqual([]);
  });
});

describe("a spike's time box", () => {
  const box = {
    days: 2,
    startedOn: '2026-12-01',
    elapsedDays: 5,
    state: 'over',
    said: 'Time box: 2 days, begun 2026-12-01. 5 days elapsed. 3 days over the box.',
  };

  it('says where a spike stands against its box, and offers no such section for a slice', async () => {
    start(() => jsonResponse(200, pageOf({ spike: true, timeBox: box })));
    await heading();
    expect(await screen.findByRole('heading', { level: 3, name: 'Time box' })).toBeTruthy();
    expect(screen.getByText(/3 days over the box/)).toBeTruthy();
    expect(screen.getByText(/nothing is stopped/i)).toBeTruthy();
  });

  it('a slice has no time box section', async () => {
    start(() => jsonResponse(200, pageOf({ spike: false, timeBox: null })));
    await heading();
    expect(screen.queryByRole('heading', { name: 'Time box' })).toBeNull();
  });

  it('sets a box only when the button is pressed, sending the days', async () => {
    const { posts } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(
            200,
            pageOf({
              spike: true,
              timeBox: {
                ...box,
                state: 'within',
                said: 'Time box: 3 days, begun 2026-12-01. 0 days elapsed. 3 days left.',
              },
            }),
          )
        : jsonResponse(200, pageOf({ spike: true, timeBox: null })),
    );
    await heading();
    expect(posts()).toEqual([]);
    await userEvent.click(await screen.findByRole('button', { name: 'Set a time box' }));
    await userEvent.type(screen.getByLabelText(/Days given to this spike/), '3');
    await userEvent.click(screen.getByRole('button', { name: 'Keep this time box' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body).toEqual({ type: 'set-time-box', days: 3 });
    expect(await screen.findByText(/3 days left/)).toBeTruthy();
  });
});
