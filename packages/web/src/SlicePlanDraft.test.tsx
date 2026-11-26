import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ModulesContext } from './modules';
import { SlicePage } from './SlicePage';
import { SlicePlan } from './SlicePlan';
import { jsonResponse, mockFetch, sliceDetail } from './test/fixtures';

const BASE = '/api/slices/CLAIM-2/plan';
const available = {
  available: true,
  agent: 'claude-code',
  repos: ['insurer/claims-service', 'insurer/ios-app'],
  allCheckouts: false,
  reason: null,
  readOnlyBy: 'preset',
};
const unavailable = {
  available: false,
  agent: null,
  repos: [],
  allCheckouts: false,
  reason: 'Drafting a plan is not set up here: it needs plan.draft in the config.',
};
const page = (draft: unknown, over: Record<string, unknown> = {}) => ({
  canWrite: true,
  plan: null,
  draft,
  ...over,
});
const drafted = (over: Record<string, unknown> = {}) => ({
  plan: '{\n  "sliceKey": "CLAIM-2"\n}',
  draftedBy: 'claude-code',
  repos: available.repos,
  tookMs: 4200,
  notices: [],
  ...over,
});

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response>;

function start(handler: Handler) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  const user = userEvent.setup();
  render(
    <ModulesContext.Provider value={{ plan: true, review: false, boardSummary: false }}>
      <SlicePlan sliceKey="CLAIM-2" />
    </ModulesContext.Provider>,
  );
  const posts = () =>
    fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) }));
  return { posts, user, fetchMock };
}

/** A draft that returns when the test says so. */
function held() {
  let release: (response: Response) => void = () => {};
  const response = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { response, release };
}

const box = () => screen.getByRole('textbox', { name: "Your agent's reply, or the plan itself" });
const draftButton = () => screen.getByRole('button', { name: 'Draft a plan' });
const MARK = /Drafted by claude-code\. Not checked, not kept\. Read it and change it before you check it\./;

describe('drafting a plan on a slice', () => {
  it('says in words what is running, keeps the page usable, and puts the draft in the box, marked as a draft', async () => {
    const draft = held();
    const { posts, user } = start((url, init) =>
      init?.method === 'POST' && url === `${BASE}/draft`
        ? draft.response
        : jsonResponse(200, page(available)),
    );
    await user.click(await screen.findByRole('button', { name: 'Draft a plan' }));
    // The request names the slice in its address and carries nothing.
    expect(posts()).toEqual([{ url: `${BASE}/draft`, body: {} }]);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Drafting with claude-code: reading insurer/claims-service, insurer/ios-app. This can take a few minutes.',
    );
    // Unavailable while it runs, and pressing it again starts nothing; but it keeps the focus,
    // which a button that disabled itself would drop.
    expect(draftButton()).toHaveAttribute('aria-disabled', 'true');
    await user.click(draftButton());
    expect(posts()).toHaveLength(1);
    expect(draftButton()).toHaveFocus();
    // The rest stays usable while it runs.
    expect(box()).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Keep this plan on the slice' })).toBeEnabled();

    draft.release(jsonResponse(200, drafted()));
    await waitFor(() => expect(box()).toHaveValue('{\n  "sliceKey": "CLAIM-2"\n}'));
    expect(screen.getByText(MARK)).toBeVisible();
    expect(draftButton()).toHaveAttribute('aria-disabled', 'false');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(draftButton()).toHaveFocus();
    // Focus is where the person left it: on the button they pressed, not pulled into the box.
    expect(box()).not.toHaveFocus();
    // Nothing was kept: the only write was the request for a draft.
    expect(posts()).toHaveLength(1);
  });

  it('keeps the mark until the person edits the draft', async () => {
    const { user } = start((_url, init) =>
      jsonResponse(200, init?.method === 'POST' ? drafted() : page(available)),
    );
    await user.click(await screen.findByRole('button', { name: 'Draft a plan' }));
    expect(await screen.findByText(MARK)).toBeVisible();
    await user.type(box(), ' ');
    expect(screen.queryByText(MARK)).not.toBeInTheDocument();
  });

  it('drops the mark once the draft is kept, which is what checks it', async () => {
    const { user, posts } = start((url, init) => {
      if (init?.method !== 'POST') return jsonResponse(200, page(available));
      return url.endsWith('/draft') ? jsonResponse(200, drafted()) : jsonResponse(200, page(available));
    });
    await user.click(await screen.findByRole('button', { name: 'Draft a plan' }));
    await screen.findByText(MARK);
    await user.click(screen.getByRole('button', { name: 'Keep this plan on the slice' }));
    await waitFor(() => expect(screen.queryByText(MARK)).not.toBeInTheDocument());
    expect(posts()[1]).toEqual({
      url: BASE,
      body: { text: '{\n  "sliceKey": "CLAIM-2"\n}', shown: { hash: null, story: null } },
    });
  });

  it('never overwrites what a person typed without asking: a box that is not empty needs a second, explicit step', async () => {
    const { user, posts } = start((_url, init) =>
      jsonResponse(200, init?.method === 'POST' ? drafted() : page(available)),
    );
    await screen.findByRole('button', { name: 'Draft a plan' });
    await user.type(box(), 'my own notes');
    await user.click(draftButton());
    expect(screen.getByText(/This replaces what is in the box with a new draft/)).toBeVisible();
    expect(posts()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(box()).toHaveValue('my own notes');
    expect(posts()).toEqual([]);

    await user.click(draftButton());
    await user.click(screen.getByRole('button', { name: 'Yes, replace it with a draft' }));
    await waitFor(() => expect(box()).toHaveValue('{\n  "sliceKey": "CLAIM-2"\n}'));
    expect(posts()).toHaveLength(1);
  });

  it('holds a draft back when the box was changed while it ran, and lets the person choose', async () => {
    const draft = held();
    const { user } = start((_url, init) =>
      init?.method === 'POST' ? draft.response : jsonResponse(200, page(available)),
    );
    await user.click(await screen.findByRole('button', { name: 'Draft a plan' }));
    await user.type(box(), 'typed while waiting');
    draft.release(jsonResponse(200, drafted()));
    expect(await screen.findByText(/the box has changed since you asked for it/)).toBeVisible();
    expect(box()).toHaveValue('typed while waiting');
    await user.click(screen.getByRole('button', { name: 'Replace what is in the box with the draft' }));
    expect(box()).toHaveValue('{\n  "sliceKey": "CLAIM-2"\n}');
    expect(screen.getByText(MARK)).toBeVisible();
  });

  it('says every checkout is read when no task names a repo yet', async () => {
    const draft = held();
    const { user } = start((_url, init) =>
      init?.method === 'POST'
        ? draft.response
        : jsonResponse(200, page({ ...available, allCheckouts: true })),
    );
    await user.click(await screen.findByRole('button', { name: 'Draft a plan' }));
    expect(screen.getByRole('status')).toHaveTextContent(
      'reading every configured checkout, since no task names a repo yet (insurer/claims-service, insurer/ios-app)',
    );
  });

  it('shows what the draft has to say for itself, as text', async () => {
    const notice = 'This does not read as a plan yet: no JSON object was found. <img src=x onerror=alert(1)>';
    const { user } = start((_url, init) =>
      jsonResponse(
        200,
        init?.method === 'POST' ? drafted({ plan: 'prose', notices: [notice] }) : page(available),
      ),
    );
    await user.click(await screen.findByRole('button', { name: 'Draft a plan' }));
    expect(await screen.findByText(notice)).toBeVisible();
    expect(document.querySelector('img')).toBeNull();
  });

  it('gives the reason for a failure, with a retry that asks again', async () => {
    let calls = 0;
    const { user, posts } = start((_url, init) => {
      if (init?.method !== 'POST') return jsonResponse(200, page(available));
      calls += 1;
      return calls === 1
        ? jsonResponse(502, {
            error: 'draft_failed',
            reason: 'The agent did not produce a draft: the agent did not answer within the time limit.',
          })
        : jsonResponse(200, drafted());
    });
    await user.click(await screen.findByRole('button', { name: 'Draft a plan' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The agent did not produce a draft: the agent did not answer within the time limit.',
    );
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(box()).toHaveValue('{\n  "sliceKey": "CLAIM-2"\n}'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(posts()).toHaveLength(2);
  });

  it('when drafting is not available, says why once, where to set it up, and offers the context pack to copy', async () => {
    const { user, fetchMock } = start((url) =>
      url.endsWith('/context')
        ? jsonResponse(200, {
            text: '# Plan a slice\nthe pack',
            repos: [],
            notices: ['No checkouts are configured here.'],
          })
        : jsonResponse(200, page(unavailable)),
    );
    expect(await screen.findAllByText(/Drafting a plan is not set up here/)).toHaveLength(1);
    expect(screen.getByText('docs/plan-check.md')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Draft a plan' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy the context pack' }));
    expect(await screen.findByText(/Copied\. Give it to your agent/)).toBeVisible();
    expect(await navigator.clipboard.readText()).toBe('# Plan a slice\nthe pack');
    expect(screen.getByText('No checkouts are configured here.')).toBeVisible();
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toContain('/api/slices/CLAIM-2/context');
    // The box for pasting the agent's reply is still there.
    expect(box()).toBeVisible();
  });

  it('shows the context pack to select when it cannot be copied', async () => {
    const { user } = start((url) =>
      url.endsWith('/context')
        ? jsonResponse(200, { text: 'the pack', repos: [], notices: [] })
        : jsonResponse(200, page(unavailable)),
    );
    await screen.findByRole('button', { name: 'Copy the context pack' });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('denied')) },
    });
    await user.click(screen.getByRole('button', { name: 'Copy the context pack' }));
    expect(await screen.findByRole('textbox', { name: 'The context pack' })).toHaveValue('the pack');
  });

  it('offers no draft, and says nothing of drafting, while an approved plan is in force', async () => {
    const HASH = 'a'.repeat(64);
    const stored = {
      plan: {
        version: 1,
        sliceKey: 'CLAIM-2',
        approach: 'One endpoint.',
        examples: [],
        tasks: [],
        interfaces: [],
        reuses: [],
        introduces: [],
        flag: null,
        openQuestions: [],
      },
      hash: HASH,
      submittedBy: 'Demo User',
      findings: [],
      routes: [],
      approval: { hash: HASH, by: 'Demo User', current: true },
    };
    const { user } = start(() => jsonResponse(200, page(available, { plan: stored })));
    await screen.findByText('Approved by Demo User.');
    await user.click(screen.getByRole('button', { name: 'Replace with a new plan' }));
    expect(box()).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Draft a plan' })).not.toBeInTheDocument();
  });

  it('an older server that says nothing of drafting leaves the page as it was', async () => {
    start(() => jsonResponse(200, { canWrite: true, plan: null }));
    await screen.findByText('No plan has been kept on this slice yet.');
    expect(screen.queryByRole('button', { name: 'Draft a plan' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy the context pack' })).not.toBeInTheDocument();
  });
});

const HASH = 'b'.repeat(64);
const checked = (over: Record<string, unknown> = {}) => ({
  plan: {
    version: 1,
    sliceKey: 'CLAIM-2',
    approach: 'One endpoint.',
    examples: [],
    tasks: [],
    interfaces: [],
    reuses: [],
    introduces: [],
    flag: null,
    openQuestions: [],
  },
  hash: HASH,
  submittedBy: null,
  findings: [{ code: 'no_tasks', severity: 'high', message: 'The plan has no tasks.' }],
  routes: [],
  approval: null,
  ...over,
});
const failure = () =>
  jsonResponse(502, {
    error: 'draft_failed',
    reason: 'The agent did not produce a draft: the agent exited with an error.',
  });

describe('drafting a plan, after review', () => {
  it('Retry asks before it replaces what was typed since the failure, and keeps the text', async () => {
    let calls = 0;
    const { user, posts } = start((_url, init) => {
      if (init?.method !== 'POST') return jsonResponse(200, page(available));
      calls += 1;
      return calls === 1 ? failure() : jsonResponse(200, drafted());
    });
    await user.click(await screen.findByRole('button', { name: 'Draft a plan' }));
    await screen.findByRole('alert');
    await user.type(box(), 'what I wrote after it failed');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    // The same question the main button asks: nothing is sent, and nothing typed is lost.
    expect(screen.getByText(/This replaces what is in the box with a new draft/)).toBeVisible();
    expect(box()).toHaveValue('what I wrote after it failed');
    expect(posts()).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(box()).toHaveValue('what I wrote after it failed');
    expect(posts()).toHaveLength(1);
  });

  it('keeps the focus somewhere sensible when a button that was pressed goes away', async () => {
    let calls = 0;
    const second = held();
    const { user } = start((_url, init) => {
      if (init?.method !== 'POST') return jsonResponse(200, page(available));
      calls += 1;
      return calls === 1 ? failure() : calls === 2 ? jsonResponse(200, drafted()) : second.response;
    });
    await user.click(await screen.findByRole('button', { name: 'Draft a plan' }));
    await screen.findByRole('alert');
    // Retry goes away once pressed: the focus is on the button that stays.
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(draftButton()).toHaveFocus();
    await waitFor(() => expect(box()).toHaveValue('{\n  "sliceKey": "CLAIM-2"\n}'));

    // "Yes, replace it with a draft" goes away too.
    await user.click(draftButton());
    await user.click(screen.getByRole('button', { name: 'Yes, replace it with a draft' }));
    expect(draftButton()).toHaveFocus();

    // The box changes while it runs; putting the draft in takes the person to the box it went into.
    await user.type(box(), ' and more');
    second.release(jsonResponse(200, drafted({ plan: 'the second draft' })));
    const replace = await screen.findByRole('button', { name: 'Replace what is in the box with the draft' });
    // What is announced holds words only: a button inside it would be read out as part of them.
    for (const status of screen.getAllByRole('status')) {
      expect(within(status).queryByRole('button')).not.toBeInTheDocument();
    }
    expect(
      screen.getByText(/the box has changed since you asked for it/).closest('[role="status"]'),
    ).not.toBeNull();
    await user.click(replace);
    expect(box()).toHaveValue('the second draft');
    expect(box()).toHaveFocus();
  });

  it('says so when a draft comes back after the person kept a plan, and puts it nowhere', async () => {
    const draft = held();
    const { user } = start((url, init) => {
      if (init?.method !== 'POST') return jsonResponse(200, page(available));
      if (url === `${BASE}/draft`) return draft.response;
      return jsonResponse(200, page(available, { plan: checked({ submittedBy: 'Demo User' }) }));
    });
    await user.click(await screen.findByRole('button', { name: 'Draft a plan' }));
    await user.type(box(), 'my own plan');
    await user.click(screen.getByRole('button', { name: 'Keep this plan on the slice' }));
    await screen.findByText('One endpoint.');
    draft.release(jsonResponse(200, drafted({ plan: 'a late draft' })));
    expect(
      await screen.findByText(
        /A draft from claude-code came back after you kept a plan on the slice\. It was put nowhere/,
      ),
    ).toBeVisible();
    expect(screen.queryByDisplayValue('a late draft')).not.toBeInTheDocument();
  });

  it('says before the press that every configured checkout will be read when no task names a repo', async () => {
    start(() => jsonResponse(200, page({ ...available, allCheckouts: true })));
    await screen.findByRole('button', { name: 'Draft a plan' });
    expect(
      screen.getByText(
        /No task on this slice names a repo yet, so the agent is given every configured checkout: insurer\/claims-service, insurer\/ios-app\./,
      ),
    ).toBeVisible();
  });

  it('says "read-only" of the preset only, no more than is known, and that a written-out command is vouched for', async () => {
    start(() => jsonResponse(200, page(available)));
    await screen.findByRole('button', { name: 'Draft a plan' });
    const said = screen.getByText(/three read-only tools/);
    expect(said).toHaveTextContent('not proven');
    expect(said).toHaveTextContent('read the draft before you keep it');
    expect(said).not.toHaveTextContent('and nothing else');
  });

  it('for a command written out in the config, says who vouches that it only reads', async () => {
    start(() => jsonResponse(200, page({ ...available, agent: 'my-agent', readOnlyBy: 'config' })));
    await screen.findByRole('button', { name: 'Draft a plan' });
    expect(screen.getByText(/whoever wrote the config vouches that it only reads/)).toBeVisible();
    expect(screen.queryByText(/read-only/)).not.toBeInTheDocument();
  });
});

describe('the plan section where writing to the tracker is off', () => {
  it('with drafting available: the box, Draft a plan and the check are there, and only keeping is not', async () => {
    const { user, posts } = start((url, init) => {
      if (init?.method !== 'POST') return jsonResponse(200, page(available, { canWrite: false }));
      if (url === `${BASE}/draft`) return jsonResponse(200, drafted());
      if (url === `${BASE}/check`)
        return jsonResponse(200, { notices: ['Left out: extra.'], plan: checked() });
      throw new Error(`unexpected write to ${url}`);
    });
    await user.click(await screen.findByRole('button', { name: 'Draft a plan' }));
    await waitFor(() => expect(box()).toHaveValue('{\n  "sliceKey": "CLAIM-2"\n}'));
    expect(screen.getByText(MARK)).toBeVisible();
    // Where Keep would be, the page says why it is not.
    expect(screen.queryByRole('button', { name: /Keep this plan/ })).not.toBeInTheDocument();
    expect(
      screen.getByText(/Writing to the tracker is switched off here, so a plan cannot be kept on the slice/),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Check this plan' }));
    expect(await screen.findByText(/The plan has no tasks\./)).toBeVisible();
    expect(screen.getByText(/Checked, not kept/)).toBeVisible();
    expect(screen.getByText('Left out: extra.')).toBeVisible();
    // Checking is what ends the draft's mark.
    expect(screen.queryByText(MARK)).not.toBeInTheDocument();
    expect(posts().map((post) => post.url)).toEqual([`${BASE}/draft`, `${BASE}/check`]);
    expect(posts()[1]?.body).toEqual({ text: '{\n  "sliceKey": "CLAIM-2"\n}' });
    // An edit means what was checked is no longer what is in the box.
    await user.type(box(), ' ');
    expect(screen.queryByText(/Checked, not kept/)).not.toBeInTheDocument();
  });

  it('with drafting not available: the reason, the context pack and the check, and the box they speak of', async () => {
    const { user } = start((url, init) => {
      if (url.endsWith('/context')) return jsonResponse(200, { text: 'the pack', repos: [], notices: [] });
      if (init?.method === 'POST' && url === `${BASE}/check`) {
        return jsonResponse(400, { error: 'bad_plan', reason: 'no JSON object was found in it' });
      }
      return jsonResponse(200, page(unavailable, { canWrite: false }));
    });
    expect(await screen.findAllByText(/Drafting a plan is not set up here/)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Copy the context pack' })).toBeVisible();
    expect(box()).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Draft a plan' })).not.toBeInTheDocument();
    await user.type(box(), 'not a plan');
    await user.click(screen.getByRole('button', { name: 'Check this plan' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That is not a plan: no JSON object was found in it',
    );
  });

  it('never speaks of a box that is not on the page', async () => {
    // A plan is kept and the box is closed: with writes on or off, nothing says "paste it here".
    for (const canWrite of [true, false]) {
      const { user } = start(() =>
        jsonResponse(200, page(unavailable, { canWrite, plan: checked({ submittedBy: 'Demo User' }) })),
      );
      await screen.findByText('One endpoint.');
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(screen.queryByText(/paste its reply/)).not.toBeInTheDocument();
      expect(screen.queryByText(/in the box/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Copy the context pack' })).not.toBeInTheDocument();
      // Opening the box brings what speaks of it.
      await user.click(
        screen.getByRole('button', { name: canWrite ? 'Replace with a new plan' : 'Check another plan' }),
      );
      expect(box()).toBeVisible();
      expect(screen.getByText(/paste its reply in the box below/)).toBeVisible();
      document.body.innerHTML = '';
    }
  });

  it('says what cannot be done to a kept plan, without mention of a box', async () => {
    start(() =>
      jsonResponse(200, page(available, { canWrite: false, plan: checked({ submittedBy: 'Demo User' }) })),
    );
    await screen.findByText('One endpoint.');
    expect(
      screen.getByText(
        'Writing to the tracker is switched off here, so this plan cannot be approved or replaced from this page.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Draft or check another plan' })).toBeVisible();
  });
});

describe('the gate log beside a draft', () => {
  it('is read again after a draft, so its line is there without loading the page again', async () => {
    const fetchMock = mockFetch();
    let logs = 0;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/gate-log')) {
        logs += 1;
        return jsonResponse(200, {
          entries:
            logs === 1
              ? []
              : [
                  {
                    at: '2026-11-24T09:05:00.000Z',
                    by: 'Demo User',
                    what: 'Plan drafted by claude-code, at the request of Demo User',
                  },
                ],
        });
      }
      if (url.endsWith('/pull-requests')) {
        return jsonResponse(200, { configured: false, pullRequests: [], notes: [] });
      }
      if (url.endsWith('/plan/draft')) return jsonResponse(200, drafted());
      if (url.endsWith('/plan')) return jsonResponse(200, page(available));
      return jsonResponse(200, init?.method === 'POST' ? {} : sliceDetail);
    });
    const user = userEvent.setup();
    render(
      <ModulesContext.Provider value={{ plan: true, review: false, boardSummary: false }}>
        <MemoryRouter initialEntries={['/slices/CLAIM-1']}>
          <Routes>
            <Route path="/slices/:key" element={<SlicePage />} />
          </Routes>
        </MemoryRouter>
      </ModulesContext.Provider>,
    );
    expect(await screen.findByText('Nothing has been recorded for this slice yet.')).toBeVisible();
    await user.click(await screen.findByRole('button', { name: 'Draft a plan' }));
    expect(await screen.findByText('Plan drafted by claude-code, at the request of Demo User')).toBeVisible();
    expect(logs).toBe(2);
  });
});

describe('drafting a plan on the server', () => {
  const onServer = {
    available: true,
    agent: 'anthropic drafter-1',
    repos: ['acme/claims-service', 'acme/ios-app'],
    allCheckouts: false,
    reason: null,
    readOnlyBy: null,
    server: {
      modelHost: 'api.model.example',
      listedOnly: false,
      leftToday: 3,
      repos: [
        {
          name: 'acme/claims-service',
          from: 'git.example.com/acme/claims-service',
          ref: null,
          fetchedAt: null,
        },
        {
          name: 'acme/ios-app',
          from: 'git.example.com/acme/ios-app',
          ref: 'release',
          fetchedAt: '2026-11-24T09:15:30.000Z',
        },
      ],
    },
  };

  it('says before the press which repos are read, where their contents are sent, and how fresh each copy is', async () => {
    start(() => jsonResponse(200, page(onServer)));
    await screen.findByRole('button', { name: 'Draft a plan' });
    expect(
      screen.getByText(
        /the file contents the model \(anthropic drafter-1\) asks for are sent to api\.model\.example/,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/runs on this machine/)).not.toBeInTheDocument();
    expect(
      screen.getByText(/You can have 3 more plans drafted today; the count starts again at 00:00 UTC\./),
    ).toBeInTheDocument();
    const repos = within(screen.getByRole('list', { name: 'Repos the server will read' })).getAllByRole(
      'listitem',
    );
    expect(repos.map((item) => item.textContent)).toEqual([
      'acme/claims-service (from git.example.com/acme/claims-service): the server has no copy yet, and will clone it first',
      "acme/ios-app (from git.example.com/acme/ios-app, at release): the server's copy was last fetched 2026-11-24 09:15 UTC, and is fetched again first if that is more than a few minutes ago",
    ]);
  });

  it('says while it runs that the server is reading and where contents go, and shows a failure in the server’s fixed words', async () => {
    const draft = held();
    const { user } = start((url, init) =>
      init?.method === 'POST' && url === `${BASE}/draft` ? draft.response : jsonResponse(200, page(onServer)),
    );
    await user.click(await screen.findByRole('button', { name: 'Draft a plan' }));
    expect(
      await screen.findByText(
        'Drafting with anthropic drafter-1: the server is reading acme/claims-service, acme/ios-app, and sending what the model asks to read to api.model.example. This can take a few minutes.',
      ),
    ).toBeInTheDocument();
    draft.release(
      jsonResponse(502, {
        error: 'server_draft_model_failed',
        reason: 'The model did not produce a draft: the model API is failing or busy.',
      }),
    );
    expect(
      await screen.findByText('The model did not produce a draft: the model API is failing or busy.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('says why when it cannot draft, and still offers the context pack', async () => {
    start(() =>
      jsonResponse(
        200,
        page({
          ...onServer,
          available: false,
          repos: [],
          reason: 'No model has been chosen to draft plans. Ask an admin to set it on the Settings page.',
          server: { modelHost: null, listedOnly: false, repos: [] },
        }),
      ),
    );
    expect(await screen.findByText(/No model has been chosen to draft plans\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy the context pack' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Draft a plan' })).not.toBeInTheDocument();
  });
});
