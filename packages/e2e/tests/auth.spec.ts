import { expect, test } from '../support/fixtures.ts';
import { openUserMenu } from '../support/pages.ts';

// Sign-in at a stand-in OpenID Connect provider: a small server on localhost that sends the browser
// straight back signed in as whoever the test says.
// fetch, the browser through a route that sends it straight back signed in as whoever the test says.
test.use({ stackOptions: { identity: 'oidc', admins: ['admin@example.test'] } });

test.describe('signing in and out', () => {
  test('a visitor who is not signed in is sent to the provider and comes back signed in, to the page asked for', async ({
    page,
    stack,
  }) => {
    stack.idp?.signInAs('admin@example.test', 'Ada Admin');
    await page.goto('/slices/CLAIM-1');
    await expect(page).toHaveURL(/\/slices\/CLAIM-1$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('CLAIM-1');
    await expect(page.getByRole('button', { name: 'Signed in as Ada Admin' })).toBeVisible();
    expect(stack.idp?.visits).toBe(1);
  });

  test('stays signed in across pages and reloads without going back to the provider', async ({
    page,
    stack,
  }) => {
    stack.idp?.signInAs('admin@example.test', 'Ada Admin');
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Signed in as Ada Admin' })).toBeVisible();
    await page.goto('/board');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Team board' })).toBeVisible();
    expect(stack.idp?.visits).toBe(1);
  });

  test('the session is a cookie the page cannot read', async ({ page, context, stack }) => {
    stack.idp?.signInAs('admin@example.test', 'Ada Admin');
    await page.goto('/');
    await expect(page.getByRole('button', { name: /^Signed in as/ })).toBeVisible();
    const cookies = await context.cookies();
    const session = cookies.find((cookie) => cookie.name.includes('rangefinder_session'));
    expect(session?.httpOnly).toBe(true);
    expect(session?.sameSite).toBe('Lax');
    expect(await page.evaluate(() => document.cookie)).not.toContain('rangefinder_session');
  });

  test('signing out ends the session: the next request is not signed in', async ({
    page,
    stack,
    request,
  }) => {
    stack.idp?.signInAs('admin@example.test', 'Ada Admin');
    await page.goto('/');
    const menu = await openUserMenu(page);
    const gone = page.waitForResponse((response) => response.url().endsWith('/auth/logout'));
    await menu.getByRole('button', { name: 'Sign out' }).click();
    expect((await gone).status()).toBe(200);
    // A request with no cookie is refused, and so is this browser's now.
    expect((await request.get('/api/me')).status()).toBe(401);
    // The browser's own cookie is gone too: it is sent to the provider again, which is where it ends up.
    await expect.poll(() => stack.idp?.visits).toBe(2);
  });

  test('after signing out, the page asks to sign in again rather than saying sign-in failed', async ({
    page,
    stack,
  }) => {
    stack.idp?.signInAs('admin@example.test', 'Ada Admin');
    await page.goto('/');
    const menu = await openUserMenu(page);
    await menu.getByRole('button', { name: 'Sign out' }).click();
    // Back at the provider and signed in again as the person it knows.
    await expect.poll(() => stack.idp?.visits).toBe(2);
    await expect(page.getByRole('button', { name: 'Signed in as Ada Admin' })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('another person can sign in after the first signs out', async ({ page, stack }) => {
    stack.idp?.signInAs('admin@example.test', 'Ada Admin');
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Signed in as Ada Admin' })).toBeVisible();
    stack.idp?.signInAs('member@example.test', 'Max Member');
    const menu = await openUserMenu(page);
    await menu.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByRole('button', { name: 'Signed in as Max Member' })).toBeVisible();
  });

  test('a provider that refuses the code leaves a plain page with a way to try again', async ({
    page,
    stack,
  }) => {
    stack.idp?.signInAs('admin@example.test', 'Ada Admin');
    stack.idp?.failNextToken();
    await page.goto('/');
    await expect(page.getByText(/^Not signed in:/)).toBeVisible();
    await page.getByRole('link', { name: 'Try again' }).click();
    await expect(page.getByRole('button', { name: 'Signed in as Ada Admin' })).toBeVisible();
  });

  test('a request to the API with no session is refused, with nothing of the data in the answer', async ({
    request,
  }) => {
    const answer = await request.get('/api/slices');
    expect(answer.status()).toBe(401);
    expect(await answer.text()).not.toContain('CLAIM-1');
  });
});

test.describe('what a person who is not an admin sees', () => {
  test.beforeEach(async ({ stack }) => {
    stack.idp?.signInAs('member@example.test', 'Max Member');
  });

  test('the menu leaves out the admin pages, and Settings is there to read', async ({ page }) => {
    await page.goto('/');
    const menu = await openUserMenu(page);
    await expect(page.getByRole('button', { name: 'Signed in as Max Member' })).toBeVisible();
    await expect(menu.getByRole('link', { name: 'Settings' })).toBeVisible();
    await expect(menu.getByRole('link', { name: 'Setup check' })).toHaveCount(0);
    await expect(menu.getByRole('link', { name: 'First-run checklist' })).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: 'first-run checklist' })).toHaveCount(0);
  });

  test('Settings shows what is set but offers nothing to change', async ({ page }) => {
    await page.goto('/settings/rules');
    await expect(page.getByRole('heading', { level: 1, name: 'Rules and limits' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Work-in-progress limits' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Save the secret' })).toHaveCount(0);
  });

  test('the Setup check is refused to them, by the server as well as the menu', async ({ page }) => {
    const refused = page.waitForResponse(
      (response) => response.url().includes('/api/check') && response.status() === 403,
    );
    await page.goto('/check');
    await refused;
    await expect(page.getByText('Everything that is set up is working.')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Tracker' })).toHaveCount(0);
  });

  test('the settings routes only an admin may use answer 403 to them', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('button', { name: /^Signed in as/ })).toBeVisible();
    const statuses = await page.evaluate(async () => {
      const paths = ['/api/settings/suggest/status-map', '/api/settings/drift'];
      return Promise.all(paths.map(async (path) => (await fetch(path)).status));
    });
    expect(statuses).toEqual([403, 403]);
  });

  test('an admin, signed in at the same provider, sees the pages that are hidden from them', async ({
    page,
    stack,
  }) => {
    stack.idp?.signInAs('admin@example.test', 'Ada Admin');
    await page.goto('/');
    const menu = await openUserMenu(page);
    await expect(menu.getByRole('link', { name: 'Setup check' })).toBeVisible();
    await expect(menu.getByRole('link', { name: 'First-run checklist' })).toBeVisible();
  });
});
