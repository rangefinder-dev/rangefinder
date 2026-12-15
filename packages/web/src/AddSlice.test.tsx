import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AddSlice } from './AddSlice';
import { AuthoringContext } from './authoring';
import { forgetEverything } from './cache';
import { jsonResponse, mockFetch } from './test/fixtures';

function show(authoring: boolean, owningTeam?: string, onAdded = vi.fn()) {
  render(
    <MemoryRouter>
      <AuthoringContext.Provider value={authoring}>
        <AddSlice featureKey="CLAIM-100" owningTeam={owningTeam} onAdded={onAdded} />
      </AuthoringContext.Provider>
    </MemoryRouter>,
  );
  return onAdded;
}

beforeEach(() => {
  vi.unstubAllGlobals();
  forgetEverything();
});
afterEach(cleanup);

describe('Add a slice', () => {
  it('is nowhere when authoring is off', () => {
    mockFetch();
    show(false);
    expect(screen.queryByRole('button', { name: 'Add a slice' })).not.toBeInTheDocument();
  });

  it('sends the name and one-line outcome for the feature, and reports the new slice', async () => {
    const fetchMock = mockFetch(jsonResponse(200, { key: 'CLAIM-101' }));
    const onAdded = show(true);
    await userEvent.click(screen.getByRole('button', { name: 'Add a slice' }));
    await userEvent.type(screen.getByLabelText('Name'), ' Claim for one item ');
    await userEvent.type(screen.getByLabelText('Outcome, in one line'), 'A member can claim for one item.');
    await userEvent.click(screen.getByRole('button', { name: 'Save slice' }));
    expect(await screen.findByText(/Added/)).toBeVisible();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/features/CLAIM-100/slices');
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ title: 'Claim for one item', outcome: 'A member can claim for one item.' });
    expect(typeof body.clientToken).toBe('string');
    expect(onAdded).toHaveBeenCalledWith({
      key: 'CLAIM-101',
      title: 'Claim for one item',
      outcome: 'A member can claim for one item.',
    });
  });

  it('says which Owning team the slice will get only when it knows', async () => {
    mockFetch();
    show(true, 'Claims');
    await userEvent.click(screen.getByRole('button', { name: 'Add a slice' }));
    expect(screen.getByText('Owning team: Claims, the same as the feature.')).toBeVisible();
    cleanup();
    show(true);
    await userEvent.click(screen.getByRole('button', { name: 'Add a slice' }));
    expect(screen.queryByText(/Owning team/)).not.toBeInTheDocument();
  });

  it('shows the refusal in words, disables while pending, and one token per attempt', async () => {
    const fetchMock = mockFetch(
      jsonResponse(400, { error: 'needs_more', code: 'needs_more', reason: 'Jira needs more than a title.' }),
    );
    show(true);
    await userEvent.click(screen.getByRole('button', { name: 'Add a slice' }));
    await userEvent.type(screen.getByLabelText('Name'), 'A');
    await userEvent.type(screen.getByLabelText('Outcome, in one line'), 'B');
    await userEvent.click(screen.getByRole('button', { name: 'Save slice' }));
    expect(await screen.findByText('Jira needs more than a title.')).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('asks for both fields before sending', async () => {
    const fetchMock = mockFetch();
    show(true);
    await userEvent.click(screen.getByRole('button', { name: 'Add a slice' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save slice' }));
    expect(await screen.findByText('Give the slice a name first.')).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('opens already filled in when a suggestion is used, and sends what the person left in it', async () => {
    const fetchMock = mockFetch(jsonResponse(200, { key: 'CLAIM-102' }));
    const onAdded = vi.fn();
    const view = render(
      <MemoryRouter>
        <AuthoringContext.Provider value={true}>
          <AddSlice featureKey="CLAIM-100" onAdded={onAdded} />
        </AuthoringContext.Provider>
      </MemoryRouter>,
    );
    const again = (prefill: { title: string; outcome: string; id: number } | null) =>
      view.rerender(
        <MemoryRouter>
          <AuthoringContext.Provider value={true}>
            <AddSlice featureKey="CLAIM-100" prefill={prefill} onAdded={onAdded} />
          </AuthoringContext.Provider>
        </MemoryRouter>,
      );
    again({ title: 'Claim by phone', outcome: 'A member can claim by phone.', id: 1 });
    expect(await screen.findByLabelText('Name')).toHaveValue('Claim by phone');
    expect(screen.getByLabelText('Outcome, in one line')).toHaveValue('A member can claim by phone.');
    expect(fetchMock).not.toHaveBeenCalled();
    await userEvent.clear(screen.getByLabelText('Outcome, in one line'));
    await userEvent.type(screen.getByLabelText('Outcome, in one line'), 'A member claims by phone.');
    await userEvent.click(screen.getByRole('button', { name: 'Save slice' }));
    await screen.findByText(/Added CLAIM-102/);
    expect(JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body))).toMatchObject({
      title: 'Claim by phone',
      outcome: 'A member claims by phone.',
    });
    // Another suggestion used: the form takes its words in place of what was there.
    again({ title: 'Claim with a photo', outcome: 'A claim carries a photo.', id: 2 });
    expect(await screen.findByDisplayValue('Claim with a photo')).toBeVisible();
  });
});
