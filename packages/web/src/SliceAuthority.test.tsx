import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SliceAuthority } from './SliceAuthority';
import { jsonResponse, mockFetch } from './test/fixtures';

const PATH = '/api/slices/CLAIM-20/authority';
const note = (over: Record<string, unknown> = {}) => ({
  version: 1,
  sliceKey: 'CLAIM-20',
  ownerSettles: 'Wording of messages and the order of screens.',
  goesUp: 'Anything that changes a payout rule.',
  decider: 'Raj Patel',
  by: 'Ana Lima',
  at: '2026-12-09T09:00:00.000Z',
  ...over,
});
const pageOf = (over: Record<string, unknown> = {}) => ({
  canWrite: true,
  note: null,
  advice: [],
  notices: [],
  ...over,
});

function start(handler: (url: string, init?: RequestInit) => Response) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  let recorded = 0;
  render(<SliceAuthority sliceKey="CLAIM-20" onRecorded={() => (recorded += 1)} />);
  const posts = () =>
    fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) }));
  return { fetchMock, posts, recorded: () => recorded };
}
const heading = () => screen.findByRole('heading', { level: 2, name: 'Authority at commitment' });

describe('authority agreed at commitment, on the slice page', () => {
  it('given what another request of the page already read, it asks for nothing of its own', async () => {
    const fetchMock = mockFetch();
    render(<SliceAuthority sliceKey="CLAIM-20" given={pageOf({ note: note() })} />);
    await heading();
    expect(screen.getByText('Raj Patel')).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows what the owner settles alone, what goes up and the real decider, with who recorded it', async () => {
    start(() => jsonResponse(200, pageOf({ note: note() })));
    await heading();
    expect(screen.getByText('Wording of messages and the order of screens.')).toBeVisible();
    expect(screen.getByText('Anything that changes a payout rule.')).toBeVisible();
    expect(screen.getByText('Raj Patel')).toBeVisible();
    expect(screen.getByText(/Recorded by Ana Lima on 2026-12-09/)).toBeVisible();
  });

  it('says nothing is recorded, and shows the advice line when the server sends one', async () => {
    start(() =>
      jsonResponse(200, pageOf({ advice: ['This slice is committed and nothing says who decides.'] })),
    );
    await heading();
    expect(screen.getByText(/Nothing is recorded/)).toBeVisible();
    expect(screen.getByText('This slice is committed and nothing says who decides.')).toBeVisible();
  });

  it('records it in one act: three parts typed by the person, nothing sent as they type', async () => {
    const { posts, recorded } = start((_url, init) =>
      jsonResponse(200, init?.method === 'POST' ? pageOf({ note: note() }) : pageOf()),
    );
    await heading();
    await userEvent.click(screen.getByRole('button', { name: 'Record the authority' }));
    await userEvent.type(screen.getByLabelText('What the slice owner settles alone'), 'Wording of messages.');
    await userEvent.type(screen.getByLabelText('What goes up'), 'A payout rule.');
    await userEvent.type(screen.getByLabelText('The real decider'), 'Raj Patel');
    expect(posts()).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'Keep this' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toEqual({
      url: PATH,
      body: { ownerSettles: 'Wording of messages.', goesUp: 'A payout rule.', decider: 'Raj Patel' },
    });
    expect(recorded()).toBe(1);
    await waitFor(() => expect(screen.getByText('Raj Patel')).toBeVisible());
  });

  it('a part left blank is asked for, and nothing is sent', async () => {
    const { posts } = start(() => jsonResponse(200, pageOf()));
    await heading();
    await userEvent.click(screen.getByRole('button', { name: 'Record the authority' }));
    await userEvent.type(screen.getByLabelText('What the slice owner settles alone'), 'Wording.');
    await userEvent.click(screen.getByRole('button', { name: 'Keep this' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Say all three');
    expect(posts()).toEqual([]);
  });

  it('with writing off it says so and offers no form; a note that could not be read is said, not hidden', async () => {
    start(() =>
      jsonResponse(
        200,
        pageOf({ canWrite: false, notices: ['There is a note that Rangefinder could not read.'] }),
      ),
    );
    await heading();
    expect(screen.queryByRole('button', { name: 'Record the authority' })).not.toBeInTheDocument();
    expect(screen.getByText('There is a note that Rangefinder could not read.')).toBeVisible();
  });

  it('a section that cannot be read says nothing at all', async () => {
    start(() => jsonResponse(500, { error: 'boom' }));
    await waitFor(() => expect(screen.queryByRole('heading')).not.toBeInTheDocument());
  });
});
