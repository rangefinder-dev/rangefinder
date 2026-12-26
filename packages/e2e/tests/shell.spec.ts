import { expect, test } from '../support/fixtures.ts';
import { boardCard, openUserMenu } from '../support/pages.ts';

test.describe('the page around every view', () => {
  test('the main navigation lists the views and marks the current one', async ({ page }) => {
    await page.goto('/board');
    const nav = page.getByRole('navigation', { name: 'Main' });
    for (const name of [
      'Slices',
      'Upstream',
      'Team board',
      'Release',
      'Roadmap',
      'What changed',
      'Toil',
      'Audit',
    ]) {
      await expect(nav.getByRole('link', { name })).toBeVisible();
    }
    await expect(nav.getByRole('link', { name: 'Team board' })).toHaveAttribute('aria-current', 'page');
    await expect(nav.getByRole('link', { name: 'Slices' })).not.toHaveAttribute('aria-current', 'page');
    await nav.getByRole('link', { name: 'Upstream' }).click();
    await expect(page).toHaveURL(/\/upstream$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Upstream' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Upstream' })).toHaveAttribute('aria-current', 'page');
  });

  test('moving to another page puts the keyboard at the start of it', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Audit' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Audit' })).toBeVisible();
    await expect(page.getByRole('main')).toBeFocused();
  });

  test('the name of the person is on the menu button, and the menu holds the controls', async ({ page }) => {
    await page.goto('/');
    const menu = await openUserMenu(page);
    await expect(page.getByRole('button', { name: 'Signed in as Ada Admin' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(menu.getByRole('combobox', { name: 'Team' })).toBeVisible();
    await expect(menu.getByRole('button', { name: 'Refresh' })).toBeVisible();
    await expect(menu.getByRole('combobox', { name: 'Theme' })).toBeVisible();
    await expect(menu.getByRole('link', { name: 'Settings' })).toBeVisible();
  });

  test('menu items are spaced apart and none overlaps another', async ({ page }) => {
    await page.goto('/');
    const menu = await openUserMenu(page);
    const items = menu.locator('.menu-panel').locator('> *');
    await expect(items.first()).toBeVisible();
    const boxes = await items.evaluateAll((elements) =>
      elements.map((element) => {
        const { top, bottom, left, right } = element.getBoundingClientRect();
        return { top, bottom, left, right };
      }),
    );
    expect(boxes.length).toBeGreaterThanOrEqual(5);
    for (let i = 1; i < boxes.length; i++) {
      const gap = (boxes[i]?.top ?? 0) - (boxes[i - 1]?.bottom ?? 0);
      // A visible gap, so that one control is not read as part of the next; and never an overlap.
      expect(gap, `gap between item ${i - 1} and ${i}`).toBeGreaterThanOrEqual(4);
    }
    // Every item stays inside the panel.
    const panel = await menu.locator('.menu-panel').boundingBox();
    for (const box of boxes) {
      expect(box.left).toBeGreaterThanOrEqual((panel?.x ?? 0) - 1);
      expect(box.right).toBeLessThanOrEqual((panel?.x ?? 0) + (panel?.width ?? 0) + 1);
    }
  });

  test('the menu opens and closes from the keyboard and gives the focus back', async ({ page }) => {
    await page.goto('/');
    const trigger = page.getByRole('button', { name: /^Signed in as/ });
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    // Tab walks the controls in the order they are drawn: team, refresh, theme, then the links.
    await page.keyboard.press('Tab');
    await expect(page.getByRole('combobox', { name: 'Team' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Refresh' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('combobox', { name: 'Theme' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Settings' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toBeFocused();
  });

  test('clicking outside the menu closes it', async ({ page }) => {
    await page.goto('/');
    await openUserMenu(page);
    await page.getByRole('heading', { level: 1 }).click();
    await expect(page.getByRole('button', { name: /^Signed in as/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  test('choosing a link in the menu leaves the page and puts the menu away', async ({ page }) => {
    await page.goto('/');
    const menu = await openUserMenu(page);
    await menu.getByRole('link', { name: 'Settings' }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole('button', { name: /^Signed in as/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
  });

  test('the theme is chosen in the menu, applied at once and remembered by the browser', async ({ page }) => {
    await page.goto('/');
    const html = page.locator('html');
    await expect(html).not.toHaveAttribute('data-theme', /.+/);
    const menu = await openUserMenu(page);
    await menu.getByRole('combobox', { name: 'Theme' }).selectOption('dark');
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await page.reload();
    await expect(html).toHaveAttribute('data-theme', 'dark');
    const again = await openUserMenu(page);
    await expect(again.getByRole('combobox', { name: 'Theme' })).toHaveValue('dark');
    await again.getByRole('combobox', { name: 'Theme' }).selectOption('system');
    await expect(html).not.toHaveAttribute('data-theme', /.+/);
  });

  test('the team chosen in the menu narrows the slices and is remembered', async ({ page }) => {
    await page.goto('/board');
    await expect(boardCard(page, 'CLAIM-1')).toBeVisible();
    await expect(boardCard(page, 'QUOTE-2')).toBeVisible();
    const menu = await openUserMenu(page);
    await expect(menu.getByRole('combobox', { name: 'Team' })).toHaveValue('*');
    await menu.getByRole('combobox', { name: 'Team' }).selectOption('sales');
    await expect(boardCard(page, 'CLAIM-1')).toHaveCount(0);
    await expect(boardCard(page, 'QUOTE-2')).toBeVisible();
    await page.reload();
    await expect(boardCard(page, 'CLAIM-1')).toHaveCount(0);
    await expect(boardCard(page, 'QUOTE-2')).toBeVisible();
    const again = await openUserMenu(page);
    await expect(again.getByRole('combobox', { name: 'Team' })).toHaveValue('sales');
  });

  test('a page that does not exist says so and links back', async ({ page }) => {
    const response = await page.goto('/no-such-page');
    // A client-side route: the server serves the app and the app says it is not there.
    expect(response?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible();
    await page.getByRole('link', { name: 'Back to the list of slices' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Slices in flight' })).toBeVisible();
  });

  test('an old address for the features page arrives at the upstream board', async ({ page }) => {
    await page.goto('/features');
    await expect(page).toHaveURL(/\/upstream$/);
  });
});
