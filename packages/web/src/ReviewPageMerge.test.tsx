import { render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ReviewPage } from './ReviewPage';
import { jsonResponse, mockFetch } from './test/fixtures';

const condition = (id: string, answer: string, evidence: string, label = `Label of ${id}`) => ({
  id,
  label,
  answer,
  evidence,
});
const five = [
  condition('build-green', 'yes', 'All 3 checks on the latest commit passed.', 'The build is green'),
  condition(
    'blocking-checks',
    'not known',
    'No list of blocking checks is set.',
    'The checks that block a merge have passed',
  ),
  condition(
    'reviewed-by-tier',
    'not known',
    'A medium-risk change needs a person.',
    'It has been reviewed as its risk tier asks',
  ),
  condition('findings-answered', 'no', '2 of 3 findings have no answer yet.', 'Every finding has an answer'),
  condition(
    'inside-slice',
    'yes',
    'Nothing outside the out-of-scope lines.',
    'Nothing is outside the slice’s scope',
  ),
];
const page = (mergeConditions: unknown) => ({
  pullRequest: {
    repo: 'insurer/claims-service',
    number: 42,
    title: 'CLAIM-12 Backend change',
    url: null,
    state: 'open',
    draft: false,
  },
  canRunModel: true,
  mergeConditions,
  review: null,
});

function start(body: unknown) {
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async () => jsonResponse(200, body));
  render(
    <MemoryRouter initialEntries={['/reviews/insurer/claims-service/42']}>
      <Routes>
        <Route path="/reviews/:owner/:repo/:number" element={<ReviewPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('the merge conditions panel', () => {
  it('lists the five conditions, each as yes, no or not known with its evidence, and presses nothing', async () => {
    start(page(five));
    const heading = await screen.findByRole('heading', { name: 'Merge conditions' });
    const section = heading.closest('section') as HTMLElement;
    const items = within(section).getAllByRole('listitem');
    expect(items).toHaveLength(5);
    expect(items[0]).toHaveTextContent('The build is green');
    expect(items[0]).toHaveTextContent('Yes');
    expect(items[0]).toHaveTextContent('All 3 checks on the latest commit passed.');
    expect(items[1]).toHaveTextContent('Not known');
    expect(items[3]).toHaveTextContent('No');
    expect(items[3]).toHaveTextContent('2 of 3 findings have no answer yet.');
    // Advice: no button merges, approves or blocks anything.
    expect(within(section).queryByRole('button')).not.toBeInTheDocument();
  });

  it('says in words that it is advice and that Rangefinder merges and approves nothing', async () => {
    start(page(five));
    const heading = await screen.findByRole('heading', { name: 'Merge conditions' });
    const section = heading.closest('section') as HTMLElement;
    expect(section).toHaveTextContent(/advice/i);
    expect(section).toHaveTextContent(/never merges, approves or blocks/i);
  });

  it('shows a not-known answer as not known, never as a failure', async () => {
    start(page(five));
    await screen.findByRole('heading', { name: 'Merge conditions' });
    const unknown = screen.getAllByText('Not known');
    expect(unknown.length).toBeGreaterThan(0);
    expect(document.querySelector('.notice-warning .merge-answer')).toBeNull();
  });

  it('shows no panel when the server sends no conditions', async () => {
    start(page([]));
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('heading', { name: 'Merge conditions' })).not.toBeInTheDocument();
  });
});
