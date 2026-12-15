import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthoringContext } from './authoring';
import { forgetEverything } from './cache';
import { NewFeature } from './NewFeature';
import { jsonResponse, mockFetch } from './test/fixtures';

function show(authoring: boolean) {
  return render(
    <MemoryRouter>
      <AuthoringContext.Provider value={authoring}>
        <NewFeature />
      </AuthoringContext.Provider>
    </MemoryRouter>,
  );
}
const open = () => userEvent.click(screen.getByRole('button', { name: 'New feature' }));

beforeEach(() => {
  vi.unstubAllGlobals();
  forgetEverything();
});
afterEach(cleanup);

describe('New feature', () => {
  it('is nowhere when authoring is off', () => {
    mockFetch();
    show(false);
    expect(screen.queryByRole('button', { name: 'New feature' })).not.toBeInTheDocument();
  });

  it('makes one issue and links to the new feature', async () => {
    const fetchMock = mockFetch(jsonResponse(200, { key: 'CLAIM-7' }));
    show(true);
    await open();
    await userEvent.type(screen.getByLabelText('Title'), '  Make a claim ');
    await userEvent.click(screen.getByRole('button', { name: 'Create feature' }));
    const link = await screen.findByRole('link', { name: 'CLAIM-7' });
    expect(link).toHaveAttribute('href', '/features/CLAIM-7');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/features');
    expect(init.method).toBe('POST');
    const body = JSON.parse(String(init.body));
    expect(body.title).toBe('Make a claim');
    expect(typeof body.clientToken).toBe('string');
    expect(body.clientToken.length).toBeGreaterThan(10);
  });

  it('disables Create while pending, and a double submit sends one request with one token', async () => {
    let release: (response: Response) => void = () => {};
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (release = resolve)));
    show(true);
    await open();
    await userEvent.type(screen.getByLabelText('Title'), 'Make a claim');
    const button = screen.getByRole('button', { name: 'Create feature' });
    await userEvent.dblClick(button);
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Creating' })).toBeDisabled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    release(jsonResponse(200, { key: 'CLAIM-8' }));
    expect(await screen.findByRole('link', { name: 'CLAIM-8' })).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('says a refusal in words and keeps the same token for the retry', async () => {
    const fetchMock = mockFetch(
      jsonResponse(403, { error: 'forbidden', code: 'forbidden', reason: 'Your account may not do this.' }),
      jsonResponse(200, { key: 'CLAIM-9' }),
    );
    show(true);
    await open();
    await userEvent.type(screen.getByLabelText('Title'), 'Make a claim');
    await userEvent.click(screen.getByRole('button', { name: 'Create feature' }));
    expect(await screen.findByText('Your account may not do this.')).toBeVisible();
    expect(screen.queryByRole('link', { name: /CLAIM/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Create feature' }));
    await screen.findByRole('link', { name: 'CLAIM-9' });
    const tokens = fetchMock.mock.calls.map(
      (c) => JSON.parse(String((c[1] as RequestInit).body)).clientToken,
    );
    expect(tokens[0]).toBe(tokens[1]);
  });

  it('asks for a title before sending anything', async () => {
    const fetchMock = mockFetch();
    show(true);
    await open();
    await userEvent.click(screen.getByRole('button', { name: 'Create feature' }));
    expect(await screen.findByText('Give the feature a title first.')).toBeVisible();
    await waitFor(() => expect(fetchMock).not.toHaveBeenCalled());
  });
});
