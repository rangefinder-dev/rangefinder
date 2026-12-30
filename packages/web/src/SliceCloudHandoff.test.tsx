import { CAPTURED_PROOF } from '@rangefinder-dev/core/model';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { CloudHandoffEnabledContext } from './cloud-handoff-enabled';
import { SliceCloudHandoff } from './SliceCloudHandoff';
import { jsonResponse, mockFetch } from './test/fixtures';

const BASE = '/api/slices/CLAIM-2/cloud-handoff';
const SESSION = 'sess_1';

const run = (over: Record<string, unknown> = {}) => ({
  session: SESSION,
  state: 'pushed',
  words: 'The run ended and cloud-agents pushed the branch and opened a draft pull request.',
  runStatus: 'IDLE',
  branch: 'rf/CLAIM-2-see-the-status',
  pushed: true,
  commitsAhead: 3,
  pullRequest: { number: 7, url: 'https://github.com/acme/claims/pull/7', draft: true },
  pushCode: null,
  ledger: null,
  capture: { chain: 'verified', words: 'The capture chain checks out.', eventsChecked: 4, truncated: false },
  proof: CAPTURED_PROOF,
  recorded: true,
  recordable: false,
  ...over,
});

const view = (over: Record<string, unknown> = {}) => ({
  key: 'CLAIM-2',
  kind: 'slice',
  enabled: true,
  available: true,
  reason: null,
  repo: 'insurer/claims-service',
  branch: 'rf/CLAIM-2-see-the-status',
  gates: [],
  startAnotherNeeded: false,
  lines: [],
  olderLines: 0,
  unreadable: null,
  run: null,
  problem: null,
  notes: [],
  ...over,
});

function start(handler: (url: string, init?: RequestInit) => Response, on = true) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  render(
    <CloudHandoffEnabledContext.Provider value={on}>
      <SliceCloudHandoff sliceKey="CLAIM-2" tasks={[]} />
    </CloudHandoffEnabledContext.Provider>,
  );
  const posts = () =>
    fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) }));
  const urls = () => fetchMock.mock.calls.map((c) => String(c[0]));
  return { posts, urls };
}

describe('Hand to the cloud', () => {
  it('asks the server nothing where the app was not told cloud hand-off is on', async () => {
    const { urls } = start(() => jsonResponse(200, view()), false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(urls()).toEqual([]);
    expect(screen.queryByRole('heading', { name: 'Hand to the cloud' })).toBeNull();
  });

  it('shows nothing where the server says it is not enabled', async () => {
    const { urls } = start(() => jsonResponse(200, view({ enabled: false, available: false })));
    await waitFor(() => expect(urls()).toContain(BASE));
    expect(screen.queryByRole('heading', { name: 'Hand to the cloud' })).toBeNull();
  });

  it('says who does what, sends on the press, and shows the run with the proof as captured, never verified', async () => {
    const { posts } = start((_url, init) =>
      init?.method === 'POST' ? jsonResponse(200, view({ run: run() })) : jsonResponse(200, view()),
    );
    expect(await screen.findByRole('heading', { name: 'Hand to the cloud' })).toBeVisible();
    expect(screen.getByText(/never pushes, opens a pull request, moves a ticket or merges/i)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Hand to the cloud' }));
    expect(await screen.findByTestId('cloud-state')).toHaveTextContent(/pushed the branch/);
    expect(posts()).toEqual([{ url: BASE, body: {} }]);
    const proof = screen.getByTestId('cloud-proof');
    expect(proof).toHaveTextContent(/captured by the runner/i);
    expect(proof.textContent).not.toMatch(/\bverified\b/i);
    const link = screen.getByRole('link', { name: '#7' });
    expect(link).toHaveAttribute('href', 'https://github.com/acme/claims/pull/7');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('checks on the run when asked, posting to the check route', async () => {
    const { posts } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(
            200,
            view({ run: run({ state: 'in_progress', words: 'Still going.', pullRequest: null }) }),
          )
        : jsonResponse(200, view({ run: run({ state: 'unknown', words: 'Not known.', pullRequest: null }) })),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Check on the run' }));
    expect(await screen.findByText('Still going.')).toBeVisible();
    expect(posts()).toEqual([{ url: `${BASE}/check`, body: {} }]);
  });

  it('says a refusal in the server’s own words, and a problem cloud-agents gave as a state', async () => {
    start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(502, {
            error: 'cloud_token_expired',
            reason: 'The hand-off token has expired. Mint a new one.',
          })
        : jsonResponse(
            200,
            view({ problem: { code: 'frozen', words: 'This organisation is frozen in cloud-agents.' } }),
          ),
    );
    expect(await screen.findByTestId('cloud-problem')).toHaveTextContent(/frozen/);
    await userEvent.click(screen.getByRole('button', { name: 'Hand to the cloud' }));
    expect(await screen.findByText(/token has expired/)).toBeVisible();
  });

  it('asks for the gate comment and will not send without it', async () => {
    const { posts } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(200, view({ run: run() }))
        : jsonResponse(
            200,
            view({
              gates: [
                { id: 'ready', name: 'Hand-off before ready', reason: 'This slice has no specification.' },
              ],
            }),
          ),
    );
    const button = await screen.findByRole('button', { name: 'Hand to the cloud' });
    expect(button).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/anyway/i), 'Needed now');
    await userEvent.click(button);
    await waitFor(() => expect(posts()).toEqual([{ url: BASE, body: { comment: 'Needed now' } }]));
  });

  it('shows a space that waits for its plan as a plain state with a link, not an error, and a button to check on it', async () => {
    const space = {
      state: 'planning',
      words: 'Waiting for plan approval in cloud-agents. The plan is saved there as a draft.',
      id: 'abc-123',
      name: 'CLAIM-2',
      url: 'https://agents.example/spaces/abc-123',
      planSaved: true,
      planVersion: '1',
      planHash: 'a'.repeat(64),
      planChanged: false,
      planApproved: false,
      plannerDraftOn: false,
    };
    const { posts } = start((_url, init) =>
      init?.method === 'POST' ? jsonResponse(200, view({ space })) : jsonResponse(200, view({ space })),
    );
    expect(await screen.findByTestId('cloud-space-state')).toHaveTextContent(
      'Waiting for plan approval in cloud-agents',
    );
    expect(screen.getByRole('link', { name: 'Open the space in cloud-agents' })).toHaveAttribute(
      'href',
      'https://agents.example/spaces/abc-123',
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('cloud-space-plan')).toHaveTextContent(/draft 1/);
    expect(screen.getByTestId('cloud-space-plan')).toHaveTextContent(/Rangefinder cannot/);
    // There is no button that approves anything: only one that reads.
    expect(screen.queryByRole('button', { name: /approve/i })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Check on the space' }));
    await waitFor(() => expect(posts()).toEqual([{ url: `${BASE}/check`, body: {} }]));
  });

  it('says so when the approved plan has changed since it was saved, and shows nothing of a space where there is none', async () => {
    start(() =>
      jsonResponse(
        200,
        view({
          space: {
            state: 'active',
            words: 'The plan is approved in cloud-agents. Task sessions are taken.',
            id: 'abc-123',
            name: 'CLAIM-2',
            url: null,
            planSaved: true,
            planVersion: '2',
            planHash: 'b'.repeat(64),
            planChanged: true,
            planApproved: true,
            plannerDraftOn: false,
          },
        }),
      ),
    );
    expect(await screen.findByTestId('cloud-space-plan')).toHaveTextContent(/has changed since/);
    expect(screen.queryByRole('link', { name: 'Open the space in cloud-agents' })).toBeNull();
  });

  it('shows no space section where spaces are not on', async () => {
    start(() => jsonResponse(200, view()));
    await screen.findByRole('heading', { name: 'Hand to the cloud' });
    expect(screen.queryByTestId('cloud-space-state')).toBeNull();
  });
});
