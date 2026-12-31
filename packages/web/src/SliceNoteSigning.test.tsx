import { render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NoteSigningEnabledContext } from './note-signing-enabled';
import { SliceNoteSigning } from './SliceNoteSigning';
import { jsonResponse, mockFetch } from './test/fixtures';

const answer = {
  enabled: true,
  notes: [
    { marker: 'flag', state: 'signed', at: '2026-11-23T09:05:00.000Z' },
    { marker: 'plan', state: 'edited', at: null },
    { marker: 'proof:production', state: 'before-signing', at: null },
    { marker: 'spec', state: 'key-unheld', at: null },
  ],
  personal: 2,
};

const show = (on: boolean) =>
  render(
    <NoteSigningEnabledContext.Provider value={on}>
      <SliceNoteSigning sliceKey="CLAIM-1" />
    </NoteSigningEnabledContext.Provider>,
  );

describe('who wrote the notes, on a slice', () => {
  it('asks for nothing and draws nothing while signing is off', () => {
    const fetchMock = mockFetch();
    const { container } = show(false);
    expect(container).toBeEmptyDOMElement();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('says each note\u2019s state in the four plain ways, and counts a person\u2019s own gate comments apart', async () => {
    const fetchMock = mockFetch(jsonResponse(200, answer));
    show(true);
    expect(await screen.findByRole('heading', { level: 2, name: 'Who wrote the notes' })).toBeVisible();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/slices/CLAIM-1/note-signing');
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(within(items[0] as HTMLElement).getByText('Written by Rangefinder')).toBeVisible();
    expect(within(items[1] as HTMLElement).getByText('Edited since Rangefinder wrote it')).toBeVisible();
    expect(within(items[2] as HTMLElement).getByText('Written before signing was on')).toBeVisible();
    expect(
      within(items[3] as HTMLElement).getByText('Signed with a key that is no longer held'),
    ).toBeVisible();
    expect(screen.getByText(/It is advice: every note is still shown and used\./)).toBeVisible();
    expect(
      screen.getByText(/2 gate comments were written by a person with their own connection/),
    ).toBeVisible();
  });

  it('is quiet when the server says signing is not in use here', async () => {
    const fetchMock = mockFetch(jsonResponse(200, { enabled: false, notes: [], personal: 0 }));
    const { container } = show(true);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.querySelector('h2')).toBeNull();
  });

  it('says in one line when it could not be read, with nothing else changed', async () => {
    mockFetch(jsonResponse(500, { error: 'tracker_unavailable' }));
    show(true);
    expect(await screen.findByText(/could not be checked whether Rangefinder/)).toBeVisible();
  });
});
