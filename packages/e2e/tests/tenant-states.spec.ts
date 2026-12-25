import { PLATFORM_ADMIN } from '../support/platform.ts';
import { expect, test } from '../support/platform-fixtures.ts';
import { answerAt } from '../support/platform-pages.ts';

/** What a person sees when a tenant is suspended, waiting for approval, or being asked too much. */

const ADA = 'ada@acme.example';

test.describe('a suspended tenant', () => {
  test('answers a browser with a plain page, and the app in it says so in words', async ({
    page,
    platform,
  }) => {
    await platform.makeTenant({ id: 'acme', admins: [ADA], connected: true });
    await platform.signInAs(page.context(), ADA);
    await page.goto(`${platform.origin('acme.localhost')}/`);
    await expect(page.getByText('Slice of acme: CLAIM-1').first()).toBeVisible();

    // Suspended while the page is open: the next thing it asks for is refused, in words.
    expect((await platform.api.call('POST', '/platform-api/tenants/acme/suspend')).status).toBe(200);
    await page.getByRole('link', { name: 'Audit', exact: true }).click();
    await page.getByRole('button', { name: 'Run the audit' }).click();
    await expect(page.getByText('This organisation is suspended.')).toBeVisible();

    // A fresh visit gets the plain page.
    const fresh = await page.goto(`${platform.origin('acme.localhost')}/`);
    expect(fresh?.status()).toBe(503);
    await expect(page.locator('body')).toContainText(/suspended|unavailable/i);
    await expect(page.locator('body')).not.toContainText('Slice of acme');

    expect((await platform.api.call('POST', '/platform-api/tenants/acme/resume')).status).toBe(200);
    await page.goto(`${platform.origin('acme.localhost')}/`);
    await expect(page.getByText('Slice of acme: CLAIM-1').first()).toBeVisible();
  });
});

test.describe('limits', () => {
  test.use({ platformOptions: { limits: { tenantRequests: { perMinute: 1, burst: 4 } } } });

  test('a tenant asked too often says so in words, not "something went wrong"', async ({
    page,
    platform,
  }) => {
    await platform.makeTenant({ id: 'acme', admins: [ADA] });
    await platform.signInAs(page.context(), ADA);
    await page.goto(`${platform.origin('acme.localhost')}/`);
    // The page's own requests use up the burst; whichever is refused says why.
    await page.getByRole('link', { name: 'Audit', exact: true }).click();
    await page.getByRole('link', { name: 'Slices', exact: true }).click();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Too many requests just now.' }).first(),
    ).toBeVisible();
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
    const refused = await platform.rawCall('acme.localhost', 'GET', '/api/me', {
      as: { provider: 'acme', email: ADA },
    });
    expect([refused.status, refused.json.error]).toEqual([429, 'rate_limited']);
  });
});

test.describe('limits on the platform page', () => {
  test.use({ platformOptions: { limits: { platformAdminRequests: { perMinute: 1, burst: 14 } } } });

  test('the platform page says so in words when it asks too often', async ({ page, platform }) => {
    await platform.signInAs(page.context(), PLATFORM_ADMIN);
    await page.goto(`${platform.origin(platform.hosts.platform)}/`);
    await expect(page.getByRole('heading', { level: 1, name: 'Tenants' })).toBeVisible();
    // Each page asks for its list; the burst is used up in a few moves, and then it says so in words.
    const alert = page.getByRole('alert').filter({ hasText: 'Too many requests just now.' });
    for (let move = 0; move < 12 && !(await alert.isVisible()); move += 1) {
      await page
        .getByLabel('Main')
        .getByRole('link', { name: move % 2 === 0 ? 'Audit log' : 'Tenants' })
        .click();
      await page.getByRole('heading', { level: 1 }).first().waitFor();
    }
    await expect(alert.first()).toBeVisible();
    // The audit log is not shown as empty when it could not be read.
    await expect(page.getByText('Nothing has been done yet.')).toHaveCount(0);
  });
});

test.describe('a tenant waiting for approval', () => {
  test.use({ platformOptions: { signup: { mode: 'approval', maxTenantsPerPerson: 1 } } });

  test('shows a plain page to a browser, and fixed words to the app', async ({ page, platform }) => {
    expect((await platform.signUp(ADA, 'Acme', 'acme')).status).toBe(201);
    const shown = await page.goto(`${platform.origin('acme.app.localhost')}/`);
    expect(shown?.status()).toBe(503);
    await expect(page.locator('body')).toContainText('waiting for a platform administrator to approve');
    const asked = await answerAt(page, platform, 'acme.app.localhost', '/api/me');
    expect([asked.status, asked.json]).toEqual([503, { error: 'tenant_pending' }]);
    // The sign-in is not offered either.
    expect((await page.goto(`${platform.origin('acme.app.localhost')}/auth/login`))?.status()).toBe(503);
  });
});
