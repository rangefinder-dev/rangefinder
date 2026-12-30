import { MERGE_REFUSALS, type MergePreview } from '@rangefinder-dev/core/model';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MergeControl } from './MergeControl';
import { GithubSignInContext } from './moves';
import { jsonResponse } from './test/fixtures';

const HEAD = 'a'.repeat(40);
const PATH = '/api/pr-merge/insurer/claims-service/42';

const preview = (over: Partial<MergePreview> = {}): MergePreview => ({
  enabled: true,
  connected: true,
  method: 'squash',
  pullRequest: {
    repo: 'insurer/claims-service',
    number: 42,
    title: 'CLAIM-12 Backend change',
    baseRef: 'main',
    headSha: HEAD,
    state: 'open',
    draft: false,
  },
  checks: { known: true, passed: 3, failed: 0, pending: 1 },
  gates: ['The build is green: yes. All checks passed.', 'Every finding has an answer: no. 2 have none.'],
  cannotNow: null,
  ...over,
});

function mock(read: unknown, write?: () => Response) {
  const sent: Array<{ method: string; path: string; body: unknown }> = [];
  globalThis.fetch = vi.fn<typeof fetch>(async (input, init) => {
    const method = init?.method ?? 'GET';
    if (method === 'GET') return jsonResponse(200, read);
    sent.push({ method, path: String(input), body: JSON.parse(String(init?.body)) });
    return write ? write() : jsonResponse(500, { error: 'internal' });
  });
  return sent;
}

const show = (over: { available?: boolean; done?: string[] | null; onMerged?: (s: string[]) => void } = {}) =>
  render(
    <GithubSignInContext.Provider value={over.available ?? true}>
      <MergeControl
        address="insurer/claims-service/42"
        done={over.done ?? null}
        onMerged={over.onMerged ?? (() => undefined)}
      />
    </GithubSignInContext.Provider>,
  );

describe('the Merge control', () => {
  it('is not there where GitHub sign-in is not set up, and asks nothing', async () => {
    const sent = mock(preview());
    show({ available: false });
    expect(screen.queryByRole('button', { name: 'Merge this pull request' })).toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it('is not there when merging is off, or when the person has not connected their account', async () => {
    mock(preview({ enabled: false, connected: false, pullRequest: null }));
    const off = show();
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(screen.queryByRole('heading', { name: 'Merge' })).toBeNull();
    off.unmount();
    mock(preview({ connected: false, pullRequest: null }));
    show();
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(screen.queryByRole('heading', { name: 'Merge' })).toBeNull();
  });

  it('shows nothing it does not understand', async () => {
    mock({ surprise: true });
    show();
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    expect(screen.queryByRole('heading', { name: 'Merge' })).toBeNull();
  });

  it('asks nothing of the host until a person clicks, then shows what will merge', async () => {
    const sent = mock(preview());
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Merge this pull request' }));
    const confirm = screen.getByRole('region', { name: 'Confirm the merge' });
    expect(within(confirm).getByText(/insurer\/claims-service #42, CLAIM-12 Backend change/)).toBeTruthy();
    expect(within(confirm).getByText('main')).toBeTruthy();
    expect(within(confirm).getByText(/one squashed commit/)).toBeTruthy();
    expect(within(confirm).getByText('aaaaaaa')).toBeTruthy();
    expect(
      within(confirm).getByText('Checks on the latest commit: 3 passed, 0 failed, 1 pending.'),
    ).toBeTruthy();
    expect(within(confirm).getByText(/Every finding has an answer: no/)).toBeTruthy();
    expect(within(confirm).getByText(/they do not stop a merge/)).toBeTruthy();
    expect(within(confirm).getByText(/your own GitHub account/)).toBeTruthy();
    expect(sent).toEqual([]);
  });

  it('cancel merges nothing', async () => {
    const sent = mock(preview());
    show();
    await userEvent.click(await screen.findByRole('button', { name: 'Merge this pull request' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('region', { name: 'Confirm the merge' })).toBeNull();
    expect(sent).toEqual([]);
  });

  it('merges only the head that was shown, once, and says what was done', async () => {
    const said: string[][] = [];
    const sent = mock(preview(), () =>
      jsonResponse(200, {
        merged: true,
        sha: 'f'.repeat(40),
        message: 'Merged insurer/claims-service#42 into main.',
        notices: [],
      }),
    );
    show({ onMerged: (s) => said.push(s) });
    await userEvent.click(await screen.findByRole('button', { name: 'Merge this pull request' }));
    await userEvent.click(screen.getByRole('button', { name: 'Merge now' }));
    await waitFor(() => expect(said).toHaveLength(1));
    expect(sent).toEqual([{ method: 'POST', path: PATH, body: { headSha: HEAD } }]);
    expect(said[0]).toEqual(['Merged insurer/claims-service#42 into main.']);
  });

  it('says a refusal in the server’s fixed words and merges nothing', async () => {
    mock(preview(), () => jsonResponse(409, { error: 'blocked', message: MERGE_REFUSALS.blocked }));
    const said: string[][] = [];
    show({ onMerged: (s) => said.push(s) });
    await userEvent.click(await screen.findByRole('button', { name: 'Merge this pull request' }));
    await userEvent.click(screen.getByRole('button', { name: 'Merge now' }));
    expect((await screen.findByRole('alert')).textContent).toBe(MERGE_REFUSALS.blocked);
    expect(said).toEqual([]);
  });

  it('a draft or closed pull request can be seen but not merged, with the reason', async () => {
    const sent = mock(preview({ cannotNow: MERGE_REFUSALS.draft }));
    show();
    const button = await screen.findByRole('button', { name: 'Merge this pull request' });
    expect(screen.getByText(MERGE_REFUSALS.draft)).toBeTruthy();
    await userEvent.click(button);
    expect(screen.queryByRole('region', { name: 'Confirm the merge' })).toBeNull();
    expect(sent).toEqual([]);
  });

  it('after a merge it keeps saying what was done', async () => {
    mock(preview());
    show({ done: ['Merged insurer/claims-service#42 into main with your own GitHub account.'] });
    expect(screen.getByRole('status').textContent).toMatch(/Merged insurer\/claims-service#42/);
    expect(screen.queryByRole('button', { name: 'Merge this pull request' })).toBeNull();
  });
});
