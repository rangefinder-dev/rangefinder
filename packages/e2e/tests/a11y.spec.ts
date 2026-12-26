import type { Page } from '@playwright/test';
import { type Allowed, axeViolations, summarise } from '../support/axe.ts';
import { expect, test } from '../support/fixtures.ts';
import { openUserMenu } from '../support/pages.ts';

/**
 * Accessibility checks with axe on the key pages, against WCAG 2.0 and 2.1 level A and AA rules.
 * A violation is fixed, or listed here with its reason: nothing is skipped silently.
 */
const ALLOWED: Allowed[] = [];

const violations = (page: Page, within?: string) => axeViolations(page, ALLOWED, within);
const summary = summarise;

const PAGES: Array<[string, string, string]> = [
  ['the slices list', '/', 'Slices in flight'],
  ['the Team board', '/board', 'Team board'],
  ['the Upstream board', '/upstream', 'Upstream'],
  ['a slice page', '/slices/CLAIM-1', 'Claim for one item'],
  ['the Audit page', '/audit', 'Audit'],
  ['the What changed page', '/changes', 'What changed recently'],
  ['the first-run checklist', '/first-run', 'First-run checklist'],
  ['the Settings page', '/settings', 'Settings'],
  ['the Setup check', '/check', 'Setup check'],
  ['the Release board', '/release', ''],
  ['a page that is not found', '/nowhere', 'Page not found'],
];

test.describe('axe on the key pages', () => {
  test.use({ stackOptions: { tracker: 'jira' } });
  for (const [name, path, heading] of PAGES) {
    test(`${name} has no accessibility violations`, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 }).first()).toContainText(heading);
      await page.waitForLoadState('networkidle');
      expect(summary(await violations(page))).toEqual([]);
    });
  }

  test('the Setup check, run, has no violations', async ({ page }) => {
    await page.goto('/check');
    await expect(page.getByText('Everything that is set up is working.')).toBeVisible();
    expect(summary(await violations(page))).toEqual([]);
  });
});

test.describe('axe on states', () => {
  test('the open user menu has no violations', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await openUserMenu(page);
    expect(summary(await violations(page, '.site-header'))).toEqual([]);
  });

  test('the dark theme has no violations on the board', async ({ page }) => {
    await page.goto('/board');
    const menu = await openUserMenu(page);
    await menu.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.getByRole('heading', { level: 1 }).click();
    expect(summary(await violations(page))).toEqual([]);
  });

  test('a card waiting on its one question has no violations', async ({ page }) => {
    await page.goto('/board');
    await page.getByRole('button', { name: 'Move CLAIM-2', exact: true }).click();
    await page.getByRole('menuitem', { name: 'In build' }).click();
    await expect(page.getByRole('group', { name: /Moving CLAIM-2 to In build/ })).toBeVisible();
    expect(summary(await violations(page))).toEqual([]);
  });

  test('the plan of a slice has no violations', async ({ page, stack }) => {
    void stack;
    await page.goto('/slices/CLAIM-1');
    await page.getByRole('heading', { name: 'Plan and tasks' }).click();
    await expect(page.getByRole('region', { name: 'Tasks', exact: true })).toBeVisible();
    expect(summary(await violations(page))).toEqual([]);
  });

  test('the sign-in failure page and an error state have no violations', async ({ page }) => {
    await page.route('**/api/slices*', (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"x"}' }),
    );
    await page.goto('/');
    await expect(page.getByText('Something went wrong')).toBeVisible();
    expect(summary(await violations(page))).toEqual([]);
  });
});
