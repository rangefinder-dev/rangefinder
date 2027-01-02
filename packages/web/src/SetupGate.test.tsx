import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it } from 'vitest';
import { allowedDuringSetup, SetupGate } from './SetupGate';

it('says what is missing and where an admin goes to connect it', () => {
  render(
    <MemoryRouter>
      <SetupGate missing={['tracker']} admin />
    </MemoryRouter>,
  );
  expect(screen.getByRole('heading', { level: 1, name: 'Finish setup' })).toBeVisible();
  expect(screen.getByText('the tracker (Jira)')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Open the first-run checklist' })).toHaveAttribute(
    'href',
    '/first-run',
  );
});

it('tells anyone else to ask an admin', () => {
  render(
    <MemoryRouter>
      <SetupGate missing={['tracker']} admin={false} />
    </MemoryRouter>,
  );
  expect(screen.getByText(/needs to finish connecting/)).toBeVisible();
  expect(screen.queryByRole('link')).toBeNull();
});

it('lets only the setup pages through', () => {
  expect(allowedDuringSetup('/settings/connections')).toBe(true);
  expect(allowedDuringSetup('/first-run')).toBe(true);
  expect(allowedDuringSetup('/')).toBe(false);
  expect(allowedDuringSetup('/board')).toBe(false);
});
