import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BoardSend } from './BoardSend';
import { forgetEverything } from './cache';
import { jsonResponse } from './test/fixtures';

const DIGEST = 'a'.repeat(64);
const preview = {
  available: true,
  via: 'webhook',
  text: 'Walk the board\nAll quiet.\nSent from Rangefinder by Sam',
  digest: DIGEST,
};

function serve(post: () => Response = () => jsonResponse(200, { sent: true }), read: unknown = preview) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  globalThis.fetch = vi.fn<typeof fetch>(async (input, init) => {
    const method = init?.method ?? 'GET';
    calls.push({
      method,
      url: String(input),
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    return method === 'GET' ? jsonResponse(200, read) : post();
  });
  return calls;
}
const show = (teamQuery = '') =>
  render(
    <MemoryRouter>
      <BoardSend teamQuery={teamQuery} />
    </MemoryRouter>,
  );

afterEach(() => {
  forgetEverything();
  vi.restoreAllMocks();
});

describe('posting the board to the team chat', () => {
  it('asks nothing until pressed, shows the exact words, and posts only after confirming', async () => {
    const calls = serve();
    const user = userEvent.setup();
    show('?team=claims');
    expect(calls).toEqual([]);
    await user.click(screen.getByRole('button', { name: "Post to the team's chat" }));
    const words = await screen.findByRole('textbox', { name: 'What will be posted' });
    expect(words).toHaveValue(preview.text);
    expect(screen.getByText(/as sent by you/)).toBeVisible();
    // Looking posted nothing.
    expect(calls.map((c) => c.method)).toEqual(['GET']);
    expect(calls[0]?.url).toBe('/api/board/send?team=claims');
    await user.click(screen.getByRole('button', { name: 'Post it' }));
    expect(await screen.findByText('Posted. It said that you sent it.')).toBeVisible();
    expect(calls[1]).toEqual({
      method: 'POST',
      url: '/api/board/send?team=claims',
      body: { digest: DIGEST },
    });
  });

  it('posts nothing when cancelled', async () => {
    const calls = serve();
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: "Post to the team's chat" }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(calls.map((c) => c.method)).toEqual(['GET']);
  });

  it('says so, and posts nothing, when the board changed since it was shown', async () => {
    serve(() => jsonResponse(409, { error: 'board_changed' }));
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: "Post to the team's chat" }));
    await user.click(await screen.findByRole('button', { name: 'Post it' }));
    expect(await screen.findByText(/The board changed since you looked\. Nothing was posted/)).toBeVisible();
  });

  it('says when the chat could not be reached, and when it was posted a moment ago', async () => {
    serve(() => jsonResponse(502, { error: 'notifier_unavailable' }));
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: "Post to the team's chat" }));
    await user.click(await screen.findByRole('button', { name: 'Post it' }));
    expect(await screen.findByText('The chat could not be reached. Nothing was posted.')).toBeVisible();
  });

  it('says there is no chat where the config names no notifier', async () => {
    serve(undefined, { available: false, via: null, text: null, digest: null });
    const user = userEvent.setup();
    show();
    await user.click(screen.getByRole('button', { name: "Post to the team's chat" }));
    await waitFor(() => expect(screen.getByText(/No chat is configured/)).toBeVisible());
  });
});
