import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import type { PlatformStack } from './platform.ts';

/** Settings, Connections, as a tenant's admin uses it. */

export async function openConnections(
  page: Page,
  platform: PlatformStack,
  host: string,
  email: string,
): Promise<void> {
  await platform.signInAs(page.context(), email);
  await page.goto(`${platform.origin(host)}/settings/connections`);
  await expect(page.getByRole('heading', { level: 1, name: 'Connections' })).toBeVisible();
}

/** One panel of the page: Jira, GitHub, Confluence, Admins, Sign-in, Members, Parts that are on. */
export const panel = (page: Page, title: string) => page.getByRole('region', { name: title, exact: true });

/** Saves a secret in the vault, as the page's own form does, and waits for it to be said. */
export async function addSecret(page: Page, name: string, value: string): Promise<void> {
  const form = page.getByRole('group', { name: 'Add or replace a secret' });
  await form.getByLabel('Name', { exact: true }).fill(name);
  await form.getByLabel('What it is for').selectOption('other');
  await form.getByLabel('Value').fill(value);
  await form.getByRole('button', { name: 'Save the secret' }).click();
  await expect(page.getByText(`Saved ${name}. Its value cannot be shown again.`)).toBeVisible();
}
