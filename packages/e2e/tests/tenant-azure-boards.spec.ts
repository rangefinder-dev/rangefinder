import { axeViolations, summarise } from '../support/axe.ts';
import { addSecret, openConnections, panel } from '../support/connections.ts';
import { expect, test } from '../support/platform-fixtures.ts';

/**
 * A tenant that chooses Azure Boards under Settings, Connections, checks and saves, and then sees its work on
 * the boards. The fake Azure Boards answers at a made-up address; no real service is called. The API shapes it
 * speaks were written from memory and are not checked against a real Azure DevOps (docs/azure-boards.md).
 */

const ADA = 'ada@acme.example';
const HOST = 'acme.localhost';
const ADDRESS = 'https://devops.example/example-org';

test('an Azure Boards tenant chooses it, checks and saves, and sees its own work on the boards, read with its token and nothing written', async ({
  page,
  platform,
}) => {
  await platform.makeTenant({ id: 'acme', admins: [ADA] });
  const { azureBoards, token } = platform.fakeAzureBoardsFor('acme');
  await openConnections(page, platform, HOST, ADA);
  await addSecret(page, 'ACME_AZURE_TOKEN', token);
  const work = panel(page, 'Jira');
  await work.getByLabel('Backend').selectOption('azure-boards');
  await work.getByLabel('Azure DevOps organisation address').fill(ADDRESS);
  await work.getByLabel('Project').fill('Claims Project');
  await work
    .getByLabel('Name of the secret that holds the personal access token')
    .selectOption('ACME_AZURE_TOKEN');
  await work.getByRole('button', { name: 'Check these settings' }).click();
  await expect(work.getByRole('status').last()).toContainText('Checked. You can save.');
  await work.getByRole('button', { name: 'Save' }).click();
  // Once saved, the part is named by its backend.
  await expect(panel(page, 'Azure Boards').getByRole('status').last()).toContainText('is now in use.');
  // The token is a secret held by the tenant, never shown back.
  await expect(page.locator('body')).not.toContainText(token);

  await page.goto(`${platform.origin(HOST)}/`);
  await expect(page.getByText('Slice of acme: X-1', { exact: true })).toBeVisible();
  await expect(page.getByText('Slice of acme: X-2', { exact: true })).toBeVisible();
  await expect(page.locator('body')).not.toContainText(token);
  expect(summarise(await axeViolations(page, []))).toEqual([]);

  // Only reads: the one POST that is no write is the query, and the token went only as a Basic credential.
  const basic = `Basic ${Buffer.from(`:${token}`).toString('base64')}`;
  expect(azureBoards.calls.length).toBeGreaterThan(0);
  expect(azureBoards.calls.every((call) => call.headers.authorization === basic)).toBe(true);
  expect(
    azureBoards.calls
      .filter((call) => call.method !== 'GET')
      .every((call) => /wiql|workitemsbatch/.test(call.path)),
  ).toBe(true);
  expect(azureBoards.forbidden).toEqual([]);
  expect(azureBoards.created).toEqual([]);
});
