import { addSecret, openConnections, panel } from '../support/connections.ts';
import { expect, test } from '../support/platform-fixtures.ts';

/**
 * A new organisation, from sign-up to a board that shows its work: its first admin connects Jira from
 * Settings, Connections (secrets, address, project), reads the project's statuses, maps them to stages
 * and saves. Nothing is edited in a file. The Jira is the fake one.
 */

const ADA = 'ada@acme.example';
const HOST = 'acme.app.localhost';

test.use({ platformOptions: { signup: { mode: 'open', maxTenantsPerPerson: 1 } } });

test("sign up, connect Jira, map its statuses, and the boards load with the organisation's own work", async ({
  page,
  platform,
}) => {
  const made = await platform.signUp(ADA, 'Acme', 'acme');
  expect(made.status, made.text).toBe(201);
  const jira = platform.fakeJiraFor('acme');

  await openConnections(page, platform, HOST, ADA);
  await addSecret(page, 'ACME_JIRA_EMAIL', 'bot@acme.example');
  await addSecret(page, 'ACME_JIRA_TOKEN', 'the-jira-token-of-acme');

  const part = panel(page, 'Tracker');
  await part.getByLabel('Backend').selectOption('jira');
  await part.getByLabel('Jira address').fill('https://acme.atlassian.net');
  await part.getByLabel('Project key').fill('CLAIM');
  await part.getByLabel('Name of the secret that holds the Jira email').selectOption('ACME_JIRA_EMAIL');
  await part.getByLabel('Name of the secret that holds the Jira token').selectOption('ACME_JIRA_TOKEN');

  // The statuses are read from the project, with what is typed and before anything is saved.
  await part.getByRole('button', { name: 'Read statuses from Jira' }).click();
  const map = part.getByRole('group', { name: 'Jira statuses and their stages' });
  await expect(map.getByRole('status')).toContainText('Filled in from Jira.');
  // A status whose name says a stage is placed; one that does not is left for the person, and said.
  await expect(map.getByLabel('Stage for Released')).toHaveValue('released');
  await expect(map.getByLabel('Stage for Ready for Dev')).toHaveValue('');
  await expect(map.getByRole('status')).toContainText('These have no stage yet');
  await expect(map.getByRole('status')).toContainText('Ready for Dev');
  await map.getByLabel('Stage for Ready for Dev').selectOption('ready');
  await map.getByLabel('Stage for In Dev').selectOption('in-build');
  await expect(page.locator('body')).not.toContainText('the-jira-token-of-acme');
  const asked = new Headers(jira.requests[0]?.init.headers).get('authorization') ?? '';
  expect(Buffer.from(asked.replace('Basic ', ''), 'base64').toString()).toBe(
    'bot@acme.example:the-jira-token-of-acme',
  );

  // The person changes one stage by hand, then checks and saves.
  await map.getByLabel('Stage for Released').selectOption('closed');
  await part.getByRole('button', { name: 'Check these settings' }).click();
  await expect(part.getByRole('status').last()).toContainText('Checked. You can save.');
  await part.getByRole('button', { name: 'Save' }).click();
  await expect(part.getByRole('status').last()).toContainText('Saved. Jira is now in use.');

  // The map is kept, with the change, after a reload.
  await page.reload();
  const again = panel(page, 'Tracker').getByRole('group', { name: 'Jira statuses and their stages' });
  await expect(again.getByLabel('Stage for Released')).toHaveValue('closed');
  await expect(again.getByLabel('Stage for Ready for Dev')).toHaveValue('ready');
  await expect(again.getByLabel('Stage for In Dev')).toHaveValue('in-build');

  // The work of the organisation's own Jira is on the page, and on the Team board once that is on.
  await page.goto(`${platform.origin(HOST)}/`);
  await expect(page.getByText('Slice of acme: CLAIM-1', { exact: true })).toBeVisible();
  await page.goto(`${platform.origin(HOST)}/settings/connections`);
  const parts = panel(page, 'Parts that are on');
  await parts.getByRole('checkbox', { name: 'Board summary' }).check();
  await parts.getByRole('button', { name: 'Check these settings' }).click();
  await expect(parts.getByRole('status')).toContainText('Checked. You can save.');
  await parts.getByRole('button', { name: 'Save' }).click();
  await expect(parts.getByRole('status')).toContainText('Saved.');
  await page.goto(`${platform.origin(HOST)}/board`);
  await expect(page.getByRole('heading', { level: 1, name: 'Team board' })).toBeVisible();
  await expect(page.getByText('2 slices in flight.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'CLAIM-1', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'CLAIM-14', exact: true })).toBeVisible();
});

test('a status that the map leaves out is not guessed: the slices in it are not placed', async ({
  page,
  platform,
}) => {
  const made = await platform.signUp(ADA, 'Acme', 'acme');
  expect(made.status, made.text).toBe(201);
  platform.fakeJiraFor('acme');
  await openConnections(page, platform, HOST, ADA);
  await addSecret(page, 'ACME_JIRA_EMAIL', 'bot@acme.example');
  await addSecret(page, 'ACME_JIRA_TOKEN', 'one');
  const part = panel(page, 'Tracker');
  await part.getByLabel('Backend').selectOption('jira');
  await part.getByLabel('Jira address').fill('https://acme.atlassian.net');
  await part.getByLabel('Project key').fill('CLAIM');
  await part.getByLabel('Name of the secret that holds the Jira email').selectOption('ACME_JIRA_EMAIL');
  await part.getByLabel('Name of the secret that holds the Jira token').selectOption('ACME_JIRA_TOKEN');
  // Only one status is mapped by hand: the slices that sit in another are reported, not placed.
  await part.getByRole('button', { name: 'Add a status' }).click();
  await part.getByLabel('Jira status, row 1').fill('Released');
  await part.getByLabel('Stage for Released').selectOption('released');
  await part.getByRole('button', { name: 'Check these settings' }).click();
  await expect(part.getByRole('status').last()).toContainText('Checked. You can save.');
  await part.getByRole('button', { name: 'Save' }).click();
  await expect(part.getByRole('status').last()).toContainText('Saved. Jira is now in use.');
  await page.goto(`${platform.origin(HOST)}/`);
  await expect(page.getByText('Slice of acme: CLAIM-1', { exact: true })).toHaveCount(0);
});
