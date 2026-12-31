import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { forgetEverything } from './cache';
import { ModulesContext } from './modules';
import { SliceLearn } from './SliceLearn';
import { jsonResponse, mockFetch } from './test/fixtures';

const PATH = '/api/slices/CLAIM-2/learn';
const on = { plan: false, review: true, boardSummary: true, release: true };
const expectation = (over: Record<string, unknown> = {}) => ({
  lines: [
    { expect: 'More claims are sent with a photo.', number: '30% of claims', measuredIn: 'Claims dashboard' },
  ],
  reviewOn: '2026-12-10',
  by: 'Ana Lima',
  at: '2026-11-28T09:00:00.000Z',
  review: { state: 'to-come', days: 12 },
  earlier: [],
  ...over,
});
const pageOf = (over: Record<string, unknown> = {}) => ({
  canWrite: true,
  expectation: null,
  decision: { current: null, replaced: [] },
  notices: [],
  ...over,
});
const decided = (over: Record<string, unknown> = {}) => ({
  decision: 'change',
  why: 'People send photos, but most are refused as blurred.',
  seen: [{ expect: 'More claims are sent with a photo.', result: 'met', line: '34% in two weeks.' }],
  followUp: 'CLAIM-31',
  by: 'Ana Lima',
  at: '2026-12-10T09:00:00.000Z',
  ...over,
});

function start(handler: (url: string, init?: RequestInit) => Response, modules: unknown = on) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  let recorded = 0;
  const view = render(
    <ModulesContext.Provider value={modules as never}>
      <SliceLearn sliceKey="CLAIM-2" onRecorded={() => (recorded += 1)} />
    </ModulesContext.Provider>,
  );
  const posts = () =>
    fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) }));
  return { fetchMock, posts, recorded: () => recorded, view };
}
const heading = () => screen.findByRole('heading', { level: 2, name: 'Learn' });

afterEach(() => forgetEverything());

describe('the Learn section of a slice: the expectation', () => {
  it('is not there, and asks for nothing, unless the release module is on', () => {
    const { fetchMock, view } = start(() => jsonResponse(200, pageOf()), {
      plan: true,
      review: true,
      boardSummary: true,
    });
    expect(view.container).toBeEmptyDOMElement();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says when nothing is written down', async () => {
    const { fetchMock } = start(() => jsonResponse(200, pageOf()));
    await heading();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(PATH);
    expect(
      screen.getByText(
        'Nobody has written down what this slice is expected to show once it is on, or when it will be looked at.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Write down what we expect to see' })).toBeVisible();
  });

  it('shows each line with its number and where it is measured, the review date against today, and who wrote it', async () => {
    start(() => jsonResponse(200, pageOf({ expectation: expectation() })));
    await heading();
    expect(
      screen.getByText(
        'More claims are sent with a photo. Number: 30% of claims. Measured in: Claims dashboard.',
      ),
    ).toBeVisible();
    expect(screen.getByText('Review on 2026-12-10, in 12 days.')).toBeVisible();
    expect(screen.getByText('Written by Ana Lima on 2026-11-28.')).toBeVisible();
  });

  it('says in words when the review date is today or has passed, and shows earlier versions as they were written', async () => {
    start(() =>
      jsonResponse(
        200,
        pageOf({
          expectation: expectation({
            reviewOn: '2026-11-01',
            review: { state: 'passed', days: 27 },
            earlier: [
              {
                lines: [{ expect: 'People use it.' }],
                reviewOn: '2026-10-20',
                by: 'Ben Okoro',
                at: '2026-10-01T09:00:00.000Z',
              },
            ],
          }),
        }),
      ),
    );
    await heading();
    expect(screen.getByText('The review date, 2026-11-01, passed 27 days ago.')).toBeVisible();
    const earlier = screen.getByRole('list', { name: 'Earlier expectations' });
    expect(earlier).toHaveTextContent(
      'People use it. Review on 2026-10-20. Written by Ben Okoro on 2026-10-01.',
    );
  });

  it("keeps an expectation as the person's act: lines, an optional number and where, and a date; then shows what the server answered", async () => {
    const user = userEvent.setup();
    const { posts, recorded } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(
            200,
            pageOf({
              expectation: expectation(),
              notices: ['The review date, 2026-12-10, is already past: it was kept as written.'],
            }),
          )
        : jsonResponse(200, pageOf()),
    );
    await heading();
    await user.click(screen.getByRole('button', { name: 'Write down what we expect to see' }));
    await user.type(
      screen.getByLabelText('What we expect to see, line 1'),
      'More claims are sent with a photo.',
    );
    await user.type(screen.getByLabelText('Number, line 1 (optional)'), '30% of claims');
    await user.type(screen.getByLabelText('Where it is measured, line 1 (optional)'), 'Claims dashboard');
    await user.type(screen.getByLabelText('Review date'), '2026-12-10');
    await user.click(screen.getByRole('button', { name: 'Keep this expectation' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      url: `${PATH}/expectation`,
      body: {
        lines: [
          {
            expect: 'More claims are sent with a photo.',
            number: '30% of claims',
            measuredIn: 'Claims dashboard',
          },
        ],
        reviewOn: '2026-12-10',
      },
    });
    expect(await screen.findByText('Review on 2026-12-10, in 12 days.')).toBeVisible();
    expect(
      screen.getByText('The review date, 2026-12-10, is already past: it was kept as written.'),
    ).toBeVisible();
    expect(recorded()).toBe(1);
  });

  it('asks for a line and a date before sending, and shows a refusal in its own words', async () => {
    const user = userEvent.setup();
    const { posts } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(409, { error: 'note_unreadable', reason: 'There is a note that could not be read.' })
        : jsonResponse(200, pageOf()),
    );
    await heading();
    await user.click(screen.getByRole('button', { name: 'Write down what we expect to see' }));
    await user.click(screen.getByRole('button', { name: 'Keep this expectation' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Say what we expect to see, in at least one line, and the date of the review.',
    );
    expect(posts()).toHaveLength(0);
    await user.type(screen.getByLabelText('What we expect to see, line 1'), 'Something.');
    await user.type(screen.getByLabelText('Review date'), '2026-12-10');
    await user.click(screen.getByRole('button', { name: 'Keep this expectation' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('There is a note that could not be read.');
  });

  it('offers no form where writing to the tracker is off, and says so', async () => {
    start(() => jsonResponse(200, pageOf({ canWrite: false })));
    await heading();
    expect(
      screen.getByText('Writing to the tracker is switched off here, so nothing can be kept.'),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Write down what we expect to see' })).toBeNull();
  });
});

describe('the Learn section of a slice: the decision', () => {
  it('says when nobody has decided', async () => {
    start(() => jsonResponse(200, pageOf({ expectation: expectation() })));
    await heading();
    expect(
      screen.getByText(
        'No Learn decision is recorded: nobody has yet looked and decided to continue, change or stop.',
      ),
    ).toBeVisible();
  });

  it('shows the decision that stands with why, what was seen against each expectation, who and when; and the earlier ones as replaced', async () => {
    start(() =>
      jsonResponse(
        200,
        pageOf({
          expectation: expectation(),
          decision: {
            current: decided(),
            replaced: [
              decided({
                decision: 'stop',
                why: 'Too early to tell.',
                seen: [],
                followUp: undefined,
                flag: 'Left on for the pilot group.',
                by: 'Ben Okoro',
                at: '2026-12-01T09:00:00.000Z',
              }),
            ],
          },
        }),
      ),
    );
    await heading();
    expect(
      screen.getByText('Decision: change. People send photos, but most are refused as blurred.'),
    ).toBeVisible();
    expect(
      screen.getByText('Expected: More claims are sent with a photo. Seen: met. 34% in two weeks.'),
    ).toBeVisible();
    expect(screen.getByText('Follow-up: CLAIM-31')).toBeVisible();
    expect(screen.getByText('Decided by Ana Lima on 2026-12-10.')).toBeVisible();
    const earlier = within(screen.getByRole('list', { name: 'Earlier decisions' }));
    for (const line of [
      'Replaced by a later decision.',
      'Decision: stop. Too early to tell.',
      'What happens to the flag: Left on for the pilot group.',
      'Decided by Ben Okoro on 2026-12-01.',
    ])
      expect(earlier.getByText(line)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Record another decision' })).toBeVisible();
  });

  it("records a decision as the person's act: what was seen against each expectation, why, and for a stop what happens to the flag", async () => {
    const user = userEvent.setup();
    const { posts, recorded } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(
            200,
            pageOf({ expectation: expectation(), decision: { current: decided(), replaced: [] } }),
          )
        : jsonResponse(200, pageOf({ expectation: expectation() })),
    );
    await heading();
    await user.click(screen.getByRole('button', { name: 'Record the Learn decision' }));
    // Without a decision, a why and what was seen, nothing is sent.
    await user.click(screen.getByRole('button', { name: 'Record this decision' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Choose continue, change or stop, say why, and say what was seen against each expectation.',
    );
    expect(posts()).toHaveLength(0);
    await user.click(screen.getByLabelText('Stop'));
    await user.type(screen.getByLabelText('Why'), 'Nobody used it.');
    await user.selectOptions(screen.getByLabelText('What was seen, expectation 1'), 'not-met');
    await user.type(screen.getByLabelText('About what was seen, expectation 1'), '2% of claims.');
    await user.type(screen.getByLabelText('What happens to the flag'), 'Turned off; removed in CLAIM-40.');
    await user.click(screen.getByRole('button', { name: 'Record this decision' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      url: `${PATH}/decision`,
      body: {
        decision: 'stop',
        why: 'Nobody used it.',
        seen: [{ result: 'not-met', line: '2% of claims.' }],
        flag: 'Turned off; removed in CLAIM-40.',
      },
    });
    expect(await screen.findByText('Decided by Ana Lima on 2026-12-10.')).toBeVisible();
    expect(recorded()).toBe(1);
  });

  it('offers a follow-up only for a change, and sends it', async () => {
    const user = userEvent.setup();
    const { posts } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(200, pageOf({ decision: { current: decided({ seen: [] }), replaced: [] } }))
        : jsonResponse(200, pageOf()),
    );
    await heading();
    await user.click(screen.getByRole('button', { name: 'Record the Learn decision' }));
    expect(screen.queryByLabelText('Follow-up slice: a key, or in words (optional)')).toBeNull();
    await user.click(screen.getByLabelText('Change'));
    await user.type(screen.getByLabelText('Why'), 'The form is too long.');
    await user.type(screen.getByLabelText('Follow-up slice: a key, or in words (optional)'), 'CLAIM-31');
    await user.click(screen.getByRole('button', { name: 'Record this decision' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body).toEqual({
      decision: 'change',
      why: 'The form is too long.',
      seen: [],
      followUp: 'CLAIM-31',
    });
  });
});

describe('the Learn section of a slice: closing the card', () => {
  it('says what closes the card, and that Rangefinder closes nothing', async () => {
    start(() => jsonResponse(200, pageOf()));
    await heading();
    expect(
      screen.getByText(
        'The decision is what closes the card. Rangefinder never closes one: whoever decides moves it to Closed.',
      ),
    ).toBeVisible();
  });

  it('says so where the tracker has no Closed stage mapped, and still offers everything else', async () => {
    start(() => jsonResponse(200, pageOf({ closedMapped: false })));
    await heading();
    expect(
      screen.getByText(
        'No Closed stage is mapped for this tracker, so a card cannot be shown as closed here. The expectation and the decision are kept all the same.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Record the Learn decision' })).toBeVisible();
  });
});

describe('the Learn section of a slice: the flag-removal prompt', () => {
  const prompt = (over: Record<string, unknown> = {}) => ({
    flagName: 'claims.photo',
    rung: 'everyone',
    title: 'Remove the flag claims.photo',
    text: 'Remove the flag claims.photo\n\nSlice: CLAIM-2 Send a photo\nLearn decision: continue, by Ana Lima on 2026-12-10. It did.',
    canCreate: true,
    whyNot: null,
    task: null,
    ...over,
  });
  const withPrompt = (over: Record<string, unknown> = {}) =>
    pageOf({ decision: { current: decided({ seen: [] }), replaced: [] }, flagRemoval: prompt(over) });

  // D2: the book-aligned prompt for removing a flag, to copy into the person's own agent.
  it('offers a prompt for removing the flag, filled with the slice and the flag\u2019s one name, as text to copy: nothing is sent', async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
    const { posts } = start(() => jsonResponse(200, withPrompt()));
    await heading();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Copy a prompt for this: removing the flag' }),
    );
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain(
      '<<<DATA flag-removal>>>\nSlice: CLAIM-2\nFlag name: claims.photo\n<<<END DATA flag-removal>>>',
    );
    expect(copied[0]).toContain('Show me the list before changing anything.');
    expect(posts()).toEqual([]);
  });

  it('says what the flag service knows of the flag: that it was removed there, or that the prompt rests on its reading where nothing is recorded', async () => {
    const service = {
      service: 'LaunchDarkly',
      flagKey: 'claims.photo',
      status: 'read',
      existence: 'removed',
      environment: 'production',
      rung: null,
      audience: null,
      environments: [],
      changedAt: '2026-12-12T01:00:00.000Z',
      advice: [
        'LaunchDarkly says the flag was removed, but the ladder still records it as on for everyone. If it is gone, the ladder is out of date.',
      ],
    };
    start(() => jsonResponse(200, withPrompt({ service })));
    await heading();
    expect(screen.getByText('Read from LaunchDarkly: the flag was removed on 2026-12-12.')).toBeVisible();
    expect(screen.getByText(/If it is gone, the ladder is out of date/)).toBeVisible();
    expect(screen.getByText(/the flag is still recorded as on for everyone/)).toBeVisible();
  });

  it('where no step is recorded and the service shows the flag, the prompt says whose reading it rests on', async () => {
    const service = {
      service: 'LaunchDarkly',
      flagKey: 'claims.photo',
      status: 'read',
      existence: 'there',
      environment: 'production',
      rung: 'everyone',
      audience: null,
      environments: [{ name: 'production', on: true }],
      changedAt: null,
      advice: [],
    };
    start(() => jsonResponse(200, withPrompt({ service, rungFrom: 'service' })));
    await heading();
    expect(
      screen.getByText(
        /no step of the flag is recorded here, and LaunchDarkly shows the flag as on for everyone/,
      ),
    ).toBeVisible();
  });

  it('is not there until a decision is recorded with the flag still on the ladder', async () => {
    start(() => jsonResponse(200, pageOf()));
    await heading();
    expect(screen.queryByRole('heading', { name: 'Remove the flag' })).toBeNull();
  });

  it('prompts with the text to use, ready to copy, and raises nothing until the person asks', async () => {
    const user = userEvent.setup();
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
    const { posts } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(200, withPrompt({ task: 'CLAIM-99' }))
        : jsonResponse(200, withPrompt()),
    );
    await heading();
    expect(screen.getByRole('heading', { level: 3, name: 'Remove the flag' })).toBeVisible();
    expect(
      screen.getByText(
        'A decision is recorded and the flag is still recorded as on for everyone. Raise the task to remove it. Rangefinder raises nothing by itself.',
      ),
    ).toBeVisible();
    expect(screen.getByLabelText('The flag-removal task, to copy')).toHaveValue(prompt().text);
    await user.click(screen.getByRole('button', { name: 'Copy the text' }));
    expect(copied).toEqual([prompt().text]);
    expect(await screen.findByText('Copied.')).toBeVisible();
    expect(posts()).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Raise this task in the tracker' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({ url: `${PATH}/flag-removal-task`, body: {} });
    expect(await screen.findByText('The flag-removal task is CLAIM-99.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Raise this task in the tracker' })).toBeNull();
  });

  it('is copy only where the task cannot be raised from here, and says why', async () => {
    start(() =>
      jsonResponse(
        200,
        withPrompt({ canCreate: false, whyNot: 'This slice is shown from several stories. Copy the text.' }),
      ),
    );
    await heading();
    expect(screen.getByText('This slice is shown from several stories. Copy the text.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Copy the text' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Raise this task in the tracker' })).toBeNull();
  });
});

describe('the Learn section of a slice: the fix pass', () => {
  it('shows a decision against each expectation in full: its number and where it is measured', async () => {
    start(() =>
      jsonResponse(
        200,
        pageOf({
          decision: {
            current: decided({
              seen: [
                {
                  expect: 'More claims are sent with a photo.',
                  number: '30% of claims',
                  measuredIn: 'Claims dashboard',
                  result: 'met',
                  line: '34% in two weeks.',
                },
              ],
            }),
            replaced: [],
          },
        }),
      ),
    );
    await heading();
    expect(
      screen.getByText(
        'Expected: More claims are sent with a photo. Number: 30% of claims. Measured in: Claims dashboard. Seen: met. 34% in two weeks.',
      ),
    ).toBeVisible();
  });

  it('says in plain words which years a review date may be in, when the server refuses one', async () => {
    const user = userEvent.setup();
    start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(400, {
            error: 'bad_request',
            reason:
              'The review date must be a real date between the years 2000 and 2100, written YYYY-MM-DD.',
          })
        : jsonResponse(200, pageOf()),
    );
    await heading();
    await user.click(screen.getByRole('button', { name: 'Write down what we expect to see' }));
    await user.type(screen.getByLabelText('What we expect to see, line 1'), 'Something.');
    await user.type(screen.getByLabelText('Review date'), '2026-12-10');
    expect(screen.getByLabelText('Review date')).toHaveAttribute('min', '2000-01-01');
    expect(screen.getByLabelText('Review date')).toHaveAttribute('max', '2100-12-31');
    await user.click(screen.getByRole('button', { name: 'Keep this expectation' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The review date must be a real date between the years 2000 and 2100, written YYYY-MM-DD.',
    );
  });
});

describe('the Learn section of a slice: the feature’s fund note, to read again', () => {
  const fund = {
    featureKey: 'CLAIM-100',
    featureTitle: 'Make a claim',
    range: '8 to 14 weeks of one team',
    assumptions: ['The pilot starts in March.'],
    stopConditions: ['Fewer than 1 in 10 claims use it after the second slice.'],
  };

  it('stands beside the decision: how the feature was funded, its assumptions and its stop conditions, with "read these again"', async () => {
    start(() => jsonResponse(200, pageOf({ fund })));
    await heading();
    const part = screen
      .getByRole('heading', { level: 3, name: 'Read these again' })
      .closest('div') as HTMLElement;
    expect(
      within(part).getByText('Make a claim was funded as a range: 8 to 14 weeks of one team.'),
    ).toBeVisible();
    expect(within(part).getByText('The pilot starts in March.')).toBeVisible();
    expect(within(part).getByText('Fewer than 1 in 10 claims use it after the second slice.')).toBeVisible();
    expect(
      within(part).getByText(
        'Read the assumptions and the stop conditions again before you decide to continue, change or stop.',
      ),
    ).toBeVisible();
  });

  it('says nothing where the feature has no fund note, and says so where a list is empty', async () => {
    const none = start(() => jsonResponse(200, pageOf()));
    await heading();
    expect(screen.queryByRole('heading', { level: 3, name: 'Read these again' })).not.toBeInTheDocument();
    none.view.unmount();
    forgetEverything();
    start(() => jsonResponse(200, pageOf({ fund: { ...fund, assumptions: [], stopConditions: [] } })));
    await heading();
    expect(screen.getByText('No assumptions were written down.')).toBeVisible();
    expect(screen.getByText('No stop conditions were written down.')).toBeVisible();
  });
});
