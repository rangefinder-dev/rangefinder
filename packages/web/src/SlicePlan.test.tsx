import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ModulesContext } from './modules';
import { SlicePlan } from './SlicePlan';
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

function start(handler: (url: string, init?: RequestInit) => Response, planOn = true) {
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
