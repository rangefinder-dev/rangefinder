import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SlicePositionWhy } from './SlicePositionWhy';
import { jsonResponse, mockFetch } from './test/fixtures';

const PATH = '/api/slices/CLAIM-2/position-why';
const WHY = 'The regulator audit is in March, and this slice is what it will look at first.';
const kept = (over: Record<string, unknown> = {}) => ({
  why: WHY,
  by: 'Ana Lima',
  at: '2026-11-25T09:00:00.000Z',
  above: 'CLAIM-20',
  orderChanged: false,
  ...over,
});
const pageOf = (over: Record<string, unknown> = {}) => ({
  canWrite: true,
  positionWhy: null,
  below: 'CLAIM-20',
  notices: [],
  ...over,
});

function start(handler: (url: string, init?: RequestInit) => Response) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  let recorded = 0;
  render(<SlicePositionWhy sliceKey="CLAIM-2" onRecorded={() => (recorded += 1)} />);
  const posts = () =>
    fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) }));
  return { fetchMock, posts, recorded: () => recorded };
}
const heading = () => screen.findByRole('heading', { level: 2, name: 'Why this position' });

describe('why a slice is where it is, on its page', () => {
  it('says when nobody has written one, and what it would be ahead of', async () => {
    const { fetchMock } = start(() => jsonResponse(200, pageOf()));
    await heading();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(PATH);
    expect(
      screen.getByText(
        'Nobody has written why this slice is where it is in the order. It is ahead of CLAIM-20 now.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('button', { name: 'Say why this is ahead of what follows' })).toBeVisible();
  });

  it('shows the whole why, who wrote it and when, and what it was ahead of then', async () => {
    start(() => jsonResponse(200, pageOf({ positionWhy: kept() })));
    await heading();
    expect(screen.getByText(WHY)).toBeVisible();
    expect(
      screen.getByText('Written by Ana Lima on 2026-11-25, when this was ahead of CLAIM-20.'),
    ).toBeVisible();
    expect(screen.queryByText(/The order has changed since/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Write another why' })).toBeVisible();
  });

  it('says so when the order has changed since it was written, and leaves the why as it is', async () => {
    start(() => jsonResponse(200, pageOf({ positionWhy: kept({ orderChanged: true }), below: 'CLAIM-7' })));
    await heading();
    expect(screen.getByText(WHY)).toBeVisible();
    expect(
      screen.getByText(
        'Written when this was ahead of CLAIM-20. The order has changed since: it is ahead of CLAIM-7 now. Nothing has changed the why. Write another if it no longer holds.',
      ),
    ).toBeVisible();
  });

  it('writing one is one act: what was typed, as one line, and nothing else', async () => {
    const { posts, recorded } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(200, pageOf({ positionWhy: kept({ why: 'It unblocks the audit.' }) }))
        : jsonResponse(200, pageOf()),
    );
    await heading();
    await userEvent.click(screen.getByRole('button', { name: 'Say why this is ahead of what follows' }));
    const field = screen.getByLabelText('Why this is ahead of what follows');
    await userEvent.type(field, 'It unblocks{enter}the audit.');
    expect(posts()).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: 'Keep this why' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({ url: PATH, body: { why: 'It unblocks the audit.' } });
    expect(await screen.findByText('It unblocks the audit.')).toBeVisible();
    expect(screen.queryByLabelText('Why this is ahead of what follows')).not.toBeInTheDocument();
    // The gate log on the page is told to read again.
    expect(recorded()).toBe(1);
  });

  it('a blank why is not sent, and a refusal is shown in the server’s words with what was typed kept', async () => {
    const { posts } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(409, { error: 'note_unreadable', reason: 'There is a note that could not be read.' })
        : jsonResponse(200, pageOf()),
    );
    await heading();
    await userEvent.click(screen.getByRole('button', { name: 'Say why this is ahead of what follows' }));
    await userEvent.click(screen.getByRole('button', { name: 'Keep this why' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Say why first.');
    expect(posts()).toHaveLength(0);
    await userEvent.type(screen.getByLabelText('Why this is ahead of what follows'), 'A reason.');
    await userEvent.click(screen.getByRole('button', { name: 'Keep this why' }));
    expect(await screen.findByText('There is a note that could not be read.')).toBeVisible();
    expect(screen.getByLabelText('Why this is ahead of what follows')).toHaveValue('A reason.');
  });

  it('with writing off it says a why cannot be kept, and offers no form; what the server has to say is shown', async () => {
    start(() => jsonResponse(200, pageOf({ canWrite: false, notices: ['A note could not be read.'] })));
    await heading();
    expect(
      screen.getByText(/Writing to the tracker is switched off here, so a why cannot be kept/),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: /why/i })).not.toBeInTheDocument();
    expect(screen.getByText('A note could not be read.')).toBeVisible();
  });

  it('shows a why as text, never as markup, and shows nothing when it cannot be read at all', async () => {
    start(() => jsonResponse(200, pageOf({ positionWhy: kept({ why: '<img src=x onerror=alert(1)>' }) })));
    await heading();
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeVisible();
    expect(document.querySelector('img')).toBeNull();
  });

  it('lists the earlier whys under the current one, each with who, when and what it was ahead of', async () => {
    const earlier = [
      {
        why: 'It was promised to the pilot group.',
        by: 'Ben',
        at: '2026-11-20T09:00:00.000Z',
        above: 'CLAIM-7',
      },
      { why: 'The first reason.', by: 'Ana Lima', at: '2026-11-18T09:00:00.000Z', above: null },
    ];
    start(() => jsonResponse(200, pageOf({ positionWhy: kept({ earlier }) })));
    await heading();
    const list = screen.getByRole('list', { name: 'Earlier whys' });
    const rows = Array.from(list.querySelectorAll('li')).map((row) => row.textContent);
    expect(rows).toEqual([
      'It was promised to the pilot group. Written by Ben on 2026-11-20, when this was ahead of CLAIM-7.',
      'The first reason. Written by Ana Lima on 2026-11-18, when nothing was below it.',
    ]);
  });

  it('shows no such list when there is no earlier why', async () => {
    start(() => jsonResponse(200, pageOf({ positionWhy: kept() })));
    await heading();
    expect(screen.queryByRole('list', { name: 'Earlier whys' })).not.toBeInTheDocument();
  });
});
