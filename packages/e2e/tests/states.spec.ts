import { expect, test } from '../support/fixtures.ts';
import { openUserMenu } from '../support/pages.ts';

test.describe('when the data is not there', () => {
  test.describe('with no tracker', () => {
    test.use({ stackOptions: { tracker: 'none', modules: { review: false, operate: false } } });

    test('the lists say there is nothing, in words, on each page', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByText('No slices in flight')).toBeVisible();
      await page.goto('/board');
      await expect(page.getByText('No slices in flight')).toBeVisible();
      await page.goto('/upstream');
      await expect(
        page.getByText('No slices in flight, and none released in the last 14 days'),
      ).toBeVisible();
    });

    test('the audit finds nothing and says what it could not check', async ({ page }) => {
      await page.goto('/audit');
      await page.getByRole('button', { name: 'Run the audit' }).click();
      await expect(page.getByText('No findings.')).toBeVisible();
      await expect(
        page.getByText('Source control: none is configured, so no ticket was checked against pull requests.'),
      ).toBeVisible();
    });
  });

  test('a list that cannot be read says so and offers Retry, which reads it again', async ({ page }) => {
    let failing = true;
    await page.route('**/api/slices*', (route) =>
      failing
        ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' })
        : route.continue(),
    );
    await page.goto('/');
    await expect(page.getByText('Something went wrong')).toBeVisible();
    failing = false;
    await page.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByRole('link', { name: 'CLAIM-1' }).first()).toBeVisible();
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
  });

  test('when the server cannot be asked what is switched on, the page says so and tries again on request', async ({
    page,
  }) => {
    let failing = true;
    await page.route('**/api/me', (route) =>
      failing
        ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' })
        : route.continue(),
    );
    await page.goto('/');
    const alert = page.getByRole('alert').filter({ hasText: 'could not find out what is switched on here' });
    await expect(alert).toContainText('the server answered 500 (boom)');
    failing = false;
    await alert.getByRole('button', { name: 'Try again' }).click();
    await expect(alert).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Signed in as Ada Admin' })).toBeVisible();
  });

  test('a tracker that cannot be reached points an admin to the Setup check, which opens', async ({
    page,
  }) => {
    await page.route('**/api/slices*', (route) =>
      route.fulfill({
        status: 502,
        contentType: 'application/json',
        body: '{"error":"tracker_unavailable"}',
      }),
    );
    await page.goto('/');
    const alert = page.getByRole('alert').filter({ hasText: 'The tracker could not be reached' });
    await expect(alert).toContainText('Open Setup check in the menu');
    await expect(alert).toContainText('rangefinder diagnostics');
    await (await openUserMenu(page)).getByRole('link', { name: 'Setup check' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Setup check' })).toBeVisible();
  });

  test('a network failure is told apart from a refusal', async ({ page }) => {
    await page.route('**/api/me', (route) => route.abort('connectionrefused'));
    await page.goto('/');
    await expect(page.getByRole('alert')).toContainText('the server could not be reached');
  });

  test('a board that cannot be read says so on the board, not as a blank page', async ({ page }) => {
    await page.route('**/api/board/columns*', (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"boom"}' }),
    );
    await page.goto('/board');
    await expect(page.getByRole('heading', { level: 1, name: 'Team board' })).toBeVisible();
    await expect(page.getByRole('main')).not.toContainText('slices in flight');
    await expect(page.getByRole('button', { name: /Retry|Try again/ }).first()).toBeVisible();
  });

  test('the Refresh button reads the page again and says when it was read', async ({ page }) => {
    await page.goto('/board');
    await expect(page.getByRole('heading', { level: 1, name: 'Team board' })).toBeVisible();
    await page.getByRole('button', { name: /^Signed in as/ }).click();
    await expect(page.getByText(/^As of \d/)).toBeVisible();
    const again = page.waitForResponse((response) => response.url().includes('/api/board/columns'));
    await page.getByRole('button', { name: 'Refresh' }).click();
    await again;
  });
});
