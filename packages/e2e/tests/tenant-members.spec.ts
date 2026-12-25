import { openConnections, panel } from '../support/connections.ts';
import { expect, test } from '../support/platform-fixtures.ts';
import { answerAt } from '../support/platform-pages.ts';

/**
 * A tenant made by sign-up signs its people in through the platform. Its admin lets others in
 * from Settings, Connections, Members, and takes them out again; the list is read on every request.
 */

const ADA = 'ada@acme.example';
const EVE = 'eve@elsewhere.example';
const HOST = 'acme.app.localhost';

test.use({ platformOptions: { signup: { mode: 'open', maxTenantsPerPerson: 2 } } });

test.beforeEach(async ({ platform }) => {
  const made = await platform.signUp(ADA, 'Acme', 'acme');
  expect(made.status, made.text).toBe(201);
});

test('the Members panel is there for the platform sign-in; a person is let in, is not an admin, and is taken out again', async ({
  page,
  platform,
  browser,
}) => {
  await openConnections(page, platform, HOST, ADA);
  const members = panel(page, 'Members');
  await expect(members).toBeVisible();
  // The platform sign-in is the sign-in this tenant has, and says who may come in.
  await expect(panel(page, 'Sign-in').getByLabel('How people sign in')).toHaveValue('platform');

  // Eve is no one yet: signing in to the tenant is refused.
  const eve = await platform.newPerson(browser, EVE);
  const refused = eve.page.waitForResponse((r) => r.url().includes('/auth/callback'));
  await eve.page.goto(`${platform.origin(HOST)}/`);
  expect((await refused).status()).toBe(400);

  await members.getByLabel('People let in by email address, one on each line').fill(EVE);
  await members.getByRole('button', { name: 'Check these settings' }).click();
  await expect(members.getByRole('status')).toContainText('Checked. You can save.');
  await members.getByRole('button', { name: 'Save' }).click();
  await expect(members.getByRole('status')).toContainText('Saved. Members is now in use.');

  // Now she is in (in a new tab: the app does not try to sign in twice in one): she reads, she is not an admin, and the settings are not hers to change.
  const inside = await eve.context.newPage();
  await inside.goto(`${platform.origin(HOST)}/`);
  await expect(inside.getByRole('button', { name: 'Signed in as eve' })).toBeVisible();
  expect((await answerAt(inside, platform, HOST, '/api/me')).json.admin).toBeUndefined();
  await inside.goto(`${platform.origin(HOST)}/settings/connections`);
  await expect(inside.getByText('Only an admin can change these settings.')).toBeVisible();

  // Taking her off the list ends her session at once.
  await members.getByLabel('People let in by email address, one on each line').fill('');
  await members.getByRole('button', { name: 'Check these settings' }).click();
  await members.getByRole('button', { name: 'Save' }).click();
  await expect(members.getByRole('status')).toContainText('Saved.');
  expect((await answerAt(inside, platform, HOST, '/api/me')).status).toBe(401);
});

test('a whole email domain can be let in, and an entry that is not an address is refused beside its box', async ({
  page,
  platform,
  browser,
}) => {
  await openConnections(page, platform, HOST, ADA);
  const members = panel(page, 'Members');
  await members.getByLabel('People let in by email address, one on each line').fill('not-an-address');
  await members.getByRole('button', { name: 'Check these settings' }).click();
  await expect(members.getByRole('alert')).toContainText('These settings cannot be saved yet.');
  await expect(members.getByLabel('People let in by email address, one on each line')).toHaveAttribute(
    'aria-invalid',
    'true',
  );

  await members.getByLabel('People let in by email address, one on each line').fill('');
  await members.getByLabel('Everyone at these email domains, one on each line').fill('elsewhere.example');
  await members.getByRole('button', { name: 'Check these settings' }).click();
  await members.getByRole('button', { name: 'Save' }).click();
  await expect(members.getByRole('status')).toContainText('Saved. Members is now in use.');
  const eve = await platform.newPerson(browser, EVE);
  await eve.page.goto(`${platform.origin(HOST)}/`);
  await expect(eve.page.getByRole('button', { name: 'Signed in as eve' })).toBeVisible();
  // A person at another domain is still not let in.
  const mal = await platform.newPerson(browser, 'mal@other.example');
  const turned = mal.page.waitForResponse((r) => r.url().includes('/auth/callback'));
  await mal.page.goto(`${platform.origin(HOST)}/`);
  expect((await turned).status()).toBe(400);
});
