import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { forgetEverything } from './cache';
import { SystemsPage } from './SystemsPage';
import { jsonResponse, mockFetch } from './test/fixtures';

const map = {
  owner: 'The technical lead',
  changed:
    'The config file says the map was last changed on 2026-11-20. The map is part of the config file: Rangefinder keeps no history of it.',
  environments: [
    {
      name: 'test',
      talksTo: 'A stand-in',
      system: 'A stand-in for billing',
      dataIdentifier: 'Prefix references with RF-TEST-',
      slotOwner: 'not said',
      available: 'Always available',
      standInChecked: 'No date is given for when this stand-in was last checked against the real system.',
    },
    {
      name: 'pre-production',
      talksTo: 'The real system',
      system: 'The shared billing integration environment',
      dataIdentifier: 'Prefix references with RF-PRE-',
      slotOwner: 'The billing team',
      available: 'Not always available: it has to be booked',
      standInChecked: null,
    },
  ],
  findings: ['Evidence is reported against "production", which is not on the environment map.'],
};
const show = () =>
  render(
    <MemoryRouter>
      <SystemsPage />
    </MemoryRouter>,
  );

afterEach(() => forgetEverything());

describe('the environment map page', () => {
  it('shows who keeps the map, when the file says it changed, every environment with every field, the stand-in line, and what does not line up; it offers nothing to change', async () => {
    mockFetch(jsonResponse(200, { environmentMap: map }));
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Environment map' })).toBeVisible();
    expect(screen.getByText('Kept by: The technical lead.')).toBeVisible();
    expect(screen.getByText(map.changed)).toBeVisible();
    const table = screen.getByRole('table', { name: 'Environments' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual([
      'Environment',
      'Talks to',
      'Which system',
      'How its test data is marked',
      'Who owns the slot',
      'Available',
    ]);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(
      rows.map((row) =>
        within(row)
          .getAllByRole('cell')
          .map((cell) => cell.textContent),
      ),
    ).toEqual([
      [
        'A stand-in. No date is given for when this stand-in was last checked against the real system.',
        'A stand-in for billing',
        'Prefix references with RF-TEST-',
        'not said',
        'Always available',
      ],
      [
        'The real system',
        'The shared billing integration environment',
        'Prefix references with RF-PRE-',
        'The billing team',
        'Not always available: it has to be booked',
      ],
    ]);
    expect(within(rows[0] as HTMLElement).getByRole('rowheader')).toHaveTextContent('test');
    const pointed = screen.getByRole('list', { name: 'Pointed out' });
    expect(within(pointed).getByText(map.findings[0] as string)).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('with no map in the config file, says so and where one goes', async () => {
    mockFetch(jsonResponse(200, { environmentMap: null }));
    show();
    expect(
      await screen.findByText(
        'The config file holds no environment map. One is set under systems.environmentMap, by whoever keeps the config file.',
      ),
    ).toBeVisible();
  });
});
