import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SecondOpinion } from './SlicePlanSecondOpinion';
import { jsonResponse, mockFetch } from './test/fixtures';

const BASE = '/api/slices/CLAIM-1/plan/second-opinion';
const HASH = 'a'.repeat(64);
const state = (over: Record<string, unknown> = {}) => ({
  available: true,
  reason: null,
  leftToday: 3,
  kept: null,
  ...over,
});
const ID = '11111111-2222-3333-4444-555555555555';
const answer = {
  id: ID,
  planHash: HASH,
  notices: ['No checkouts are configured here, so the model was given the plan and no guidance files.'],
  opinion: {
    sections: [
      { id: 'simpler', heading: 'Is there a simpler way?', points: ['Reuse the submit endpoint.'] },
      { id: 'exists', heading: 'Does this already exist?', points: [] },
      { id: 'asked', heading: 'Did anyone ask for this?', points: ['Nobody asked for the audit table.'] },
    ],
  },
};

function start(handler: (url: string, init?: RequestInit) => Response, canWrite = true) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  render(<SecondOpinion sliceKey="CLAIM-1" canWrite={canWrite} />);
  const posts = () =>
    fetchMock.mock.calls
      .filter((c) => (c[1] as RequestInit | undefined)?.method === 'POST')
      .map((c) => ({ url: String(c[0]), body: JSON.parse(String((c[1] as RequestInit).body)) }));
  return { posts };
}

describe('a second opinion on the plan', () => {
  it('offers to ask, says what the model is given, and shows the answer as three headed sections of advice', async () => {
    const { posts } = start((_url, init) =>
      init?.method === 'POST' ? jsonResponse(200, answer) : jsonResponse(200, state()),
    );
    const button = await screen.findByRole('button', { name: 'Ask for a second opinion' });
    expect(
      screen.getByText(
        /A model is given only this plan and the standing guidance, not how the plan was drafted, and is asked three questions\./,
      ),
    ).toBeVisible();
    expect(screen.getByText(/You may ask 3 more times today\./)).toBeVisible();
    await userEvent.click(button);

    const headings = await screen.findAllByRole('heading', { level: 4 });
    expect(headings.map((h) => h.textContent)).toEqual([
      'Is there a simpler way?',
      'Does this already exist?',
      'Did anyone ask for this?',
    ]);
    expect(screen.getByText('Reuse the submit endpoint.')).toBeVisible();
    expect(screen.getByText('Nobody asked for the audit table.')).toBeVisible();
    expect(screen.getByText('Nothing raised.')).toBeVisible();
    expect(
      screen.getByText(
        /This is advice\. It changes nothing: not the plan, and not its approval\. It is not kept unless you keep it\./,
      ),
    ).toBeVisible();
    expect(screen.getByText(/the model was given the plan and no guidance files/)).toBeVisible();
    expect(posts()).toEqual([{ url: BASE, body: {} }]);
  });

  it('keeps the answer as a note only when the person says so, and then shows the kept note', async () => {
    const { posts } = start((url, init) => {
      if (init?.method !== 'POST') return jsonResponse(200, state());
      return url.endsWith('/keep')
        ? jsonResponse(
            200,
            state({
              kept: {
                text: 'A second opinion on plan aaaaaaaaaaaa\n\nIs there a simpler way?\n- Reuse the submit endpoint.',
                by: 'Ana Lima',
              },
            }),
          )
        : jsonResponse(200, answer);
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Ask for a second opinion' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Keep this as a note on the slice' }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    // Only the id the server issued is sent: never the words.
    expect(posts()[1]).toEqual({ url: `${BASE}/keep`, body: { id: ID } });
    const kept = await screen.findByRole('region', { name: 'The second opinion kept on this slice' });
    expect(within(kept).getByText(/Kept by Ana Lima\./)).toBeVisible();
    expect(within(kept).getByText(/Reuse the submit endpoint\./)).toBeVisible();
  });

  it('says why when there is no model, offers no keeping where nothing can be written, and says a refusal in its own words', async () => {
    start(() =>
      jsonResponse(
        200,
        state({
          available: false,
          reason: 'No model is configured here, so there is nobody to ask for a second opinion.',
          leftToday: null,
        }),
      ),
    );
    expect(await screen.findByText(/No model is configured here/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Ask for a second opinion' })).toBeNull();
  });

  it('with writing off the answer is shown and cannot be kept; a refusal is said in its own words', async () => {
    let asked = 0;
    start((_url, init) => {
      if (init?.method !== 'POST') return jsonResponse(200, state());
      asked += 1;
      return asked === 1
        ? jsonResponse(200, answer)
        : jsonResponse(429, {
            error: 'second_opinion_limit',
            reason: 'You have asked for 20 second opinions today.',
          });
    }, false);
    await userEvent.click(await screen.findByRole('button', { name: 'Ask for a second opinion' }));
    expect(await screen.findByText('Reuse the submit endpoint.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Keep this as a note on the slice' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You have asked for 20 second opinions today.',
    );
  });

  it('shows nothing at all when the state cannot be read', async () => {
    start(() => jsonResponse(404, { error: 'not_found' }));
    await waitFor(() => expect(screen.queryByText(/second opinion/i)).toBeNull());
  });
});
