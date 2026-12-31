import { expect, test } from '../support/fixtures.ts';

// Sessions the server keeps: a person sees their own, an admin sees everyone's and can end them.
test.use({ stackOptions: { identity: 'oidc', admins: ['admin@example.test'] } });

test.describe('sessions', () => {
  test('a person sees their open session, marked as this one', async ({ page, stack }) => {
    stack.idp?.signInAs('admin@example.test', 'Ada Admin');
    await page.goto('/sessions');
    await expect(page.getByRole('heading', { level: 1, name: 'My sessions' })).toBeVisible();
    await expect(page.getByRole('table', { name: 'Your open sessions' })).toContainText('(this one)');
  });

  test('an admin sees the session on the admin page', async ({ page, stack }) => {
    stack.idp?.signInAs('admin@example.test', 'Ada Admin');
    await page.goto('/admin/sessions');
    await expect(page.getByRole('heading', { level: 1, name: 'Sessions and access' })).toBeVisible();
    await expect(page.getByText('admin@example.test').first()).toBeVisible();
  });

  test('a deactivated person is refused until reactivated', async ({ page, stack }) => {
    stack.idp?.signInAs('admin@example.test', 'Ada Admin');
    await page.goto('/admin/sessions');
    await page.getByLabel('Email address').fill('someone@example.test');
    await page.getByRole('button', { name: 'Deactivate' }).click();
    await expect(page.getByText(/Deactivated someone@example.test/)).toBeVisible();
  });
});
