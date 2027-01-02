import { addSecret, openConnections, openPanel, panel } from '../support/connections.ts';
import type { PlatformStack } from '../support/platform.ts';
import { expect, type Page, test } from '../support/platform-fixtures.ts';
import { answerAt } from '../support/platform-pages.ts';

/**
 * Settings, Connections: a tenant's own admins set what a config file would hold, on a server that
 * has no file for them. Each part is checked before it is saved, and secrets are write-only.
 */

const ADA = 'ada@acme.example';
const HOST = 'acme.localhost';

// Every group starts with one tenant, "acme", with nothing connected, unless it says otherwise.
const plainTenant = async ({ platform }: { platform: PlatformStack }) => {
  await platform.makeTenant({ id: 'acme', admins: [ADA] });
};

const checkAndSave = async (page: Page, title: string, saved: string) => {
  const part = panel(page, title);
  await part.getByRole('button', { name: 'Check these settings' }).click();
  await expect(part.getByRole('status').last()).toContainText('Checked. You can save.');
  await part.getByRole('button', { name: 'Save' }).click();
  await expect(part.getByRole('status').last()).toContainText(saved);
};

test.describe('who may open the page', () => {
  test.beforeEach(plainTenant);

  test('an admin finds it from the first-run checklist', async ({ page, platform }) => {
    await platform.signInAs(page.context(), ADA);
    await page.goto(`${platform.origin(HOST)}/first-run`);
    await page.getByRole('link', { name: 'Open Connections' }).first().click();
    await expect(page.getByRole('heading', { level: 1, name: 'Connections' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Tracker', exact: true })).toBeVisible();
  });

  test('a person who is not an admin is told only an admin can change these settings', async ({
    page,
    platform,
  }) => {
    await platform.signInAs(page.context(), 'max@acme.example');
    await page.goto(`${platform.origin(HOST)}/settings/connections`);
    await expect(page.getByText('Only an admin can change these settings.')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Tracker', exact: true })).toHaveCount(0);
  });
});

test.describe('Jira, on a tenant that has it connected', () => {
  test.beforeEach(async ({ platform }) => {
    await platform.makeTenant({ id: 'acme', admins: [ADA], connected: true });
  });

  test('moving to secrets of its own: only a secret that is set can be chosen; set it first, and it is saved and used', async ({
    page,
    platform,
  }) => {
    const jira = platform.jiraOf('acme');
    if (!jira) throw new Error('the tenant was made connected');
    await openConnections(page, platform, HOST, ADA);
    const part = panel(page, 'Tracker');
    // What the platform passed it is shown by name, as being passed by the platform.
    await expect(part.getByLabel('Jira address')).toHaveValue('https://acme.atlassian.net');
    await panel(page, 'Secrets these settings use').getByText('Show', { exact: true }).click();
    const names = page.getByRole('table', { name: 'Secrets that settings name' });
    await expect(names.getByRole('row').filter({ hasText: 'TENANT_ACME_JIRA_TOKEN' })).toContainText(
      'Passed by the platform',
    );

    // Only secrets that are already set can be chosen: the one not set yet is not offered.
    const tokenBox = part.getByLabel('Name of the secret that holds the Jira token');
    await expect(tokenBox.getByRole('option', { name: 'ACME_JIRA_TOKEN', exact: true })).toHaveCount(0);

    // Secrets first. The values are never shown again, and the form is empty afterwards.
    await addSecret(page, 'ACME_JIRA_EMAIL', 'vault-bot@acme.example');
    await addSecret(page, 'ACME_JIRA_TOKEN', 'the-jira-token-of-acme');
    await expect(page.getByLabel('Value')).toHaveValue('');
    await expect(page.getByLabel('Value')).toHaveAttribute('type', 'password');
    await expect(page.locator('body')).not.toContainText('the-jira-token-of-acme');

    await part.getByLabel('Name of the secret that holds the Jira email').selectOption('ACME_JIRA_EMAIL');
    await part.getByLabel('Name of the secret that holds the Jira token').selectOption('ACME_JIRA_TOKEN');
    await checkAndSave(page, 'Tracker', 'Saved. Jira is now in use.');
    await expect(names.getByRole('row').filter({ hasText: 'ACME_JIRA_TOKEN' })).toContainText(
      'Set under Secrets',
    );
    await expect(page.locator('body')).not.toContainText('the-jira-token-of-acme');

    // The tenant now asks its Jira as the account the admin set, from its own vault.
    const before = jira.requests.length;
    await answerAt(page, platform, HOST, '/api/slices');
    const asked = jira.requests.slice(before);
    expect(asked.length).toBeGreaterThan(0);
    const auth = new Headers(asked[0]?.init.headers).get('authorization') ?? '';
    expect(Buffer.from(auth.replace('Basic ', ''), 'base64').toString()).toBe(
      'vault-bot@acme.example:the-jira-token-of-acme',
    );

    // Still there after a reload, with the secrets as names only.
    await page.goto(`${platform.origin(HOST)}/settings/connections`);
    await expect(
      panel(page, 'Tracker').getByLabel('Name of the secret that holds the Jira token'),
    ).toHaveValue('ACME_JIRA_TOKEN');
  });

  test('a secret that a saved setting names cannot be deleted, but can be replaced', async ({
    page,
    platform,
  }) => {
    await openConnections(page, platform, HOST, ADA);
    await addSecret(page, 'ACME_JIRA_EMAIL', 'bot@acme.example');
    await addSecret(page, 'ACME_JIRA_TOKEN', 'one');
    const part = panel(page, 'Tracker');
    await part.getByLabel('Name of the secret that holds the Jira email').selectOption('ACME_JIRA_EMAIL');
    await part.getByLabel('Name of the secret that holds the Jira token').selectOption('ACME_JIRA_TOKEN');
    await checkAndSave(page, 'Tracker', 'Saved. Jira is now in use.');

    await page.getByRole('button', { name: 'Delete ACME_JIRA_TOKEN' }).click();
    await page.getByRole('button', { name: 'Yes, delete ACME_JIRA_TOKEN' }).click();
    await expect(
      page
        .getByRole('alert')
        .filter({ hasText: /ACME_JIRA_TOKEN|in use|setting/i })
        .first(),
    ).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'ACME_JIRA_TOKEN' }).first()).toBeVisible();
    // Saving it again replaces the value.
    await addSecret(page, 'ACME_JIRA_TOKEN', 'two');
  });

  test('an address that is not a Jira Cloud site is refused where it is typed', async ({
    page,
    platform,
  }) => {
    await openConnections(page, platform, HOST, ADA);
    const part = panel(page, 'Tracker');
    await part.getByLabel('Jira address').fill('not an address');
    await part.getByLabel('Project key').fill('claim');
    await part.getByRole('button', { name: 'Check these settings' }).click();
    await expect(part.getByRole('alert')).toContainText('These settings cannot be saved yet.');
    await expect(part.getByLabel('Jira address')).toHaveAttribute('aria-invalid', 'true');
    await expect(part.getByLabel('Project key')).toHaveAttribute('aria-invalid', 'true');
  });
});

test.describe('Jira, on a tenant that has nothing connected yet', () => {
  test.beforeEach(plainTenant);

  test('with no status mapped, says beside the map what to do, and the map is filled from Jira', async ({
    page,
    platform,
  }) => {
    platform.fakeJiraFor('acme');
    await openConnections(page, platform, HOST, ADA);
    await addSecret(page, 'ACME_JIRA_EMAIL', 'bot@acme.example');
    await addSecret(page, 'ACME_JIRA_TOKEN', 'one');
    const part = panel(page, 'Tracker');
    await part.getByLabel('Backend').selectOption('jira');
    await part.getByLabel('Jira address').fill('https://acme.atlassian.net');
    await part.getByLabel('Project key').fill('CLAIM');
    await part.getByLabel('Name of the secret that holds the Jira email').selectOption('ACME_JIRA_EMAIL');
    await part.getByLabel('Name of the secret that holds the Jira token').selectOption('ACME_JIRA_TOKEN');
    await part.getByRole('button', { name: 'Check these settings' }).click();
    await expect(part.getByRole('alert')).toContainText('These settings cannot be saved yet.');
    const map = part.getByRole('group', { name: 'Jira statuses and their stages' });
    await expect(map).toContainText('Choose a stage for at least one Jira status');
    await expect(map).toHaveAccessibleDescription(/Read statuses from Jira/);

    await part.getByRole('button', { name: 'Read statuses from Jira' }).click();
    await expect(map.getByRole('status')).toContainText('Filled in from Jira.');
    await expect(map.getByLabel('Stage for Released')).toHaveValue('released');
    await checkAndSave(page, 'Tracker', 'Saved. Jira is now in use.');
  });

  test('says why Jira cannot be read, in words, and keeps what was typed', async ({ page, platform }) => {
    const jira = platform.fakeJiraFor('acme');
    await openConnections(page, platform, HOST, ADA);
    const part = panel(page, 'Tracker');
    await part.getByLabel('Backend').selectOption('jira');
    await part.getByLabel('Jira address').fill('https://acme.atlassian.net');
    await part.getByLabel('Project key').fill('CLAIM');
    await addSecret(page, 'ACME_JIRA_EMAIL', 'bot@acme.example');
    await addSecret(page, 'ACME_JIRA_TOKEN', 'one');
    await part.getByLabel('Name of the secret that holds the Jira email').selectOption('ACME_JIRA_EMAIL');
    await part.getByLabel('Name of the secret that holds the Jira token').selectOption('ACME_JIRA_TOKEN');
    const map = part.getByRole('group', { name: 'Jira statuses and their stages' });
    // Jira refuses the account.
    jira.failNext(401);
    await part.getByRole('button', { name: 'Read statuses from Jira' }).click();
    await expect(map.getByRole('alert')).toContainText('Jira did not accept the account');
    await expect(map.getByRole('alert')).not.toContainText('simulated failure');
    await expect(part.getByLabel('Project key')).toHaveValue('CLAIM');
  });
});

test.describe('GitHub and Confluence', () => {
  test.beforeEach(plainTenant);

  test('GitHub: repositories and the name of the token secret are saved, and the token is not shown', async ({
    page,
    platform,
  }) => {
    await openConnections(page, platform, HOST, ADA);
    await addSecret(page, 'ACME_GITHUB_TOKEN', 'ghp-token-of-acme');
    const part = panel(page, 'Source control');
    await part.getByLabel('Backend').selectOption('github');
    await part.getByLabel('Name of the secret that holds the GitHub token').selectOption('ACME_GITHUB_TOKEN');
    await part.getByLabel('Repositories, one on each line').fill('acme-org/claims-service\nacme-org/ios-app');
    await checkAndSave(page, 'Source control', 'Saved. Source control is now in use.');
    await page.goto(`${platform.origin(HOST)}/settings/connections`);
    await expect(panel(page, 'Source control').getByLabel('Repositories, one on each line')).toHaveValue(
      'acme-org/claims-service\nacme-org/ios-app',
    );
    await expect(page.locator('body')).not.toContainText('ghp-token-of-acme');
  });

  test('Confluence: the address and spaces are saved and kept, with its secrets chosen from the vault', async ({
    page,
    platform,
  }) => {
    await openConnections(page, platform, HOST, ADA);
    await addSecret(page, 'ACME_WIKI_EMAIL', 'bot@acme.example');
    await addSecret(page, 'ACME_WIKI_TOKEN', 'wiki-token-of-acme');
    const part = panel(page, 'Documents');
    await part.getByLabel('Backend').selectOption('confluence');
    await part.getByLabel('Confluence address').fill('https://acme.atlassian.net');
    await part.getByLabel('Name of the secret that holds the account email').selectOption('ACME_WIKI_EMAIL');
    await part.getByLabel('Name of the secret that holds the token').selectOption('ACME_WIKI_TOKEN');
    await part.getByLabel('Spaces pages may be read from, one on each line').fill('CLAIMS\nDOCS');
    await checkAndSave(page, 'Documents', 'Saved. Documents is now in use.');
    await page.goto(`${platform.origin(HOST)}/settings/connections`);
    await expect(
      panel(page, 'Documents').getByLabel('Spaces pages may be read from, one on each line'),
    ).toHaveValue('CLAIMS\nDOCS');
  });
});

test.describe('GitHub and Confluence, left half-filled', () => {
  test.beforeEach(plainTenant);

  test('GitHub with no repository, and Confluence with no space, say so beside their boxes, and save once filled', async ({
    page,
    platform,
  }) => {
    await openConnections(page, platform, HOST, ADA);
    await addSecret(page, 'ACME_GITHUB_TOKEN', 'ghp-token-of-acme');
    await addSecret(page, 'ACME_WIKI_EMAIL', 'bot@acme.example');
    await addSecret(page, 'ACME_WIKI_TOKEN', 'wiki-token-of-acme');

    const github = panel(page, 'Source control');
    await github.getByLabel('Backend').selectOption('github');
    await github
      .getByLabel('Name of the secret that holds the GitHub token')
      .selectOption('ACME_GITHUB_TOKEN');
    await github.getByRole('button', { name: 'Check these settings' }).click();
    await expect(github.getByRole('alert')).toContainText('These settings cannot be saved yet.');
    const repos = github.getByLabel('Repositories, one on each line');
    await expect(repos).toHaveAttribute('aria-invalid', 'true');
    await expect(repos).toHaveAccessibleDescription(/at least one repository/);
    await repos.fill('acme-org/claims-service');
    await checkAndSave(page, 'Source control', 'Saved. Source control is now in use.');

    const confluence = panel(page, 'Documents');
    await confluence.getByLabel('Backend').selectOption('confluence');
    await confluence.getByLabel('Confluence address').fill('https://acme.atlassian.net');
    await confluence
      .getByLabel('Name of the secret that holds the account email')
      .selectOption('ACME_WIKI_EMAIL');
    await confluence.getByLabel('Name of the secret that holds the token').selectOption('ACME_WIKI_TOKEN');
    await confluence.getByRole('button', { name: 'Check these settings' }).click();
    const spaces = confluence.getByLabel('Spaces pages may be read from, one on each line');
    await expect(spaces).toHaveAttribute('aria-invalid', 'true');
    await expect(spaces).toHaveAccessibleDescription(/at least one space/);
    await spaces.fill('CLAIMS');
    await checkAndSave(page, 'Documents', 'Saved. Documents is now in use.');
  });
});

test.describe('admins', () => {
  test.beforeEach(plainTenant);

  test('at least one admin is needed: an empty list is refused and nothing changes', async ({
    page,
    platform,
  }) => {
    await openConnections(page, platform, HOST, ADA);
    await page.goto(`${platform.origin(HOST)}/settings/people`);
    await openPanel(page, 'Admins');
    const part = panel(page, 'Admins');
    await expect(part.getByLabel('Admin email addresses, one on each line')).toHaveValue(ADA);
    await part.getByLabel('Admin email addresses, one on each line').fill('');
    await part.getByRole('button', { name: 'Save' }).click();
    await expect(part.getByRole('alert')).toBeVisible();
    await expect(part.getByRole('status')).not.toContainText('Saved');
    await page.goto(`${platform.origin(HOST)}/settings/people`);
    await openPanel(page, 'Admins');
    await expect(panel(page, 'Admins').getByLabel('Admin email addresses, one on each line')).toHaveValue(
      ADA,
    );
  });

  test('taking yourself off is warned about; adding a second admin lets them in at once', async ({
    page,
    platform,
    browser,
  }) => {
    await openConnections(page, platform, HOST, ADA);
    await page.goto(`${platform.origin(HOST)}/settings/people`);
    await openPanel(page, 'Admins');
    const part = panel(page, 'Admins');
    await part.getByLabel('Admin email addresses, one on each line').fill('bea@acme.example');
    await part.getByRole('button', { name: 'Check these settings' }).click();
    await expect(part.getByRole('list').filter({ hasText: /you|yourself/i })).toBeVisible();

    await part.getByLabel('Admin email addresses, one on each line').fill(`${ADA}\nbea@acme.example`);
    await checkAndSave(page, 'Admins', 'Saved. Admins is now in use.');
    const bea = await platform.newPerson(browser, 'bea@acme.example');
    await bea.page.goto(`${platform.origin(HOST)}/settings/people`);
    await expect(bea.page.getByRole('region', { name: 'Admins', exact: true })).toBeVisible();
  });
});

test.describe('sign-in', () => {
  test.beforeEach(plainTenant);

  test('a change cannot be saved before it has been checked, and the check asks the provider', async ({
    page,
    platform,
  }) => {
    await openConnections(page, platform, HOST, ADA);
    await addSecret(page, 'ACME_OIDC_SECRET', 'oidc-client-secret-of-acme');
    await addSecret(page, 'ACME_SESSION_SECRET', 'session-secret-of-acme-0123456789abcdef');
    await page.goto(`${platform.origin(HOST)}/settings/people`);
    await openPanel(page, 'Sign-in');
    const part = panel(page, 'Sign-in');
    await part.getByLabel('Provider address (issuer)').fill('https://sso.fake-idp.example');
    await part.getByLabel('Client id').fill('acme-claims');
    await part.getByLabel('Name of the secret that holds the client secret').selectOption('ACME_OIDC_SECRET');
    await part.getByLabel('Name of the secret that signs sessions').selectOption('ACME_SESSION_SECRET');
    await part.getByLabel('Callback address (optional)').fill(`https://${HOST}/auth/callback`);

    await part.getByRole('button', { name: 'Save' }).click();
    await expect(part.getByRole('alert')).toContainText(
      'Check these settings first. A change to sign-in is saved only after it has been checked.',
    );

    await part.getByRole('button', { name: 'Check these settings' }).click();
    await expect(part.getByRole('status')).toContainText(
      'Checked. The sign-in provider answered. You can save.',
    );
    // Changing anything after the check needs a new one.
    await part.getByLabel('Client id').fill('acme-claims-2');
    await part.getByRole('button', { name: 'Save' }).click();
    await expect(part.getByRole('alert')).toContainText('Check these settings first.');
    // And nothing was saved by any of this.
    const seen = await platform.rawCall(HOST, 'GET', '/api/tenant-settings', {
      as: { provider: 'acme', email: ADA },
    });
    expect(JSON.stringify(seen.json.sections)).not.toContain('sso.fake-idp.example');
  });

  test('a provider that cannot be reached is not accepted', async ({ page, platform }) => {
    await openConnections(page, platform, HOST, ADA);
    await addSecret(page, 'ACME_OIDC_SECRET', 'oidc-client-secret-of-acme');
    await addSecret(page, 'ACME_SESSION_SECRET', 'session-secret-of-acme-0123456789abcdef');
    await page.goto(`${platform.origin(HOST)}/settings/people`);
    await openPanel(page, 'Sign-in');
    const part = panel(page, 'Sign-in');
    await part.getByLabel('Provider address (issuer)').fill('http://localhost:9');
    await part.getByLabel('Client id').fill('acme-claims');
    await part.getByLabel('Name of the secret that holds the client secret').selectOption('ACME_OIDC_SECRET');
    await part.getByLabel('Name of the secret that signs sessions').selectOption('ACME_SESSION_SECRET');
    await part.getByRole('button', { name: 'Check these settings' }).click();
    await expect(part.getByRole('alert')).toContainText('These settings cannot be saved yet.');
    await expect(part.getByText(/https|provider was not accepted/i).first()).toBeVisible();
  });
});

test.describe('parts that are on, and taking a change back', () => {
  test.beforeEach(plainTenant);

  test('switching a part on is saved and kept, and "go back one change" puts the earlier settings back', async ({
    page,
    platform,
  }) => {
    await openConnections(page, platform, HOST, ADA);
    await openPanel(page, 'Parts that are on');
    const part = panel(page, 'Parts that are on');
    await expect(part.getByRole('checkbox', { name: 'Reporting' })).not.toBeChecked();
    await part.getByRole('checkbox', { name: 'Reporting' }).check();
    await part.getByRole('checkbox', { name: 'Roadmap' }).check();
    await checkAndSave(page, 'Parts that are on', 'Saved. Parts that are on is now in use.');

    await page.goto(`${platform.origin(HOST)}/settings/connections`);
    await openPanel(page, 'Parts that are on');
    await expect(panel(page, 'Parts that are on').getByRole('checkbox', { name: 'Reporting' })).toBeChecked();
    await page.goto(`${platform.origin(HOST)}/settings/checks`);
    const earlier = panel(page, 'Earlier settings');
    await earlier.getByText('Show', { exact: true }).click();
    await expect(earlier.getByRole('row').filter({ hasText: 'Parts that are on' })).toContainText('ada');

    await earlier.getByRole('button', { name: 'Go back one change' }).click();
    await expect(earlier.getByRole('status')).toContainText(
      'Put back. The settings from before that change are in use again.',
    );
    await page.goto(`${platform.origin(HOST)}/settings/connections`);
    await openPanel(page, 'Parts that are on');
    await expect(
      panel(page, 'Parts that are on').getByRole('checkbox', { name: 'Reporting' }),
    ).not.toBeChecked();
    // Going back is itself a change that can be taken back.
    await page.goto(`${platform.origin(HOST)}/settings/checks`);
    await panel(page, 'Earlier settings').getByText('Show', { exact: true }).click();
    await expect(
      panel(page, 'Earlier settings').getByRole('row').filter({ hasText: 'Parts that are on' }).first(),
    ).toBeVisible();
  });

  test('a save over settings that someone else changed is refused with a plain message', async ({
    page,
    platform,
    browser,
  }) => {
    await openConnections(page, platform, HOST, ADA);
    // Another admin, in another browser, changes the same settings first.
    await platform.makeTenant({ id: 'unused', admins: ['x@unused.example'] });
    const other = await platform.newPerson(browser, ADA);
    await other.page.goto(`${platform.origin(HOST)}/settings/connections`);
    await panel(other.page, 'Parts that are on').getByRole('checkbox', { name: 'Reporting' }).check();
    await checkAndSave(other.page, 'Parts that are on', 'Saved.');

    await openPanel(page, 'Parts that are on');

    const part = panel(page, 'Parts that are on');
    await part.getByRole('checkbox', { name: 'Roadmap' }).check();
    await part.getByRole('button', { name: 'Save' }).click();
    await expect(part.getByRole('alert')).toContainText(
      'Someone else changed these settings after you opened them. Reload the page, then make your change again.',
    );
    // After a reload the other change is there, and the save works.
    await page.reload();
    await openPanel(page, 'Parts that are on');
    await expect(panel(page, 'Parts that are on').getByRole('checkbox', { name: 'Reporting' })).toBeChecked();
    await panel(page, 'Parts that are on').getByRole('checkbox', { name: 'Roadmap' }).check();
    await checkAndSave(page, 'Parts that are on', 'Saved.');
  });
});

test.describe('a tenant that is listed in the platform file', () => {
  test.use({ platformOptions: { listedTenant: true } });

  test('has no page here: its settings are kept in a file', async ({ page, platform }) => {
    await platform.signInAs(page.context(), 'lee@listed.example');
    await page.goto(`${platform.origin('listed.localhost')}/settings/connections`);
    await expect(page.getByText('These settings are not changed from the app on this server')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Tracker', exact: true })).toHaveCount(0);
  });
});
