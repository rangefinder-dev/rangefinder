import { PLATFORM_ADMIN, type PlatformStack } from '../support/platform.ts';
import { expect, type Page, test } from '../support/platform-fixtures.ts';

/**
 * A platform admin sets a tenant its own limits and reads what each tenant has used, on the Platform
 * page (Usage, and a tenant's Limits and use), and writes a tenant's vault secrets as it is made.
 */

const ADA = 'ada@acme.example';

test.use({
  platformOptions: {
    limits: {
      tenantRequests: { perMinute: 600 },
      tenantOutbound: { limit: 500, windowMs: 3_600_000 },
      tenantModelCalls: { limit: 20, windowMs: 86_400_000 },
    },
  },
});

const asPlatformAdmin = async (page: Page, platform: PlatformStack, path: string) => {
  await platform.signInAs(page.context(), PLATFORM_ADMIN);
  await page.goto(`${platform.origin(platform.hosts.platform)}${path}`);
};

test.describe('limits and use on the Platform page', () => {
  test.beforeEach(async ({ platform }) => {
    await platform.makeTenant({ id: 'acme', name: 'Acme', admins: [ADA] });
    await platform.makeTenant({ id: 'globex', name: 'Globex', admins: ['gus@globex.example'] });
  });

  test("a tenant's limit is set from its page, applies at once, and shows on the Usage page and in the audit log", async ({
    page,
    platform,
  }) => {
    await asPlatformAdmin(page, platform, '/tenants/acme');
    const panel = page.getByRole('region', { name: 'Limits and use' });
    await expect(panel.getByLabel('Model calls a day')).toHaveAttribute('placeholder', "The platform's: 20");
    await panel.getByLabel('Model calls a day').fill('5');
    await panel.getByRole('button', { name: 'Save the limits' }).click();
    await expect(panel.getByRole('status')).toContainText('Saved. The limits apply at once.');

    await page.getByLabel('Main').getByRole('link', { name: 'Usage' }).click();
    const table = page.getByRole('table', { name: "Each tenant's use and limits" });
    const acme = table.getByRole('row').filter({ hasText: 'Acme' });
    await expect(acme).toContainText('0 of 5');
    await expect(acme).toContainText('Set for this tenant');
    await expect(table.getByRole('row').filter({ hasText: 'Globex' })).toContainText('0 of 20');

    const api = await platform.api.call('GET', '/platform-api/usage');
    expect(api.json.limitsOn).toBe(true);
    const audit = await platform.api.call('GET', '/platform-api/audit?action=tenant.limits-changed');
    expect(JSON.stringify(audit.json)).toContain('"modelCallsPerDay":5');
    // The page and the API hold numbers only.
    expect(JSON.stringify(api.json)).not.toContain(ADA);
  });

  test('requests to a tenant are counted, and a limit of 1 a minute turns the second one away', async ({
    page,
    platform,
  }) => {
    const set = await platform.api.call('PUT', '/platform-api/tenants/acme/limits', { requestsPerMinute: 1 });
    expect(set.status).toBe(200);
    const first = await platform.rawCall('acme.localhost', 'GET', '/api/me');
    const second = await platform.rawCall('acme.localhost', 'GET', '/api/me');
    expect([first.status, second.status]).toContain(429);
    await asPlatformAdmin(page, platform, '/usage');
    const acme = page
      .getByRole('table', { name: "Each tenant's use and limits" })
      .getByRole('row')
      .filter({ hasText: 'Acme' });
    await expect(acme).toContainText('Limit 1 a minute (set for this tenant)');
    await expect(acme).toContainText(/\d+ let in, [1-9]\d* turned away/);
  });

  test('a limit that is not a number is refused in words and nothing is saved', async ({
    page,
    platform,
  }) => {
    await asPlatformAdmin(page, platform, '/tenants/acme');
    const panel = page.getByRole('region', { name: 'Limits and use' });
    await panel.getByLabel('Requests a minute').fill('plenty');
    await panel.getByRole('button', { name: 'Save the limits' }).click();
    await expect(panel.getByRole('alert')).toContainText('whole number of 1 or more');
    const usage = await platform.api.call('GET', '/platform-api/usage');
    expect(JSON.stringify(usage.json)).not.toContain('plenty');
  });
});

test.describe('secrets written when a tenant is made', () => {
  test("go into the tenant's vault: its admin sees the name and never the value, and the platform answers and logs neither", async ({
    page,
    platform,
  }) => {
    const value = 'vault-value-from-the-platform-admin';
    await platform.makeTenant({ id: 'acme', admins: [ADA], secrets: { ACME_JIRA_TOKEN: value } });
    await platform.signInAs(page.context(), ADA);
    await page.goto(`${platform.origin('acme.localhost')}/settings`);
    // What the tenant's admin can read back is the name, as the page's own list is built from it.
    const listed = await page.request.get(`${platform.origin('acme.localhost')}/api/secrets`);
    expect(listed.status()).toBe(200);
    const body = await listed.text();
    expect(body).toContain('ACME_JIRA_TOKEN');
    expect(body).not.toContain(value);
    await expect(page.locator('body')).not.toContainText(value);
    const audit = await platform.api.call('GET', '/platform-api/audit?action=tenant.created');
    expect(audit.text).not.toContain(value);
    expect(audit.text).not.toContain('ACME_JIRA_TOKEN');
    const shown = await platform.api.call('GET', '/platform-api/tenants/acme');
    expect(shown.text).not.toContain(value);
  });

  test('a secret the vault cannot hold refuses the whole tenant, in words', async ({ platform }) => {
    const refused = await platform.api.call('POST', '/platform-api/tenants', {
      id: 'acme',
      hosts: ['acme.localhost'],
      admins: [ADA],
      identity: { kind: 'platform' },
      secrets: { 'not a name': 'x' },
    });
    expect(refused.status).toBe(422);
    expect((await platform.api.call('GET', '/platform-api/tenants/acme')).status).toBe(404);
  });
});
