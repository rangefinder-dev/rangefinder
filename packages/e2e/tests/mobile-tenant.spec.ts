import type { Page } from '@playwright/test';
import { expect, test } from '../support/platform-fixtures.ts';

/** A tenant's Connections page at the width of a phone: nothing pokes out past the right edge. */
const ADA = 'ada@acme.example';

async function pokesOut(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const found: string[] = [];
    if (document.documentElement.scrollWidth > width) found.push('the page itself scrolls sideways');
    for (const element of document.querySelectorAll('main *')) {
      const box = element.getBoundingClientRect();
      if (box.width > 0 && box.right > width + 1) {
        found.push(`${element.tagName.toLowerCase()}.${String(element.className).slice(0, 40)}`);
      }
    }
    return found.slice(0, 8);
  });
}

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test('Connections fits the screen', async ({ page, platform }) => {
    await platform.makeTenant({ id: 'acme', admins: [ADA] });
    await platform.signInAs(page.context(), ADA);
    await page.goto(`${platform.origin('acme.localhost')}/settings/connections`);
    await expect(page.getByRole('heading', { level: 1, name: 'Connections' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(await pokesOut(page)).toEqual([]);
  });
});
