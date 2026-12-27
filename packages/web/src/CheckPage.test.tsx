import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { CheckPage } from './CheckPage';
import { jsonResponse, mockFetch } from './test/fixtures';

const section = (name: string, title: string, over: Record<string, unknown> = {}) => ({
  name,
  title,
  status: 'ok',
  lines: [`${title} line`],
  problems: [],
  ...over,
});
const SECTIONS = [
  { name: 'tracker', title: 'Tracker' },
  { name: 'identity', title: 'Identity' },
];
const symptoms = {
  symptoms: {
    rows: [
      { id: 'ageing', label: 'Work that has stopped moving', state: 'seen', says: '2 items have not moved' },
    ],
    note: 'These are what the numbers show, not a diagnosis.',
  },
  warnings: [],
};

type Reads = Record<string, () => Response | Promise<Response>>;

function start(reads: Reads) {
  const asked: string[] = [];
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input) => {
    const url = String(input);
    asked.push(url);
    const read = reads[url];
    return read ? read() : jsonResponse(404, { error: 'not_found' });
  });
  render(
    <MemoryRouter initialEntries={['/check']}>
      <CheckPage />
    </MemoryRouter>,
  );
  return { asked };
}

const normal = (over: Reads = {}): Reads => ({
  '/api/check/sections': () => jsonResponse(200, { sections: SECTIONS }),
  '/api/check/section/tracker': () =>
    jsonResponse(200, {
      section: section('tracker', 'Tracker', {
        status: 'problem',
        problems: [{ message: 'The tracker refused the token.', fix: 'Set JIRA_TOKEN to a fresh token.' }],
      }),
    }),
  '/api/check/section/identity': () => jsonResponse(200, { section: section('identity', 'Identity') }),
  '/api/check/symptoms': () => jsonResponse(200, symptoms),
  ...over,
});

describe('the setup check page', () => {
  it('shows each section with its problems and the fix for each', async () => {
    start(normal());
    expect(await screen.findByText('The tracker refused the token.')).toBeVisible();
    expect(screen.getByText('Set JIRA_TOKEN to a fresh token.')).toBeVisible();
    expect(await screen.findByText('Identity line')).toBeVisible();
    expect(await screen.findByText('1 part needs attention.')).toBeVisible();
    expect(screen.getByText(/2 items have not moved/)).toBeVisible();
    expect(document.title).toBe('Setup check - Rangefinder');
  });

  it('checks one section again without asking for the others', async () => {
    const { asked } = start(normal());
    await screen.findByText('The tracker refused the token.');
    await screen.findByText('Identity line');
    const before = asked.length;
    await userEvent.click(screen.getByRole('button', { name: 'Check now: Tracker' }));
    await waitFor(() => expect(asked.length).toBe(before + 1));
    expect(asked.at(-1)).toBe('/api/check/section/tracker');
  });

  it('shows the quick sections while a slow one is still being checked', async () => {
    start(normal({ '/api/check/section/tracker': () => new Promise<Response>(() => undefined) }));
    expect(await screen.findByText('Identity line')).toBeVisible();
    expect(screen.getByText('Checking the tracker')).toBeVisible();
  });

  it('says so when one section cannot be checked, and the others still show', async () => {
    start(normal({ '/api/check/section/tracker': () => jsonResponse(500, { error: 'internal' }) }));
    expect(await screen.findByText('Identity line')).toBeVisible();
    expect(await screen.findByText('Could not be checked')).toBeVisible();
  });

  it('tells a person who is not an admin that it is for admins', async () => {
    const { asked } = start({ '/api/check/sections': () => jsonResponse(403, { error: 'not_admin' }) });
    expect(await screen.findByText(/Only an admin can run the setup check/)).toBeVisible();
    expect(asked).toEqual(['/api/check/sections']);
  });

  it('never asks for the agent to be tried', async () => {
    const { asked } = start(normal());
    await screen.findByText('Identity line');
    expect(asked.some((url) => /agent/.test(url))).toBe(false);
    const note = screen.getByText(/costs money/);
    expect(within(note.parentElement as HTMLElement).queryByRole('button', { name: /agent/i })).toBeNull();
  });

  it('says when the board is off, so there are no symptoms to read', async () => {
    start(normal({ '/api/check/symptoms': () => jsonResponse(200, { symptoms: null, warnings: [] }) }));
    expect(await screen.findByText(/The board is switched off here/)).toBeVisible();
  });
});

describe('Download diagnostics', () => {
  it('offers the admin a file from the diagnostics route, and says what is taken out', async () => {
    start(normal());
    const link = await screen.findByRole('link', { name: 'Download diagnostics' });
    expect(link).toHaveAttribute('href', '/api/diagnostics');
    expect(link).toHaveAttribute('download', 'rangefinder-diagnostics.json');
    expect(screen.getByText(/Secrets and addresses are taken out/)).toBeInTheDocument();
  });
});
