import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { routedFetch } from './test/moves-fixtures';

const open = async (extra: Record<string, unknown> = {}) => {
  routedFetch({
    '/api/me': {
      ...extra,
      user: { id: 'u', name: 'Ada Lovelace', email: 'ada@example.com' },
      modules: { plan: false, review: false, boardSummary: false },
    },
    '/api/teams': { teams: ['Alpha', 'Beta'], defaultTeam: null },
    '/api/settings': {
      admin: false,
      demo: false,
      store: { configured: true, problem: null },
      settings: [],
      problems: [],
    },
  });
  render(
    <MemoryRouter initialEntries={['/']}>
      <App />
    </MemoryRouter>,
  );
  return screen.findByRole('button', { name: /Ada Lovelace/ });
};

describe('the menu under the person’s name', () => {
  it('is the person’s name, and holds the team, the refresh, the theme and Settings', async () => {
    const button = await open();
    expect(button).toHaveTextContent('Signed in as Ada Lovelace');
    const panel = button.nextElementSibling as HTMLElement;
    expect(within(panel).getByLabelText('Team')).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
    expect(within(panel).getByLabelText('Theme')).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: 'Settings' })).toHaveAttribute('href', '/settings');
  });

  it('opens and closes, and Settings is no longer a tab in the main navigation', async () => {
    const button = await open();
    expect(button).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    await userEvent.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument();
  });

  it('putting Settings in the menu takes the person there and puts the menu away', async () => {
    const button = await open();
    await userEvent.click(button);
    await userEvent.click(
      within(button.nextElementSibling as HTMLElement).getByRole('link', { name: 'Settings' }),
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('gives the keyboard back to the button when Escape puts the menu away from inside it', async () => {
    const button = await open();
    await userEvent.click(button);
    const panel = button.nextElementSibling as HTMLElement;
    expect(button).toHaveAttribute('aria-controls', panel.id);
    within(panel).getByRole('button', { name: 'Refresh' }).focus();
    await userEvent.keyboard('{Escape}');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
  });
});

describe('the Audit and Setup check pages can be found', () => {
  it('Audit is a tab for everyone signed in, and Setup check is not shown to a non-admin', async () => {
    const button = await open();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Audit' })).toHaveAttribute('href', '/audit');
    await userEvent.click(button);
    expect(screen.queryByRole('link', { name: 'Setup check' })).not.toBeInTheDocument();
  });

  it('Setup check is in the menu for an admin, next to Settings', async () => {
    const button = await open({ admin: true });
    await userEvent.click(button);
    const panel = button.nextElementSibling as HTMLElement;
    expect(within(panel).getByRole('link', { name: 'Setup check' })).toHaveAttribute('href', '/check');
    expect(within(panel).getByRole('link', { name: 'Settings' })).toBeInTheDocument();
  });
});

describe('Connections, for an admin of an organisation on a shared server', () => {
  it('is in the menu only when the server offers it', async () => {
    const without = await open({ admin: true });
    await userEvent.click(without);
    expect(screen.queryByRole('link', { name: 'Connections and sign-in' })).not.toBeInTheDocument();
  });

  it('is in the menu, and goes to the page', async () => {
    const button = await open({ admin: true, tenantSettings: true });
    await userEvent.click(button);
    const panel = button.nextElementSibling as HTMLElement;
    expect(within(panel).getByRole('link', { name: 'Connections and sign-in' })).toHaveAttribute(
      'href',
      '/settings/connections',
    );
  });
});
