import { PLATFORM_ADMIN, type PlatformStack } from '../support/platform.ts';
import { expect, type Page, test } from '../support/platform-fixtures.ts';
import { answerAt } from '../support/platform-pages.ts';

/** Self-service sign-up, as a person arriving at the sign-up host sees it, in each of its three modes. */

const ADA = 'ada@acme.example';
const BOB = 'bob@globex.example';

async function openSignup(page: Page, platform: PlatformStack, email: string | null = ADA): Promise<void> {
  await platform.signInAs(page.context(), email);
  await page.goto(platform.origin(platform.hosts.join));
  await expect(page.getByRole('heading', { level: 1, name: 'Make your organisation a home' })).toBeVisible();
}

const nameBox = (page: Page) => page.getByLabel('Name of your organisation');
const addressBox = (page: Page) => page.getByLabel('Address', { exact: true });

test.describe('open sign-up', () => {
  test.use({ platformOptions: { signup: { mode: 'open', maxTenantsPerPerson: 1 } } });

  test('a person who is not signed in sees how it works and how to sign in, and no form', async ({
    page,
    platform,
  }) => {
    await openSignup(page, platform, null);
    await expect(
      page.getByText("Sign in through your organisation's sign-in, then reload this page."),
    ).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'How it works' })).toBeVisible();
    await expect(page.getByText('The address ends with .app.localhost.')).toBeVisible();
    await expect(page.getByLabel('Name of your organisation')).toHaveCount(0);
  });

  test('the form suggests an address from the name, and checks it as it is typed', async ({
    page,
    platform,
  }) => {
    await openSignup(page, platform);
    await expect(page.getByText(`Signed in as ${ADA}`)).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Your organisations' })).toHaveCount(0);

    await nameBox(page).fill('Acme Claims Ltd.');
    await expect(addressBox(page)).toHaveValue('acme-claims-ltd');
    await expect(page.getByText('That address is free.')).toBeVisible();
    await expect(page.getByText('It becomes acme-claims-ltd.app.localhost')).toBeVisible();

    // Once the person types an address, the name no longer changes it, and capitals are made small.
    await addressBox(page).fill('Acme');
    await expect(addressBox(page)).toHaveValue('acme');
    await nameBox(page).fill('Something else');
    await expect(addressBox(page)).toHaveValue('acme');

    // A word nobody may take, and an address that is not allowed, are said so in words.
    await addressBox(page).fill('www');
    await expect(
      page.getByRole('status').filter({ hasText: 'That address is not available. Choose another.' }),
    ).toBeVisible();
    await addressBox(page).fill('ab');
    await expect(addressBox(page)).toHaveAttribute('aria-invalid', 'true');
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: /3|address/i })
        .last(),
    ).toBeVisible();
  });

  test('the form says what is missing before it sends anything', async ({ page, platform }) => {
    await openSignup(page, platform);
    await page.getByRole('button', { name: 'Make it' }).click();
    await expect(page.getByText('Give the name of your organisation.')).toBeVisible();
    await expect(page.getByText('Choose an address.')).toBeVisible();
    expect((await platform.api.call('GET', '/platform-api/tenants')).json.tenants).toEqual([]);
  });

  test('making an organisation is active at once, lands on the first-run checklist as its admin, and the address is then taken', async ({
    page,
    platform,
    browser,
  }) => {
    await openSignup(page, platform);
    await nameBox(page).fill('Acme Claims');
    await expect(page.getByText('That address is free.')).toBeVisible();
    await page.getByRole('button', { name: 'Make it' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Your organisation is ready' })).toBeFocused();
    await expect(
      page.getByText('Acme Claims is at acme-claims.app.localhost, and you are its first admin.'),
    ).toBeVisible();

    // The link goes to the new organisation's first-run checklist, signed in through the sign-up host.
    const go = page.getByRole('link', { name: 'Go to your organisation' });
    await expect(go).toHaveAttribute('href', 'http://acme-claims.app.localhost/first-run');
    await go.click();
    await expect(page).toHaveURL(`${platform.origin('acme-claims.app.localhost')}/first-run`);
    await expect(page.getByRole('heading', { level: 1, name: 'First-run checklist' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Connect Jira' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Signed in as ada' })).toBeVisible();
    const me = await answerAt(page, platform, 'acme-claims.app.localhost', '/api/me');
    expect(me.json).toMatchObject({ user: { email: ADA }, admin: true });

    // The platform admin sees the tenant, made by sign-up, with one admin and no more.
    const listed = (await platform.api.call('GET', '/platform-api/tenants')).json.tenants as Array<
      Record<string, unknown>
    >;
    expect(listed.map((t) => [t.id, t.status, t.identityKind, t.adminCount])).toEqual([
      ['acme-claims', 'active', 'platform', 1],
    ]);

    // The address is not available to anyone else, and the person's quota of one is used.
    const bob = await platform.newPerson(browser, BOB);
    await bob.page.goto(platform.origin(platform.hosts.join));
    await bob.page.getByLabel('Name of your organisation').fill('Acme Claims');
    await expect(
      bob.page.getByRole('status').filter({ hasText: 'That address is not available. Choose another.' }),
    ).toBeVisible();
    await bob.page.getByRole('button', { name: 'Make it' }).click();
    // Nothing is sent for an address already known to be taken: the words stay where they are.
    await expect(
      bob.page.getByRole('status').filter({ hasText: 'That address is not available. Choose another.' }),
    ).toBeVisible();
    await expect(bob.page.getByRole('heading', { level: 2, name: 'Your organisation is ready' })).toHaveCount(
      0,
    );

    await openSignup(page, platform);
    await expect(page.getByRole('heading', { level: 2, name: 'Your organisations' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Acme Claims' })).toBeVisible();
    await nameBox(page).fill('Another one');
    await page.getByRole('button', { name: 'Make it' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Your organisation is ready' })).toHaveCount(0);
  });
});

test.describe('sign-up that waits for approval', () => {
  test.use({ platformOptions: { signup: { mode: 'approval', maxTenantsPerPerson: 3 } } });

  async function ask(page: Page, platform: PlatformStack, name: string, email = ADA): Promise<void> {
    await openSignup(page, platform, email);
    await nameBox(page).fill(name);
    await expect(page.getByText('That address is free.')).toBeVisible();
    await page.getByRole('button', { name: 'Ask for it' }).click();
    await expect(
      page.getByRole('heading', { level: 2, name: 'Asked for, waiting for approval' }),
    ).toBeVisible();
  }

  test('the tenant waits, the person is told where it stands, and its address answers "waiting" to everyone', async ({
    page,
    platform,
  }) => {
    await openSignup(page, platform);
    await expect(
      page.getByText('A platform administrator approves each new place before anyone can use it.'),
    ).toBeVisible();
    await ask(page, platform, 'Acme Claims');
    await expect(
      page.getByText(
        'Acme Claims will be at acme-claims.app.localhost once a platform administrator approves it.',
      ),
    ).toBeVisible();

    await openSignup(page, platform);
    await expect(
      page.getByRole('listitem').filter({
        hasText:
          'Acme Claims (acme-claims.app.localhost): waiting for a platform administrator to approve it',
      }),
    ).toBeVisible();
    // Waiting is not a link: there is nowhere to go yet.
    await expect(page.getByRole('link', { name: 'Acme Claims' })).toHaveCount(0);

    // The tenant's own address says so, in a page for a browser and in a fixed code for anything else.
    await page.goto(platform.origin('acme-claims.app.localhost'));
    await expect(page.getByText(/waiting for a platform administrator to approve/)).toBeVisible();
    const api = await answerAt(page, platform, 'acme-claims.app.localhost', '/api/me');
    expect([api.status, api.json]).toEqual([503, { error: 'tenant_pending' }]);
  });

  test('the platform admin approves one from the list, and its first admin can then sign in', async ({
    page,
    platform,
    browser,
  }) => {
    const ada = await platform.newPerson(browser, ADA);
    await ask(ada.page, platform, 'Acme Claims');
    await platform.signInAs(page.context(), PLATFORM_ADMIN);
    await page.goto(platform.origin(platform.hosts.platform));
    await expect(page.getByText('1 sign-up is waiting for you to approve or reject.')).toBeVisible();
    const row = page.getByRole('row').filter({ hasText: 'acme-claims' });
    await expect(row).toContainText('Waiting for approval');
    await expect(row).toContainText(`Asked for by ${ADA}`);
    await row.getByRole('button', { name: 'Approve acme-claims' }).click();
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: 'Acme Claims is approved and active. Its first admin can sign in now.' }),
    ).toBeVisible();
    await expect(row).toContainText('Active');
    await expect(page.getByText('sign-up is waiting')).toHaveCount(0);

    await ada.page.goto(platform.origin(platform.hosts.join));
    await ada.page.getByRole('link', { name: 'Acme Claims' }).click();
    await expect(ada.page.getByRole('heading', { level: 1, name: 'First-run checklist' })).toBeVisible();
    await expect(ada.page.getByRole('heading', { level: 2, name: 'Connect Jira' })).toBeVisible();
    expect((await answerAt(ada.page, platform, 'acme-claims.app.localhost', '/api/me')).json).toMatchObject({
      admin: true,
    });
  });

  test('rejecting asks first, removes the tenant, and frees its address', async ({
    page,
    platform,
    browser,
  }) => {
    const ada = await platform.newPerson(browser, ADA);
    await ask(ada.page, platform, 'Acme Claims');
    await platform.signInAs(page.context(), PLATFORM_ADMIN);
    await page.goto(platform.origin(platform.hosts.platform));
    const row = page.getByRole('row').filter({ hasText: 'acme-claims' });
    await row.getByRole('button', { name: 'Reject acme-claims' }).click();
    await expect(row.getByText('Reject Acme Claims and remove it?')).toBeVisible();
    // Keep waiting changes nothing.
    await row.getByRole('button', { name: 'Keep waiting' }).click();
    await expect(row).toContainText('Waiting for approval');
    await row.getByRole('button', { name: 'Reject acme-claims' }).click();
    await row.getByRole('button', { name: 'Yes, reject it (acme-claims)' }).click();
    await expect(
      page
        .getByRole('status')
        .filter({ hasText: 'Acme Claims is rejected and removed. Its address can be used again.' }),
    ).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: 'acme-claims' })).toHaveCount(0);

    await ada.page.goto(platform.origin(platform.hosts.join));
    await ada.page.getByLabel('Name of your organisation').fill('Acme Claims');
    await expect(ada.page.getByText('That address is free.')).toBeVisible();
    expect((await answerAt(ada.page, platform, 'acme-claims.app.localhost', '/api/me')).json).toEqual({
      error: 'unknown_tenant',
    });
  });

  test("a waiting tenant's own page offers approve, and reject only after its id is typed", async ({
    page,
    platform,
    browser,
  }) => {
    const bob = await platform.newPerson(browser, BOB);
    await ask(bob.page, platform, 'Globex', BOB);
    await platform.signInAs(page.context(), PLATFORM_ADMIN);
    await page.goto(`${platform.origin(platform.hosts.platform)}/tenants/globex`);
    const waiting = page.getByRole('region', { name: 'Waiting for approval' });
    await expect(waiting).toContainText(`${BOB} asked for this tenant.`);
    // A waiting tenant has no form to change it, and cannot be suspended.
    await expect(page.getByRole('button', { name: 'Suspend' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
    const reject = waiting.getByRole('button', { name: 'Reject the tenant' });
    await expect(reject).toBeDisabled();
    await waiting.getByLabel('Type globex to confirm').fill('globex');
    await reject.click();
    await expect(page.getByRole('heading', { level: 1, name: 'Tenants' })).toBeVisible();
    await expect(page.getByText('No tenants yet. Use New tenant to make the first.')).toBeVisible();
  });
});

test.describe('sign-up by invitation', () => {
  test.use({
    platformOptions: {
      signup: {
        mode: 'invite',
        maxTenantsPerPerson: 3,
        inviteCodes: ['open-sesame-1234', 'second-code-5678'],
        inviteSingleUse: true,
      },
    },
  });

  test('a code is asked for, a wrong one is refused and not echoed, and a right one works', async ({
    page,
    platform,
  }) => {
    await openSignup(page, platform);
    await expect(page.getByText('You need an invitation code to make one.')).toBeVisible();
    await nameBox(page).fill('Acme Claims');
    await expect(page.getByText('That address is free.')).toBeVisible();
    await page.getByRole('button', { name: 'Make it' }).click();
    await expect(page.getByText('Enter your invitation code.')).toBeVisible();

    const code = page.getByLabel('Invitation code');
    await expect(code).toHaveAttribute('type', 'password');
    await code.fill('guess-guess-guess');
    await page.getByRole('button', { name: 'Make it' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.locator('body')).not.toContainText('guess-guess-guess');
    expect(((await platform.api.call('GET', '/platform-api/tenants')).json.tenants as unknown[]).length).toBe(
      0,
    );

    await code.fill('open-sesame-1234');
    await page.getByRole('button', { name: 'Make it' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Your organisation is ready' })).toBeVisible();
  });

  test('a code that was used does not work a second time, for anyone', async ({
    page,
    platform,
    browser,
  }) => {
    await openSignup(page, platform);
    await nameBox(page).fill('Acme Claims');
    await expect(page.getByText('That address is free.')).toBeVisible();
    await page.getByLabel('Invitation code').fill('open-sesame-1234');
    await page.getByRole('button', { name: 'Make it' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Your organisation is ready' })).toBeVisible();

    const bob = await platform.newPerson(browser, BOB);
    await bob.page.goto(platform.origin(platform.hosts.join));
    await bob.page.getByLabel('Name of your organisation').fill('Globex');
    await expect(bob.page.getByText('That address is free.')).toBeVisible();
    await bob.page.getByLabel('Invitation code').fill('open-sesame-1234');
    await bob.page.getByRole('button', { name: 'Make it' }).click();
    await expect(bob.page.getByRole('alert')).toBeVisible();
    await expect(bob.page.getByRole('heading', { level: 2, name: 'Your organisation is ready' })).toHaveCount(
      0,
    );
    await bob.page.getByLabel('Invitation code').fill('second-code-5678');
    await bob.page.getByRole('button', { name: 'Make it' }).click();
    await expect(
      bob.page.getByRole('heading', { level: 2, name: 'Your organisation is ready' }),
    ).toBeVisible();
  });
});

test.describe('sign-up limits', () => {
  test.use({ platformOptions: { signup: { mode: 'open', maxTenantsPerPerson: 20 } } });

  test('a person who asks too often is told to wait, and nothing more is made', async ({
    page,
    platform,
  }) => {
    let made = 0;
    let told = false;
    for (let i = 0; i < 8 && !told; i += 1) {
      await openSignup(page, platform);
      await nameBox(page).fill(`Flood ${String.fromCharCode(97 + i)}x`);
      await expect(page.getByText('That address is free.')).toBeVisible();
      await page.getByRole('button', { name: 'Make it' }).click();
      const outcome = page
        .getByRole('heading', { level: 2, name: 'Your organisation is ready' })
        .or(page.getByRole('alert'));
      await expect(outcome).toBeVisible();
      if (await page.getByRole('alert').isVisible()) {
        await expect(page.getByRole('alert')).toHaveText('Too many tries. Wait a minute and try again.');
        told = true;
      } else {
        made += 1;
      }
    }
    expect(told).toBe(true);
    expect(made).toBeGreaterThan(0);
    const listed = (await platform.api.call('GET', '/platform-api/tenants')).json.tenants as unknown[];
    expect(listed.length).toBe(made);
  });
});
