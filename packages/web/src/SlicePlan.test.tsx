import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ModulesContext } from './modules';
import { reviewersToSend, SlicePlan } from './SlicePlan';
import { jsonResponse, mockFetch } from './test/fixtures';

const HASH = 'a'.repeat(64);
const plan = {
  version: 1,
  sliceKey: 'CLAIM-2',
  approach: 'One endpoint and one screen.',
  examples: [{ id: 'CLAIM-2-E1', hash: 'abcdefabcdef' }],
  tasks: [
    {
      id: 'T1',
      title: 'Claim status endpoint',
      repo: 'insurer/claims-service',
      changes: 'Adds GET /claims/:id/status.',
      examples: ['CLAIM-2-E1'],
      mergesDark: true,
      touches: ['contract'],
    },
    {
      id: 'T2',
      title: 'Status screen',
      repo: 'insurer/ios-app',
      changes: 'Shows the status.',
      examples: ['CLAIM-2-E1'],
      mergesDark: true,
      touches: ['ui'],
    },
  ],
  interfaces: [],
  reuses: [],
  introduces: [],
  flag: { name: 'claims.status', description: 'Hides the status screen' },
  openQuestions: ['Should a rejected claim show a reason?'],
};
const stored = (over: Record<string, unknown> = {}) => ({
  canWrite: true,
  plan: {
    plan,
    hash: HASH,
    submittedBy: 'Demo User',
    findings: [
      {
        code: 'open_question',
        severity: 'medium',
        message: 'The plan has an open question for the product owner.',
      },
      { code: 'no_flag', severity: 'high', message: 'No flag is named.' },
    ],
    routes: [
      {
        taskId: 'T1',
        risk: 'high',
        reasons: ['contract'],
        review: 'named-reviewer',
        reason: 'A public contract.',
        mapped: false,
      },
      { taskId: 'T2', risk: 'low', reasons: [], review: 'automated-sampled', reason: null, mapped: true },
    ],
    approval: null,
    ...over,
  },
});
const BASE = '/api/slices/CLAIM-2/plan';

function start(handler: (url: string, init?: RequestInit) => Response | Promise<Response>, planOn = true) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  render(
    <ModulesContext.Provider value={{ plan: planOn, review: false, boardSummary: false }}>
      <SlicePlan sliceKey="CLAIM-2" />
    </ModulesContext.Provider>,
  );
  const posts = () =>
    fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) }));
  return { posts, fetchMock };
}

describe('the plan on a slice', () => {
  it('is absent, and asks the server nothing, when the module is off', async () => {
    const { fetchMock } = start(() => jsonResponse(200, stored()), false);
    await Promise.resolve();
    expect(screen.queryByRole('heading', { name: 'Plan' })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the plan beside its check: approach, tasks with who must review each, and what to challenge first', async () => {
    start(() => jsonResponse(200, stored()));
    expect(await screen.findByText('One endpoint and one screen.')).toBeVisible();
    const tasks = screen.getByRole('table', { name: 'Tasks in the plan' });
    expect(within(tasks).getByText('Claim status endpoint')).toBeVisible();
    expect(
      within(tasks).getByText(
        'High: a named person who knows that code reviews it, decided before the work starts. Reason: A public contract.',
      ),
    ).toBeVisible();
    // A plan from before tiers: the tier is shown as read, not stated, and no reason is made up.
    expect(
      within(tasks).getByText(
        'Low (the plan gives no tier: read as low because it says it touches nothing risky): the automated review checks it, and a person samples.',
      ),
    ).toBeVisible();
    const findings = within(screen.getByRole('list', { name: 'What to challenge' })).getAllByRole('listitem');
    expect(findings[0]).toHaveTextContent('High: No flag is named.');
    expect(findings[1]).toHaveTextContent('Medium: The plan has an open question');
    expect(screen.getByText('Should a rejected claim show a reason?')).toBeVisible();
    expect(screen.getByText(/Submitted by Demo User/)).toBeVisible();
  });

  it('approves only after a second, explicit step, and sends exactly the version on screen', async () => {
    const approved = stored({ approval: { hash: HASH, by: 'Demo User', current: true } });
    const { posts } = start((_url, init) =>
      init?.method === 'POST' ? jsonResponse(200, approved) : jsonResponse(200, stored()),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Approve this plan' }));
    expect(posts()).toEqual([]);
    expect(
      screen.getByText(/creates its 2 tasks in the tracker and records that you approved/),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create the tasks' }));
    expect(await screen.findByText('Approved by Demo User.')).toBeVisible();
    // Exactly the version on screen: its hash, and the story it is on where the page was told one.
    expect(posts()).toEqual([{ url: `${BASE}/approve`, body: { hash: HASH, story: null } }]);
    expect(screen.queryByRole('button', { name: 'Approve this plan' })).not.toBeInTheDocument();
  });

  it('asks the approver to name a reviewer for each medium and high task, suggests who changed its files, and takes any name typed', async () => {
    const suggestions = {
      connected: true,
      note: null,
      tasks: [
        {
          taskId: 'T1',
          tier: 'high',
          suggestions: [
            { name: 'Tom Okafor', login: 'tom-okafor', commits: 3 },
            { name: 'Priya Nair', commits: 1 },
          ],
          commitsRead: 4,
          note: null,
        },
      ],
    };
    const approved = stored({
      approval: { hash: HASH, by: 'Demo User', current: true },
      reviewers: [{ taskId: 'T1', tier: 'high', name: 'Tom Okafor (tom-okafor)', why: null }],
    });
    const { posts, fetchMock } = start((url, init) =>
      url.endsWith('/reviewers')
        ? jsonResponse(200, suggestions)
        : init?.method === 'POST'
          ? jsonResponse(200, approved)
          : jsonResponse(200, stored()),
    );
    await screen.findByText('One endpoint and one screen.');
    // Nobody is suggested, and source control is not asked, until the person sets out to approve.
    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/reviewers'))).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Approve this plan' }));
    const who = await screen.findByRole('group', { name: 'Who reviews each task' });
    // Only the high task: the low one needs nobody.
    expect(within(who).getAllByRole('textbox', { name: /^Reviewer for / })).toHaveLength(1);
    const name = within(who).getByRole('textbox', { name: 'Reviewer for T1 (high risk)' });
    expect(within(who).getByText(/Suggested from who changed these files lately/)).toBeVisible();
    // What the review page can and cannot check later is said beside the name boxes.
    expect(
      within(who).getByText(
        /Pick a suggestion, or type the person.s account as "Name \(login\)" or "@login", and the review page can check whether they are among a pull request.s reviewers\. A bare name cannot be checked: the review page will then only show both\./,
      ),
    ).toBeVisible();
    await userEvent.click(
      await within(who).findByRole('button', { name: 'Tom Okafor (tom-okafor), 3 of 4 commits read' }),
    );
    expect(name).toHaveValue('Tom Okafor (tom-okafor)');
    // Any name may be typed over it.
    await userEvent.clear(name);
    await userEvent.type(name, 'Mei Tanaka');
    await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create the tasks' }));
    expect(posts()).toEqual([
      { url: `${BASE}/approve`, body: { hash: HASH, story: null, reviewers: { T1: 'Mei Tanaka' } } },
    ]);
    // Afterwards the plan says who reviews what, and how many high-tier tasks have somebody.
    expect(await screen.findByText('Approved by Demo User.')).toBeVisible();
    expect(
      screen.getByText('1 high-tier task. T1 has a named reviewer: Tom Okafor (tom-okafor).'),
    ).toBeVisible();
  });

  it('shows people from commit history by name when the code host gives no account, and never reads a bracket in a name as one', async () => {
    const suggestions = {
      connected: true,
      note: null,
      tasks: [
        {
          taskId: 'T1',
          tier: 'high',
          suggestions: [
            { name: 'Priya Nair (Ops)', commits: 2 },
            { name: 'Sam @ Platform', commits: 1 },
          ],
          commitsRead: 3,
          note: null,
        },
      ],
    };
    start((url) =>
      url.endsWith('/reviewers') ? jsonResponse(200, suggestions) : jsonResponse(200, stored()),
    );
    await screen.findByText('One endpoint and one screen.');
    await userEvent.click(screen.getByRole('button', { name: 'Approve this plan' }));
    const who = await screen.findByRole('group', { name: 'Who reviews each task' });
    const name = within(who).getByRole('textbox', { name: 'Reviewer for T1 (high risk)' });
    await userEvent.click(
      await within(who).findByRole('button', { name: 'Priya Nair [Ops], 2 of 3 commits read' }),
    );
    expect(name).toHaveValue('Priya Nair [Ops]');
    await userEvent.click(within(who).getByRole('button', { name: 'Sam Platform, 1 of 3 commits read' }));
    expect(name).toHaveValue('Sam Platform');
  });

  it('a high task left with nobody asks for a line saying why, keeps what was typed, and with the line goes ahead', async () => {
    const approved = stored({
      approval: { hash: HASH, by: 'Demo User', current: true },
      reviewers: [{ taskId: 'T1', tier: 'high', name: null, why: 'Tom is back on Monday.' }],
    });
    let approvals = 0;
    const { posts } = start((url, init) => {
      if (url.endsWith('/reviewers')) {
        return jsonResponse(200, {
          connected: false,
          note: 'Source control is not connected, so nobody can be suggested from who changed these files. Type a name.',
          tasks: [{ taskId: 'T1', tier: 'high', suggestions: [], commitsRead: 0, note: null }],
        });
      }
      if (init?.method !== 'POST') return jsonResponse(200, stored());
      approvals += 1;
      return approvals === 1
        ? jsonResponse(409, {
            error: 'reviewer_reason_needed',
            reason:
              'Task T1 is high risk and has no named reviewer. Name the person who will review it, or say in a line why nobody is named: with either, the plan is approved. Nothing was created.',
            tasks: ['T1'],
          })
        : jsonResponse(200, approved);
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Approve this plan' }));
    const who = await screen.findByRole('group', { name: 'Who reviews each task' });
    // Where source control is not connected, the page says so.
    expect(
      within(who).getByText(/Source control is not connected, so nobody can be suggested/),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create the tasks' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Task T1 is high risk and has no named reviewer. Name the person who will review it, or say in a line why nobody is named',
    );
    // Still asking: the step is not closed, and nothing has to be typed again.
    const why = screen.getByRole('textbox', { name: 'Why nobody is named for T1' });
    await userEvent.type(why, 'Tom is back on Monday.');
    await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create the tasks' }));
    expect(posts().at(-1)).toEqual({
      url: `${BASE}/approve`,
      body: { hash: HASH, story: null, noReviewer: { T1: 'Tom is back on Monday.' } },
    });
    expect(
      await screen.findByText(
        '1 high-tier task. T1 has no named reviewer. The approver\u2019s reason: Tom is back on Monday.',
      ),
    ).toBeVisible();
  });

  it('asks why this person for each reviewer, offers a second reviewer for a high task only, and sends both', async () => {
    const withMedium = stored({
      routes: [
        {
          taskId: 'T1',
          risk: 'high',
          reasons: ['contract'],
          review: 'named-reviewer',
          reason: 'A public contract.',
          mapped: false,
        },
        {
          taskId: 'T2',
          risk: 'medium',
          reasons: [],
          review: 'person-reads',
          reason: null,
          mapped: true,
        },
      ],
    });
    const { posts } = start((url, init) =>
      url.endsWith('/reviewers')
        ? jsonResponse(200, { connected: false, note: 'Type a name.', tasks: [] })
        : init?.method === 'POST'
          ? jsonResponse(200, stored({ approval: { hash: HASH, by: 'Demo User', current: true } }))
          : jsonResponse(200, withMedium),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Approve this plan' }));
    const who = await screen.findByRole('group', { name: 'Who reviews each task' });
    expect(within(who).getByText(/one person who knows that code, with a reason/)).toBeVisible();
    // A reason for each named person, and a second seat for the high task only.
    expect(within(who).getByRole('textbox', { name: 'Why this person for T1' })).toBeVisible();
    expect(within(who).getByRole('textbox', { name: 'Why this person for T2' })).toBeVisible();
    expect(
      within(who).getByRole('textbox', { name: 'Second reviewer for T1 (may stay empty)' }),
    ).toBeVisible();
    expect(within(who).queryByRole('textbox', { name: /^Second reviewer for T2/ })).not.toBeInTheDocument();
    await userEvent.type(
      within(who).getByRole('textbox', { name: 'Reviewer for T1 (high risk)' }),
      'Mei Tanaka',
    );
    await userEvent.type(
      within(who).getByRole('textbox', { name: 'Why this person for T1' }),
      'Wrote the endpoint',
    );
    await userEvent.type(
      within(who).getByRole('textbox', { name: 'Second reviewer for T1 (may stay empty)' }),
      'Priya Nair',
    );
    await userEvent.type(
      within(who).getByRole('textbox', { name: 'Reviewer for T2 (medium risk)' }),
      'Ana Lima',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create the tasks' }));
    expect(posts()).toEqual([
      {
        url: `${BASE}/approve`,
        body: {
          hash: HASH,
          story: null,
          reviewers: { T1: 'Mei Tanaka', T2: 'Ana Lima' },
          reviewerWhy: { T1: 'Wrote the endpoint' },
          secondReviewers: { T1: 'Priya Nair' },
        },
      },
    ]);
  });

  it('says at once when a name reads as a team or a group, does not send it as a name, and asks why nobody is named', async () => {
    const { posts } = start((url, init) =>
      url.endsWith('/reviewers')
        ? jsonResponse(200, { connected: false, note: 'Type a name.', tasks: [] })
        : init?.method === 'POST'
          ? jsonResponse(200, stored({ approval: { hash: HASH, by: 'Demo User', current: true } }))
          : jsonResponse(200, stored()),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Approve this plan' }));
    const who = await screen.findByRole('group', { name: 'Who reviews each task' });
    await userEvent.type(
      within(who).getByRole('textbox', { name: 'Reviewer for T1 (high risk)' }),
      'the payments team',
    );
    expect(within(who).getByText(/This reads as a team or a group\. A reviewer is one person/)).toBeVisible();
    // It is said, in words, that the name is not sent: nothing a person typed is dropped without a word.
    expect(
      within(who).getByText(/It is not sent as the reviewer unless you say it is one person/),
    ).toBeVisible();
    await userEvent.type(
      within(who).getByRole('textbox', { name: 'Why nobody is named for T1' }),
      'Tom is away.',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create the tasks' }));
    expect(posts().at(-1)?.body).toEqual({ hash: HASH, story: null, noReviewer: { T1: 'Tom is away.' } });
  });

  it('a person whose name reads as a group can be said to be one person: then it is sent, with that said', async () => {
    const { posts } = start((url, init) =>
      url.endsWith('/reviewers')
        ? jsonResponse(200, { connected: false, note: 'Type a name.', tasks: [] })
        : init?.method === 'POST'
          ? jsonResponse(200, stored({ approval: { hash: HASH, by: 'Demo User', current: true } }))
          : jsonResponse(200, stored()),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Approve this plan' }));
    const who = await screen.findByRole('group', { name: 'Who reviews each task' });
    await userEvent.type(
      within(who).getByRole('textbox', { name: 'Reviewer for T1 (high risk)' }),
      'Will Board',
    );
    await userEvent.click(within(who).getByRole('checkbox', { name: /This is one person \(T1\)/ }));
    expect(within(who).getByText(/so it is sent as the reviewer/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create the tasks' }));
    expect(posts().at(-1)?.body).toEqual({
      hash: HASH,
      story: null,
      reviewers: { T1: 'Will Board' },
      reviewerOnePerson: ['T1'],
    });
  });

  it('an approved plan shows, in the task table, why the person was named and the second reviewer', async () => {
    start(() =>
      jsonResponse(
        200,
        stored({
          approval: { hash: HASH, by: 'Demo User', current: true },
          reviewers: [
            {
              taskId: 'T1',
              tier: 'high',
              name: 'Tom Okafor (tom-okafor)',
              why: null,
              because: 'Wrote the endpoint',
              second: 'Priya Nair',
            },
          ],
        }),
      ),
    );
    const tasks = await screen.findByRole('table', { name: 'Tasks in the plan' });
    expect(
      within(tasks).getByText(
        'Tom Okafor (tom-okafor). Why: Wrote the endpoint. Second reviewer: Priya Nair',
      ),
    ).toBeVisible();
  });

  it('says that the tiers are suggestions, that a person sets them, and that standing guidance is always high', async () => {
    start(() => jsonResponse(200, stored()));
    const note = await screen.findByText(/The tiers here are suggestions/);
    expect(note).toHaveTextContent(
      'The tiers here are suggestions. A person sets the tier, and a tier a person sets wins: change the plan and keep it again to change one. A change to standing guidance is always high. The tiers a team works to are written down in its standing guidance, which its engineering lead owns.',
    );
  });

  it('says before approval how many high-tier tasks the plan has, and that reviewers are named at approval', async () => {
    start(() => jsonResponse(200, stored()));
    expect(
      await screen.findByText('1 high-tier task. A reviewer is named for it when the plan is approved.'),
    ).toBeVisible();
  });

  it('an approved plan with no reviewer recorded for a high task says so and how to record one, and lets the person approve again to name one', async () => {
    const old = stored({ approval: { hash: HASH, by: 'Ana Lima', current: true } });
    const named = stored({
      approval: { hash: HASH, by: 'Demo User', current: true },
      reviewers: [{ taskId: 'T1', tier: 'high', name: 'Tom Okafor (tom-okafor)', why: null }],
    });
    const { posts } = start((url, init) =>
      url.endsWith('/reviewers')
        ? jsonResponse(200, { connected: true, note: null, tasks: [] })
        : init?.method === 'POST'
          ? jsonResponse(200, named)
          : jsonResponse(200, old),
    );
    expect(
      await screen.findByText(
        '1 high-tier task. T1 has no reviewer recorded: this plan was approved without one being named. Approve it again to record one.',
      ),
    ).toBeVisible();
    // Not the words for a plan that is yet to be approved.
    expect(screen.queryByText(/when the plan is approved/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Approve again to name a reviewer' }));
    await userEvent.type(
      await screen.findByRole('textbox', { name: 'Reviewer for T1 (high risk)' }),
      'Tom Okafor (tom-okafor)',
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'Yes, approve again and record the reviewers' }),
    );
    expect(posts()).toEqual([
      {
        url: `${BASE}/approve`,
        body: { hash: HASH, story: null, reviewers: { T1: 'Tom Okafor (tom-okafor)' } },
      },
    ]);
    expect(
      await screen.findByText('1 high-tier task. T1 has a named reviewer: Tom Okafor (tom-okafor).'),
    ).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Approve again to name a reviewer' }),
    ).not.toBeInTheDocument();
  });

  it('says what an approval did, and when no task was created because they were already there', async () => {
    const approved = {
      ...stored({ approval: { hash: HASH, by: 'Demo User', current: true } }),
      notices: [
        'No task was created. Already there for the same task ids, and left as they are: CLAIM-12 (T1).',
      ],
    };
    start((_url, init) =>
      init?.method === 'POST' ? jsonResponse(200, approved) : jsonResponse(200, stored()),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Approve this plan' }));
    expect(screen.getByText(/A task already there for the same task id is left as it is/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create the tasks' }));
    expect(await screen.findByRole('status')).toHaveTextContent(/No task was created.*CLAIM-12 \(T1\)/);
  });

  it('says when an approval was for an earlier version of the plan', async () => {
    start(() =>
      jsonResponse(200, stored({ approval: { hash: 'b'.repeat(64), by: 'Sam Okoro', current: false } })),
    );
    expect(
      await screen.findByText(/Sam Okoro approved an earlier version. This plan has changed since/),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve this plan' })).toBeVisible();
  });

  it('a button that is busy says so with aria-disabled and does nothing when pressed again', async () => {
    let release: (value: Response) => void = () => undefined;
    const { posts } = start((_url, init) =>
      init?.method === 'POST'
        ? new Promise<Response>((resolve) => {
            release = resolve;
          })
        : jsonResponse(200, { canWrite: true, plan: null }),
    );
    expect(await screen.findByText('No plan has been kept on this slice yet.')).toBeVisible();
    await userEvent.type(
      screen.getByRole('textbox', { name: "Your agent's reply, or the plan itself" }),
      'a plan',
    );
    const keep = screen.getByRole('button', { name: 'Keep this plan on the slice' });
    expect(keep).toHaveAttribute('aria-disabled', 'false');
    await userEvent.click(keep);
    await waitFor(() => expect(keep).toHaveAttribute('aria-disabled', 'true'));
    // Still a live button, not a disabled one: the focus is not lost. A second press sends nothing.
    expect(keep).not.toBeDisabled();
    await userEvent.click(keep);
    expect(posts()).toHaveLength(1);
    release(jsonResponse(200, stored()));
    expect(await screen.findByText('One endpoint and one screen.')).toBeVisible();
  });

  it('takes a plan pasted from an agent, and shows why one is refused', async () => {
    let calls = 0;
    const { posts } = start((_url, init) => {
      if (init?.method !== 'POST') return jsonResponse(200, { canWrite: true, plan: null });
      calls += 1;
      return calls === 1
        ? jsonResponse(400, { error: 'bad_plan', reason: 'not valid: version: Invalid input' })
        : jsonResponse(200, stored());
    });
    expect(await screen.findByText('No plan has been kept on this slice yet.')).toBeVisible();
    const box = screen.getByRole('textbox', { name: "Your agent's reply, or the plan itself" });
    await userEvent.click(screen.getByRole('button', { name: 'Keep this plan on the slice' }));
    expect(posts()).toEqual([]);
    await userEvent.type(box, 'not a plan');
    await userEvent.click(screen.getByRole('button', { name: 'Keep this plan on the slice' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That is not a plan: not valid: version: Invalid input',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Keep this plan on the slice' }));
    expect(await screen.findByText('One endpoint and one screen.')).toBeVisible();
    // The save says what it was made from: here, no plan.
    expect(posts()[0]).toEqual({
      url: BASE,
      body: { text: 'not a plan', shown: { hash: null, story: null } },
    });
  });

  it('can be read but not changed where writing to the tracker is off', async () => {
    start(() => jsonResponse(200, { ...stored(), canWrite: false }));
    await screen.findByText('One endpoint and one screen.');
    expect(screen.queryByRole('button', { name: 'Approve this plan' })).not.toBeInTheDocument();
    expect(screen.getByText(/Writing to the tracker is switched off/)).toBeVisible();
  });

  it('says in words when approval is refused because the plan or the slice has changed', async () => {
    start((_url, init) =>
      init?.method === 'POST' ? jsonResponse(409, { error: 'plan_changed' }) : jsonResponse(200, stored()),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Approve this plan' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create the tasks' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The plan has changed since you opened it');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Approve this plan' })).toBeVisible());
  });

  it('fails on its own: the tracker being down leaves a message and a retry here', async () => {
    start(() => jsonResponse(502, { error: 'tracker_unavailable' }));
    expect(await screen.findByText('The tracker could not be reached')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
  });
});

describe('addresses in a plan', () => {
  it('are links in the approach, what each task changes, the open questions, the findings and the notices', async () => {
    const withLinks = stored();
    withLinks.plan.plan = {
      ...plan,
      approach: 'As in https://example.com/approach.',
      tasks: plan.tasks.map((task, n) =>
        n === 0
          ? {
              ...task,
              changes: 'Follows https://example.com/changes',
              title: 'Per https://example.com/title',
            }
          : task,
      ),
      openQuestions: ['Is https://example.com/question still right?'],
    };
    withLinks.plan.findings = [
      { code: 'no_flag', severity: 'high', message: 'No flag: https://example.com/finding' },
    ];
    start(() => jsonResponse(200, { ...withLinks, notices: ['Read https://example.com/notice'] }));
    await screen.findByRole('heading', { name: 'Approach' });
    for (const end of ['approach', 'changes', 'title', 'question', 'finding', 'notice']) {
      const address = `https://example.com/${end}`;
      expect(screen.getByRole('link', { name: `${address} (opens in a new tab)` })).toHaveAttribute(
        'href',
        address,
      );
    }
    expect(document.querySelector('a a, button a')).toBeNull();
  });

  it('a replacement says which plan it was made from, and an approval which story the plan is on', async () => {
    const onStory = { ...stored(), plan: { ...stored().plan, on: 'CLAIM-7' } };
    const { posts } = start((_url, init) => jsonResponse(200, init?.method === 'POST' ? onStory : onStory));
    await screen.findByText('One endpoint and one screen.');
    await userEvent.click(screen.getByRole('button', { name: 'Approve this plan' }));
    await userEvent.click(screen.getByRole('button', { name: 'Yes, approve and create the tasks' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({ url: `${BASE}/approve`, body: { hash: HASH, story: 'CLAIM-7' } });
    await userEvent.click(screen.getByRole('button', { name: 'Replace with a new plan' }));
    await userEvent.type(
      screen.getByRole('textbox', { name: "Your agent's reply, or the plan itself" }),
      'another plan',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Replace the plan on the slice' }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]).toEqual({
      url: BASE,
      body: { text: 'another plan', shown: { hash: HASH, story: 'CLAIM-7' } },
    });
  });

  it('a save refused because another plan was kept or chosen since says so in the server’s words', async () => {
    const { posts } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(409, {
            error: 'plan_changed',
            reason: 'The plan this was made from is no longer this slice’s plan.',
          })
        : jsonResponse(200, { ...stored(), plan: null }),
    );
    await screen.findByText('No plan has been kept on this slice yet.');
    await userEvent.type(
      screen.getByRole('textbox', { name: "Your agent's reply, or the plan itself" }),
      'x',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Keep this plan on the slice' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The plan this was made from is no longer this slice’s plan.',
    );
    expect(posts()).toHaveLength(1);
  });
});

describe('what the approval form sends of reviewers', () => {
  const routes = [
    { taskId: 'T1', risk: 'high' as const },
    { taskId: 'T2', risk: 'medium' as const },
    { taskId: 'T3', risk: 'low' as const },
  ];

  it('only ever names tasks the plan shown has, and only its medium and high ones', () => {
    // Left over from a plan that was replaced under the form (T9), and a low task (T3): never sent.
    expect(
      reviewersToSend(
        routes,
        { T1: ' Ana Lima ', T3: 'Low Task', T9: 'Gone' },
        { T2: 'Away.', T9: 'x', T3: 'y' },
      ),
    ).toEqual({ reviewers: { T1: 'Ana Lima' }, noReviewer: { T2: 'Away.' } });
  });

  it('a reason for naming a person and a second reviewer go only with a name, and a second only for a high task', () => {
    expect(
      reviewersToSend(
        routes,
        { T1: 'Ana Lima', T2: 'Bo Chen' },
        {},
        { T1: ' Knows it ', T2: 'Used it', T3: 'x' },
        { T1: ' Cy Dao ', T2: 'Not kept' },
      ),
    ).toEqual({
      reviewers: { T1: 'Ana Lima', T2: 'Bo Chen' },
      reviewerWhy: { T1: 'Knows it', T2: 'Used it' },
      secondReviewers: { T1: 'Cy Dao' },
    });
    // No name: neither a reason for it nor a second reviewer is sent. A group is no name.
    expect(
      reviewersToSend(
        routes,
        { T1: 'the team', T2: '' },
        { T1: 'Away.' },
        { T1: 'why', T2: 'why' },
        { T1: 'Cy Dao' },
      ),
    ).toEqual({ noReviewer: { T1: 'Away.' } });
  });

  it('a name that reads as a group is sent as a name only where it is said to be one person', () => {
    expect(reviewersToSend(routes, { T1: 'Will Board' }, {}, {}, {}, { T1: true })).toEqual({
      reviewers: { T1: 'Will Board' },
      reviewerOnePerson: ['T1'],
    });
    expect(reviewersToSend(routes, { T1: 'Will Board' }, {}, {}, {}, { T1: false })).toEqual({});
    // Said of a task whose name reads as one person: nothing to say.
    expect(reviewersToSend(routes, { T1: 'Ana Lima' }, {}, {}, {}, { T1: true })).toEqual({
      reviewers: { T1: 'Ana Lima' },
    });
  });

  it('a reason counts only for a task nobody is named for, and what cannot be seen is not sent', () => {
    expect(reviewersToSend(routes, { T1: 'Ana Lima', T2: '\u3164' }, { T1: 'unused', T2: '  ' })).toEqual({
      reviewers: { T1: 'Ana Lima' },
    });
    expect(reviewersToSend(routes, {}, {})).toEqual({});
  });
});
