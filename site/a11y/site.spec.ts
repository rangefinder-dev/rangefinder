import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
// @ts-expect-error plain JavaScript module with no declarations
import config from '../site.config.mjs';

/**
 * Accessibility of the built site, with axe against WCAG 2.0 and 2.1 level A and AA, in the light
 * and the dark scheme and at a phone width, plus the things axe cannot see: the keyboard, the
 * search and the docs menu. A violation is fixed, never skipped.
 */
const PAGES = [
  '/',
  '/rangefinder/',
  '/rangefinder/features/',
  '/rangefinder/features/model/',
  '/rangefinder/features/gates/',
  '/rangefinder/features/flags/',
  '/rangefinder/features/multi-tenant/',
  '/rangefinder/features/security/',
  '/rangefinder/status/',
  '/rangefinder/book/',
  '/rangefinder/docs/',
  '/rangefinder/docs/latest/guide/',
  '/rangefinder/docs/latest/configuration/',
  '/rangefinder/docs/latest/release/',
  '/rangefinder/docs/latest/multi-tenancy/',
  '/no-such-page/',
];

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

async function violations(page: Page): Promise<string[]> {
  const result = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  return result.violations.map(
    (v) =>
      `${v.id}: ${v.help} (${v.nodes.length}) ${v.nodes
        .slice(0, 3)
        .map((n) => n.target.join(' '))
        .join(' | ')}`,
  );
}

const base = () => process.env.SITE_URL ?? '';

for (const scheme of ['light', 'dark'] as const) {
  for (const [label, viewport] of [
    ['desktop', { width: 1280, height: 900 }],
    ['phone', { width: 390, height: 800 }],
  ] as const) {
    test.describe(`axe, ${scheme}, ${label}`, () => {
      test.use({ colorScheme: scheme, viewport });
      for (const path of PAGES) {
        test(`${path} has no violations`, async ({ page }) => {
          await page.goto(base() + path);
          await page.waitForLoadState('networkidle');
          expect(await violations(page)).toEqual([]);
        });
      }
    });
  }
}

test.describe('the things axe cannot see', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('the first tab stop is the skip link, and it goes to the main content', async ({ page }) => {
    await page.goto(`${base()}/`);
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to the content' });
    await expect(skip).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/#main$/);
  });

  test('the focus slider works with the keyboard and says what it shows', async ({ page }) => {
    await page.goto(`${base()}/rangefinder/`);
    const range = page.getByRole('slider', { name: 'Bring the two into focus' });
    await range.focus();
    await expect(page.getByRole('status')).toContainText('Out of focus');
    await page.keyboard.press('End');
    await expect(page.getByRole('status')).toContainText('In focus');
  });

  test('search finds a doc, can be used with the keyboard, and goes to it', async ({ page }) => {
    await page.goto(`${base()}/rangefinder/`);
    const box = page.getByRole('combobox', { name: 'Search the docs and pages' });
    await box.fill('flag removal');
    const results = page.getByRole('listbox', { name: 'Search results' });
    await expect(results.getByRole('option').first()).toBeVisible();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page).not.toHaveURL(`${base()}/rangefinder/`);
    await box.fill('zzzzqqqq');
    await expect(page.getByText('Nothing found for')).toBeVisible();
  });

  test('a docs page has the menu, the version, the table of contents and, only when the repository is public, an edit link', async ({
    page,
  }) => {
    await page.goto(`${base()}/rangefinder/docs/latest/release/`);
    await expect(page.getByRole('navigation', { name: 'Docs' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Version' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'On this page' })).toBeVisible();
    const edit = page.getByRole('link', { name: 'Edit this page on GitHub' });
    if (config.repo.public) await expect(edit).toHaveAttribute('href', /\/edit\/main\/docs\/release\.md$/);
    else await expect(edit).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Copy' }).first()).toBeVisible();
  });

  test('the colour scheme button cycles and is remembered', async ({ page }) => {
    await page.goto(`${base()}/`);
    const toggle = page.getByRole('button', { name: /Colour scheme/ });
    await toggle.click();
    await expect(page.locator('html')).toHaveAttribute('data-scheme', 'light');
    await toggle.click();
    await expect(page.locator('html')).toHaveAttribute('data-scheme', 'dark');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-scheme', 'dark');
  });

  test('with reduced motion nothing moves by itself', async ({ browser }) => {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(`${base()}/`);
    const animations = await page.evaluate(() => document.getAnimations().length);
    expect(animations).toBe(0);
    await context.close();
  });

  test('on a phone the docs menu is shut and opens, and nothing scrolls sideways', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 800 } });
    const page = await context.newPage();
    await page.goto(`${base()}/rangefinder/docs/latest/configuration/`);
    const menu = page.getByText('Docs menu');
    await expect(menu).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Docs' })).toBeHidden();
    await menu.click();
    await expect(page.getByRole('navigation', { name: 'Docs' })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await context.close();
  });
});
