import { axeViolations, summarise } from '../support/axe.ts';
import { addSecret, openConnections, panel } from '../support/connections.ts';
import { expect, test } from '../support/platform-fixtures.ts';
import { answerAt } from '../support/platform-pages.ts';

/**
 * Settings, Connections: a tenant's admin chooses where deployments are read from (GitHub). The fake
 * GitHub deployments API answers at a made-up address; no real service is called. The API shapes it
 * speaks were written from memory and are not checked against a real GitHub (docs/deployments.md).
 */

const ADA = 'ada@acme.example';
const HOST = 'acme.localhost';
const ADDRESS = 'https://api.github.example';

test('GitHub deployments can be chosen: the settings are saved, the token is not shown, and the Setup check reads the fake with it and only reads', async ({
  page,
  platform,
}) => {
  await platform.makeTenant({ id: 'acme', admins: [ADA] });
  const { deployments, token } = platform.fakeDeploymentsFor('acme');
  await openConnections(page, platform, HOST, ADA);
  await addSecret(page, 'ACME_DEPLOY_TOKEN', token);
  const part = panel(page, 'Deployments');
  await expect(part.getByLabel('Backend')).toHaveValue('none');
  await part.getByLabel('Backend').selectOption('github');
  await part.getByLabel('GitHub API address').fill(ADDRESS);
  await part.getByLabel('Name of the secret that holds the GitHub token').selectOption('ACME_DEPLOY_TOKEN');
  await part.getByLabel('Repositories, one on each line').fill('example/service\nexample/worker');
  await part.getByRole('button', { name: 'Check these settings' }).click();
  await expect(part.getByRole('status').last()).toContainText('Checked. You can save.');
  await part.getByRole('button', { name: 'Save' }).click();
  await expect(part.getByRole('status').last()).toContainText('Saved. Deployments is now in use.');

  await page.goto(`${platform.origin(HOST)}/settings/connections`);
  const again = panel(page, 'Deployments');
  await expect(again.getByLabel('Backend')).toHaveValue('github');
  await expect(again.getByLabel('GitHub API address')).toHaveValue(ADDRESS);
  await expect(again.getByLabel('Repositories, one on each line')).toHaveValue(
    'example/service\nexample/worker',
  );
  await expect(page.locator('body')).not.toContainText(token);
  expect(summarise(await axeViolations(page, []))).toEqual([]);

  const checked = await answerAt(page, platform, HOST, '/api/check/section/deployments');
  expect(checked.status, checked.text).toBe(200);
  expect(checked.text).toContain('example/service: the token can read its deployments.');
  expect(checked.text).toContain('Environments: production, staging.');
  expect(checked.text).not.toContain(token);
  expect(deployments.requests.length).toBeGreaterThan(0);
  // It only read: no request was anything but a GET.
  expect(deployments.writes()).toEqual([]);
});

test('turning deployments off drops what was set and says so', async ({ page, platform }) => {
  await platform.makeTenant({ id: 'acme', admins: [ADA] });
  const { token } = platform.fakeDeploymentsFor('acme');
  await openConnections(page, platform, HOST, ADA);
  await addSecret(page, 'ACME_DEPLOY_TOKEN', token);
  const part = panel(page, 'Deployments');
  await part.getByLabel('Backend').selectOption('github');
  await part.getByLabel('GitHub API address').fill(ADDRESS);
  await part.getByLabel('Name of the secret that holds the GitHub token').selectOption('ACME_DEPLOY_TOKEN');
  await part.getByLabel('Repositories, one on each line').fill('example/service');
  await part.getByRole('button', { name: 'Check these settings' }).click();
  await part.getByRole('button', { name: 'Save' }).click();
  await expect(part.getByRole('status').last()).toContainText('Saved. Deployments is now in use.');
  await part.getByLabel('Backend').selectOption('none');
  await part.getByRole('button', { name: 'Check these settings' }).click();
  await expect(part).toContainText('drops what was set for GitHub deployments');
});
