import { expect, test } from '../support/fixtures.ts';
import { openUserMenu } from '../support/pages.ts';

test.describe('the first-run checklist', () => {
  test('is offered to an admin on the home page and in the menu, and lists the steps with their marks', async ({
    page,
  }) => {
    await page.goto('/');
    const notice = page.getByRole('status').filter({ hasText: 'This Rangefinder is new.' });
    await expect(notice.getByRole('link', { name: 'first-run checklist' })).toHaveAttribute(
      'href',
      '/first-run',
    );
    await openUserMenu(page);
    await page.getByRole('link', { name: 'First-run checklist', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'First-run checklist' })).toBeVisible();
    await expect(page.getByText('1 of 5 required steps done.')).toBeVisible();
    // One step is done in a demo-like setup (the local person is an admin), the connections are not.
    const steps = page.getByRole('listitem').filter({ has: page.getByRole('heading', { level: 2 }) });
    await expect(steps.filter({ hasText: 'Connect Jira' }).getByText('Not done.')).toBeVisible();
    await expect(steps.filter({ hasText: 'Have a second admin' }).getByText('Done.')).toBeVisible();
    await expect(steps.filter({ hasText: 'Connect Confluence (optional)' })).toBeVisible();
    // A step that cannot be done yet says what comes first, and each step links to where it is done.
    await expect(
      steps.filter({ hasText: 'Say which Jira status is which stage' }).getByText('Connect Jira first.'),
    ).toBeVisible();
    await expect(
      steps.filter({ hasText: 'Say which Jira status' }).getByRole('link', { name: 'Open the status map' }),
    ).toHaveAttribute('href', '/settings#setting-tracker-statusMap');
  });

  test('putting the list away takes it out of the menu and the home page, and it can be offered again', async ({
    page,
  }) => {
    await page.goto('/first-run');
    await page.getByRole('button', { name: 'Put this list away' }).click();
    await expect(page.getByText('This list has been put away.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Offer the list again' })).toBeVisible();
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1, name: 'Slices in flight' })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'This Rangefinder is new.' })).toHaveCount(0);
    const menu = await openUserMenu(page);
    await expect(menu.getByRole('link', { name: 'First-run checklist' })).toHaveCount(0);
    // It stays put away: the choice is kept in the store, not in this tab.
    await page.reload();
    await expect(page.getByRole('status').filter({ hasText: 'This Rangefinder is new.' })).toHaveCount(0);
    await page.goto('/first-run');
    await page.getByRole('button', { name: 'Offer the list again' }).click();
    await page.goto('/');
    await expect(page.getByRole('status').filter({ hasText: 'This Rangefinder is new.' })).toBeVisible();
  });
});

test.describe('the Audit page', () => {
  test('runs on request, and says what it read and what it found', async ({ page }) => {
    await page.goto('/audit');
    await expect(page.getByRole('heading', { level: 1, name: 'Audit' })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: 'Look in source control too' })).toBeChecked();
    // Nothing is read until it is asked for.
    await expect(page.getByText(/\d+ findings?\./)).toHaveCount(0);
    await page.getByRole('button', { name: 'Run the audit' }).click();
    await expect(page.getByText(/As of \d{4}-\d{2}-\d{2} UTC\. 1 finding\./)).toBeVisible();
    await expect(page.getByText('21 slices, 14 tasks and 5 features, for every team.')).toBeVisible();
    const finding = page.getByRole('region', { name: 'no_feature' });
    await expect(finding).toContainText('OPS-7 Look into the old claims system export');
    await expect(finding).toContainText('Worth a look');
    await expect(page.getByRole('button', { name: 'Run the audit again' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Download as CSV' })).toBeVisible();
  });

  test('with source control left out, it says so and does not look for pull requests', async ({ page }) => {
    await page.goto('/audit');
    await page.getByRole('checkbox', { name: 'Look in source control too' }).uncheck();
    await page.getByRole('button', { name: 'Run the audit' }).click();
    await expect(page.getByText(/1 finding\./)).toBeVisible();
    await expect(page.getByText(/pull requests were looked for/)).toHaveCount(0);
  });
});

test.describe('the What changed page', () => {
  test('says plainly when nothing changed in the window and what it cannot see', async ({ page }) => {
    await page.goto('/changes');
    await expect(page.getByRole('heading', { level: 1, name: 'What changed recently' })).toBeVisible();
    await expect(page.getByRole('radio', { name: '24 hours' })).toBeChecked();
    await expect(page.getByText('Nothing was found in this window.')).toBeVisible();
    const blind = page.getByRole('region', { name: 'What this page cannot see' });
    await expect(blind.getByRole('listitem')).toHaveCount(3);
    await expect(page.getByRole('list', { name: 'About this reading' })).toContainText(
      'No tracker here names releases',
    );
  });

  test('a longer window reads again and lists the move to Released that it holds', async ({ page }) => {
    await page.goto('/changes');
    await page.getByRole('radio', { name: '7 days' }).check();
    await expect(page.getByRole('radio', { name: '7 days' })).toBeChecked();
    const change = page.getByText(/Email a copy of the policy after buying \(QUOTE-6\)/);
    await expect(change).toBeVisible();
    await expect(page.getByText('Nothing was found in this window.')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Open the slice' })).toHaveAttribute('href', /QUOTE-6/);
  });

  test('can be copied as Markdown', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/changes');
    await page.getByRole('radio', { name: '7 days' }).check();
    await expect(page.getByText(/QUOTE-6/)).toBeVisible();
    await page.getByRole('button', { name: 'Copy as Markdown' }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('QUOTE-6');
  });
});

test.describe('the Release and Roadmap pages', () => {
  test('the Release board lists releases and defects past the Team board', async ({ page }) => {
    await page.goto('/release');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('main')).toContainText('QUOTE-71');
  });

  test('the Roadmap shows the same slices as a list', async ({ page }) => {
    await page.goto('/roadmap');
    await expect(page.getByRole('heading', { level: 1, name: 'Roadmap' })).toBeVisible();
  });
});
