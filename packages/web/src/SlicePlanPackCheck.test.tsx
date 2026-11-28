import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { PackCheck } from './SlicePlanPackCheck';
import { jsonResponse, mockFetch } from './test/fixtures';

const check = [
  {
    id: 'clear',
    label: 'Clear',
    status: 'not checked',
    why: 'Not checked: whether it is clear takes a reader, and no model has been asked.',
  },
  {
    id: 'can-act',
    label: 'Can act',
    status: 'met',
    why: 'It says what the work is for and has 2 examples of done.',
  },
  {
    id: 'true',
    label: 'True',
    status: 'not met',
    why: 'It names things that are not there. Files not found in insurer/claims-service: src/gone.ts.',
  },
  { id: 'lean', label: 'Lean', status: 'met', why: '4,200 characters, within the budget of 100,000.' },
  { id: 'should-have', label: 'Should have this', status: 'met', why: 'Nothing in it looks like a secret.' },
];

function start(canAskModel: boolean, handler: (url: string, init?: RequestInit) => Response) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => handler(String(input), init));
  render(<PackCheck contextPath="/api/slices/CLAIM-2/context" canAskModel={canAskModel} />);
  return fetchMock;
}

describe('the check of the context pack', () => {
  it('shows five lines, each met, not met or not checked, with why, and says it does not stop the pack being sent', async () => {
    const fetchMock = start(false, () =>
      jsonResponse(200, { text: 'the pack', repos: [], notices: [], check }),
    );
    // Nothing is fetched until the person asks.
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Check the context pack' }));
    const list = await screen.findByRole('list', { name: 'The check of the context pack' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((item) => item.textContent?.split(':')[0])).toEqual([
      'Clear, not checked',
      'Can act, met',
      'True, not met',
      'Lean, met',
      'Should have this, met',
    ]);
    expect(
      within(list).getByText(/Files not found in insurer\/claims-service: src\/gone\.ts\./),
    ).toBeVisible();
    expect(
      screen.getByText('This check advises. Whether to give the pack to an agent is yours to decide.'),
    ).toBeVisible();
    // With no model there is nothing to ask about "clear".
    expect(screen.queryByRole('button', { name: 'Ask a model whether it is clear' })).toBeNull();
  });

  it('with a model, "clear" can be asked for once, and its line is replaced by the answer', async () => {
    const fetchMock = start(true, (url, init) =>
      init?.method === 'POST' && url.endsWith('/context/clear')
        ? jsonResponse(200, {
            id: 'clear',
            label: 'Clear',
            status: 'not met',
            why: 'A model read it and says: E1 does not say who submits.',
          })
        : jsonResponse(200, { text: 'the pack', repos: [], notices: [], check }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Check the context pack' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Ask a model whether it is clear' }));
    expect(await screen.findByText(/A model read it and says: E1 does not say who submits\./)).toBeVisible();
    expect(screen.getAllByRole('listitem')[0]?.textContent).toContain('Clear, not met');
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual([
      '/api/slices/CLAIM-2/context',
      '/api/slices/CLAIM-2/context/clear',
    ]);
  });

  it('says so when the check cannot be read', async () => {
    start(false, () => jsonResponse(500, { error: 'tracker_unavailable' }));
    await userEvent.click(screen.getByRole('button', { name: 'Check the context pack' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The context pack could not be checked just now.',
    );
  });

  it('while "should have this" is not met, a model is not offered the pack, and the page says why', async () => {
    const unmet = check.map((line) =>
      line.id === 'should-have'
        ? { ...line, status: 'not met', why: 'It holds what looks like a secret: a GitHub token in a/b.md.' }
        : line,
    );
    start(true, () => jsonResponse(200, { text: 'the pack', repos: [], notices: [], check: unmet }));
    await userEvent.click(screen.getByRole('button', { name: 'Check the context pack' }));
    expect(
      await screen.findByText(
        'A model is not asked whether it is clear while "Should have this" is not met: this check does not send such a pack to a model. Giving the pack to an agent yourself is still yours to decide.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Ask a model whether it is clear' })).toBeNull();
  });
});
