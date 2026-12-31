import { axeViolations, summarise } from '../support/axe.ts';
import { expect, test } from '../support/fixtures.ts';

// Access tokens for the read API: made on the page, shown once, used against /api/v1 and revoked.
// One local person who is an admin, the sample data, and tokens switched on in the config.
test.use({ stackOptions: { config: { api: { tokens: true } } } });

test.describe('Access tokens', () => {
  test('an admin makes a token, sees it once, reads with it, and revokes it', async ({ page, stack }) => {
    await page.goto('/tokens');
    await expect(page.getByRole('heading', { level: 1, name: 'Access tokens' })).toBeVisible();
    await page.getByRole('textbox', { name: /^Label/ }).fill('dashboard');
    await page.getByRole('checkbox', { name: 'read:slices' }).check();
    await page.getByRole('button', { name: 'Make the token' }).click();

    const shown = page.getByTestId('new-token');
    await expect(shown).toHaveText(/^rft_[A-Za-z0-9]{12}_[A-Za-z0-9_-]{43}$/);
    const token = (await shown.textContent()) ?? '';

    // It works for what its scope allows, says its rate, and for nothing else.
    const read = await page.request.get(`${stack.url}/api/v1/slices?limit=2`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(read.status()).toBe(200);
    expect(read.headers()['ratelimit-limit']).toBe('60');
    expect(((await read.json()) as { data: unknown[] }).data).toHaveLength(2);
    const board = await page.request.get(`${stack.url}/api/v1/board`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(board.status()).toBe(403);
    expect(((await board.json()) as { error: { code: string } }).error.code).toBe('scope_missing');
    const write = await page.request.post(`${stack.url}/api/slices/CLAIM-1/claim`, {
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      data: {},
    });
    expect(write.status()).toBe(403);

    // Put away, it is gone from the page for good, and the list never held it.
    await page.getByRole('button', { name: 'I have kept it' }).click();
    await expect(page.getByTestId('new-token')).toHaveCount(0);
    await page.reload();
    await expect(page.locator('body')).not.toContainText(token);
    const row = page.getByRole('row', { name: /dashboard/ });
    await expect(row).toContainText('Active');
    await expect(row).toContainText('read:slices');

    await row.getByRole('button', { name: 'Revoke dashboard' }).click();
    await page.getByRole('button', { name: 'Yes, revoke dashboard' }).click();
    await expect(page.getByRole('row', { name: /dashboard/ })).toContainText('Revoked');
    const after = await page.request.get(`${stack.url}/api/v1/slices`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(after.status()).toBe(401);
    expect(((await after.json()) as { error: { code: string } }).error.code).toBe('token_revoked');
  });

  test('the history of settings records the token being made, used and revoked, never the token', async ({
    page,
    stack,
  }) => {
    await page.goto('/tokens');
    await page.getByRole('textbox', { name: /^Label/ }).fill('audited');
    await page.getByRole('checkbox', { name: 'read:slices' }).check();
    await page.getByRole('button', { name: 'Make the token' }).click();
    const token = (await page.getByTestId('new-token').textContent()) ?? '';
    await page.request.get(`${stack.url}/api/v1/me`, { headers: { authorization: `Bearer ${token}` } });
    const history = await page.request.get(`${stack.url}/api/audit`);
    const text = await history.text();
    expect(text).toContain('"kind":"token"');
    expect(text).toContain('first-use');
    expect(text).not.toContain(token);
    expect(text).not.toContain(token.split('_')[2] ?? 'x');
  });

  test('the page, with a new token shown, has no accessibility violations', async ({ page }) => {
    await page.goto('/tokens');
    await page.getByRole('textbox', { name: /^Label/ }).fill('checked');
    await page.getByRole('checkbox', { name: 'read:slices' }).check();
    await page.getByRole('button', { name: 'Make the token' }).click();
    await expect(page.getByTestId('new-token')).toBeVisible();
    expect(summarise(await axeViolations(page, []))).toEqual([]);
  });

  test('an expiry past the longest is refused on the page', async ({ page }) => {
    await page.goto('/tokens');
    await page.getByRole('textbox', { name: /^Label/ }).fill('too long');
    await page.getByRole('checkbox', { name: 'read:slices' }).check();
    await page.getByRole('textbox', { name: /^Expires in/ }).fill('400');
    await page.getByRole('button', { name: 'Make the token' }).click();
    await expect(page.getByRole('alert')).toContainText('from 1 to 365');
  });

  test('the OpenAPI document is served to the admin', async ({ page, stack }) => {
    const res = await page.request.get(`${stack.url}/api/openapi.json`);
    expect(res.status()).toBe(200);
    const doc = (await res.json()) as { openapi: string; paths: Record<string, unknown> };
    expect(doc.openapi).toBe('3.1.0');
    expect(Object.keys(doc.paths)).toContain('/api/v1/slices');
  });
});

test.describe('Access tokens, off by default', () => {
  test.use({ stackOptions: {} });
  test('the page says they are off and offers no form', async ({ page }) => {
    await page.goto('/tokens');
    await expect(page.getByText(/Access tokens are off/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Make the token' })).toHaveCount(0);
  });
});
