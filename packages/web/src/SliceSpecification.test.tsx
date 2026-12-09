import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { ModulesContext } from './modules';
import { forgetSpecificationMemory, SliceSpecification } from './SliceSpecification';
import { jsonResponse, mockFetch } from './test/fixtures';

const BASE = '/api/slices/CLAIM-1/specify';
const GATHER = 'a'.repeat(32);
beforeEach(() => forgetSpecificationMemory());
const REV = 'a'.repeat(64);
const at = '2026-11-23T09:00:00.000Z';
const spec = (over: Record<string, unknown> = {}) => ({
  version: 1,
  sliceKey: 'CLAIM-1',
  examples: [
    {
      id: 'CLAIM-1-E1',
      title: 'Happy path',
      given: 'a policy holder with an active policy',
      when: 'they submit a claim for one item',
      then: 'the claim appears in the claims team queue',
      origin: { kind: 'description' },
    },
    {
      id: 'CLAIM-1-E2',
      title: '',
      given: 'a policy holder submitting a claim',
      when: 'the photo cannot be read',
      then: 'they are asked to take it again',
      origin: {
        kind: 'drafted',
        draftedBy: 'some-model',
        source: 'Notes',
        acceptedBy: 'Ben',
        acceptedAt: at,
      },
    },
  ],
  outOfScope: [
    { id: 'O1', text: 'Automatic approval of small claims', laterSlice: 'CLAIM-2', by: 'Priya', at },
  ],
  openQuestions: [
    {
      id: 'Q1',
      question: 'What is the largest claim for one item?',
      whoKnows: 'Head of claims',
      changesBuild: true,
      state: 'open',
      decisionId: null,
      by: 'Priya',
      at,
      drafted: null,
    },
  ],
  decisions: [],
  sessions: [],
  activeSession: null,
  scenariosDrafted: null,
  counters: { example: 2, outOfScope: 1, question: 1, decision: 0 },
  ...over,
});
const conditions = [
  { id: 'perspectives', met: false, reason: 'No three-perspectives session has been held.' },
  { id: 'examples', met: true, reason: '2 examples each have a Given, a When and a Then.' },
  { id: 'out-of-scope', met: true, reason: '1 line says what this slice will not do.' },
  { id: 'open-questions', met: false, reason: '1 open question would change what gets built.' },
  { id: 'scenarios', met: false, reason: 'The tester has not said that test scenarios are drafted.' },
  { id: 'why', met: false, reason: 'No example and no out-of-scope line says why it is there.' },
  { id: 'design', met: true, reason: 'A design is linked: Claim photo screens.' },
  {
    id: 'solution-design',
    met: false,
    reason:
      'No solution design is linked, and nothing says why none is needed. Link the solution design, or say in a line why this slice needs none.',
  },
];
const gatherOn = { available: true, agent: 'some-model', reason: null, documents: null, leftToday: null };
const gatherOff = {
  available: false,
  agent: null,
  reason: 'No agent is configured, so sources cannot be gathered here.',
  documents: null,
  leftToday: null,
};
const pageOf = (over: Record<string, unknown> = {}) => ({
  canWrite: true,
  specification: spec(),
  revision: REV,
  descriptionExamples: 0,
  conditions,
  gather: gatherOff,
  notices: [],
  ...over,
});

function start(handler: (url: string, init?: RequestInit) => Response, on: boolean | 'absent' = true) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  let recorded = 0;
  render(
    <ModulesContext.Provider
      value={{ plan: false, review: false, boardSummary: false, ...(on === 'absent' ? {} : { specify: on }) }}
    >
      <SliceSpecification sliceKey="CLAIM-1" onRecorded={() => (recorded += 1)} />
    </ModulesContext.Provider>,
  );
  const posts = () =>
    fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) }));
  return { fetchMock, posts, recorded: () => recorded };
}
const section = async () => {
  await screen.findByRole('heading', { level: 2, name: 'Specification' });
  await waitFor(() => expect(screen.queryByText('Loading the specification')).not.toBeInTheDocument());
};

describe('with the module off', () => {
  it('renders nothing and asks for nothing', () => {
    for (const on of [false, 'absent'] as const) {
      const { fetchMock } = start(() => jsonResponse(200, pageOf()), on);
      expect(screen.queryByRole('heading', { name: 'Specification' })).not.toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });
});

describe('reading', () => {
  it('shows the examples as Given, When, Then, with where each came from', async () => {
    start(() => jsonResponse(200, pageOf()));
    await section();
    const examples = screen.getByRole('list', { name: 'Examples' });
    const first = within(examples).getAllByRole('listitem')[0] as HTMLElement;
    expect(first).toHaveTextContent('CLAIM-1-E1');
    expect(first).toHaveTextContent('Happy path');
    expect(within(first).getByText('Given').tagName).toBe('DT');
    expect(first).toHaveTextContent('a policy holder with an active policy');
    expect(first).toHaveTextContent("From the ticket's description");
    expect(within(examples).getAllByRole('listitem')[1]).toHaveTextContent(
      'Drafted by some-model from Notes; accepted by Ben on 2026-11-23',
    );
  });

  it('shows what is out of scope, the open questions and the eight ready conditions with their reasons', async () => {
    start(() => jsonResponse(200, pageOf()));
    await section();
    expect(screen.getByRole('list', { name: 'Out of scope' })).toHaveTextContent(
      'Automatic approval of small claims (later: CLAIM-2)',
    );
    const questions = screen.getByRole('list', { name: 'Open questions' });
    expect(questions).toHaveTextContent('What is the largest claim for one item?');
    expect(questions).toHaveTextContent('Who would know: Head of claims');
    expect(questions).toHaveTextContent('Its answer would change what gets built');
    const ready = within(screen.getByRole('list', { name: 'Ready to build?' })).getAllByRole('listitem');
    expect(ready).toHaveLength(8);
    expect(ready[5]).toHaveTextContent('Not met: The specification says why');
    // The last two say whether the slice is shaped: ready means shaped and specified.
    expect(ready[6]).toHaveTextContent('Met: The slice has a design');
    expect(ready[6]).toHaveTextContent('A design is linked: Claim photo screens.');
    expect(ready[7]).toHaveTextContent('Not met: The slice has a solution design');
    expect(ready[0]).toHaveTextContent('Not met: The three perspectives have been through it together');
    expect(ready[0]).toHaveTextContent('No three-perspectives session has been held.');
    expect(ready[1]).toHaveTextContent('Met: Every acceptance criterion is an example someone could run');
    expect(screen.getByText(/3 of 8 ready conditions are met/)).toBeVisible();
  });

  it('shows nothing that is empty', async () => {
    start(() => jsonResponse(200, pageOf()));
    await section();
    expect(screen.queryByRole('heading', { name: 'Decision log' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Sessions' })).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a suspicious session as a note on a met condition, the decision log and the sessions', async () => {
    const session = {
      startedAt: at,
      endedAt: at,
      startedBy: 'Ana',
      endedBy: 'Ana',
      views: { business: 'Ana', technical: 'Ana', testing: 'Cy', design: null },
      sameReason: 'Ben was on leave',
      changes: {
        examplesAdded: 0,
        examplesChanged: 0,
        examplesRemoved: 0,
        outOfScopeAdded: 0,
        outOfScopeRemoved: 0,
        questionsRaised: 0,
        questionsAnswered: 0,
        decisions: 0,
      },
      examplesHash: 'b'.repeat(64),
    };
    start(() =>
      jsonResponse(
        200,
        pageOf({
          specification: spec({
            sessions: [session],
            decisions: [{ id: 'D1', what: 'Cap at 500', why: 'Pilot risk', by: 'Ben', at, drafted: null }],
          }),
          conditions: [
            {
              id: 'perspectives',
              met: true,
              reason: 'Ana, Ana and Cy went through it on 2026-11-23.',
              note: 'The session ended with no changes to the draft. Be suspicious.',
            },
            ...conditions.slice(1),
          ],
        }),
      ),
    );
    await section();
    expect(screen.getByText(/Be suspicious/)).toBeVisible();
    expect(screen.getByRole('list', { name: 'Decision log' })).toHaveTextContent(
      '2026-11-23 Cap at 500 Why: Pilot risk Decided by Ben',
    );
    const sessions = screen.getByRole('list', { name: 'Sessions' });
    expect(sessions).toHaveTextContent('Business: Ana. Technical: Ana. Testing: Cy.');
    // The names of the views are what someone typed; who entered the session is what is known.
    expect(sessions).toHaveTextContent('Names as typed; recorded by Ana.');
    expect(sessions).toHaveTextContent('No changes to the draft');
    // One person holding two views is shown, with the reason given.
    expect(sessions).toHaveTextContent('One person held more than one view: Ben was on leave');
  });

  it('a slice with no specification says so, and what starting one carries over', async () => {
    start(() => jsonResponse(200, pageOf({ specification: null, revision: null, descriptionExamples: 2 })));
    await section();
    expect(
      screen.getByText(
        "No specification yet. The slice's examples are the 2 in the ticket's description; starting one here carries them over.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole('list', { name: 'Examples' })).not.toBeInTheDocument();
  });

  it('shows untrusted text as text, never as markup', async () => {
    start(() =>
      jsonResponse(
        200,
        pageOf({
          specification: spec({
            outOfScope: [
              { id: 'O1', text: '<img src=x onerror="alert(1)"> <b>bold</b>', laterSlice: null, by: 'P', at },
            ],
          }),
          notices: ['<script>alert(2)</script>'],
        }),
      ),
    );
    await section();
    expect(screen.getByRole('list', { name: 'Out of scope' })).toHaveTextContent(
      '<img src=x onerror="alert(1)"> <b>bold</b>',
    );
    expect(document.querySelector('img, b, script')).toBeNull();
  });

  it('says so, with a way to try again, when it cannot be read', async () => {
    let calls = 0;
    start(() => {
      calls += 1;
      return calls === 1 ? jsonResponse(502, { error: 'tracker_unavailable' }) : jsonResponse(200, pageOf());
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('list', { name: 'Examples' })).toBeVisible();
  });
});

describe('one act at a time', () => {
  it('adds an example: one operation, against the revision that was read', async () => {
    const { posts, recorded } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(200, pageOf({ revision: 'c'.repeat(64) }))
        : jsonResponse(200, pageOf()),
    );
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Add an example' }));
    await userEvent.type(screen.getByLabelText('Title (optional)'), 'Unreadable photo');
    await userEvent.type(screen.getByLabelText('Given'), 'a claim');
    await userEvent.type(screen.getByLabelText('When'), 'the photo  cannot{enter}be read');
    await userEvent.type(screen.getByLabelText('Then'), 'they are asked again');
    await userEvent.click(screen.getByRole('button', { name: 'Add this example' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      url: BASE,
      body: {
        revision: REV,
        // What is typed is sent as one line each: a line break is a space.
        operation: {
          type: 'add-example',
          title: 'Unreadable photo',
          given: 'a claim',
          when: 'the photo cannot be read',
          then: 'they are asked again',
        },
      },
    });
    // The gate log on the page is told to read again, and the form has gone.
    await waitFor(() => expect(recorded()).toBe(1));
    expect(screen.queryByLabelText('Given')).not.toBeInTheDocument();
    // Focus goes back to the button that opened the form, not to the top of the page.
    expect(screen.getByRole('button', { name: 'Add an example' })).toHaveFocus();
  });

  it('nothing is sent as a field is typed in: only pressing the button acts', async () => {
    const { posts } = start(() => jsonResponse(200, pageOf()));
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Add an out-of-scope line' }));
    await userEvent.type(screen.getByLabelText('What this slice will not do'), 'Refunds');
    expect(posts()).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(posts()).toEqual([]);
    expect(screen.queryByLabelText('What this slice will not do')).not.toBeInTheDocument();
  });

  it('answers a question with a decision and a reason', async () => {
    const { posts } = start((_u, init) => jsonResponse(200, pageOf(init?.method === 'POST' ? {} : {})));
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Answer Q1' }));
    await userEvent.type(screen.getByLabelText('What was decided'), 'Cap at 500');
    await userEvent.type(screen.getByLabelText('Why'), 'Pilot risk');
    await userEvent.click(screen.getByRole('button', { name: 'Record the decision' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body.operation).toEqual({
      type: 'answer-question',
      id: 'Q1',
      what: 'Cap at 500',
      why: 'Pilot risk',
    });
  });

  it('asks, optionally, whether a flag or the next slice can undo a decision; on No it names the four kinds and asks for the technical lead, and the answer goes on the why line', async () => {
    const { posts } = start(() => jsonResponse(200, pageOf()));
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Record a decision' }));
    // Nothing is chosen for the person, and nothing about it is shown until they say No.
    const asked = screen.getByLabelText('Can a flag or the next slice undo this? (optional)');
    expect(asked).toHaveValue('not-asked');
    expect(screen.queryByLabelText('Technical lead’s name')).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('What was decided'), 'Keep claims for seven years');
    await userEvent.type(screen.getByLabelText('Why'), 'Audit rule');
    await userEvent.selectOptions(asked, 'no');
    for (const kind of [
      'stored data',
      'a contract or interface other teams depend on',
      'an external integration that cannot be unsent',
      'a regulatory commitment',
    ]) {
      expect(screen.getByText(kind)).toBeInTheDocument();
    }
    await userEvent.type(screen.getByLabelText('Technical lead’s name'), 'Priya Nair');
    await userEvent.click(screen.getByRole('button', { name: 'Record the decision' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body.operation).toEqual({
      type: 'add-decision',
      what: 'Keep claims for seven years',
      why: 'Audit rule. A flag or the next slice cannot undo this. Technical lead consulted: Priya Nair.',
    });
  });

  it('a decision recorded without answering that question is sent exactly as before', async () => {
    const { posts } = start(() => jsonResponse(200, pageOf()));
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Record a decision' }));
    await userEvent.type(screen.getByLabelText('What was decided'), 'Cap at 500');
    await userEvent.type(screen.getByLabelText('Why'), 'Pilot risk');
    await userEvent.click(screen.getByRole('button', { name: 'Record the decision' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body.operation).toEqual({
      type: 'add-decision',
      what: 'Cap at 500',
      why: 'Pilot risk',
    });
  });

  it('No without a lead named is advised, and still recorded', async () => {
    const { posts } = start(() => jsonResponse(200, pageOf()));
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Record a decision' }));
    await userEvent.type(screen.getByLabelText('What was decided'), 'Send the letter');
    await userEvent.selectOptions(
      screen.getByLabelText('Can a flag or the next slice undo this? (optional)'),
      'no',
    );
    expect(screen.getByText(/gives it a day and the technical lead/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Record the decision' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body.operation).toEqual({
      type: 'add-decision',
      what: 'Send the letter',
      why: 'A flag or the next slice cannot undo this. Technical lead not named.',
    });
  });

  describe('how long a question has waited', () => {
    it('shows the days since each open question was raised, and as of when', async () => {
      start(() =>
        jsonResponse(
          200,
          pageOf({
            questionAges: [{ id: 'Q1', days: 9, overLimit: false }],
            readAt: '2026-12-10T09:00:00.000Z',
          }),
        ),
      );
      await section();
      const item = within(screen.getByRole('list', { name: 'Open questions' })).getAllByRole('listitem')[0];
      expect(item).toHaveTextContent('raised 9 days ago');
      expect(item).not.toHaveTextContent('longer than');
      expect(screen.getByText(/Ages as of 2026-12-10 09:00 UTC/)).toBeInTheDocument();
    });

    it('points out one past the limit the team set, and says whose limit it is', async () => {
      start(() =>
        jsonResponse(
          200,
          pageOf({
            questionWaitDays: 7,
            questionAges: [{ id: 'Q1', days: 9, overLimit: true }],
            readAt: '2026-12-10T09:00:00.000Z',
          }),
        ),
      );
      await section();
      expect(screen.getByRole('list', { name: 'Open questions' })).toHaveTextContent(
        'raised 9 days ago, longer than the 7 days this team set for a question to wait',
      );
    });

    it('shows no age where the page has none to give (a page read before ages existed)', async () => {
      start(() => jsonResponse(200, pageOf()));
      await section();
      expect(screen.getByRole('list', { name: 'Open questions' })).not.toHaveTextContent('raised');
    });
  });

  describe('accessibility examples', () => {
    const offerBody = {
      gather: 'b'.repeat(32),
      draftedBy: 'some-model',
      examples: [
        {
          id: 'e0',
          title: 'Screen reader',
          given: 'a person using a screen reader',
          when: 'they add a photo',
          then: 'it says the photo was added',
        },
        {
          id: 'e1',
          title: 'Keyboard',
          given: 'a person using only the keyboard',
          when: 'they reach the photo button',
          then: 'it can be pressed with Enter',
        },
      ],
      notices: [],
      leftToday: null,
    };

    it('is not offered for a slice with no linked design, and no advice is shown', async () => {
      start(() => jsonResponse(200, pageOf({ gather: gatherOn })));
      await section();
      expect(screen.queryByRole('button', { name: 'Accessibility examples' })).not.toBeInTheDocument();
    });

    it('says in a line that no example mentions assistive tools, as advice and nothing more', async () => {
      start(() =>
        jsonResponse(
          200,
          pageOf({ accessibilityOffer: true, advice: ['No example for a person who uses it differently.'] }),
        ),
      );
      await section();
      expect(screen.getByText('No example for a person who uses it differently.')).toBeInTheDocument();
    });

    it('offers one or two examples that are accepted one at a time, each as a drafted example of the gathering', async () => {
      const { posts } = start((url, init) => {
        if (url.endsWith('/accessibility')) return jsonResponse(200, offerBody);
        return jsonResponse(
          200,
          pageOf({ gather: gatherOn, accessibilityOffer: true, ...(init?.method === 'POST' ? {} : {}) }),
        );
      });
      await section();
      await userEvent.click(screen.getByRole('button', { name: 'Accessibility examples' }));
      const list = await screen.findByRole('list', { name: 'Offered examples' });
      expect(within(list).getAllByRole('listitem')).toHaveLength(2);
      expect(list).toHaveTextContent('Drafted from the slice and the label of its design');
      expect(list).toHaveTextContent('Check it with assistive tools');
      // Nothing is sent but the asking.
      expect(posts().map((one) => one.url)).toEqual([`${BASE}/accessibility`]);
      await userEvent.click(screen.getByRole('button', { name: 'Accept example: Screen reader' }));
      await waitFor(() => expect(posts()).toHaveLength(2));
      expect(posts()[1]?.body.operation).toEqual({
        type: 'add-example',
        title: 'Screen reader',
        given: 'a person using a screen reader',
        when: 'they add a photo',
        then: 'it says the photo was added',
        drafted: { gather: 'b'.repeat(32), offer: 'e0' },
      });
      // The other is still only an offer.
      await waitFor(() =>
        expect(screen.getByRole('list', { name: 'Offered examples' })).not.toHaveTextContent('Screen reader'),
      );
      expect(screen.getByRole('list', { name: 'Offered examples' })).toHaveTextContent('Keyboard');
    });
  });

  const twoDecisions = () =>
    spec({
      decisions: [
        { id: 'D1', what: 'Cap at 500', why: 'Pilot risk', by: 'Ben', at, drafted: null },
        {
          id: 'D2',
          what: 'No cap',
          why: 'The pilot is over',
          by: 'Priya',
          at: '2026-11-25T09:00:00.000Z',
          drafted: null,
          replaces: 'D1',
        },
      ],
      counters: { example: 2, outOfScope: 1, question: 1, decision: 2 },
    });

  it('shows a replaced decision as it was written, marked as replaced, and the one that stands in its place', async () => {
    start(() => jsonResponse(200, pageOf({ specification: twoDecisions() })));
    await section();
    const rows = within(screen.getByRole('list', { name: 'Decision log' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent?.replace(/\s+/g, ' ').trim());
    expect(rows).toEqual([
      '2026-11-25 No cap Why: The pilot is over Decided by Priya. Replaces the decision of 2026-11-23 (Cap at 500). Replace the decision of 2026-11-25',
      'Replaced on 2026-11-25 by a later decision. 2026-11-23 Cap at 500 Why: Pilot risk Decided by Ben',
    ]);
    // Only the decision that stands can be replaced.
    expect(screen.getAllByRole('button', { name: /^Replace/ })).toHaveLength(1);
  });

  it('changes a decision by recording another in its place: the request names the one replaced, and edits nothing', async () => {
    const { posts } = start(() => jsonResponse(200, pageOf({ specification: twoDecisions() })));
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Replace the decision of 2026-11-25' }));
    expect(
      screen.getByText(
        'The decision of 2026-11-25 stays in the log as it was written, shown as replaced. What you record here stands in its place, in your name.',
      ),
    ).toBeVisible();
    await userEvent.type(screen.getByLabelText('What was decided'), 'Cap at 900');
    await userEvent.type(screen.getByLabelText('Why'), 'Asked again');
    await userEvent.click(screen.getByRole('button', { name: 'Record the decision' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body.operation).toEqual({
      type: 'add-decision',
      what: 'Cap at 900',
      why: 'Asked again',
      replaces: 'D2',
    });
  });

  it('starts a session naming who holds each view, and shows a refusal in the server’s words', async () => {
    const { posts } = start((_u, init) =>
      init?.method === 'POST'
        ? jsonResponse(400, {
            error: 'specify_refused',
            reason: 'One person holds more than one view. Say why, or name someone else for each view.',
          })
        : jsonResponse(200, pageOf()),
    );
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Start a three-perspectives session' }));
    await userEvent.type(screen.getByLabelText('Business view'), 'Ana');
    await userEvent.type(screen.getByLabelText('Technical view'), 'Ana');
    await userEvent.type(screen.getByLabelText('Testing view'), 'Cy');
    await userEvent.click(screen.getByRole('button', { name: 'Start the session' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body.operation).toEqual({
      type: 'start-session',
      business: 'Ana',
      technical: 'Ana',
      testing: 'Cy',
      design: null,
      sameReason: null,
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'One person holds more than one view. Say why, or name someone else for each view.',
    );
    // What was typed is still there to put right.
    expect(screen.getByLabelText('Business view')).toHaveValue('Ana');
  });

  it('an open session can be ended, and says what ending records', async () => {
    const active = {
      startedAt: at,
      startedBy: 'Ana',
      views: { business: 'Ana', technical: 'Ben', testing: 'Cy', design: 'Dee' },
      sameReason: null,
      baseline: { examples: [], outOfScope: [], questions: [], answered: [], decisions: [] },
    };
    const { posts } = start(() =>
      jsonResponse(200, pageOf({ specification: spec({ activeSession: active }) })),
    );
    await section();
    expect(
      screen.getByText(/A session is open\. Business: Ana\. Technical: Ben\. Testing: Cy\. Design: Dee\./),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Start a three-perspectives session' }),
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'End the session' }));
    await waitFor(() => expect(posts()[0]?.body.operation).toEqual({ type: 'end-session' }));
  });

  it('says when the specification changed under the person, and reads it again on request', async () => {
    let gets = 0;
    start((_u, init) => {
      if (init?.method === 'POST') return jsonResponse(409, { error: 'specification_changed' });
      gets += 1;
      return jsonResponse(200, pageOf());
    });
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Remove CLAIM-1-E2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, remove CLAIM-1-E2' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The specification has changed since you opened it. Read it again before you change it.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Read it again' }));
    await waitFor(() => expect(gets).toBe(2));
  });

  it('removing asks first, and the tester states that scenarios are drafted', async () => {
    const { posts } = start(() => jsonResponse(200, pageOf()));
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Remove CLAIM-1-E2' }));
    expect(posts()).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(posts()).toEqual([]);
    await userEvent.click(
      screen.getByRole('button', { name: 'I have test scenarios drafted from these examples' }),
    );
    await waitFor(() => expect(posts()[0]?.body.operation).toEqual({ type: 'declare-scenarios' }));
  });
});

describe('where nothing can be kept', () => {
  it('says so, and applies each act to a draft held on the page', async () => {
    const drafted = spec({ outOfScope: [] });
    const { posts, recorded } = start((url) =>
      url.endsWith('/try')
        ? jsonResponse(200, pageOf({ canWrite: false, specification: drafted, revision: 'd'.repeat(64) }))
        : jsonResponse(200, pageOf({ canWrite: false })),
    );
    await section();
    expect(
      screen.getByText(/Writing to the tracker is switched off here, so nothing on this page can be kept/),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Remove out-of-scope line O1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, remove out-of-scope line O1' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.url).toBe(`${BASE}/try`);
    expect(posts()[0]?.body).toEqual({
      specification: spec(),
      operation: { type: 'remove-out-of-scope', id: 'O1' },
    });
    expect(recorded()).toBe(0);
    // The draft is the page's: it says so, and offers it to copy.
    expect(await screen.findByText(/This draft is held on this page only/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy the draft as text' })).toBeVisible();
    // The next act is applied to the draft, not to what the ticket holds.
    await userEvent.click(screen.getByRole('button', { name: 'Remove CLAIM-1-E2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, remove CLAIM-1-E2' }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]?.body.specification).toEqual(drafted);
  });
});

describe('gather from sources', () => {
  const offers = {
    gather: GATHER,
    draftedBy: 'some-model',
    sources: [
      { number: 1, kind: 'pasted', label: 'Pasted text 1', chars: 40 },
      { number: 2, kind: 'page', label: 'Claims <b>policy</b>', chars: 24 },
    ],
    examples: [
      {
        id: 'e0',
        title: 'Over the cap',
        given: 'a claim of 600',
        when: 'it is submitted',
        then: 'it goes to a person <img src=x onerror=alert(1)>',
        source: 1,
        passage: 'claims over 500 go to a person',
        verbatim: true,
      },
      {
        id: 'e1',
        title: 'Invented',
        given: 'a',
        when: 'b',
        then: 'c',
        source: 2,
        passage: 'paid in a day',
        verbatim: false,
      },
    ],
    decisions: [
      { id: 'd0', what: 'Claims over 500 go to a person', why: '', source: 1, passage: 'over 500' },
    ],
    decisionsNotFound: [
      {
        id: 'd1',
        what: 'A small claim is one under 100',
        why: 'Obvious',
        source: 2,
        passage: 'small is under 100',
      },
    ],
    undecided: [{ id: 'g0', question: 'What counts as small?', whoWouldKnow: 'Head of claims' }],
    challenges: [{ id: 'c0', question: 'What if the receipt is submitted twice?', about: 'CLAIM-1-E1' }],
    notices: ['2 items the agent returned were left out: not in the form asked for, or more than are taken.'],
    leftToday: 4,
  };
  const withGather = (documents: unknown = null) =>
    pageOf({ gather: { ...gatherOn, documents, leftToday: 5 } });
  const handler =
    (documents: unknown = null) =>
    (url: string, init?: RequestInit) => {
      if (url.endsWith('/gather')) return jsonResponse(200, offers);
      if (init?.method === 'POST') return jsonResponse(200, withGather(documents));
      return jsonResponse(200, withGather(documents));
    };
  const gather = async () => {
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Gather from sources' }));
    await userEvent.type(screen.getByLabelText('Pasted text'), 'We agreed claims over 500 go to a person.');
    await userEvent.click(screen.getByRole('button', { name: 'Gather' }));
    await screen.findByRole('heading', { name: 'Offered by some-model' });
  };

  it('is not offered where there is no agent, and says why once', async () => {
    start(() => jsonResponse(200, pageOf()));
    await section();
    expect(screen.queryByRole('button', { name: 'Gather from sources' })).not.toBeInTheDocument();
    expect(screen.getAllByText(/No agent is configured, so sources cannot be gathered here/)).toHaveLength(1);
  });

  it('says what will be sent where before anything is sent, and sends what was given', async () => {
    const { posts } = start(handler({ site: 'https://docs.example.test', spaces: ['CLAIMS'] }));
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Gather from sources' }));
    expect(
      screen.getByText(
        /What you give here is sent to some-model for this one request and is not kept by Rangefinder\. Nothing it drafts is added to the specification unless you accept it, one item at a time\./,
      ),
    ).toBeVisible();
    expect(screen.getByText(/You can gather 5 more times today/)).toBeVisible();
    await userEvent.type(screen.getByLabelText('Pasted text'), 'Notes text');
    await userEvent.type(
      screen.getByLabelText(/Links to pages/),
      'https://docs.example.test/wiki/spaces/CLAIMS/pages/1{enter}  {enter}https://docs.example.test/wiki/spaces/CLAIMS/pages/2',
    );
    const file = new File(['WEBVTT\n\nhello'], 'call.vtt', { type: 'text/vtt' });
    await userEvent.upload(screen.getByLabelText(/Files/), file);
    expect(posts()).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Gather' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      url: `${BASE}/gather`,
      body: {
        pasted: [{ label: '', text: 'Notes text' }],
        files: [{ name: 'call.vtt', base64: btoa('WEBVTT\n\nhello') }],
        links: [
          'https://docs.example.test/wiki/spaces/CLAIMS/pages/1',
          'https://docs.example.test/wiki/spaces/CLAIMS/pages/2',
        ],
      },
    });
  });

  it('has no field for links where pages cannot be read', async () => {
    start(handler(null));
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Gather from sources' }));
    expect(screen.queryByLabelText(/Links to pages/)).not.toBeInTheDocument();
    expect(screen.getByText(/Links to pages are not set up here/)).toBeVisible();
  });

  it('shows what came back as offers, each with its source and passage, as text', async () => {
    start(handler());
    await gather();
    const examples = within(screen.getByRole('list', { name: 'Offered examples' })).getAllByRole('listitem');
    expect(examples[0]).toHaveTextContent('Over the cap');
    expect(examples[0]).toHaveTextContent('it goes to a person <img src=x onerror=alert(1)>');
    expect(examples[0]).toHaveTextContent('From source 1 (Pasted text 1): "claims over 500 go to a person"');
    expect(examples[1]).toHaveTextContent(
      'From source 2 (Claims <b>policy</b>): "paid in a day". These words were not found in that source: check it before you accept.',
    );
    expect(document.querySelector('img, b')).toBeNull();
    expect(screen.getByRole('list', { name: 'Offered decisions' })).toHaveTextContent(
      'Claims over 500 go to a person',
    );
    expect(screen.getByRole('list', { name: 'Not decided, and who would know' })).toHaveTextContent(
      'What counts as small? Who would know: Head of claims',
    );
    expect(screen.getByRole('list', { name: 'What a sceptical tester would ask' })).toHaveTextContent(
      'What if the receipt is submitted twice? (about CLAIM-1-E1)',
    );
    expect(screen.getByText(/2 items the agent returned were left out/)).toBeVisible();
    expect(screen.getByText(/Nothing here is in the specification/)).toBeVisible();
  });

  it('has no way to accept everything at once', async () => {
    start(handler());
    await gather();
    for (const button of screen.getAllByRole('button')) {
      expect(button.textContent ?? '').not.toMatch(/\ball\b|everything/i);
    }
    // Five in view; the one whose passage was not found is folded away with its own.
    expect(
      screen.getAllByRole('button', { name: /^Accept / }).filter((button) => !button.closest('details')),
    ).toHaveLength(5);
  });

  it('accepting one offer sends that one item, as drafted, and takes it off the list', async () => {
    const { posts } = start(handler());
    await gather();
    await userEvent.click(screen.getByRole('button', { name: 'Accept example: Over the cap' }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]).toEqual({
      url: BASE,
      body: {
        revision: REV,
        operation: {
          type: 'add-example',
          title: 'Over the cap',
          given: 'a claim of 600',
          when: 'it is submitted',
          then: 'it goes to a person <img src=x onerror=alert(1)>',
          drafted: { gather: GATHER, offer: 'e0' },
        },
      },
    });
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Accept example: Over the cap' })).not.toBeInTheDocument(),
    );
    // The others are still offers: nothing else was sent.
    expect(screen.getByRole('button', { name: 'Accept example: Invented' })).toBeVisible();
    expect(posts()).toHaveLength(2);
  });

  it('a gap cannot be accepted until the person says whether its answer would change the build; nothing is chosen for them', async () => {
    const { posts } = start(handler());
    await gather();
    const gaps = screen.getByRole('list', { name: 'Not decided, and who would know' });
    const yes = within(gaps).getByRole('radio', { name: 'Yes' });
    const no = within(gaps).getByRole('radio', { name: 'No' });
    expect(yes).not.toBeChecked();
    expect(no).not.toBeChecked();
    expect(within(gaps).getByRole('group')).toHaveAccessibleName(/Would its answer change what gets built\?/);
    const accept = screen.getByRole('button', { name: 'Accept question: What counts as small?' });
    expect(accept).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(accept);
    expect(posts()).toHaveLength(1);
    expect(within(gaps).getByText('Choose Yes or No first.')).toBeVisible();
    await userEvent.click(no);
    expect(accept).toHaveAttribute('aria-disabled', 'false');
    await userEvent.click(accept);
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]?.body.operation).toEqual({
      type: 'add-question',
      question: 'What counts as small?',
      whoKnows: 'Head of claims',
      changesBuild: false,
      drafted: { gather: GATHER, offer: 'g0' },
    });
  });

  it('a tester\u2019s question is accepted the same way, and a decision as it is shown', async () => {
    const { posts } = start(handler());
    await gather();
    const asked = screen.getByRole('list', { name: 'What a sceptical tester would ask' });
    expect(asked).toHaveTextContent('Who would know: not said');
    await userEvent.click(within(asked).getByRole('radio', { name: 'Yes' }));
    await userEvent.click(
      screen.getByRole('button', { name: 'Accept question: What if the receipt is submitted twice?' }),
    );
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]?.body.operation).toEqual({
      type: 'add-question',
      question: 'What if the receipt is submitted twice?',
      whoKnows: '',
      changesBuild: true,
      drafted: { gather: GATHER, offer: 'c0' },
    });
    await userEvent.click(
      screen.getByRole('button', { name: 'Accept decision: Claims over 500 go to a person' }),
    );
    await waitFor(() => expect(posts()).toHaveLength(3));
    expect(posts()[2]?.body.operation).toEqual({
      type: 'add-decision',
      what: 'Claims over 500 go to a person',
      why: '',
      drafted: { gather: GATHER, offer: 'd0' },
    });
  });

  it('the states nobody drew, and what appears to go against a decision record, are each under their own heading and accepted as open questions', async () => {
    const more = {
      ...offers,
      challenges: [
        ...offers.challenges,
        { id: 'c1', kind: 'state', question: 'What is shown when the queue is empty?', about: 'CLAIM-1-E1' },
        {
          id: 'c2',
          kind: 'decision-record',
          record: 'ADR 7: every claim in the pilot is assessed by a person',
          question: 'E2 lets a claim through with no person named: does that go against the record?',
          about: null,
        },
      ],
    };
    const { posts } = start((url, init) => {
      if (url.endsWith('/gather')) return jsonResponse(200, more);
      return init?.method === 'POST' ? jsonResponse(200, withGather()) : jsonResponse(200, withGather());
    });
    await gather();
    // The tester's own question stays where it was, alone.
    expect(
      within(screen.getByRole('list', { name: 'What a sceptical tester would ask' })).getAllByRole(
        'listitem',
      ),
    ).toHaveLength(1);
    const states = screen.getByRole('list', { name: 'The states nobody drew' });
    expect(states).toHaveTextContent('What is shown when the queue is empty? (about CLAIM-1-E1)');
    const against = screen.getByRole('list', { name: 'Against a decision record of the feature' });
    expect(against).toHaveTextContent(
      'E2 lets a claim through with no person named: does that go against the record?',
    );
    expect(against).toHaveTextContent(
      'Decision record: ADR 7: every claim in the pilot is assessed by a person. Only its label was given to the agent: the record itself was not read.',
    );
    // Offered, never applied: nothing is sent until a person accepts one, and then it is one open question.
    expect(posts()).toHaveLength(1);
    await userEvent.click(within(states).getByRole('radio', { name: 'Yes' }));
    await userEvent.click(
      screen.getByRole('button', { name: 'Accept question: What is shown when the queue is empty?' }),
    );
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]?.body.operation).toEqual({
      type: 'add-question',
      question: 'What is shown when the queue is empty?',
      whoKnows: '',
      changesBuild: true,
      drafted: { gather: GATHER, offer: 'c1' },
    });
  });

  it('a decision whose passage was not found is folded away under its own heading, which says why', async () => {
    start(handler());
    await gather();
    expect(screen.getByRole('list', { name: 'Offered decisions' })).not.toHaveTextContent('A small claim');
    const folded = screen.getByText('Not found in your sources (1)').closest('details') as HTMLDetailsElement;
    expect(folded.open).toBe(false);
    expect(folded).toHaveTextContent(
      'The agent offered these as already decided, but the words it quoted were not found in the source it named. It may be its own answer dressed as a decision.',
    );
    expect(folded).toHaveTextContent('A small claim is one under 100 Why: Obvious');
  });

  it('accept does one thing however often it is pressed while it is being done', async () => {
    let release: ((value: Response) => void) | undefined;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const fetchMock = mockFetch();
    const posted: string[] = [];
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/gather')) return jsonResponse(200, offers);
      if (init?.method === 'POST') {
        posted.push(url);
        return held;
      }
      return jsonResponse(200, withGather());
    });
    render(
      <ModulesContext.Provider value={{ plan: false, review: false, boardSummary: false, specify: true }}>
        <SliceSpecification sliceKey="CLAIM-1" />
      </ModulesContext.Provider>,
    );
    await gather();
    const accept = screen.getByRole('button', { name: 'Accept example: Over the cap' });
    await userEvent.click(accept);
    await userEvent.click(accept);
    await userEvent.click(screen.getByRole('button', { name: 'Accept example: Invented' }));
    expect(posted).toHaveLength(1);
    expect(accept).toHaveAttribute('aria-disabled', 'true');
    release?.(jsonResponse(200, withGather()));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Accept example: Over the cap' })).not.toBeInTheDocument(),
    );
    expect(posted).toHaveLength(1);
  });

  it('offers and typed text are still there after the page is shown again, and after a request fails', async () => {
    const first = start((url, init) => {
      if (url.endsWith('/gather')) return jsonResponse(200, offers);
      if (init?.method === 'POST') return jsonResponse(502, { error: 'tracker_unavailable' });
      return jsonResponse(200, withGather());
    });
    await gather();
    // A failed accept leaves the offer where it was.
    await userEvent.click(screen.getByRole('button', { name: 'Accept example: Over the cap' }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Accept example: Over the cap' })).toBeVisible();
    // Something half typed in a form.
    await userEvent.click(screen.getByRole('button', { name: 'Add an out-of-scope line' }));
    await userEvent.type(screen.getByLabelText('What this slice will not do'), 'Half typed');
    expect(first.posts()).toHaveLength(2);
    // The page is taken down and shown again, as Refresh in the header does: nothing was stored
    // anywhere but this tab's memory, and it is all still there.
    cleanup();
    start((url) => (url.endsWith('/gather') ? jsonResponse(200, offers) : jsonResponse(200, withGather())));
    await section();
    expect(await screen.findByRole('heading', { name: 'Offered by some-model' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Accept example: Over the cap' })).toBeVisible();
    expect(screen.getByLabelText('What this slice will not do')).toHaveValue('Half typed');
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0);
  });

  it('dismissing an offer sends nothing; editing one opens it in the form to change before it is accepted', async () => {
    const { posts } = start(handler());
    await gather();
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss example: Invented' }));
    expect(screen.queryByRole('button', { name: 'Accept example: Invented' })).not.toBeInTheDocument();
    expect(posts()).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Edit example: Over the cap' }));
    const then = screen.getByLabelText('Then');
    expect(then).toHaveValue('it goes to a person <img src=x onerror=alert(1)>');
    await userEvent.clear(then);
    await userEvent.type(then, 'it is queued for a person');
    await userEvent.click(screen.getByRole('button', { name: 'Accept this example as changed' }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]?.body.operation).toMatchObject({
      type: 'add-example',
      then: 'it is queued for a person',
      drafted: { gather: GATHER, offer: 'e0' },
    });
  });

  it('a refusal to gather is shown in the server’s fixed words, and what was typed is kept', async () => {
    start((url) =>
      url.endsWith('/gather')
        ? jsonResponse(400, { error: 'source_refused', reason: 'File 1 was not read. It holds no text.' })
        : jsonResponse(200, withGather()),
    );
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Gather from sources' }));
    await userEvent.type(screen.getByLabelText('Pasted text'), 'Kept');
    await userEvent.click(screen.getByRole('button', { name: 'Gather' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('File 1 was not read. It holds no text.');
    expect(screen.getByLabelText('Pasted text')).toHaveValue('Kept');
  });
});

describe('accessibility habits', () => {
  it('every field has a label, and no status or alert holds a button', async () => {
    start((url) =>
      url.endsWith('/try')
        ? jsonResponse(200, pageOf())
        : jsonResponse(200, pageOf({ notices: ['Started the specification.'], gather: gatherOn })),
    );
    await section();
    for (const name of ['Add an example', 'Add an open question', 'Gather from sources']) {
      await userEvent.click(screen.getByRole('button', { name }));
      for (const field of document.querySelectorAll('input, textarea, select')) {
        const labelled =
          (field as HTMLInputElement).labels?.length ||
          field.getAttribute('aria-label') ||
          field.getAttribute('aria-labelledby');
        expect(labelled, field.outerHTML).toBeTruthy();
      }
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    }
    expect(screen.getByRole('status')).toHaveTextContent('Started the specification.');
    for (const live of document.querySelectorAll('[role="status"], [role="alert"]')) {
      expect(live.querySelector('button')).toBeNull();
    }
  });
});

describe('a why on a line', () => {
  const WHY = 'A claim nobody can find again is a complaint to the regulator.';
  const withWhys = () => {
    const base = spec();
    return {
      ...base,
      version: 2,
      examples: [{ ...base.examples[0], why: WHY }, base.examples[1]],
      outOfScope: [{ ...base.outOfScope[0], why: 'It needs the fraud rules first.' }],
    };
  };

  it('is shown under its example and its out-of-scope line as the reason, and a line without one shows none', async () => {
    start(() => jsonResponse(200, pageOf({ specification: withWhys() })));
    await section();
    const [first, second] = within(screen.getByRole('list', { name: 'Examples' })).getAllByRole('listitem');
    expect(first).toHaveTextContent(`Why: ${WHY}`);
    expect(second).not.toHaveTextContent('Why:');
    expect(screen.getByRole('list', { name: 'Out of scope' })).toHaveTextContent(
      'Why: It needs the fraud rules first.',
    );
    // Each line offers the one act: say why where there is none, change it where there is one.
    expect(screen.getByRole('button', { name: 'Change the why of CLAIM-1-E1' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Say why for CLAIM-1-E2' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Change the why of out-of-scope line O1' })).toBeVisible();
  });

  it('saying why is one act: the why of that one line, against the revision that was read', async () => {
    const { posts } = start(() => jsonResponse(200, pageOf()));
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Say why for CLAIM-1-E2' }));
    const field = screen.getByLabelText('Why: the rule, the risk, the cost or the number it serves');
    await userEvent.type(field, 'An unreadable photo cannot be assessed.');
    expect(posts()).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Save the why' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      url: BASE,
      body: {
        revision: REV,
        operation: {
          type: 'set-why',
          on: 'example',
          id: 'CLAIM-1-E2',
          why: 'An unreadable photo cannot be assessed.',
        },
      },
    });
  });

  it('changing the why of an out-of-scope line starts from the one it has; saved blank, it is taken away', async () => {
    const { posts } = start(() => jsonResponse(200, pageOf({ specification: withWhys() })));
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Change the why of out-of-scope line O1' }));
    const field = screen.getByLabelText('Why: the rule, the risk, the cost or the number it serves');
    expect(field).toHaveValue('It needs the fraud rules first.');
    await userEvent.clear(field);
    await userEvent.click(screen.getByRole('button', { name: 'Save the why' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body.operation).toEqual({ type: 'set-why', on: 'out-of-scope', id: 'O1', why: '' });
  });

  it('a new example and a new out-of-scope line can say why as they are added', async () => {
    const { posts } = start(() => jsonResponse(200, pageOf()));
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Add an example' }));
    await userEvent.type(screen.getByLabelText('Given'), 'a claim');
    await userEvent.type(screen.getByLabelText('When'), 'x');
    await userEvent.type(screen.getByLabelText('Then'), 'y');
    await userEvent.type(screen.getByLabelText('Why this example is here (optional)'), 'A rule.');
    await userEvent.click(screen.getByRole('button', { name: 'Add this example' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body.operation).toEqual({
      type: 'add-example',
      title: '',
      given: 'a claim',
      when: 'x',
      then: 'y',
      why: 'A rule.',
    });
    await userEvent.click(screen.getByRole('button', { name: 'Add an out-of-scope line' }));
    await userEvent.type(screen.getByLabelText('What this slice will not do'), 'Refunds');
    await userEvent.type(screen.getByLabelText('Why it is out of scope (optional)'), 'Later.');
    await userEvent.click(screen.getByRole('button', { name: 'Add this line' }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]?.body.operation).toEqual({
      type: 'add-out-of-scope',
      text: 'Refunds',
      laterSlice: null,
      why: 'Later.',
    });
  });

  it('editing an example shows its why and sends it with the edit', async () => {
    const { posts } = start(() => jsonResponse(200, pageOf({ specification: withWhys() })));
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Edit CLAIM-1-E1' }));
    expect(screen.getByLabelText('Why this example is here (optional)')).toHaveValue(WHY);
    await userEvent.click(screen.getByRole('button', { name: 'Save CLAIM-1-E1' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body.operation).toMatchObject({ type: 'edit-example', id: 'CLAIM-1-E1', why: WHY });
  });

  it('is in the text copied from a draft', async () => {
    const written: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void written.push(text) },
    });
    start(() => jsonResponse(200, pageOf({ canWrite: false, specification: withWhys() })));
    await section();
    // A draft is the page's own once one act has been tried on it.
    await userEvent.click(screen.getByRole('button', { name: 'Say why for CLAIM-1-E2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save the why' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Copy the draft as text' }));
    await waitFor(() => expect(written).toHaveLength(1));
    expect(written[0]).toContain(`  Then the claim appears in the claims team queue\n  Why: ${WHY}`);
    expect(written[0]).toContain('(later: CLAIM-2)\n  Why: It needs the fraud rules first.');
  });
});

describe('the reason for a decision', () => {
  it('the form asks for it, and never holds a decision back for want of one', async () => {
    const { posts } = start(() => jsonResponse(200, pageOf()));
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Record a decision' }));
    expect(
      screen.getByText(
        'Say why: the rule, the risk, the cost or the number the decision serves. A decision recorded without a reason is shown as having none.',
      ),
    ).toBeVisible();
    await userEvent.type(screen.getByLabelText('What was decided'), 'Cap at 500');
    await userEvent.click(screen.getByRole('button', { name: 'Record the decision' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body.operation).toEqual({ type: 'add-decision', what: 'Cap at 500', why: '' });
  });

  it('a decision with no reason is pointed out in the log; one with a reason is not', async () => {
    const decisions = [
      { id: 'D1', what: 'Cap at 500', why: 'Pilot risk', by: 'Ben', at, drafted: null },
      { id: 'D2', what: 'Photos are kept for a year', why: '', by: 'Ben', at, drafted: null },
    ];
    start(() => jsonResponse(200, pageOf({ specification: spec({ decisions }) })));
    await section();
    const rows = within(screen.getByRole('list', { name: 'Decision log' })).getAllByRole('listitem');
    const text = (what: string) => rows.find((row) => row.textContent?.includes(what));
    expect(text('Photos are kept')).toHaveTextContent('No reason given.');
    expect(text('Cap at 500')).not.toHaveTextContent('No reason given.');
    expect(text('Cap at 500')).toHaveTextContent('Why: Pilot risk');
  });
});

describe('health signals', () => {
  const signals = [
    {
      id: 'H1',
      healthy: 'Fewer than 1 in 100 claims fail to save',
      where: 'https://dash.example.com/claims',
      tell: 'The claims on-call',
      by: 'Ana Lima',
      at,
    },
    { id: 'H2', healthy: 'The queue stays under 50', where: 'Queue board', by: 'Ana Lima', at },
  ];

  it('are listed with where to look (an https address as a link, a name as words) and who is told; none says so plainly', async () => {
    start(() => jsonResponse(200, pageOf({ specification: spec({ version: 3, healthSignals: signals }) })));
    await section();
    const list = screen.getByRole('list', { name: 'Health signals' });
    const [first, second] = within(list).getAllByRole('listitem') as HTMLElement[];
    expect(first).toHaveTextContent('Fewer than 1 in 100 claims fail to save');
    expect(first).toHaveTextContent('Told when it is not: The claims on-call');
    expect(within(first as HTMLElement).getByRole('link')).toHaveAttribute(
      'href',
      'https://dash.example.com/claims',
    );
    expect(second).toHaveTextContent('Where to look: Queue board');
    expect(within(second as HTMLElement).queryByRole('link')).toBeNull();
    cleanup();
    start(() => jsonResponse(200, pageOf()));
    await section();
    expect(screen.queryByRole('list', { name: 'Health signals' })).toBeNull();
    expect(
      screen.getByText(
        'No health signals yet. Before this is released, say what healthy looks like and where to look.',
      ),
    ).toBeInTheDocument();
  });

  it('adding one is one act with its own form, and removing one asks first', async () => {
    const { posts } = start(() =>
      jsonResponse(200, pageOf({ specification: spec({ version: 3, healthSignals: signals }) })),
    );
    await section();
    await userEvent.click(screen.getByRole('button', { name: 'Add a health signal' }));
    await userEvent.type(screen.getByLabelText('What healthy looks like'), 'No claim waits over a day');
    await userEvent.type(
      screen.getByLabelText('Where to look (a name, or a link starting https://)'),
      'Ops board',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Add this health signal' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body.operation).toEqual({
      type: 'add-health-signal',
      healthy: 'No claim waits over a day',
      where: 'Ops board',
      tell: '',
    });
    await userEvent.click(screen.getByRole('button', { name: 'Remove health signal H2' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, remove health signal H2' }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]?.body.operation).toEqual({ type: 'remove-health-signal', id: 'H2' });
  });
});
