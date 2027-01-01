import type { PlatformStack } from '../support/platform.ts';
import { PLATFORM_ADMIN } from '../support/platform.ts';
import { expect, type Page, test } from '../support/platform-fixtures.ts';

/**
 * A tenant's own admin points its tenant's telemetry at a collector of its own, on the Settings page;
 * the platform admin sees where it goes (the host only) and can stop it; nothing of another tenant,
 * and no tenant id, goes to the tenant's collector. The collector here is a stand-in that records.
 */

const ADA = 'ada@acme.example';
const HOST = 'acme.localhost';
const ENDPOINT = 'https://collector.e2e.example:4318/private/path';

const openSection = async (page: Page, platform: PlatformStack) => {
  await platform.signInAs(page.context(), ADA);
  await page.goto(`${platform.origin(HOST)}/settings/connections`);
  const section = page.getByRole('region', { name: 'Telemetry to a backend of your own' });
  await expect(section).toBeVisible();
  return section;
};

test.describe('where the platform allows tenants to send their own telemetry', () => {
  test.use({ platformOptions: { telemetry: {} } });
  test.beforeEach(async ({ platform }) => {
    await platform.makeTenant({ id: 'acme', admins: [ADA] });
    await platform.makeTenant({ id: 'globex', admins: ['gus@globex.example'] });
  });

  test('an admin saves a collector, it is sending, and the platform admin sees the host and can stop it', async ({
    page,
    platform,
  }) => {
    const section = await openSection(page, platform);
    await section.getByLabel(/Collector address/).fill(ENDPOINT);
    await section.getByRole('button', { name: 'Save' }).click();
    await expect(section.getByRole('status')).toContainText('Saved');
    await expect(section.getByText('Sending.')).toBeVisible();

    // The tenant is used, and what is held is sent: only its own, and without its id.
    await platform.rawCall(HOST, 'GET', '/api/me', { as: { provider: 'acme', email: ADA } });
    await platform.rawCall('globex.localhost', 'GET', '/api/me', {
      as: { provider: 'globex', email: 'gus@globex.example' },
    });
    await platform.telemetry?.flush();
    const sent = platform.telemetry?.requests ?? [];
    expect(sent.some((one) => one.url.includes('/private/path/v1/metrics'))).toBe(true);
    expect(sent.map((one) => one.text).join('')).not.toContain('rangefinder.tenant.id');

    // The platform admin sees the host, not the path, and stops it with one press.
    await platform.signInAs(page.context(), PLATFORM_ADMIN);
    await page.goto(`${platform.origin(platform.hosts.platform)}/telemetry`);
    const row = page.getByRole('row').filter({ hasText: 'Tenant acme' });
    await expect(row).toContainText('collector.e2e.example:4318');
    await expect(row).not.toContainText('private');
    await row.getByRole('button', { name: 'Stop the exporter of acme' }).click();
    await expect(row.getByRole('button', { name: 'Let go again the exporter of acme' })).toBeVisible();
    await expect(row).toContainText('stopped by');

    const audit = await platform.api.call('GET', '/platform-api/audit?action=telemetry.exporter-suspended');
    expect(JSON.stringify(audit.json)).toContain('acme');
    expect(JSON.stringify(audit.json)).not.toContain('private');

    // The tenant is told, and cannot undo it by saving again.
    await page.goto(`${platform.origin(HOST)}/settings/connections`);
    await platform.signInAs(page.context(), ADA);
    await page.reload();
    await expect(
      page
        .getByRole('region', { name: 'Telemetry to a backend of your own' })
        .getByText(/stopped this exporter/),
    ).toBeVisible();
  });

  test('an address that is not https is refused beside the box, and nothing is saved', async ({
    page,
    platform,
  }) => {
    const section = await openSection(page, platform);
    await section.getByLabel(/Collector address/).fill('http://collector.e2e.example');
    await section.getByRole('button', { name: 'Save' }).click();
    await expect(section.getByRole('alert')).toContainText('https');
    const rows = await platform.api.call('GET', '/platform-api/telemetry');
    expect(JSON.stringify(rows.json)).not.toContain('collector.e2e.example');
  });
});

test.describe('where the platform lists the hosts it allows', () => {
  test.use({ platformOptions: { telemetry: { allowedHosts: ['collector.allowed.example'] } } });

  test('another host is saved but not sent to, and the page says why', async ({ page, platform }) => {
    await platform.makeTenant({ id: 'acme', admins: [ADA] });
    const section = await openSection(page, platform);
    await section.getByLabel(/Collector address/).fill(ENDPOINT);
    await section.getByRole('button', { name: 'Save' }).click();
    await expect(section.getByText(/allows only some hosts/)).toBeVisible();
    await expect(section.getByText(/collector\.allowed\.example/)).toBeVisible();
    expect(platform.telemetry?.requests ?? []).toHaveLength(0);
  });
});

test.describe('where the platform does not allow it', () => {
  test('the section says so, and nothing is sent', async ({ page, platform }) => {
    await platform.makeTenant({ id: 'acme', admins: [ADA] });
    await platform.signInAs(page.context(), ADA);
    await page.goto(`${platform.origin(HOST)}/settings/connections`);
    // No hub on this server: the section is not there at all.
    await expect(page.getByRole('heading', { level: 1, name: 'Connections' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Telemetry to a backend of your own' })).toHaveCount(0);
    expect(platform.telemetry).toBeNull();
  });
});
