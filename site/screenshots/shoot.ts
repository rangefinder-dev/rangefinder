import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));
export const OUT = join(here, '../public/shots');

/** Every shot is this size, in both colour schemes: the pages that show them rely on it. */
export const SIZE = { width: 1280, height: 800 };

/**
 * Takes the page as it stands in the light scheme and then in the dark one, to
 * public/shots/<name>.light.png and <name>.dark.png. The page is left in the dark scheme, so a
 * test that goes on should set the scheme it wants.
 */
export async function shoot(
  page: Page,
  name: string,
  /** Runs once the page is at the shot's size: to scroll what is to be shown into the frame. */
  frame?: () => Promise<void>,
): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  await page.setViewportSize(SIZE);
  await frame?.();
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    // Let the page repaint in the new scheme, and any focus ring or caret settle.
    await page.waitForTimeout(250);
    await page.screenshot({
      path: join(OUT, `${name}.${scheme}.png`),
      animations: 'disabled',
      caret: 'hide',
    });
  }
}
