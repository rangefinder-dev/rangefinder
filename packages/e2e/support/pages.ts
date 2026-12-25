import type { Locator, Page } from '@playwright/test';

/** The menu under the person's name: opened, and returned so that its items can be looked for. */
export async function openUserMenu(page: Page): Promise<Locator> {
  const trigger = page.getByRole('button', { name: /^Signed in as/ });
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  return page.locator('.user-menu');
}

/** The columns of the Team board, left to right, by their headings. */
export async function boardColumns(page: Page): Promise<string[]> {
  return page
    .getByRole('group', { name: 'Board columns' })
    .getByRole('heading', { level: 2 })
    .allTextContents();
}

/**
 * The cell of the Team board's "Slices" row for one column. A cell has no name of its own, so it
 * is found by where its column stands among the headings.
 */
export async function sliceCell(page: Page, column: string): Promise<Locator> {
  const columns = await boardColumns(page);
  const at = columns.indexOf(column);
  if (at < 0) throw new Error(`no column called ${column} among ${columns.join(', ')}`);
  return page.getByRole('region', { name: 'Slices', exact: true }).locator('.board-lane-cell').nth(at);
}

/** A card on the Team board by its key: the list item that holds the key's link. */
export function boardCard(page: Page, key: string): Locator {
  return page
    .getByRole('region', { name: 'Slices', exact: true })
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: key, exact: true }) });
}
