import { addSecret, openConnections, panel } from '../support/connections.ts';
import { PLATFORM_ADMIN, type PlatformStack } from '../support/platform.ts';
import { expect, type Page, test } from '../support/platform-fixtures.ts';
import { answerAt } from '../support/platform-pages.ts';

/**
 * Changing a tenant's own data key from the Platform page (Tenants, a tenant, Keys). The tenant
 * keeps working afterwards: its admin is still signed in, the secrets they saved are still used
 * (Jira is read with them), and a secret saved after is kept under the new key.
 */

const ADA = 'ada@acme.example';
const HOST = 'acme.localhost';
const ROTATE = "Rotate this tenant's data key";

const openKeys = async (page: Page, platform: PlatformStack, id = 'acme') => {
  await platform.signInAs(page.context(), PLATFORM_ADMIN);
  await page.goto(`${platform.origin(platform.hosts.platform)}/tenants/${id}`);
  const keys = page.getByRole('region', { name: 'Keys' });
  await expect(keys).toBeVisible();
  return keys;
};

test.describe('rotating a tenant data key', () => {
  test.beforeEach(async ({ platform }) => {
    await platform.makeTenant({ id: 'acme', admins: [ADA] });
  });

  test('asks first and sends nothing until it is confirmed; cancelling leaves everything as it was', async ({
    page,
    platform,
  }) => {
    const keys = await openKeys(page, platform);
    await keys.getByRole('button', { name: ROTATE }).click();
    // A modal dialog with its own name: the rest of the page is behind it.
    const ask = page.getByRole('dialog', { name: /Rotate the data key of/ });
    await expect(ask).toBeVisible();
    await expect(ask).toHaveAttribute('aria-modal', 'true');
    await expect(ask).toContainText('stops answering for a moment');
    await expect(ask).toContainText('all done or none of it is');
    // Escape closes it and puts focus back on the button that opened it; nothing was sent.
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await expect(keys.getByRole('button', { name: ROTATE })).toBeFocused();
    await keys.getByRole('button', { name: ROTATE }).click();
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(ask).toHaveCount(0);
    const audit = await platform.api.call('GET', '/platform-api/audit?action=tenant.key-rotated');
    expect(audit.json.entries).toEqual([]);
  });

  test('the tenant keeps working: its admin still signs in, the saved secrets are still used, and a new one is kept', async ({
    page,
    platform,
    browser,
  }) => {
    const jira = platform.fakeJiraFor('acme');
    expect(jira).toBeTruthy();
    // The tenant's admin saves two secrets, as the page does.
    await openConnections(page, platform, HOST, ADA);
    await addSecret(page, 'ACME_JIRA_EMAIL', 'vault-bot@acme.example');
    await addSecret(page, 'ACME_JIRA_TOKEN', 'the-jira-token-of-acme');

    // The platform admin changes the tenant's data key, on the tenant's page.
    const admin = await platform.newPerson(browser, PLATFORM_ADMIN);
    const keys = await openKeys(admin.page, platform);
    await expect(keys).toContainText("The audit log holds no change of this tenant's data key.");
    await keys.getByRole('button', { name: ROTATE }).click();
    await keys.page().getByRole('dialog').getByRole('button', { name: 'Rotate the data key now' }).click();
    await expect(keys.getByRole('status').filter({ hasText: 'The data key was changed.' })).toContainText(
      '2 secrets and 0 personal tokens were sealed again.',
    );
    await expect(keys).toContainText(/Last change of this tenant's data key: .* UTC, by /);
    // No key, and no secret, is anywhere on the page.
    await expect(admin.page.locator('body')).not.toContainText('the-jira-token-of-acme');

    // The tenant's admin, still signed in, reloads: the secrets are listed, and Jira is read with them.
    await page.goto(`${platform.origin(HOST)}/settings/connections`);
    await expect(page.getByRole('heading', { level: 1, name: 'Connections' })).toBeVisible();
    const part = panel(page, 'Tracker');
    await part.getByLabel('Backend').selectOption('jira');
    await part.getByLabel('Jira address').fill('https://acme.atlassian.net');
    await part.getByLabel('Project key').fill('CLAIM');
    await part.getByLabel('Name of the secret that holds the Jira email').selectOption('ACME_JIRA_EMAIL');
    await part.getByLabel('Name of the secret that holds the Jira token').selectOption('ACME_JIRA_TOKEN');
    await part.getByRole('button', { name: 'Read statuses from Jira' }).click();
    await expect(
      part.getByRole('group', { name: 'Jira statuses and their stages' }).getByRole('status'),
    ).toContainText('Filled in from Jira.');
    // A secret saved now is sealed under the new key, and a second change finds both.
    await addSecret(page, 'ACME_LATER', 'saved-after-the-change');
    await keys.getByRole('button', { name: ROTATE }).click();
    await keys.page().getByRole('dialog').getByRole('button', { name: 'Rotate the data key now' }).click();
    await expect(keys.getByRole('status').filter({ hasText: 'The data key was changed.' })).toContainText(
      '3 secrets and 0 personal tokens were sealed again.',
    );
    await part.getByRole('button', { name: 'Read statuses from Jira' }).click();
    await expect(
      part.getByRole('group', { name: 'Jira statuses and their stages' }).getByRole('status'),
    ).toContainText('Filled in from Jira.');
  });

  test('is in the audit log as a tenant key change, by the platform admin, with counts and no key', async ({
    page,
    platform,
  }) => {
    const keys = await openKeys(page, platform);
    await keys.getByRole('button', { name: ROTATE }).click();
    await keys.page().getByRole('dialog').getByRole('button', { name: 'Rotate the data key now' }).click();
    await expect(keys.getByRole('status').filter({ hasText: 'The data key was changed.' })).toBeVisible();
    // A tenant that never saved a secret has no settings file yet: there was nothing to seal again.
    await expect(keys).toContainText('no settings file yet, so there was nothing to seal again');
    await page.getByLabel('Main').getByRole('link', { name: 'Audit log' }).click();
    const log = page.getByRole('table', { name: 'Audit log' });
    await expect(log.getByRole('row').filter({ hasText: 'Tenant key rotated' })).toContainText('acme');
    await expect(log.getByRole('row').filter({ hasText: 'Tenant key rotated' })).toContainText(
      PLATFORM_ADMIN,
    );
    const entries = await platform.api.call('GET', '/platform-api/audit?action=tenant.key-rotated');
    expect(entries.text).not.toMatch(/[A-Za-z0-9+/]{43}=/);
  });

  test('the tenant answers before the change and after it, built from its new key', async ({ platform }) => {
    // The change itself is quick, so only the answers on either side of it are looked at here:
    // before, the tenant answers; after, it answers again, built from its new key. (The 503 while it runs is in the server tests.)
    expect((await platform.rawCall(HOST, 'GET', '/healthz')).status).toBe(200);
    const res = await platform.api.call('POST', '/platform-api/tenants/acme/rotate-key', { confirm: 'acme' });
    expect(res.status).toBe(200);
    expect((await platform.rawCall(HOST, 'GET', '/healthz')).status).toBe(200);
  });

  test('a tenant admin, and a request from another site, cannot do it; the platform API answers each in words', async ({
    page,
    platform,
  }) => {
    await platform.signInAs(page.context(), ADA);
    // On the tenant's own host there is no platform API at all.
    const there = await answerAt(page, platform, HOST, '/platform-api/tenants/acme/rotate-key');
    expect(there.status).toBe(404);
    // On the platform host a tenant admin is not a platform admin.
    const here = await answerAt(page, platform, platform.hosts.platform, '/platform-api/tenants');
    expect(here.status).toBe(403);
    // A write that says it came from another site is refused before anything is done.
    const refused = await platform.rawCall(
      platform.hosts.platform,
      'POST',
      '/platform-api/tenants/acme/rotate-key',
      {
        as: { provider: 'platform', email: PLATFORM_ADMIN },
        body: { confirm: 'acme' },
        headers: { 'sec-fetch-site': 'cross-site' },
      },
    );
    expect(refused.status).toBe(403);
    expect(refused.json.error).toBe('cross_site');
    const audit = await platform.api.call('GET', '/platform-api/audit?action=tenant.key-rotated');
    expect(audit.json.entries).toEqual([]);
  });
});

test.describe('where there is nothing to rotate', () => {
  test.use({ platformOptions: { listedTenant: true } });

  test('a tenant listed in the platform file has no key kept here, so the page offers no button', async ({
    page,
    platform,
  }) => {
    await platform.signInAs(page.context(), PLATFORM_ADMIN);
    await page.goto(`${platform.origin(platform.hosts.platform)}/tenants/listed`);
    await expect(page.getByText('This tenant is listed in the platform file.')).toBeVisible();
    await expect(page.getByRole('button', { name: ROTATE })).toHaveCount(0);
    const res = await platform.api.call('POST', '/platform-api/tenants/listed/rotate-key', {
      confirm: 'listed',
    });
    expect(res.status).toBe(409);
    expect(res.json.error).toBe('listed_in_file');
  });
});
