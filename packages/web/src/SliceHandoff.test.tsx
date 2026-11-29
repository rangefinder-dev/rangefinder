import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { HandoffEnabledContext } from './handoff-enabled';
import { SliceHandoff } from './SliceHandoff';
import { jsonResponse, mockFetch } from './test/fixtures';

const BASE = '/api/slices/CLAIM-2/handoff';
const TASKS = [
  { key: 'CLAIM-11', title: 'Claim status endpoint', repo: 'insurer/claims-service' },
  { key: 'CLAIM-12', title: 'Status screen', repo: 'insurer/ios-app' },
];

const view = (over: Record<string, unknown> = {}) => ({
  key: 'CLAIM-2',
  kind: 'slice',
  enabled: true,
  available: true,
  reason: null,
  mode: 'run',
  agent: 'claude-code',
  repo: 'insurer/claims-service',
  branch: 'rf/CLAIM-2-see-the-status',
  gates: [],
  startAnotherNeeded: false,
  lines: [],
  olderLines: 0,
  unreadable: null,
  result: null,
  notes: [],
  ...over,
});

const result = (over: Record<string, unknown> = {}) => ({
  state: 'finished',
  mode: 'run',
  preset: 'claude-code',
  branch: 'rf/CLAIM-2-see-the-status',
  worktree: '/cache/rangefinder/handoff/claims/rf__CLAIM-2-see-the-status',
  baseBranch: null,
  baseCommit: 'abc1234def',
  packFile: null,
  pack: null,
  said: 'Added NOTES.md. <script>alert(1)</script>',
  failed: null,
  commitCount: 1,
  commits: [{ sha: 'a1b2c3d', subject: 'Add the notes' }],
  diffStat: ' NOTES.md | 1 +',
  uncommitted: [],
  uncommittedCount: 0,
  commands: [
    "cd '/cache/x' && git push -u origin 'rf/CLAIM-2-see-the-status'",
    "cd '/cache/x' && gh pr create --head 'rf/CLAIM-2-see-the-status' --title 'CLAIM-2: See the status' --body 'b'",
  ],
  ...over,
});

function start(handler: (url: string, init?: RequestInit) => Response, on = true) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  render(
    <HandoffEnabledContext.Provider value={on}>
      <SliceHandoff sliceKey="CLAIM-2" tasks={TASKS} />
    </HandoffEnabledContext.Provider>,
  );
  const posts = () =>
    fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) }));
  const urls = () => fetchMock.mock.calls.map((c) => String(c[0]));
  return { posts, urls };
}

describe('Hand to agent', () => {
  it('shows nothing where hand-off is not switched on', async () => {
    const { urls } = start(() => jsonResponse(200, view({ enabled: false, available: false })));
    await waitFor(() => expect(urls()).toContain(BASE));
    expect(screen.queryByRole('heading', { name: 'Hand to agent' })).toBeNull();
  });

  it('asks the server nothing where the app was not told hand-off is on', async () => {
    const { urls } = start(() => jsonResponse(200, view()), false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(urls()).toEqual([]);
    expect(screen.queryByRole('heading', { name: 'Hand to agent' })).toBeNull();
  });

  it('says what will happen, hands off on the press, and shows the result with copy-ready commands and no HTML from the agent', async () => {
    const { posts } = start((_url, init) =>
      init?.method === 'POST' ? jsonResponse(200, view({ result: result() })) : jsonResponse(200, view()),
    );
    expect(await screen.findByRole('heading', { name: 'Hand to agent' })).toBeVisible();
    expect(screen.getByText(/never pushes, opens a pull request, moves a ticket or merges/i)).toBeVisible();
    expect(screen.getByText(/rf\/CLAIM-2-see-the-status/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Hand to agent' }));
    expect(await screen.findByText('Add the notes', { exact: false })).toBeVisible();
    expect(posts()).toEqual([{ url: BASE, body: {} }]);
    const commands = screen.getAllByTestId('handoff-command').map((one) => one.textContent);
    expect(commands[0]).toMatch(/git push -u origin 'rf\/CLAIM-2-see-the-status'/);
    expect(commands[1]).toMatch(/gh pr create .*CLAIM-2: See the status/);
    expect(screen.getByText(/Rangefinder runs none of these/)).toBeVisible();
    // What the agent said is text, never markup.
    expect(document.querySelector('script')).toBeNull();
    expect(screen.getByText(/<script>alert\(1\)<\/script>/)).toBeVisible();
  });

  it('asks for the comment the gate wants, will not send without it, and sends it whole', async () => {
    const { posts } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(200, view({ result: result() }))
        : jsonResponse(
            200,
            view({
              gates: [
                {
                  id: 'handoff-unready',
                  name: 'Hand-off before ready',
                  reason: 'This slice has no specification.',
                },
              ],
            }),
          ),
    );
    expect(await screen.findByText(/This slice has no specification\./)).toBeVisible();
    const button = screen.getByRole('button', { name: 'Hand to agent' });
    expect(button).toBeDisabled();
    await userEvent.type(
      screen.getByRole('textbox', { name: /why you are handing it off anyway/i }),
      'Spiking it.',
    );
    expect(button).toBeEnabled();
    await userEvent.click(button);
    await waitFor(() => expect(posts()).toEqual([{ url: BASE, body: { comment: 'Spiking it.' } }]));
  });

  it('needs the tick, in words, when one was started a moment ago and not ended', async () => {
    const { posts } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(200, view({ result: result() }))
        : jsonResponse(200, view({ startAnotherNeeded: true })),
    );
    const button = await screen.findByRole('button', { name: 'Hand to agent' });
    expect(button).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: /start another anyway/i }));
    expect(screen.getByText(/started a short while ago and is not recorded as ended/i)).toBeVisible();
    await userEvent.click(button);
    await waitFor(() => expect(posts()).toEqual([{ url: BASE, body: { startAnother: true } }]));
  });

  it('says why when it cannot start, and offers nothing to press', async () => {
    start(() =>
      jsonResponse(200, view({ available: false, reason: 'The repo is not listed in handoff.repos.' })),
    );
    expect(await screen.findByText('The repo is not listed in handoff.repos.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Hand to agent' })).toBeNull();
  });

  it('shows the pack of a paste hand-off, with the file it was written to', async () => {
    start(() =>
      jsonResponse(
        200,
        view({
          mode: 'paste',
          result: result({
            state: 'started',
            mode: 'paste',
            preset: 'paste',
            said: null,
            commits: [],
            commitCount: 0,
            diffStat: '',
            pack: 'You are handed the work named below.\n<<<DATA hand-off>>>',
            packFile: '/cache/x.pack.md',
          }),
        }),
      ),
    );
    expect(await screen.findByText(/\/cache\/x\.pack\.md/)).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'The pack' })).toHaveValue(
      'You are handed the work named below.\n<<<DATA hand-off>>>',
    );
  });

  it('discards only on a second press, and then says so', async () => {
    const { posts } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(200, view({ result: null, lines: [] }))
        : jsonResponse(200, view({ result: result() })),
    );
    const first = await screen.findByRole('button', { name: 'Discard the worktree and branch' });
    await userEvent.click(first);
    expect(posts()).toEqual([]);
    expect(screen.getByText(/removes the worktree and the branch/i)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Yes, discard them' }));
    await waitFor(() => expect(posts()).toEqual([{ url: `${BASE}/discard`, body: {} }]));
  });

  it('for a task: asks about that task, and lists the pull requests that mention its key', async () => {
    const { urls } = start((url) => {
      if (url.includes('/pull-requests')) {
        return jsonResponse(200, {
          configured: true,
          pullRequests: [
            {
              repo: 'insurer/claims-service',
              number: 7,
              title: 'CLAIM-11 status endpoint',
              state: 'open',
              draft: false,
              url: null,
              updatedAt: '2026-11-28T10:00:00.000Z',
              mentions: ['CLAIM-11'],
            },
            {
              repo: 'insurer/ios-app',
              number: 8,
              title: 'Other',
              state: 'open',
              draft: false,
              url: null,
              updatedAt: '2026-11-28T10:00:00.000Z',
              mentions: ['CLAIM-12'],
            },
          ],
          notes: [],
          reviewTotals: null,
        });
      }
      return jsonResponse(
        200,
        view({
          key: url.includes('task=CLAIM-11') ? 'CLAIM-11' : 'CLAIM-2',
          kind: url.includes('task=') ? 'task' : 'slice',
        }),
      );
    });
    await screen.findByRole('heading', { name: 'Hand to agent' });
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'What to hand off' }), 'CLAIM-11');
    await waitFor(() => expect(urls()).toContain(`${BASE}?task=CLAIM-11`));
    const prs = await screen.findByRole('list', { name: 'Pull requests that mention CLAIM-11' });
    expect(within(prs).getByText(/insurer\/claims-service #7/)).toBeVisible();
    expect(within(prs).queryByText(/#8/)).toBeNull();
  });
});
