import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures.ts';

/**
 * Every main page at the width of a phone: the page never scrolls sideways, and nothing inside it
 * pokes out past the right edge. A wide table is drawn as stacked rows, so it is never the cause.
 */
const PAGES: Array<[string, string]> = [
  ['the slices list', '/'],
  ['the Team board', '/board'],
  ['the Upstream board', '/upstream'],
  ['a slice page', '/slices/CLAIM-1'],
  ['the Audit page', '/audit'],
  ['the What changed page', '/changes'],
  ['the first-run checklist', '/first-run'],
  ['the Settings page', '/settings'],
  ['the Rules and limits tab', '/settings/rules'],
  ['the People and access tab', '/settings/people'],
  ['the Checks and history tab', '/settings/checks'],
  ['the Setup check', '/check'],
  ['the Release board', '/release'],
];

/** The elements whose right edge is past the screen, outside a box that scrolls on purpose. */
async function overflowing(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const found: string[] = [];
    if (document.documentElement.scrollWidth > width) found.push('the page itself scrolls sideways');
    for (const element of document.querySelectorAll('main *')) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.right <= width + 1) continue;
      // Inside a box that scrolls on purpose (a board's columns, the nav links); a table's box is not one.
      let inside = element.parentElement;
      let scrolls = false;
      while (inside && inside.tagName !== 'MAIN') {
        const overflow = getComputedStyle(inside).overflowX;
        if ((overflow === 'auto' || overflow === 'scroll') && !inside.classList.contains('table-wrap')) {
          scrolls = true;
          break;
        }
        inside = inside.parentElement;
      }
      if (!scrolls) found.push(`${element.tagName.toLowerCase()}.${String(element.className).slice(0, 40)}`);
    }
    return found.slice(0, 8);
  });
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, stackOptions: { tracker: 'jira' } });
  for (const [name, path] of PAGES) {
    test(`${name} fits the screen`, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      await page.waitForLoadState('networkidle');
      expect(await overflowing(page)).toEqual([]);
    });
  }

  test('the Settings page is folded into short rows, and a link to one setting opens it', async ({
    page,
  }) => {
    await page.goto('/settings/rules');
    await expect(page.getByRole('heading', { level: 1, name: 'Rules and limits' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    expect(height).toBeLessThan(8000);
    const toggle = page.getByRole('button', { name: 'Jira statuses and their stages' });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await page.goto('/settings#setting-tracker-statusMap');
    await expect(page.getByRole('button', { name: 'Jira statuses and their stages' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
  });
});
