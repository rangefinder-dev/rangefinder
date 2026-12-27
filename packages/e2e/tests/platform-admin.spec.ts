import { run } from '../../cli/src/main.ts';
import { PLATFORM_ADMIN, type PlatformStack } from '../support/platform.ts';
import { expect, type Page, test } from '../support/platform-fixtures.ts';
import { answerAt } from '../support/platform-pages.ts';

/** The Platform page, as a platform admin uses it: sign-in, the tenants, making and changing one, the audit log. */

const row = (page: Page, id: string) => page.getByRole('row').filter({ hasText: id });

async function openPlatformPage(page: Page, platform: PlatformStack, path = '/'): Promise<void> {
  await platform.signInAs(page.context(), PLATFORM_ADMIN);
  await page.goto(`${platform.origin(platform.hosts.platform)}${path}`);
}

/** The sign-in the form asks for, written the way an operator would paste it. */
const identityJson = (platform: PlatformStack, name: string): string =>
  JSON.stringify({ kind: 'trusted-proxy', header: 'x-proxy-assertion', ...platform.proxy.settings(name) });

test.describe('who may use the Platform page', () => {
  test('a person nobody has signed in is asked to sign in, and sees no tenant', async ({
    page,
    platform,
  }) => {
    await platform.makeTenant({ id: 'acme', admins: ['ada@acme.example'] });
    await page.goto(`${platform.origin(platform.hosts.platform)}/`);
    await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('You are not signed in.');
    await expect(page.getByText('acme')).toHaveCount(0);
  });

  test('a signed-in person who is not a platform admin is told so, and sees no tenant', async ({
    page,
    platform,
  }) => {
    await platform.makeTenant({ id: 'acme', admins: ['ada@acme.example'] });
    await platform.signInAs(page.context(), 'ada@acme.example');
    await page.goto(`${platform.origin(platform.hosts.platform)}/`);
    await expect(page.getByRole('heading', { level: 1, name: 'Not a platform admin' })).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('you are not a platform admin');
    await expect(page.getByRole('table', { name: 'Tenants' })).toHaveCount(0);
  });

  test('a platform admin sees the Tenants page with the tenant list', async ({ page, platform }) => {
    await platform.makeTenant({ id: 'acme', name: 'Acme Claims', admins: ['ada@acme.example'] });
    await openPlatformPage(page, platform);
    await expect(page.getByRole('heading', { level: 1, name: 'Tenants' })).toBeVisible();
    await expect(page.getByLabel('Main').getByRole('link', { name: 'Tenants' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const acme = row(page, 'Acme Claims');
    await expect(acme).toContainText('Active');
    await expect(acme).toContainText('acme.localhost');
    await expect(acme).toContainText('Trusted proxy');
    await expect(acme).toContainText('1 admin');
    await expect(acme.getByRole('button', { name: 'Suspend acme' })).toBeVisible();
    // Nothing of the tenant's work or its admins' addresses is on the page.
    await expect(page.getByText('ada@acme.example')).toHaveCount(0);
  });
});

test.describe('the tenant list', () => {
  test.use({ platformOptions: { listedTenant: true } });

  test('a tenant listed in the platform file is shown and cannot be changed here', async ({
    page,
    platform,
  }) => {
    await openPlatformPage(page, platform);
    const listed = row(page, 'Listed Org');
    await expect(listed).toContainText('Set in the platform file');
    await expect(listed.getByRole('button')).toHaveCount(0);
    await listed.getByRole('link', { name: 'Listed Org' }).click();
    await expect(page.getByText('This tenant is listed in the platform file. Change it there')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Suspend' })).toHaveCount(0);
  });
});

test.describe('making a tenant', () => {
  test('the form says what is missing, and what is not JSON, before it sends anything', async ({
    page,
    platform,
  }) => {
    await openPlatformPage(page, platform, '/tenants/new');
    await expect(page.getByRole('heading', { level: 1, name: 'New tenant' })).toBeVisible();
    await page.getByRole('button', { name: 'Make the tenant' }).click();
    await expect(page.getByText('Give the tenant an id.')).toBeVisible();
    await expect(page.getByText('Give at least one host name.')).toBeVisible();
    await expect(page.getByText('Name at least one admin, by email address.')).toBeVisible();
    await expect(page.getByText('Say how this tenant signs people in.')).toBeVisible();

    await page.getByLabel('Sign-in, as JSON').fill('{ not json');
    await page.getByLabel('Other settings, as JSON').fill('[1]');
    await page.getByRole('button', { name: 'Make the tenant' }).click();
    await expect(page.getByText('This is not a JSON object. Check the braces and quotes.')).toHaveCount(2);
    // Nothing was made.
    expect((await platform.api.call('GET', '/platform-api/tenants')).json.tenants).toEqual([]);
  });

  test('the server refuses a setting it does not accept, and says where', async ({ page, platform }) => {
    await openPlatformPage(page, platform, '/tenants/new');
    await page.getByLabel('Id', { exact: true }).fill('acme');
    await page.getByLabel('Host names, one on each line').fill('acme.localhost');
    await page.getByLabel('First admins, by email address, one on each line').fill('ada@acme.example');
    await page.getByLabel('Sign-in, as JSON').fill(identityJson(platform, 'acme'));
    await page.getByLabel('Other settings, as JSON').fill('{"modules":{"nonsense":true}}');
    await page.getByRole('button', { name: 'Make the tenant' }).click();
    await expect(page.getByRole('alert')).toContainText('modules');
    await expect(page.getByRole('heading', { level: 1, name: 'New tenant' })).toBeVisible();
  });

  test('a tenant made on the page appears in the list, and its own admin can sign in to it', async ({
    page,
    platform,
    browser,
  }) => {
    await openPlatformPage(page, platform, '/tenants/new');
    // The form says which variables a tenant may name.
    await expect(page.getByText(/Variables a tenant may name: TENANT_/)).toBeVisible();
    await page.getByLabel('Id', { exact: true }).fill('globex');
    await page.getByLabel('Name', { exact: true }).fill('Globex Insurance');
    await page.getByLabel('Host names, one on each line').fill('globex.localhost');
    await page.getByLabel('First admins, by email address, one on each line').fill('gus@globex.example');
    await page.getByLabel('Sign-in, as JSON').fill(identityJson(platform, 'globex'));
    await page.getByRole('button', { name: 'Make the tenant' }).click();

    // On the tenant's page, with its facts. Its admins' addresses are not shown, only how many.
    await expect(page.getByRole('heading', { level: 1, name: 'Globex Insurance' })).toBeVisible();
    const facts = page.getByRole('region', { name: 'Facts' });
    await expect(facts).toContainText('globex.localhost');
    await expect(facts).toContainText('1 (their addresses are not shown)');
    await expect(page.getByText('gus@globex.example')).toHaveCount(0);

    await page.getByRole('link', { name: 'All tenants' }).click();
    await expect(row(page, 'Globex Insurance')).toContainText('Active');

    // The tenant's admin signs in to the tenant, which is up with nothing connected.
    const gus = await platform.newPerson(browser, 'gus@globex.example');
    await gus.page.goto(platform.origin('globex.localhost'));
    await expect(gus.page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    const me = await answerAt(gus.page, platform, 'globex.localhost', '/api/me');
    expect(me.json).toMatchObject({ user: { email: 'gus@globex.example' }, admin: true });
    // A person who is no admin of it is not let in.
    const stranger = await platform.newPerson(browser, 'ada@acme.example');
    // Anyone the tenant's sign-in vouches for may read; only its admins are admins.
    const seen = await answerAt(stranger.page, platform, 'globex.localhost', '/api/me');
    expect([seen.status, seen.json.admin]).toEqual([200, undefined]);
    expect((await answerAt(stranger.page, platform, 'globex.localhost', '/api/tenant-settings')).status).toBe(
      403,
    );
  });

  test('an id or a host name that is taken is refused with the reason', async ({ page, platform }) => {
    await platform.makeTenant({ id: 'acme', admins: ['ada@acme.example'] });
    await openPlatformPage(page, platform, '/tenants/new');
    await page.getByLabel('Id', { exact: true }).fill('acme');
    await page.getByLabel('Host names, one on each line').fill('acme.localhost');
    await page.getByLabel('First admins, by email address, one on each line').fill('x@acme.example');
    await page.getByLabel('Sign-in, as JSON').fill(identityJson(platform, 'acme'));
    await page.getByRole('button', { name: 'Make the tenant' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'New tenant' })).toBeVisible();
    expect(((await platform.api.call('GET', '/platform-api/tenants')).json.tenants as unknown[]).length).toBe(
      1,
    );
  });
});

test.describe('changing a tenant', () => {
  test('rename it and change its host names; nothing changed is said so', async ({ page, platform }) => {
    await platform.makeTenant({ id: 'acme', name: 'Acme', admins: ['ada@acme.example'] });
    await openPlatformPage(page, platform, '/tenants/acme');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByRole('alert')).toContainText('Nothing was changed: change a field first.');

    await page.getByLabel('Name', { exact: true }).fill('Acme Claims');
    await page.getByLabel('Host names, one on each line').fill('acme.localhost\nclaims.acme.localhost');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Saved. The tenant starts again from what it is now')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Acme Claims' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Facts' })).toContainText(
      'acme.localhost, claims.acme.localhost',
    );
    // The new host name answers.
    expect((await answerAt(page, platform, 'claims.acme.localhost', '/healthz')).status).toBe(200);
  });

  test('changing its admins swaps who may sign in to it, and shows only the count', async ({
    page,
    platform,
    browser,
  }) => {
    await platform.makeTenant({ id: 'acme', admins: ['ada@acme.example'] });
    await openPlatformPage(page, platform, '/tenants/acme');
    await page
      .getByLabel('New tenant admins, by email address (leave empty to keep them)')
      .fill('bea@acme.example\ncy@acme.example');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Saved.')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Facts' })).toContainText(
      '2 (their addresses are not shown)',
    );
    const bea = await platform.newPerson(browser, 'bea@acme.example');
    expect((await answerAt(bea.page, platform, 'acme.localhost', '/api/me')).json.admin).toBe(true);
    const ada = await platform.newPerson(browser, 'ada@acme.example');
    expect((await answerAt(ada.page, platform, 'acme.localhost', '/api/me')).json.admin).toBeUndefined();
  });
});

test.describe('suspending, resuming and deleting', () => {
  test('suspend and resume from the list stop and restore the tenant at once', async ({
    page,
    platform,
    browser,
  }) => {
    await platform.makeTenant({ id: 'acme', admins: ['ada@acme.example'] });
    const ada = await platform.newPerson(browser, 'ada@acme.example');
    expect((await answerAt(ada.page, platform, 'acme.localhost', '/api/me')).status).toBe(200);

    await openPlatformPage(page, platform);
    await row(page, 'acme').getByRole('button', { name: 'Suspend acme' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'is suspended' })).toContainText(
      'it answers "unavailable" to everyone until it is resumed.',
    );
    await expect(row(page, 'acme')).toContainText('Suspended');
    const down = await answerAt(ada.page, platform, 'acme.localhost', '/api/me');
    expect([down.status, down.json]).toEqual([503, { error: 'tenant_suspended' }]);

    await row(page, 'acme').getByRole('button', { name: 'Resume acme' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'is active again.' })).toBeVisible();
    await expect(row(page, 'acme')).toContainText('Active');
    expect((await answerAt(ada.page, platform, 'acme.localhost', '/api/me')).status).toBe(200);
  });

  test('delete asks for the id, keeps the tenant, and it can be restored or purged', async ({
    page,
    platform,
  }) => {
    await platform.makeTenant({ id: 'acme', admins: ['ada@acme.example'] });
    await openPlatformPage(page, platform, '/tenants/acme');
    const opener = page.getByRole('button', { name: 'Delete this tenant' });
    await opener.click();
    const ask = page.getByRole('dialog', { name: /^Delete / });
    await expect(ask).toBeVisible();
    // Focus is inside the dialog and stays there however far the keyboard goes.
    const insideDialog = () =>
      page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null);
    expect(await insideDialog()).toBe(true);
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press('Tab');
      expect(await insideDialog()).toBe(true);
    }
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press('Shift+Tab');
      expect(await insideDialog()).toBe(true);
    }
    // Escape sends nothing and gives focus back.
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await expect(opener).toBeFocused();
    const still = (await platform.api.call('GET', '/platform-api/tenants/acme')).json as {
      tenant: { status: string };
    };
    expect(still.tenant.status).toBe('active');
    await opener.click();
    const del = ask.getByRole('button', { name: 'Delete the tenant' });
    await expect(del).toBeDisabled();
    await page.getByLabel('Type acme to confirm').fill('acm');
    await expect(del).toBeDisabled();
    await page.getByLabel('Type acme to confirm').fill('acme');
    await del.click();
    await expect(ask).toHaveCount(0);
    await expect(page.getByText('Acme is deleted, and kept until it is purged.')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Facts' })).toContainText('Deleted, kept until purged');
    // No form to change a deleted tenant; restore brings it back suspended.
    await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Restore' }).click();
    await expect(page.getByText('is restored, and still suspended.')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Facts' })).toContainText('Suspended');
    // Delete again and purge for good.
    await page.getByRole('button', { name: 'Delete this tenant' }).click();
    await page.getByLabel('Type acme to confirm').fill('acme');
    await page.getByRole('dialog').getByRole('button', { name: 'Delete the tenant' }).click();
    await expect(page.getByRole('region', { name: 'Facts' })).toContainText('Deleted, kept until purged');
    await page.getByRole('button', { name: 'Purge this tenant' }).click();
    await page.getByLabel('Type acme to confirm').fill('acme');
    await page.getByRole('dialog').getByRole('button', { name: 'Purge the tenant for good' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Tenants' })).toBeVisible();
    await expect(page.getByText('No tenants yet. Use New tenant to make the first.')).toBeVisible();
    await page.goto(`${platform.origin(platform.hosts.platform)}/tenants/acme`);
    await expect(page.getByRole('alert')).toContainText('There is no such tenant.');
  });
});

test.describe('keys', () => {
  test('a tenant says how the platform key is rotated (a command, not a button), and when it last was', async ({
    page,
    platform,
  }) => {
    await platform.makeTenant({ id: 'acme', admins: ['ada@acme.example'] });
    await openPlatformPage(page, platform);
    await page.goto(`${platform.origin(platform.hosts.platform)}/tenants/acme`);
    const keys = page.getByRole('region', { name: 'Keys' });
    await expect(keys).toContainText('rangefinder tenants rotate-key');
    await expect(keys).toContainText('The audit log holds no rotation of the platform key.');
    // The only button is for the tenant's own data key: the platform key is never rotated from a page.
    await expect(keys.getByRole('button')).toHaveCount(1);
    await expect(keys.getByRole('button', { name: "Rotate this tenant's data key" })).toBeVisible();

    // After the command is run (as an operator would, against the platform file), the page says when.
    const out: string[] = [];
    const nextKey = (await import('@rangefinder-dev/store')).newKey();
    const code = await run(
      [
        'tenants',
        'rotate-key',
        '--platform',
        `${platform.dir}/platform.json`,
        '--new-key-env',
        'E2E_NEXT_KEY',
      ],
      {
        out: (line) => out.push(line),
        err: (line) => out.push(line),
        env: { ...platform.env, E2E_NEXT_KEY: nextKey, USER: 'operator' },
      },
    );
    expect(code, out.join('\n')).toBe(0);
    await page.reload();
    await expect(page.getByRole('region', { name: 'Keys' })).toContainText(
      /The platform key was last rotated at \d{4}-\d\d-\d\d \d\d:\d\d UTC, by command line \(operator\)/,
    );
    await expect(page.getByText(nextKey)).toHaveCount(0);
  });
});

test.describe('the audit log', () => {
  test('lists each act with who did it, can be narrowed to one tenant, and shows the platform key rotated', async ({
    page,
    platform,
  }) => {
    await platform.makeTenant({ id: 'acme', admins: ['ada@acme.example'] });
    await platform.makeTenant({ id: 'globex', admins: ['gus@globex.example'] });
    await platform.api.call('POST', '/platform-api/tenants/acme/suspend');
    await openPlatformPage(page, platform);
    await page.getByLabel('Main').getByRole('link', { name: 'Audit log' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
    const table = page.getByRole('table', { name: 'Audit log' });
    await expect(table.getByRole('row').filter({ hasText: 'Tenant created' })).toHaveCount(2);
    await expect(table.getByRole('row').filter({ hasText: 'Tenant suspended' })).toContainText('acme');
    await expect(table.getByRole('row').first()).toBeVisible();
    await expect(table).toContainText(`(${PLATFORM_ADMIN})`);

    await page.getByLabel('Show only this tenant').fill('globex');
    await page.getByRole('button', { name: 'Show' }).click();
    await expect(table.getByRole('row').filter({ hasText: 'Tenant created' })).toHaveCount(1);
    await expect(table).not.toContainText('Tenant suspended');
    await page.getByLabel('Show only this tenant').fill('nobody');
    await page.getByRole('button', { name: 'Show' }).click();
    await expect(page.getByText('Nothing has been done yet.')).toBeVisible();

    // An act on the platform itself names no tenant: the page says so and never shows "null".
    const out: string[] = [];
    const planFile = `${platform.dir}/platform.json`;
    const nextKey = (await import('@rangefinder-dev/store')).newKey();
    const code = await run(
      ['tenants', 'rotate-key', '--platform', planFile, '--new-key-env', 'E2E_NEXT_KEY'],
      {
        out: (line) => out.push(line),
        err: (line) => out.push(line),
        env: { ...platform.env, E2E_NEXT_KEY: nextKey, USER: 'operator' },
      },
    );
    expect(code, out.join('\n')).toBe(0);
    await page.getByLabel('Show only this tenant').fill('');
    await page.getByRole('button', { name: 'Show' }).click();
    const rotated = table.getByRole('row').filter({ hasText: 'Platform key rotated' });
    await expect(rotated).toContainText('Platform (no tenant)');
    await expect(rotated).not.toContainText('null');
    await expect(page.getByText(nextKey)).toHaveCount(0);
  });

  test('reads a page at a time, narrows by kind of act, and offers the whole log as a download', async ({
    page,
    platform,
  }) => {
    await platform.makeTenant({ id: 'acme', admins: ['ada@acme.example'] });
    for (let i = 0; i < 60; i += 1) {
      await platform.api.call('POST', '/platform-api/tenants/acme/suspend');
      await platform.api.call('POST', '/platform-api/tenants/acme/resume');
    }
    await openPlatformPage(page, platform, '/audit');
    const table = page.getByRole('table', { name: 'Audit log' });
    await expect(page.getByText('Showing the newest 50 entries.')).toBeVisible();
    await expect(table.getByRole('row')).toHaveCount(51);
    // 122 entries in all (a sign-in, the tenant made, and the 120 acts): pages of 50 end after two more.
    await page.getByRole('button', { name: 'Show older entries' }).click();
    await expect(page.getByText('Showing the newest 100 entries.')).toBeVisible();
    await page.getByRole('button', { name: 'Show older entries' }).click();
    await expect(page.getByRole('button', { name: 'Show older entries' })).toHaveCount(0);
    await expect(page.getByText('Showing all 122 entries.')).toBeVisible();
    await expect(table.getByRole('row').filter({ hasText: 'Tenant created' })).toHaveCount(1);

    await page.getByLabel('Kind of act').selectOption('tenant.created');
    await page.getByRole('button', { name: 'Show' }).click();
    await expect(page.getByText('Showing all 1 entry.')).toBeVisible();

    // The download is the whole log for the filter, as a file the server streams. The test proxy adds
    // its sign-in header to the page's own requests, which a browser download does not go through,
    // so the link is checked here and the file is read with the same sign-in the API calls use.
    await page.getByLabel('Kind of act').selectOption('');
    await page.getByRole('button', { name: 'Show' }).click();
    const href = await page.getByRole('link', { name: 'CSV file' }).getAttribute('href');
    expect(href).toBe('/platform-api/audit/export?format=csv');
    const file = await platform.api.call('GET', href ?? '');
    expect(file.status).toBe(200);
    const lines = file.text.split('\r\n').filter(Boolean);
    expect(lines[0]).toBe('id,at,by_name,by_email,action,tenant,detail');
    expect(lines).toHaveLength(123); // the header and 122 entries
  });

  test('the Tenants page has a Health line with the size of the log and how long it is kept', async ({
    page,
    platform,
  }) => {
    await platform.makeTenant({ id: 'acme', admins: ['ada@acme.example'] });
    await openPlatformPage(page, platform);
    const health = page.getByRole('region', { name: 'Health' });
    await expect(health).toContainText(/Audit log: \d+ entries?, .* bytes|KB/);
    await expect(health).toContainText('entries older than 365 days are removed');
  });
});
