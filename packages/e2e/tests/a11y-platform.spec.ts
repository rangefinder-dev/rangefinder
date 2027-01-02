import type { Page } from '@playwright/test';
import { axeViolations, summarise } from '../support/axe.ts';
import { addSecret, openConnections, openPanel, panel } from '../support/connections.ts';
import { PLATFORM_ADMIN, type PlatformStack } from '../support/platform.ts';
import { expect, test } from '../support/platform-fixtures.ts';

/** Axe on the multi-tenant pages: the Platform page, sign-up, the first-run checklist and Connections. */

const clean = async (page: Page) => expect(summarise(await axeViolations(page, []))).toEqual([]);

async function asPlatformAdmin(page: Page, platform: PlatformStack, path = '/'): Promise<void> {
  await platform.signInAs(page.context(), PLATFORM_ADMIN);
  await page.goto(`${platform.origin(platform.hosts.platform)}${path}`);
}

test.describe('the Platform page', () => {
  test.beforeEach(async ({ platform }) => {
    await platform.makeTenant({ id: 'acme', name: 'Acme', admins: ['ada@acme.example'] });
    await platform.makeTenant({ id: 'globex', name: 'Globex', admins: ['gus@globex.example'] });
    await platform.api.call('POST', '/platform-api/tenants/globex/suspend');
  });

  test('the tenant list has no violations', async ({ page, platform }) => {
    await asPlatformAdmin(page, platform);
    await expect(page.getByRole('row').filter({ hasText: 'Globex' })).toContainText('Suspended');
    await clean(page);
  });

  test('the new tenant form, with its refusals shown, has no violations', async ({ page, platform }) => {
    await asPlatformAdmin(page, platform, '/tenants/new');
    await page.getByRole('button', { name: 'Make the tenant' }).click();
    await expect(page.getByText('Give the tenant an id.')).toBeVisible();
    await clean(page);
  });

  test("a tenant's page, and the audit log, have no violations", async ({ page, platform }) => {
    await asPlatformAdmin(page, platform, '/tenants/acme');
    await expect(page.getByRole('heading', { level: 1, name: 'Acme' })).toBeVisible();
    await clean(page);
    await page.getByLabel('Main').getByRole('link', { name: 'Audit log' }).click();
    await expect(page.getByRole('table', { name: 'Audit log' })).toBeVisible();
    await clean(page);
  });

  test("a tenant's Keys panel, with the question to rotate its data key open and answered, has no violations", async ({
    page,
    platform,
  }) => {
    await asPlatformAdmin(page, platform, '/tenants/acme');
    const keys = page.getByRole('region', { name: 'Keys' });
    await keys.getByRole('button', { name: "Rotate this tenant's data key" }).click();
    await expect(page.getByRole('dialog', { name: /Rotate the data key of/ })).toBeVisible();
    await clean(page);
    await page.getByRole('dialog').getByRole('button', { name: 'Rotate the data key now' }).click();
    await expect(keys.getByRole('status').filter({ hasText: 'The data key was changed.' })).toBeVisible();
    await clean(page);
  });

  test('the delete and purge dialogs, open and with the id typed, have no violations', async ({
    page,
    platform,
  }) => {
    await asPlatformAdmin(page, platform, '/tenants/acme');
    await page.getByRole('button', { name: 'Delete this tenant' }).click();
    await expect(page.getByRole('dialog', { name: /^Delete / })).toBeVisible();
    await clean(page);
    await page.getByLabel('Type acme to confirm').fill('acme');
    await clean(page);
    await page.getByRole('dialog').getByRole('button', { name: 'Delete the tenant' }).click();
    await expect(page.getByRole('region', { name: 'Facts' })).toContainText('Deleted, kept until purged');
    await page.getByRole('button', { name: 'Purge this tenant' }).click();
    await expect(page.getByRole('dialog', { name: /^Purge / })).toBeVisible();
    await clean(page);
  });

  test('the dialog in the dark theme has no violations', async ({ page, platform }) => {
    await asPlatformAdmin(page, platform, '/tenants/acme');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.getByRole('button', { name: 'Delete this tenant' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await clean(page);
  });

  test('the audit log with its filters, download links, Health line and older entries has no violations', async ({
    page,
    platform,
  }) => {
    await asPlatformAdmin(page, platform);
    await expect(page.getByRole('region', { name: 'Health' })).toBeVisible();
    await clean(page);
    await page.goto(`${platform.origin(platform.hosts.platform)}/audit`);
    await expect(page.getByRole('link', { name: 'CSV file' })).toBeVisible();
    await clean(page);
  });

  test('the sign-in and not-an-admin pages have no violations', async ({ page, platform }) => {
    await page.goto(`${platform.origin(platform.hosts.platform)}/`);
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    await clean(page);
    await platform.signInAs(page.context(), 'ada@acme.example');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Not a platform admin' })).toBeVisible();
    await clean(page);
  });
});

test.describe('sign-up', () => {
  test.use({ platformOptions: { signup: { mode: 'approval', maxTenantsPerPerson: 3 } } });

  test('signed out, with the form and its messages, and when asked for, have no violations', async ({
    page,
    platform,
  }) => {
    await page.goto(`${platform.origin(platform.hosts.join)}/`);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'How it works' })).toBeVisible();
    await clean(page);

    await platform.signInAs(page.context(), 'ada@acme.example');
    await page.reload();
    await page.getByRole('button', { name: 'Ask for it' }).click();
    await expect(page.getByText('Give the name of your organisation.')).toBeVisible();
    await clean(page);

    await page.getByLabel('Name of your organisation').fill('Acme Claims');
    await expect(page.getByText('That address is free.')).toBeVisible();
    await page.getByLabel('Address', { exact: true }).fill('www');
    await expect(page.getByText('That address is not available. Choose another.')).toBeVisible();
    await clean(page);

    await page.getByLabel('Address', { exact: true }).fill('acme');
    await expect(page.getByText('That address is free.')).toBeVisible();
    await page.getByRole('button', { name: 'Ask for it' }).click();
    await expect(
      page.getByRole('heading', { level: 2, name: 'Asked for, waiting for approval' }),
    ).toBeVisible();
    await clean(page);
  });

  test('the list with a tenant waiting, and its page, have no violations', async ({ page, platform }) => {
    expect((await platform.signUp('ada@acme.example', 'Acme', 'acme')).status).toBe(201);
    await asPlatformAdmin(page, platform);
    await expect(page.getByRole('button', { name: 'Approve acme' })).toBeVisible();
    await clean(page);
    await page.getByRole('button', { name: 'Reject acme' }).click();
    await expect(page.getByRole('button', { name: 'Yes, reject it (acme)' })).toBeVisible();
    await clean(page);
    await page.goto(`${platform.origin(platform.hosts.platform)}/tenants/acme`);
    await expect(page.getByRole('region', { name: 'Waiting for approval' })).toBeVisible();
    await clean(page);
  });
});

test.describe('a tenant made by sign-up', () => {
  test.use({ platformOptions: { signup: { mode: 'open', maxTenantsPerPerson: 3 } } });

  test('the first-run checklist, and Connections with its Members, have no violations', async ({
    page,
    platform,
  }) => {
    expect((await platform.signUp('ada@acme.example', 'Acme', 'acme')).status).toBe(201);
    await platform.signInAs(page.context(), 'ada@acme.example');
    await page.goto(`${platform.origin('acme.app.localhost')}/first-run`);
    await expect(page.getByRole('heading', { level: 2, name: 'Connect Jira' })).toBeVisible();
    await clean(page);
    await page.goto(`${platform.origin('acme.app.localhost')}/settings/people`);
    await expect(panel(page, 'Members')).toBeVisible();
    await clean(page);
  });
});

test.describe('Connections', () => {
  test('with its messages, secrets and earlier settings, has no violations', async ({ page, platform }) => {
    await platform.makeTenant({ id: 'acme', admins: ['ada@acme.example'], connected: true });
    await openConnections(page, platform, 'acme.localhost', 'ada@acme.example');
    await clean(page);

    await addSecret(page, 'ACME_JIRA_EMAIL', 'bot@acme.example');
    await openPanel(page, 'Tracker');
    const part = panel(page, 'Tracker');
    await part.getByLabel('Project key').fill('claim');
    await part.getByRole('button', { name: 'Check these settings' }).click();
    await expect(part.getByRole('alert')).toBeVisible();
    await clean(page);

    await openPanel(page, 'Parts that are on');
    await panel(page, 'Parts that are on').getByRole('checkbox', { name: 'Reporting' }).check();
    await panel(page, 'Parts that are on').getByRole('button', { name: 'Save' }).click();
    await expect(panel(page, 'Parts that are on').getByRole('status')).toContainText('Saved.');
    await page.goto(page.url().replace('/settings/connections', '/settings/checks'));
    await panel(page, 'Earlier settings').getByText('Show', { exact: true }).click();
    await expect(panel(page, 'Earlier settings').getByRole('table')).toBeVisible();
    await clean(page);
  });

  test('the dark theme on Connections has no violations', async ({ page, platform }) => {
    await platform.makeTenant({ id: 'acme', admins: ['ada@acme.example'] });
    await openConnections(page, platform, 'acme.localhost', 'ada@acme.example');
    await page.getByRole('button', { name: 'Signed in as ada' }).click();
    await page.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.getByRole('heading', { level: 1 }).click();
    await clean(page);
  });
});
