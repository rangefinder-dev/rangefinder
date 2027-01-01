import { axeViolations, summarise } from '../support/axe.ts';
import { addSecret, openConnections, panel } from '../support/connections.ts';
import { expect, test } from '../support/platform-fixtures.ts';

/**
 * A tenant that chooses Azure Repos under Settings, Connections, and then uses the Settings page's
 * help: "Suggest from Azure Repos" for the repositories, and the check against what Azure Repos shows. The
 * fake Azure DevOps answers at a made-up address; no real service is called. The API shapes it speaks were
 * written from memory and are not checked against a real Azure Repos (docs/azure-repos.md).
 */

const ADA = 'ada@acme.example';
const HOST = 'acme.localhost';
const ADDRESS = 'https://devops.example/example-org';

test('an Azure Repos tenant chooses it, gets "Suggest from Azure Repos" for its repositories, and a drift check that names what moved or is gone', async ({
  page,
  platform,
}) => {
  await platform.makeTenant({ id: 'acme', admins: [ADA] });
  const { azure, token } = platform.fakeAzureReposFor('acme', {
    more: ['insurer/extra-service', 'other-space/secret'],
    fake: {
      renamed: { 'insurer/ios-app': 'insurer/android-app' },
      redirected: ['insurer/shifted'],
    },
  });
  await openConnections(page, platform, HOST, ADA);
  await addSecret(page, 'ACME_AZURE_TOKEN', token);
  const code = panel(page, 'Source control');
  await code.getByLabel('Backend').selectOption('azure-repos');
  await code.getByLabel('Azure DevOps organisation address').fill(ADDRESS);
  await code
    .getByLabel('Name of the secret that holds the personal access token')
    .selectOption('ACME_AZURE_TOKEN');
  await code
    .getByLabel('Repositories, one on each line')
    .fill('insurer/claims-service\ninsurer/ios-app\ninsurer/shifted\ninsurer/gone');
  await code.getByRole('button', { name: 'Check these settings' }).click();
  await expect(code.getByRole('status').last()).toContainText('Checked. You can save.');
  await code.getByRole('button', { name: 'Save' }).click();
  await expect(code.getByRole('status').last()).toContainText('Saved. Source control is now in use.');
  // The token is a secret held by the tenant, never shown back.
  await expect(page.locator('body')).not.toContainText(token);

  await page.goto(`${platform.origin(HOST)}/settings/rules`);
  const repos = page.getByRole('region', { name: 'Azure Repos repositories', exact: true });
  const box = repos.getByRole('textbox', { name: 'Azure Repos repositories' });
  await expect(box).toHaveValue(/insurer\/claims-service/);
  await expect(repos.getByRole('button', { name: 'Suggest from GitHub' })).toHaveCount(0);
  await repos.getByRole('button', { name: 'Suggest from Azure Repos' }).click();
  // What the credential can see in the projects already named: another repository of one is added,
  // nothing is removed, and another project is never added.
  await expect(box).toHaveValue(/insurer\/extra-service/);
  await expect(box).toHaveValue(/insurer\/gone/);
  await expect(box).not.toHaveValue(/other-space/);
  await expect(repos.getByRole('status')).toContainText('from what the Azure Repos credential can see');

  // Nothing was saved by the suggestion.
  const saved = await platform.rawCall(HOST, 'GET', '/api/settings', {
    as: { provider: 'acme', email: ADA },
  });
  const stored = (saved.json.settings as Array<{ key: string; value: string[] }>).find(
    (one) => one.key === 'sourceControl.repos',
  );
  expect(stored?.value).toEqual([
    'insurer/claims-service',
    'insurer/ios-app',
    'insurer/shifted',
    'insurer/gone',
  ]);

  await page.goto(`${platform.origin(HOST)}/settings/checks`);

  const drift = page.getByRole('region', { name: 'Check against Jira and Azure Repos', exact: true });
  await drift.getByRole('button', { name: 'Check now' }).click();
  await expect(
    drift.getByText(/"insurer\/ios-app" was renamed or moved to "insurer\/android-app"/),
  ).toBeVisible();
  await expect(drift.getByText(/"insurer\/shifted" was renamed or moved/)).toBeVisible();
  await expect(drift.getByText(/"insurer\/gone" was not found/)).toBeVisible();
  await expect(drift.getByText(/"insurer\/claims-service"/)).toHaveCount(0);

  await expect(page.locator('body')).not.toContainText(token);
  expect(summarise(await axeViolations(page, []))).toEqual([]);
  // Only reads: nothing was voted, completed or abandoned, and the token went only as a Basic credential.
  const basic = `Basic ${Buffer.from(`:${token}`).toString('base64')}`;
  expect(azure.calls.every((call) => call.method === 'GET' || call.method === 'POST')).toBe(true);
  expect(azure.calls.every((call) => call.headers.authorization === basic)).toBe(true);
  expect(azure.forbidden).toEqual([]);
});
