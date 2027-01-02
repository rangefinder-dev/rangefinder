import { openConnections } from '../support/connections.ts';
import { PLATFORM_ADMIN } from '../support/platform.ts';
import { expect, test } from '../support/platform-fixtures.ts';
import { answerAt } from '../support/platform-pages.ts';

/** The walls between tenants, as a browser meets them: sessions, settings, work, and the platform's own API. */

const ADA = 'ada@acme.example';
const GUS = 'gus@globex.example';

test.describe('two tenants with their own Jira', () => {
  test.beforeEach(async ({ platform }) => {
    await platform.makeTenant({ id: 'acme', admins: [ADA], connected: true });
    await platform.makeTenant({ id: 'globex', admins: [GUS], connected: true });
  });

  test("each tenant's page shows its own work and nothing of the other's", async ({
    page,
    platform,
    browser,
  }) => {
    await platform.signInAs(page.context(), ADA);
    await page.goto(`${platform.origin('acme.localhost')}/`);
    await expect(page.getByText('Slice of acme: CLAIM-1').first()).toBeVisible();
    await expect(page.getByText('Slice of globex')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('globex');

    const gus = await platform.newPerson(browser, GUS);
    await gus.page.goto(`${platform.origin('globex.localhost')}/`);
    await expect(gus.page.getByText('Slice of globex: CLAIM-1').first()).toBeVisible();
    await expect(gus.page.locator('body')).not.toContainText('Slice of acme');
    // Each Jira was asked with its own account, and the other's was never asked.
    expect(platform.jiraOf('acme')?.requests.length).toBeGreaterThan(0);
    expect(platform.jiraOf('globex')?.requests.length).toBeGreaterThan(0);
    for (const [id, other] of [
      ['acme', 'globex'],
      ['globex', 'acme'],
    ] as const) {
      for (const r of platform.jiraOf(id)?.requests ?? []) {
        const auth = new Headers(r.init.headers).get('authorization') ?? '';
        const who = Buffer.from(auth.replace('Basic ', ''), 'base64').toString();
        expect(who).toBe(`bot@${id}.example:jira-token-of-${id}`);
        expect(who).not.toContain(other);
      }
    }
  });

  test("a tenant's admin is a stranger on another tenant's settings, in the page and in the API", async ({
    page,
    platform,
  }) => {
    // Signed in as acme's admin, the person reaches globex's host as just anyone it vouches for.
    await openConnections(page, platform, 'acme.localhost', ADA);
    await page.goto(`${platform.origin('globex.localhost')}/settings/connections`);
    await expect(page.getByText('Only an admin can change these settings.')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Tracker', exact: true })).toHaveCount(0);
    expect((await answerAt(page, platform, 'globex.localhost', '/api/tenant-settings')).status).toBe(403);
    expect((await answerAt(page, platform, 'globex.localhost', '/api/secrets')).status).toBe(403);
    // Nothing of acme's admins or secrets is in anything it was shown.
    await expect(page.locator('body')).not.toContainText(/acme/i);
  });

  test('a sign-in made for one tenant is not accepted by another, or by the platform page', async ({
    platform,
  }) => {
    const acme = { provider: 'acme', email: ADA };
    expect((await platform.rawCall('acme.localhost', 'GET', '/api/me', { as: acme })).status).toBe(200);
    expect((await platform.rawCall('globex.localhost', 'GET', '/api/me', { as: acme })).status).toBe(401);
    expect(
      (await platform.rawCall('platform.localhost', 'GET', '/platform-api/tenants', { as: acme })).status,
    ).toBe(401);
    // The platform's own sign-in is no way into a tenant, even for a platform admin.
    const pat = { provider: 'platform', email: PLATFORM_ADMIN };
    expect((await platform.rawCall('acme.localhost', 'GET', '/api/me', { as: pat })).status).toBe(401);
  });

  test("the platform's API is not on a tenant's host, nor a tenant's API on the platform's", async ({
    page,
    platform,
  }) => {
    await platform.signInAs(page.context(), PLATFORM_ADMIN);
    const onTenant = await answerAt(page, platform, 'acme.localhost', '/platform-api/tenants');
    expect([onTenant.status, onTenant.json.error]).toEqual([404, 'not_found']);
    expect(onTenant.text).not.toContain('globex');
    // No sign-up API either (the app's own page answers an address it does not know, which is not JSON).
    expect((await answerAt(page, platform, 'acme.localhost', '/signup-api/info')).json.mode).toBeUndefined();
    expect((await answerAt(page, platform, platform.hosts.platform, '/api/slices')).status).toBe(404);
    // The platform page, with its tenants, is not what a tenant's host serves at the same address.
    await page.goto(`${platform.origin('acme.localhost')}/tenants/globex`);
    await expect(page.getByRole('heading', { level: 1, name: 'Tenants' })).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('Rangefinder platform');
  });

  test('a name that no tenant has gets "unknown tenant", and tells nothing of the others', async ({
    page,
    platform,
  }) => {
    const nobody = await answerAt(page, platform, 'nobody.localhost', '/api/me');
    expect([nobody.status, nobody.json]).toEqual([404, { error: 'unknown_tenant' }]);
    expect(nobody.text).not.toMatch(/acme|globex/);
  });
});

test.describe('two tenants made by sign-up', () => {
  test.use({ platformOptions: { signup: { mode: 'open', maxTenantsPerPerson: 1 } } });

  test("one tenant's session cookie is not accepted by the other, even renamed", async ({
    platform,
    browser,
  }) => {
    expect((await platform.signUp(ADA, 'Acme', 'acme')).status).toBe(201);
    expect((await platform.signUp(GUS, 'Globex', 'globex')).status).toBe(201);
    const a = 'acme.app.localhost';
    const b = 'globex.app.localhost';

    const ada = await platform.newPerson(browser, ADA);
    await ada.page.goto(`${platform.origin(a)}/`);
    await expect(ada.page.getByRole('button', { name: 'Signed in as ada' })).toBeVisible();
    const gus = await platform.newPerson(browser, GUS);
    await gus.page.goto(`${platform.origin(b)}/`);
    await expect(gus.page.getByRole('button', { name: 'Signed in as gus' })).toBeVisible();

    const adaCookies = (await ada.context.cookies(platform.origin(a))).filter((c) => c.httpOnly);
    const gusCookies = (await gus.context.cookies(platform.origin(b))).filter((c) => c.httpOnly);
    expect(adaCookies.length).toBeGreaterThan(0);
    expect(gusCookies.length).toBeGreaterThan(0);

    // A person with no sign-in of their own at globex, carrying ada's cookie as it is, and under globex's cookie name.
    const thief = await platform.newPerson(browser);
    const stolen = adaCookies.map((c) => `${c.name}=${c.value}`).join('; ');
    expect((await platform.rawCall(b, 'GET', '/api/me', { cookie: stolen })).status).toBe(401);
    const renamed = adaCookies.map((c, i) => `${gusCookies[i]?.name ?? c.name}=${c.value}`).join('; ');
    expect((await platform.rawCall(b, 'GET', '/api/me', { cookie: renamed })).status).toBe(401);
    // In the browser: ada's session on acme, and nobody on globex.
    await thief.context.addCookies(
      adaCookies.map((c) => ({ name: c.name, value: c.value, url: platform.origin(b), httpOnly: true })),
    );
    expect((await answerAt(thief.page, platform, b, '/api/me')).status).toBe(401);
    // Ada's own cookie still works for her, at her own tenant.
    expect((await platform.rawCall(a, 'GET', '/api/me', { cookie: stolen })).status).toBe(200);

    // And ada, a stranger at globex, is told she is not a member there, and is shown nothing of it.
    await ada.page.goto(`${platform.origin(b)}/settings/connections`);
    await expect(
      ada.page.getByRole('heading', { level: 1, name: 'You are not a member of this organisation' }),
    ).toBeVisible();
    await expect(ada.page.getByText(ADA)).toBeVisible();
    await expect(ada.page.getByRole('region', { name: 'Tracker', exact: true })).toHaveCount(0);
    expect((await answerAt(ada.page, platform, b, '/api/tenant-settings')).status).toBe(403);
  });
});
