import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { OnboardingPage } from './OnboardingPage';
import { jsonResponse } from './test/fixtures';
import { routedFetch } from './test/moves-fixtures';

const step = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  title: `Title of ${id}`,
  state: 'todo',
  optional: false,
  why: `Why ${id}`,
  note: `Note of ${id}`,
  where: 'file',
  link: { to: `/settings#section-${id}`, label: `Open ${id}` },
  ...over,
});
const list = (over: Record<string, unknown> = {}) => ({
  dismissed: false,
  canDismiss: true,
  done: 1,
  total: 3,
  steps: [
    step('jira', {
      state: 'done',
      note: 'Jira is connected.',
      link: { to: '/check', label: 'Open the Setup check' },
    }),
    step('status-map', { state: 'blocked', note: 'Connect Jira first.', where: 'app' }),
    step('platform-stories', { optional: true }),
    step('setup-check', {
      state: 'run',
      optional: true,
      where: 'check',
      link: { to: '/check', label: 'Run it' },
    }),
  ],
  ...over,
});

function open(onboarding: unknown, extra: Record<string, unknown> = {}) {
  const routed = routedFetch({ '/api/onboarding': onboarding, ...extra });
  const changed: boolean[] = [];
  render(
    <MemoryRouter initialEntries={['/first-run']}>
      <OnboardingPage onDismissedChange={(away) => changed.push(away)} />
    </MemoryRouter>,
  );
  return { routed, changed };
}

describe('the first-run checklist page', () => {
  it('lists each step in plain words with whether it is done, where it is set and a link to do it', async () => {
    open(list());
    expect(await screen.findByRole('heading', { level: 1, name: 'First-run checklist' })).toBeVisible();
    const steps = within(screen.getByRole('list', { name: 'Steps' })).getAllByRole('listitem');
    expect(steps).toHaveLength(4);
    expect(steps[0]).toHaveTextContent('Title of jira');
    expect(steps[0]).toHaveTextContent('Done. Jira is connected.');
    expect(steps[0]).toHaveTextContent('Set in the config file.');
    expect(steps[1]).toHaveTextContent('Not yet possible. Connect Jira first.');
    expect(steps[1]).toHaveTextContent('Set here, by an admin.');
    expect(steps[2]).toHaveTextContent('Title of platform-stories (optional)');
    expect(steps[2]).toHaveTextContent('Not done.');
    expect(steps[3]).toHaveTextContent('To run.');
    expect(steps[3]).toHaveTextContent('A check to run.');
    expect(
      within(steps[2] as HTMLElement).getByRole('link', { name: 'Open platform-stories' }),
    ).toHaveAttribute('href', '/settings#section-platform-stories');
    expect(screen.getByRole('status')).toHaveTextContent('1 of 3 required steps done.');
  });

  it('puts the list away with one write of the one setting, says so, and offers it again', async () => {
    const { routed, changed } = open(list());
    routed.on('PUT', '/api/settings/onboarding.dismissed', jsonResponse(200, {}));
    routed.on('DELETE', '/api/settings/onboarding.dismissed', jsonResponse(200, {}));
    await userEvent.click(await screen.findByRole('button', { name: 'Put this list away' }));
    expect(routed.sent).toEqual([
      {
        method: 'PUT',
        path: '/api/settings/onboarding.dismissed',
        body: { value: true },
        contentType: 'application/json',
      },
    ]);
    expect(await screen.findByRole('button', { name: 'Offer the list again' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('This list has been put away.');
    expect(changed).toEqual([true]);
    await userEvent.click(screen.getByRole('button', { name: 'Offer the list again' }));
    expect(routed.sent.at(-1)).toMatchObject({
      method: 'DELETE',
      path: '/api/settings/onboarding.dismissed',
    });
    expect(await screen.findByRole('button', { name: 'Put this list away' })).toBeVisible();
    expect(changed).toEqual([true, false]);
  });

  it('says why when it cannot be put away, and offers nothing to press where there is no store', async () => {
    const { routed, changed } = open(list());
    routed.on('PUT', '/api/settings/onboarding.dismissed', jsonResponse(409, { error: 'no_store' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Put this list away' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'There is no store, so this cannot be saved here.',
    );
    expect(changed).toEqual([]);
  });

  it('with no store it reads the list and says it cannot be put away', async () => {
    open(list({ canDismiss: false }));
    expect(await screen.findByText(/cannot be put away here, because no store is configured/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Put this list away' })).not.toBeInTheDocument();
  });

  it('a refused read as a non-admin says only an admin can see the list', async () => {
    const { fetchMock } = routedFetch({});
    fetchMock.mockImplementation(async () => jsonResponse(403, { error: 'not_admin' }));
    render(
      <MemoryRouter>
        <OnboardingPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Only an admin can see this list/)).toBeVisible();
  });
});

describe('the checklist in the app', () => {
  const me = (extra: Record<string, unknown> = {}) => ({
    user: { id: 'u', name: 'Ada Lovelace', email: 'ada@example.com' },
    modules: { plan: false, review: false, boardSummary: false },
    ...extra,
  });
  const base = {
    '/api/teams': { teams: [], defaultTeam: null },
    '/api/slices': { slices: [], problems: [] },
  };

  it('offers it on the home page and in the menu to an admin until it is put away', async () => {
    const routed = routedFetch({
      ...base,
      '/api/me': me({ admin: true, onboarding: true }),
      '/api/onboarding': list(),
    });
    routed.on('PUT', '/api/settings/onboarding.dismissed', jsonResponse(200, {}));
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );
    const banner = await screen.findByText(/This Rangefinder is new/);
    expect(within(banner).getByRole('link', { name: 'first-run checklist' })).toHaveAttribute(
      'href',
      '/first-run',
    );
    await userEvent.click(screen.getByRole('button', { name: /Ada Lovelace/ }));
    await userEvent.click(screen.getByRole('link', { name: 'First-run checklist' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Put this list away' }));
    await screen.findByRole('button', { name: 'Offer the list again' });
    // Away from the page, nothing offers it any more.
    await userEvent.click(screen.getByRole('link', { name: 'Slices' }));
    expect(screen.queryByText(/This Rangefinder is new/)).not.toBeInTheDocument();
  });

  it('offers nothing to someone it is not offered to', async () => {
    routedFetch({ ...base, '/api/me': me() });
    render(
      <MemoryRouter initialEntries={['/']}>
        <App />
      </MemoryRouter>,
    );
    await screen.findByRole('button', { name: /Ada Lovelace/ });
    expect(screen.queryByText(/This Rangefinder is new/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Ada Lovelace/ }));
    expect(screen.queryByRole('link', { name: 'First-run checklist' })).not.toBeInTheDocument();
  });
});
