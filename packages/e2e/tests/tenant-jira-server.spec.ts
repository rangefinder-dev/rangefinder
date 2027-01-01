import { axeViolations, summarise } from '../support/axe.ts';
import { addSecret, openConnections, panel } from '../support/connections.ts';
import { expect, test } from '../support/platform-fixtures.ts';

/**
 * A tenant that chooses Jira Server or Data Center under Settings, Connections, checks and saves, and then
 * sees its work on the boards. The fake Jira Server answers at a made-up address with a context path; no real
 * service is called. The API shapes it speaks were written from memory and are not checked against a real
 * Jira Server (docs/jira-server.md).
 */

const ADA = 'ada@acme.example';
const HOST = 'acme.localhost';
const ADDRESS = 'https://jira.example/jira';

test('a Jira Server tenant chooses it, checks and saves, and sees its own work on the boards, read with its token and nothing written', async ({
  page,
  platform,
}) => {
  await platform.makeTenant({ id: 'acme', admins: [ADA] });
  const { jiraServer, token } = platform.fakeJiraServerFor('acme');
  await openConnections(page, platform, HOST, ADA);
  await addSecret(page, 'ACME_JIRA_SERVER_TOKEN', token);
  const work = panel(page, 'Jira');
  await work.getByLabel('Backend').selectOption('jira-server');
  await work.getByLabel('Jira address').fill(ADDRESS);
  await work.getByLabel('Project key').fill('CLAIM');
  await work
    .getByLabel('Name of the secret that holds the personal access token')
    .selectOption('ACME_JIRA_SERVER_TOKEN');
  await work.getByRole('button', { name: 'Check these settings' }).click();
  await expect(work.getByRole('status').last()).toContainText('Checked. You can save.');
  await work.getByRole('button', { name: 'Save' }).click();
  // Once saved, the part is named by its backend.
  await expect(panel(page, 'Jira Server or Data Center').getByRole('status').last()).toContainText(
    'is now in use.',
  );
  // The token is a secret held by the tenant, never shown back.
  await expect(page.locator('body')).not.toContainText(token);

  await page.goto(`${platform.origin(HOST)}/`);
  await expect(page.getByText('Slice of acme: X-1', { exact: true })).toBeVisible();
  await expect(page.getByText('Slice of acme: X-2', { exact: true })).toBeVisible();
  await expect(page.locator('body')).not.toContainText(token);
  expect(summarise(await axeViolations(page, []))).toEqual([]);

  // Only reads: the one POST that is no write is the search, and the token went only as a bearer token.
  expect(jiraServer.calls.length).toBeGreaterThan(0);
  expect(
    jiraServer.calls.every(
      (call: { headers: Record<string, string>; method: string; path: string }) =>
        call.headers.authorization === `Bearer ${token}`,
    ),
  ).toBe(true);
  expect(
    jiraServer.calls
      .filter((call) => call.method !== 'GET')
      .every((call: { headers: Record<string, string>; method: string; path: string }) =>
        call.path.endsWith('/rest/api/2/search'),
      ),
  ).toBe(true);
  expect(jiraServer.forbidden).toEqual([]);
  expect(jiraServer.created).toEqual([]);
});
