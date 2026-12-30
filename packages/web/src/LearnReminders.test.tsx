import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { DueForReview, MyReviewsDue } from './learn-upstream';
import { ModulesContext } from './modules';
import { jsonResponse, mockFetch } from './test/fixtures';

const due = (keys: string[], more = 0) => ({
  team: null,
  generatedAt: '2026-11-28T09:00:00.000Z',
  due: keys.map((key, index) => ({
    key,
    title: `Title of ${key} <b>text</b>`,
    team: 'sales',
    reviewOn: '2026-11-18',
    days: 10 + index,
    lines: [{ expect: `What ${key} should show.` }],
  })),
  more,
  notRead: 0,
  unreadable: 0,
});

function home(release: boolean, answer: () => Response) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async () => answer());
  render(
    <ModulesContext.Provider value={{ plan: false, review: false, boardSummary: false, release }}>
      <MemoryRouter>
        <MyReviewsDue />
      </MemoryRouter>
    </ModulesContext.Provider>,
  );
  return fetchMock;
}

describe('reviews due, on the person’s own home page', () => {
  it('lists the reviews due for expectations the person wrote, as text, and says nothing is sent', async () => {
    home(true, () => jsonResponse(200, due(['QUOTE-1', 'QUOTE-2'], 3)));
    const section = await screen.findByRole('region', { name: 'Reviews due' });
    expect(within(section).getByRole('link', { name: 'QUOTE-1' })).toHaveAttribute('href', '/slices/QUOTE-1');
    expect(within(section).getByText(/passed 10 days ago/)).toBeVisible();
    expect(within(section).getByText(/Title of QUOTE-1 <b>text<\/b>/)).toBeVisible();
    expect(section.querySelector('b')).toBeNull();
    expect(within(section).getByText('And 3 more.')).toBeVisible();
    expect(within(section).getByText(/sends nothing by itself/)).toBeVisible();
  });

  it('shows nothing when nothing is due, and asks nothing with the release module off', async () => {
    const fetchMock = home(true, () => jsonResponse(200, due([])));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/learn/mine', expect.anything()));
    expect(screen.queryByRole('region', { name: 'Reviews due' })).toBeNull();
  });

  it('asks for nothing with the module off', () => {
    const fetchMock = home(false, () => jsonResponse(404, { error: 'not_found' }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: 'Reviews due' })).toBeNull();
  });

  it('says nothing, and breaks nothing, where the answer cannot be read', async () => {
    const fetchMock = home(true, () => jsonResponse(500, { error: 'server_error' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByRole('region', { name: 'Reviews due' })).toBeNull();
  });
});

describe('the diary on Learn', () => {
  it('marks the reviews the person wrote the expectation for, for them alone', () => {
    render(
      <MemoryRouter>
        <DueForReview due={due(['QUOTE-1', 'QUOTE-2'])} teamQuery="" mine={new Set(['QUOTE-2'])} />
      </MemoryRouter>,
    );
    const items = screen.getAllByRole('listitem');
    expect(items[0]).not.toHaveTextContent('You wrote this expectation.');
    expect(items[1]).toHaveTextContent('You wrote this expectation.');
  });
});
