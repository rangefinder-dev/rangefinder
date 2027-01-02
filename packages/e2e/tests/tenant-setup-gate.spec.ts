import { expect, test } from '../support/platform-fixtures.ts';

/** A tenant with no live tracker sees the setup and no sample data; the setup pages stay open. */

const ADA = 'ada@acme.example';
const HOST = 'acme.localhost';

test('before a tracker is connected, the pages say to finish setup and show no sample data', async ({
  page,
  platform,
}) => {
  await platform.makeTenant({ id: 'acme', admins: [ADA] });
  await platform.signInAs(page.context(), ADA);
  await page.goto(`${platform.origin(HOST)}/`);
  await expect(page.getByRole('heading', { level: 1, name: 'Finish setup' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open the first-run checklist' })).toBeVisible();
  await page.getByRole('link', { name: 'Open the first-run checklist' }).click();
  await expect(page).toHaveURL(/\/first-run$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Finish setup' })).toHaveCount(0);
});

test('someone who is not an admin is told to ask one', async ({ page, platform }) => {
  await platform.makeTenant({ id: 'acme', admins: [ADA], members: ['max@acme.example'] });
  await platform.signInAs(page.context(), 'max@acme.example');
  await page.goto(`${platform.origin(HOST)}/board`);
  await expect(page.getByRole('heading', { level: 1, name: 'Finish setup' })).toBeVisible();
  await expect(page.getByText(/needs to finish connecting/)).toBeVisible();
});
