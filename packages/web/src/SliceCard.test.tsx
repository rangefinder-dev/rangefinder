import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SliceCard } from './SliceCard';
import { jsonResponse, mockFetch } from './test/fixtures';

const PATH = '/api/slices/CLAIM-2/card';
const kept = (over: Record<string, unknown> = {}) => ({
  tier: 'must-have',
  tierWhy: 'The pilot cannot start without it.',
  neededBy: { name: 'Pilot start', date: '2027-03-01' },
  size: 'too-big',
  deferred: [{ what: 'Photos over 10 MB', to: 'CLAIM-9' }],
  by: 'Ana Lima',
  at: '2026-11-25T09:00:00.000Z',
  earlier: [],
  ...over,
});
const pageOf = (over: Record<string, unknown> = {}) => ({
  canWrite: true,
  card: null,
  neededBySaid: null,
  notices: [],
  ...over,
});

function start(handler: (url: string, init?: RequestInit) => Response) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  let recorded = 0;
  render(<SliceCard sliceKey="CLAIM-2" onRecorded={() => (recorded += 1)} />);
  const posts = () =>
    fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) }));
  return { fetchMock, posts, recorded: () => recorded };
}
const heading = () => screen.findByRole('heading', { level: 2, name: 'Slice card' });

describe('the slice card, on the slice’s page', () => {
  it('says when nothing is written, and offers to write it', async () => {
    const { fetchMock } = start(() => jsonResponse(200, pageOf()));
    await heading();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(PATH);
    expect(screen.getByText('Nobody has said this slice’s tier, needed-by point or size yet.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Write the slice card' })).toBeVisible();
  });

  it('says a slice is held to the date of its release, and points out a card date earlier than it', async () => {
    start(() =>
      jsonResponse(
        200,
        pageOf({
          card: kept({ neededBy: { name: 'Pilot start', date: '2026-12-01' } }),
          neededByRelease: { release: 'REL-1', name: 'Claims pilot', date: '2026-12-15' },
          neededByException:
            'Earlier than its release: the date on the card is 1 Dec; the release is 15 Dec.',
        }),
      ),
    );
    await heading();
    expect(
      screen.getByText(/Held to the date of its release, Claims pilot: needed by 15 Dec 2026/),
    ).toBeVisible();
    expect(screen.getByText(/^Earlier than its release/)).toBeVisible();
  });

  it('shows the tier with its why, the needed-by point, the size, what was deferred and who wrote it', async () => {
    start(() =>
      jsonResponse(
        200,
        pageOf({
          card: kept({
            earlier: [{ tier: 'fast-follow', by: 'Tom Okafor', at: '2026-11-20T09:00:00.000Z' }],
          }),
          neededBySaid:
            'at risk: needed by 1 Mar for Pilot start; likely by 21 Feb, safely by 14 Mar (the claims team’s forecast)',
        }),
      ),
    );
    await heading();
    expect(screen.getByText('Must have: The pilot cannot start without it.')).toBeVisible();
    expect(screen.getByText('Needed by 1 Mar 2027: Pilot start')).toBeVisible();
    expect(
      screen.getByText(
        'Too big. A slice that is too big is sliced again, and what is deferred is written down.',
      ),
    ).toBeVisible();
    expect(screen.getByText('Photos over 10 MB. Went to: CLAIM-9')).toBeVisible();
    expect(screen.getByText('Written by Ana Lima on 2026-11-25.')).toBeVisible();
    expect(
      screen.getByText(
        'At risk: needed by 1 Mar for Pilot start; likely by 21 Feb, safely by 14 Mar (the claims team’s forecast).',
      ),
    ).toBeVisible();
    expect(screen.getByText('Fast follow.', { exact: false })).toBeVisible();
  });

  it('a must-have with no why says "no reason given", and asks for one without stopping anything', async () => {
    start(() => jsonResponse(200, pageOf({ card: kept({ tierWhy: undefined }) })));
    await heading();
    expect(screen.getByText('Must have: no reason given')).toBeVisible();
  });

  it('writing the card sends the whole card as one act, and tells the page', async () => {
    const { posts, recorded } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(200, pageOf({ card: kept({ size: undefined, deferred: undefined }) }))
        : jsonResponse(200, pageOf()),
    );
    await heading();
    await userEvent.click(screen.getByRole('button', { name: 'Write the slice card' }));
    await userEvent.selectOptions(screen.getByLabelText('Tier'), 'must-have');
    await userEvent.type(
      screen.getByLabelText('Why it is in this tier'),
      'The pilot cannot start without it.',
    );
    await userEvent.type(screen.getByLabelText('Needed-by point'), 'Pilot start');
    await userEvent.type(screen.getByLabelText('Its date'), '2027-03-01');
    await userEvent.click(screen.getByRole('button', { name: 'Keep this card' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      url: PATH,
      body: {
        tier: 'must-have',
        tierWhy: 'The pilot cannot start without it.',
        neededBy: { name: 'Pilot start', date: '2027-03-01' },
      },
    });
    await waitFor(() => expect(recorded()).toBe(1));
    expect(await screen.findByText('Must have: The pilot cannot start without it.')).toBeVisible();
  });

  it('a must-have sent with no why is asked for one in words, and kept all the same', async () => {
    const { posts } = start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(
            200,
            pageOf({
              card: kept({ tierWhy: undefined, neededBy: undefined, size: undefined, deferred: undefined }),
            }),
          )
        : jsonResponse(200, pageOf()),
    );
    await heading();
    await userEvent.click(screen.getByRole('button', { name: 'Write the slice card' }));
    await userEvent.selectOptions(screen.getByLabelText('Tier'), 'must-have');
    expect(
      screen.getByText(
        'A must-have is asked for a line of why. Without one the card says "no reason given".',
      ),
    ).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Keep this card' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body).toEqual({ tier: 'must-have' });
  });

  it('what the server refuses is said in its words; with writing off there is nothing to press', async () => {
    start((_url, init) =>
      init?.method === 'POST'
        ? jsonResponse(400, { error: 'bad_request', reason: 'The needed-by date must be a real date.' })
        : jsonResponse(200, pageOf()),
    );
    await heading();
    await userEvent.click(screen.getByRole('button', { name: 'Write the slice card' }));
    await userEvent.type(screen.getByLabelText('Needed-by point'), 'Pilot start');
    await userEvent.type(screen.getByLabelText('Its date'), '2027-02-30');
    await userEvent.click(screen.getByRole('button', { name: 'Keep this card' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The needed-by date must be a real date.');
  });

  it('with writing to the tracker off the card is read only', async () => {
    start(() => jsonResponse(200, pageOf({ canWrite: false })));
    await heading();
    expect(screen.queryByRole('button', { name: 'Write the slice card' })).not.toBeInTheDocument();
    expect(
      screen.getByText('Writing to the tracker is switched off here, so a slice card cannot be kept.'),
    ).toBeVisible();
  });
});
