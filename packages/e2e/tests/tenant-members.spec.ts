import { openConnections, openPanel, panel } from '../support/connections.ts';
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
  await page
    .getByRole('navigation', { name: 'Settings tabs' })
    .getByRole('link', { name: 'People and access' })
    .click();
  await openPanel(page, 'Members');
  await openPanel(page, 'Sign-in');
  const members = panel(page, 'Members');
  await expect(members).toBeVisible();
  // The platform sign-in is the sign-in this tenant has, and says who may come in.
  await expect(panel(page, 'Sign-in').getByLabel('How people sign in')).toHaveValue('platform');

  // Eve is no one yet: she signs in, and is told in plain words that she is not a member (and as whom),
  // not that signing in failed or that cookies are the trouble.
  const eve = await platform.newPerson(browser, EVE);
  await eve.page.goto(`${platform.origin(HOST)}/`);
  await expect(
    eve.page.getByRole('heading', { level: 1, name: 'You are not a member of this organisation' }),
  ).toBeVisible();
  await expect(eve.page.getByText(EVE)).toBeVisible();
  await expect(
    eve.page.getByText('Ask an admin of this organisation to add your email address'),
  ).toBeVisible();
  await expect(eve.page.locator('body')).not.toContainText(/cookies|did not stay in effect/);
  // The server says it apart from "not signed in", and shows her nothing of the organisation.
  const apart = await answerAt(eve.page, platform, HOST, '/api/me');
  expect(apart.status).toBe(403);
  expect(apart.json).toEqual({ error: 'not_a_member', email: EVE });
  expect((await answerAt(eve.page, platform, HOST, '/api/slices')).status).toBe(403);
  // Nobody can learn who the members are from it: a person nobody signed in is simply not signed in.
  const stranger = await platform.rawCall(HOST, 'GET', '/api/me');
  expect(stranger.status).toBe(401);
  expect(stranger.text).not.toContain(ADA);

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
  expect((await answerAt(inside, platform, HOST, '/api/me')).status).toBe(403);
  await inside.reload();
  await expect(
    inside.getByRole('heading', { level: 1, name: 'You are not a member of this organisation' }),
  ).toBeVisible();
});

test('a whole email domain can be let in, and an entry that is not an address is refused beside its box', async ({
  page,
  platform,
  browser,
}) => {
  await openConnections(page, platform, HOST, ADA);
  await page
    .getByRole('navigation', { name: 'Settings tabs' })
    .getByRole('link', { name: 'People and access' })
    .click();
  await openPanel(page, 'Members');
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
  await mal.page.goto(`${platform.origin(HOST)}/`);
  await expect(
    mal.page.getByRole('heading', { level: 1, name: 'You are not a member of this organisation' }),
  ).toBeVisible();
  await expect(mal.page.getByText('mal@other.example')).toBeVisible();
});
