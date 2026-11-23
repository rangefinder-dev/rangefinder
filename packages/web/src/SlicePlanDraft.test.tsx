import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ModulesContext } from './modules';
import { SlicePlan } from './SlicePlan';
import { jsonResponse, mockFetch } from './test/fixtures';

const BASE = '/api/slices/CLAIM-2/plan';
const available = {
  available: true,
  agent: 'claude-code',
  repos: ['insurer/claims-service', 'insurer/ios-app'],
  allCheckouts: false,
  reason: null,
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
    expect(posts()[1]).toEqual({ url: BASE, body: { text: '{\n  "sliceKey": "CLAIM-2"\n}' } });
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
