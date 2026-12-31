import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { SlicePrompts } from './SlicePrompts';
import { jsonResponse, mockFetch } from './test/fixtures';

const terms = (over: Record<string, unknown> = {}) => ({
  terms: [],
  findings: [],
  modelAllowed: false,
  model: null,
  ...over,
});

it('offers the three prompts for the person’s own agent under one heading, each with the slice named only inside its data block', async () => {
  const written: string[] = [];
  vi.stubGlobal('navigator', {
    ...navigator,
    clipboard: { writeText: async (text: string) => void written.push(text) },
  });
  mockFetch(jsonResponse(200, terms()));
  render(<SlicePrompts sliceKey="CLAIM-1" />);
  expect(screen.getByText('Prompts to copy for your own agent')).toBeInTheDocument();
  const button = (what: string) => screen.getByRole('button', { name: `Copy a prompt for this: ${what}` });
  await userEvent.click(button('checking the words of this slice'));
  expect(written.at(-1)).toContain('Slice: CLAIM-1');
  await userEvent.click(button('reviewing what an agent is given for this slice'));
  expect(written.at(-1)).toContain('Slice: CLAIM-1');
  await userEvent.click(button('a standing guidance file for a repository'));
  expect(written.at(-1)).toMatch(/the acceptance tests are fixed/i);
  vi.unstubAllGlobals();
});

it('shows what the rules found against the business terms, puts the terms in the copy prompt, and offers the model only where it is allowed', async () => {
  const written: string[] = [];
  vi.stubGlobal('navigator', {
    ...navigator,
    clipboard: { writeText: async (text: string) => void written.push(text) },
  });
  const listed = [{ term: 'claim', meaning: 'A request to be paid.', notThese: ['case'] }];
  const fetchMock = mockFetch(
    jsonResponse(
      200,
      terms({
        terms: listed,
        modelAllowed: true,
        findings: [
          {
            kind: 'other-name',
            words: 'The intent says "case", and the list says the word is "claim": "A case is made."',
          },
        ],
      }),
    ),
    jsonResponse(
      200,
      terms({
        terms: listed,
        modelAllowed: true,
        model: {
          draftedBy: 'the configured agent',
          findings: [{ kind: 'more-than-one-sense', quote: 'a claim', note: 'a request and a payment' }],
          notices: [],
          leftToday: 4,
        },
      }),
    ),
  );
  render(<SlicePrompts sliceKey="CLAIM-1" />);
  expect(await screen.findByText(/The intent says "case"/)).toBeInTheDocument();
  expect(
    screen.getByText(/Nothing is renamed: the product owner decides which word stands/),
  ).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Ask the agent to read the words too' }));
  expect(
    await screen.findByText(/Used in more than one sense: a claim \(a request and a payment\)/),
  ).toBeInTheDocument();
  expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: 'POST' });
  await userEvent.click(
    screen.getByRole('button', { name: 'Copy a prompt for this: checking the words of this slice' }),
  );
  expect(written.at(-1)).toContain('Business term: claim: A request to be paid. (not: case)');
  vi.unstubAllGlobals();
});

it('with no list, says so and offers no model', async () => {
  mockFetch(jsonResponse(200, terms()));
  render(<SlicePrompts sliceKey="CLAIM-1" />);
  expect(await screen.findByText(/No list of business terms is set/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Ask the agent to read the words too' })).toBeNull();
});
