import { PLATFORM_ADMIN } from '../../packages/e2e/support/platform.ts';
import { expect, test } from '../../packages/e2e/support/platform-fixtures.ts';
import { shoot } from './shoot.ts';

/**
 * The multi-tenant platform: the platform admin's page, self-service sign-up and a tenant's
 * connections page with the choice of backends. The hosts are `*.localhost` names of a local test
 * server, the people are made up, and every connection is a fake.
 */
const ADA = 'ada@acme.example';

test.use({
  viewport: { width: 1280, height: 800 },
  platformOptions: { signup: { mode: 'open', maxTenantsPerPerson: 1 } },
});

test('the platform, with made-up tenants', async ({ page, platform }) => {
  await platform.makeTenant({ id: 'acme', name: 'Acme Claims', admins: [ADA], connected: true });
  await platform.makeTenant({ id: 'globex', name: 'Globex Quotes', admins: ['bob@globex.example'] });

  await platform.signInAs(page.context(), PLATFORM_ADMIN);
  await page.goto(platform.origin(platform.hosts.platform));
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  await page.waitForLoadState('networkidle');
  await shoot(page, 'platform-tenants');

  await platform.signInAs(page.context(), 'dana@initech.example');
  await page.goto(platform.origin(platform.hosts.join));
  await expect(page.getByRole('heading', { level: 1, name: 'Make your organisation a home' })).toBeVisible();
  await page.getByLabel('Name of your organisation').fill('Initech Delivery');
  await expect(page.getByText('That address is free.')).toBeVisible();
  await shoot(page, 'signup');

  await platform.signInAs(page.context(), ADA);
  await page.goto(`${platform.origin('acme.localhost')}/settings/connections`);
  await expect(page.getByRole('heading', { level: 1, name: 'Connections' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  const source = page.getByRole('region', { name: 'Source control', exact: true });
  await source.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, -70));
  await shoot(page, 'backends');
});
