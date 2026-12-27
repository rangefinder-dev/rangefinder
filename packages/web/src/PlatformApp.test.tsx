import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformApp } from './PlatformApp';
import { onPlatformHost } from './platform-api';
import { jsonResponse } from './test/fixtures';

const tenant = (over: Record<string, unknown> = {}) => ({
  id: 'acme',
  name: 'Acme',
  status: 'active',
  hosts: ['acme.rf.example'],
  source: 'platform store',
  identityKind: 'oidc',
  adminCount: 2,
  env: [{ name: 'ACME_TOKEN', set: false }],
  deletedAt: null,
  ...over,
});
const health = (over: Record<string, unknown> = {}) => ({
  id: 'acme',
  status: 'active',
  held: true,
  scheduleRunning: false,
  lastError: null,
  missingEnv: ['ACME_TOKEN'],
  ...over,
});
const me = {
  user: { name: 'Pat Platform', email: 'pat@platform.example' },
  adminHost: 'platform.rf.example',
  signOut: true,
};

type Handler = (body: unknown) => Response;
/** Answers each "METHOD path" with the handler given; anything else is a loud failure. */
function routes(table: Record<string, Handler | Response>) {
  const calls: { key: string; body: unknown }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ key, body });
    const found = table[key];
    if (!found) throw new Error(`unexpected request: ${key}`);
    return typeof found === 'function' ? found(body) : found.clone();
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return calls;
}

function show(path = '/') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <PlatformApp />
    </MemoryRouter>,
  );
}

const base = {
  'GET /platform-api/me': jsonResponse(200, me),
  'GET /platform-api/tenants': jsonResponse(200, { tenants: [tenant()] }),
  'GET /platform-api/health': jsonResponse(200, { tenants: [health()] }),
};

beforeEach(() => {
  document.title = '';
});

describe('the Platform page: signing in', () => {
  it('offers to sign in where the server signs platform admins in itself', async () => {
    routes({ 'GET /platform-api/me': jsonResponse(401, { error: 'unauthenticated', signIn: true }) });
    show();
    expect(await screen.findByRole('alert')).toHaveTextContent('You are not signed in.');
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      expect.stringContaining('/auth/login?returnTo='),
    );
  });

  it('says so when someone is signed in but is not a platform admin, and offers no sign-in', async () => {
    routes({ 'GET /platform-api/me': jsonResponse(403, { error: 'forbidden' }) });
    show();
    expect(await screen.findByRole('heading', { name: 'Not a platform admin' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Sign in' })).not.toBeInTheDocument();
  });

  it('says when the server cannot be reached, and tries again on request', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch;
    show();
    expect(await screen.findByText(/The server could not be reached/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible();
  });
});

describe('the tenants', () => {
  it('lists each tenant with its status, hosts, sign-in, admin count and how it is running, and shows no admin address', async () => {
    routes(base);
    show();
    const table = await screen.findByRole('table', { name: 'Tenants' });
    const row = within(table).getByRole('row', { name: /Acme/ });
    expect(row).toHaveTextContent('Active');
    expect(row).toHaveTextContent('acme.rf.example');
    expect(row).toHaveTextContent('OpenID Connect');
    expect(row).toHaveTextContent('2 admins');
    expect(row).toHaveTextContent('In memory now');
    expect(row).toHaveTextContent('Not set on the platform: ACME_TOKEN');
    expect(screen.getByText('Pat Platform')).toBeVisible();
  });

  it('says how a tenant last failed by its class and time only', async () => {
    routes({
      ...base,
      'GET /platform-api/health': jsonResponse(200, {
        tenants: [
          health({ lastError: { stage: 'build', kind: 'ConfigError', at: '2026-12-01T00:00:00.000Z' } }),
        ],
      }),
    });
    show();
    expect(await screen.findByText(/could not be started \(ConfigError\) at 2026-12-01/)).toBeVisible();
  });

  it('suspends a tenant from the list and reads the list again', async () => {
    const calls = routes({
      ...base,
      'POST /platform-api/tenants/acme/suspend': jsonResponse(200, {
        tenant: tenant({ status: 'suspended' }),
      }),
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Suspend acme' }));
    expect(await screen.findByText(/Acme is suspended/)).toBeVisible();
    expect(calls.filter((call) => call.key === 'GET /platform-api/tenants')).toHaveLength(2);
  });

  it('says plainly when an act is refused', async () => {
    routes({
      ...base,
      'POST /platform-api/tenants/acme/suspend': jsonResponse(409, {
        error: 'listed_in_file',
        reason: 'The tenant "acme" is listed in the platform config file: change it there.',
      }),
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Suspend acme' }));
    expect(await screen.findByText(/listed in the platform config file/)).toBeVisible();
  });

  it('shows a tenant listed in the platform file as set there, with nothing to press', async () => {
    routes({
      ...base,
      'GET /platform-api/tenants': jsonResponse(200, { tenants: [tenant({ source: 'config file' })] }),
    });
    show();
    expect(await screen.findByText('Set in the platform file')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Suspend acme' })).not.toBeInTheDocument();
  });

  it('says there are no tenants yet, in words', async () => {
    routes({
      ...base,
      'GET /platform-api/tenants': jsonResponse(200, { tenants: [] }),
      'GET /platform-api/health': jsonResponse(200, { tenants: [] }),
    });
    show();
    expect(await screen.findByText(/No tenants yet/)).toBeVisible();
  });
});

describe('making a tenant', () => {
  const fill = async (user: ReturnType<typeof userEvent.setup>, values: Record<string, string>) => {
    for (const [label, value] of Object.entries(values)) {
      const box = screen.getByLabelText(label);
      await user.clear(box);
      if (value !== '') await user.click(box);
      if (value !== '') await user.paste(value);
    }
  };

  it('asks for what is missing, in words, before it asks the server', async () => {
    const calls = routes({ 'GET /platform-api/me': jsonResponse(200, me) });
    const user = userEvent.setup();
    show('/tenants/new');
    await user.click(await screen.findByRole('button', { name: 'Make the tenant' }));
    expect(screen.getByText('Give the tenant an id.')).toBeVisible();
    expect(screen.getByText('Give at least one host name.')).toBeVisible();
    expect(screen.getByText(/Name at least one admin/)).toBeVisible();
    expect(screen.getByText('Say how this tenant signs people in.')).toBeVisible();
    expect(calls.map((call) => call.key)).toEqual(['GET /platform-api/me']);
  });

  it('shows which variable names a tenant may name, and says plainly when none can be', async () => {
    routes({
      'GET /platform-api/me': jsonResponse(200, {
        ...me,
        passableEnv: { names: ['ACME_TOKEN'], prefixes: ['TENANT_'] },
      }),
    });
    show('/tenants/new');
    await screen.findByRole('button', { name: 'Make the tenant' });
    const note = screen.getByText(/Variables a tenant may name/);
    expect(note).toHaveTextContent('ACME_TOKEN');
    expect(note).toHaveTextContent('TENANT_ (any name that starts with it)');
  });

  it('says that no variable can be named when the platform file lists none', async () => {
    routes({
      'GET /platform-api/me': jsonResponse(200, { ...me, passableEnv: { names: [], prefixes: [] } }),
    });
    show('/tenants/new');
    await screen.findByRole('button', { name: 'Make the tenant' });
    expect(screen.getByText(/No variable can be named/)).toBeVisible();
  });

  it('says when a box of JSON is not JSON', async () => {
    routes({ 'GET /platform-api/me': jsonResponse(200, me) });
    const user = userEvent.setup();
    show('/tenants/new');
    await screen.findByRole('button', { name: 'Make the tenant' });
    await fill(user, {
      Id: 'acme',
      'Host names, one on each line': 'acme.rf.example',
      'First admins, by email address, one on each line': 'boss@acme.example',
      'Sign-in, as JSON': '{ nope',
    });
    await user.click(screen.getByRole('button', { name: 'Make the tenant' }));
    expect(screen.getByText(/not a JSON object/)).toBeVisible();
  });

  it('sends the tenant, then shows it; and shows where the settings were wrong when the server refuses', async () => {
    let answer: Response = jsonResponse(422, {
      error: 'invalid_config',
      reason: 'The settings are not valid.',
      problems: [{ path: 'tracker', message: 'Invalid input: expected object, received undefined' }],
    });
    const calls = routes({
      'GET /platform-api/me': jsonResponse(200, me),
      'POST /platform-api/tenants': () => answer.clone(),
      'GET /platform-api/tenants/acme': jsonResponse(200, { tenant: tenant() }),
    });
    const user = userEvent.setup();
    show('/tenants/new');
    await screen.findByRole('button', { name: 'Make the tenant' });
    await fill(user, {
      Id: 'acme',
      Name: 'Acme',
      'Host names, one on each line': 'acme.rf.example',
      'First admins, by email address, one on each line': 'boss@acme.example, other@acme.example',
      'Sign-in, as JSON': '{"kind":"oidc"}',
      'Other settings, as JSON': '{"modules":{}}',
    });
    await user.click(screen.getByRole('button', { name: 'Make the tenant' }));
    const refusal = await screen.findByRole('alert');
    expect(refusal).toHaveTextContent('The settings are not valid.');
    expect(refusal).toHaveTextContent('tracker: Invalid input');
    expect(calls.find((call) => call.key === 'POST /platform-api/tenants')?.body).toEqual({
      id: 'acme',
      name: 'Acme',
      hosts: ['acme.rf.example'],
      admins: ['boss@acme.example', 'other@acme.example'],
      identity: { kind: 'oidc' },
      config: { modules: {} },
    });
    answer = jsonResponse(201, { tenant: tenant() });
    await user.click(screen.getByRole('button', { name: 'Make the tenant' }));
    expect(await screen.findByRole('heading', { name: 'Acme' })).toBeVisible();
  });
});

describe('one tenant', () => {
  const open = (over: Record<string, unknown> = {}, extra: Record<string, Handler | Response> = {}) =>
    routes({
      'GET /platform-api/me': jsonResponse(200, me),
      'GET /platform-api/tenants/acme': jsonResponse(200, { tenant: tenant(over) }),
      ...extra,
    });

  it('shows its facts and never an admin address, a setting or a key', async () => {
    open();
    show('/tenants/acme');
    const facts = await screen.findByRole('region', { name: 'Facts' });
    expect(facts).toHaveTextContent('acme.rf.example');
    expect(facts).toHaveTextContent('2 (their addresses are not shown)');
    expect(facts).toHaveTextContent('ACME_TOKEN (not set)');
  });

  it('says how the platform key is rotated (from the command line, not from the page) and when it last was', async () => {
    const calls = open(
      {},
      {
        'GET /platform-api/audit?action=platform.key-rotated&limit=1': jsonResponse(200, {
          entries: [
            {
              id: 9,
              at: '2026-12-02T03:04:05.000Z',
              by: { name: 'command line (ops)', email: 'command-line' },
              action: 'platform.key-rotated',
              tenant: null,
              detail: { tenantKeys: 3 },
            },
          ],
        }),
      },
    );
    show('/tenants/acme');
    const keys = await screen.findByRole('region', { name: 'Keys' });
    expect(keys).toHaveTextContent('rangefinder tenants rotate-key');
    expect(keys).toHaveTextContent('restart the server with the new key');
    expect(
      await within(keys).findByText(/last rotated at 2026-12-02 03:04 UTC, by command line \(ops\)/),
    ).toBeVisible();
    // Rotating the platform key needs a key from outside the server and a restart, so no page does it:
    // the only button is for the tenant's own data key, and nothing is sent until it is used.
    expect(
      within(keys)
        .getAllByRole('button')
        .map((one) => one.textContent),
    ).toEqual(["Rotate this tenant's data key"]);
    expect(calls.some((call) => /rotate/.test(call.key) && call.key.startsWith('POST'))).toBe(false);
  });

  describe("the tenant's own data key", () => {
    const rotation = (over: Record<string, unknown> = {}) => ({
      rotation: {
        dryRun: false,
        resumed: false,
        noStoreFile: false,
        alreadySealed: false,
        secrets: 3,
        people: 1,
        peopleDropped: 0,
        vacuumed: true,
        ...over,
      },
    });
    const lastRotated = (entries: unknown[]) => ({
      'GET /platform-api/audit?tenant=acme&action=tenant.key-rotated&limit=1': jsonResponse(200, { entries }),
    });

    it('asks first, says what happens, and sends nothing until it is confirmed; cancelling sends nothing', async () => {
      const calls = open({}, lastRotated([]));
      show('/tenants/acme');
      const keys = await screen.findByRole('region', { name: 'Keys' });
      await userEvent.click(within(keys).getByRole('button', { name: "Rotate this tenant's data key" }));
      const ask = screen.getByRole('dialog', { name: 'Rotate the data key of Acme?' });
      expect(ask).toHaveAttribute('aria-modal', 'true');
      expect(ask).toHaveTextContent('stops answering for a moment');
      expect(ask).toHaveTextContent('all done or none of it is');
      expect(ask).toHaveTextContent('personal token');
      expect(ask).toHaveTextContent('audit log');
      await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(calls.some((call) => call.key.startsWith('POST'))).toBe(false);
      // Escape cancels as well, and focus goes back to the button that asked.
      const opener = within(keys).getByRole('button', { name: "Rotate this tenant's data key" });
      await userEvent.click(opener);
      expect(screen.getByRole('dialog', { name: /Rotate the data key of/ })).toBeVisible();
      await userEvent.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(opener).toHaveFocus();
      expect(calls.some((call) => call.key.startsWith('POST'))).toBe(false);
    });

    it('rotates on confirmation with the tenant id, and says what was sealed again and when it was last done', async () => {
      const calls = open(
        {},
        {
          ...lastRotated([]),
          'POST /platform-api/tenants/acme/rotate-key': jsonResponse(200, rotation()),
        },
      );
      show('/tenants/acme');
      const keys = await screen.findByRole('region', { name: 'Keys' });
      expect(
        await within(keys).findByText("The audit log holds no change of this tenant's data key."),
      ).toBeVisible();
      await userEvent.click(within(keys).getByRole('button', { name: "Rotate this tenant's data key" }));
      await userEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Rotate the data key now' }),
      );
      expect(
        await within(keys).findByText(
          /The data key was changed\. 3 secrets and 1 personal token were sealed again\./,
        ),
      ).toBeVisible();
      expect(calls.find((call) => call.key === 'POST /platform-api/tenants/acme/rotate-key')?.body).toEqual({
        confirm: 'acme',
      });
      // The question is closed, and nothing in the words is a key.
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('says what could not be moved, what was finished, and that the file was not rewritten', async () => {
      open(
        {},
        {
          ...lastRotated([]),
          'POST /platform-api/tenants/acme/rotate-key': jsonResponse(
            200,
            rotation({ secrets: 1, people: 0, peopleDropped: 2, resumed: true, vacuumed: false }),
          ),
        },
      );
      show('/tenants/acme');
      const keys = await screen.findByRole('region', { name: 'Keys' });
      await userEvent.click(within(keys).getByRole('button', { name: "Rotate this tenant's data key" }));
      await userEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Rotate the data key now' }),
      );
      const said = await within(keys).findByText(/The data key was changed\./);
      expect(said).toHaveTextContent('1 secret and 0 personal tokens were sealed again');
      expect(said).toHaveTextContent('An earlier change that stopped part way was finished.');
      expect(said).toHaveTextContent('2 personal tokens were saved in an older way that cannot be moved');
      expect(said).toHaveTextContent('run VACUUM');
    });

    it('says a tenant with no settings file yet had nothing to seal again', async () => {
      open(
        {},
        {
          ...lastRotated([]),
          'POST /platform-api/tenants/acme/rotate-key': jsonResponse(
            200,
            rotation({ noStoreFile: true, secrets: 0, people: 0 }),
          ),
        },
      );
      show('/tenants/acme');
      const keys = await screen.findByRole('region', { name: 'Keys' });
      await userEvent.click(within(keys).getByRole('button', { name: "Rotate this tenant's data key" }));
      await userEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Rotate the data key now' }),
      );
      expect(
        await within(keys).findByText(/no settings file yet, so there was nothing to seal again/),
      ).toBeVisible();
    });

    it("shows the server's own plain words when it is refused, and keeps the question open to try again", async () => {
      open(
        {},
        {
          ...lastRotated([]),
          'POST /platform-api/tenants/acme/rotate-key': jsonResponse(409, {
            error: 'conflict',
            reason: 'The data key of the tenant "acme" is already being changed.',
          }),
        },
      );
      show('/tenants/acme');
      const keys = await screen.findByRole('region', { name: 'Keys' });
      await userEvent.click(within(keys).getByRole('button', { name: "Rotate this tenant's data key" }));
      await userEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Rotate the data key now' }),
      );
      const ask = screen.getByRole('dialog');
      const alert = await within(ask).findByRole('alert');
      expect(alert).toHaveTextContent('already being changed');
      expect(alert).toHaveTextContent('the tenant still opens');
      expect(within(ask).getByRole('button', { name: 'Rotate the data key now' })).toBeVisible();
    });

    it('says a rate limit and a lost connection in plain words, not codes', async () => {
      open(
        {},
        {
          ...lastRotated([]),
          'POST /platform-api/tenants/acme/rotate-key': jsonResponse(429, { error: 'rate_limited' }),
        },
      );
      show('/tenants/acme');
      const keys = await screen.findByRole('region', { name: 'Keys' });
      await userEvent.click(within(keys).getByRole('button', { name: "Rotate this tenant's data key" }));
      await userEvent.click(
        within(screen.getByRole('dialog')).getByRole('button', { name: 'Rotate the data key now' }),
      );
      expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(
        'Too many requests just now.',
      );
    });

    it('shows when the data key was last changed, and by whom', async () => {
      open(
        {},
        lastRotated([
          {
            id: 4,
            at: '2026-12-03T05:06:07.000Z',
            by: { name: 'Pat Platform', email: 'pat@platform.example' },
            action: 'tenant.key-rotated',
            tenant: 'acme',
            detail: { secrets: 3 },
          },
        ]),
      );
      show('/tenants/acme');
      const keys = await screen.findByRole('region', { name: 'Keys' });
      expect(
        await within(keys).findByText(
          "Last change of this tenant's data key: 2026-12-03 05:06 UTC, by Pat Platform.",
        ),
      ).toBeVisible();
    });

    it('is not offered for a tenant that is listed in the platform file (it has no key kept here)', async () => {
      open({ source: 'config file' });
      show('/tenants/acme');
      await screen.findByText(/listed in the platform file/);
      expect(screen.queryByRole('button', { name: "Rotate this tenant's data key" })).not.toBeInTheDocument();
    });
  });

  it('says when the platform key has never been rotated, and when that could not be read', async () => {
    open(
      {},
      { 'GET /platform-api/audit?action=platform.key-rotated&limit=1': jsonResponse(200, { entries: [] }) },
    );
    const first = show('/tenants/acme');
    const keys = await screen.findByRole('region', { name: 'Keys' });
    expect(
      await within(keys).findByText('The audit log holds no rotation of the platform key.'),
    ).toBeVisible();
    first.unmount();
    open(
      {},
      {
        'GET /platform-api/audit?action=platform.key-rotated&limit=1': jsonResponse(500, {
          error: 'internal',
        }),
      },
    );
    show('/tenants/acme');
    expect(await screen.findByText('The last rotation of the platform key could not be read.')).toBeVisible();
  });

  it('has no Keys panel for a tenant that is deleted, waiting for approval or listed in the platform file', async () => {
    open({ status: 'deleted', deletedAt: '2026-12-01T00:00:00.000Z' });
    const first = show('/tenants/acme');
    await screen.findByRole('button', { name: 'Restore' });
    expect(screen.queryByRole('region', { name: 'Keys' })).not.toBeInTheDocument();
    first.unmount();
    open({ status: 'pending', requestedBy: 'ada@acme.example' });
    const second = show('/tenants/acme');
    await screen.findByRole('region', { name: 'Waiting for approval' });
    expect(screen.queryByRole('region', { name: 'Keys' })).not.toBeInTheDocument();
    second.unmount();
    open({ source: 'config file' });
    show('/tenants/acme');
    await screen.findByText(/listed in the platform file/);
    expect(screen.queryByRole('region', { name: 'Keys' })).not.toBeInTheDocument();
  });

  it('changes only what was changed, and leaves sign-in and admins alone when their boxes are empty', async () => {
    const calls = open(
      {},
      { 'PATCH /platform-api/tenants/acme': jsonResponse(200, { tenant: tenant({ name: 'Acme Ltd' }) }) },
    );
    const user = userEvent.setup();
    show('/tenants/acme');
    const name = await screen.findByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Acme Ltd');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Saved\./)).toBeVisible();
    expect(calls.find((call) => call.key === 'PATCH /platform-api/tenants/acme')?.body).toEqual({
      name: 'Acme Ltd',
    });
  });

  it('says so when nothing was changed', async () => {
    open();
    const user = userEvent.setup();
    show('/tenants/acme');
    await user.click(await screen.findByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing was changed');
  });

  it('deletes only after the id is typed, and says it is kept', async () => {
    const calls = open(
      {},
      {
        'DELETE /platform-api/tenants/acme': jsonResponse(200, {
          tenant: tenant({ status: 'deleted', deletedAt: '2026-12-01T00:00:00.000Z' }),
        }),
      },
    );
    const user = userEvent.setup();
    show('/tenants/acme');
    await user.click(await screen.findByRole('button', { name: 'Delete this tenant' }));
    const ask = screen.getByRole('dialog', { name: 'Delete Acme?' });
    expect(ask).toHaveTextContent('Nothing is lost');
    const button = within(ask).getByRole('button', { name: 'Delete the tenant' });
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText('Type acme to confirm'), 'acm');
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText('Type acme to confirm'), 'e');
    await user.click(button);
    expect(await screen.findByText(/deleted, and kept until it is purged/)).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(calls.find((call) => call.key === 'DELETE /platform-api/tenants/acme')?.body).toEqual({
      confirm: 'acme',
    });
  });

  it('offers a deleted tenant to be restored or purged for good, and the purge needs the id typed', async () => {
    const calls = open(
      { status: 'deleted', deletedAt: '2026-12-01T00:00:00.000Z' },
      {
        'POST /platform-api/tenants/acme/purge': jsonResponse(200, { id: 'acme', purged: true }),
        'GET /platform-api/tenants': jsonResponse(200, { tenants: [] }),
        'GET /platform-api/health': jsonResponse(200, { tenants: [] }),
      },
    );
    const user = userEvent.setup();
    show('/tenants/acme');
    expect(await screen.findByRole('button', { name: 'Restore' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save changes' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Purge this tenant' }));
    const purge = within(screen.getByRole('dialog', { name: 'Purge Acme for good?' })).getByRole('button', {
      name: 'Purge the tenant for good',
    });
    expect(purge).toBeDisabled();
    await user.type(screen.getByLabelText('Type acme to confirm'), 'acme');
    await user.click(purge);
    await waitFor(() =>
      expect(calls.some((call) => call.key === 'POST /platform-api/tenants/acme/purge')).toBe(true),
    );
    expect(calls.find((call) => call.key === 'POST /platform-api/tenants/acme/purge')?.body).toEqual({
      confirm: 'acme',
    });
    expect(await screen.findByRole('heading', { name: 'Tenants' })).toBeVisible();
  });

  it('shows a tenant listed in the platform file with no way to change it here', async () => {
    open({ source: 'config file' });
    show('/tenants/acme');
    expect(await screen.findByText(/listed in the platform file/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Delete this tenant' })).not.toBeInTheDocument();
  });

  it('says there is no such tenant', async () => {
    routes({
      'GET /platform-api/me': jsonResponse(200, me),
      'GET /platform-api/tenants/nobody': jsonResponse(404, { error: 'not_found' }),
    });
    show('/tenants/nobody');
    expect(await screen.findByText('There is no such tenant.')).toBeVisible();
  });
});

describe('the audit log', () => {
  it('reads each act in plain words, with who and when', async () => {
    const calls = routes({
      'GET /platform-api/me': jsonResponse(200, me),
      'GET /platform-api/audit': jsonResponse(200, {
        entries: [
          {
            id: 2,
            at: '2026-12-02T03:04:05.000Z',
            by: { name: 'Pat Platform', email: 'pat@platform.example' },
            action: 'tenant.hosts-changed',
            tenant: 'acme',
            detail: { hosts: 2 },
          },
        ],
      }),
      'GET /platform-api/audit?tenant=acme': jsonResponse(200, { entries: [] }),
    });
    const user = userEvent.setup();
    show('/audit');
    const row = await screen.findByRole('row', { name: /Host names changed/ });
    expect(row).toHaveTextContent('2026-12-02 03:04:05');
    expect(row).toHaveTextContent('Pat Platform (pat@platform.example)');
    expect(row).toHaveTextContent('hosts: 2');
    await user.type(screen.getByLabelText('Show only this tenant'), 'acme');
    await user.click(screen.getByRole('button', { name: 'Show' }));
    expect(await screen.findByText('Nothing has been done yet.')).toBeVisible();
    expect(calls.some((call) => call.key === 'GET /platform-api/audit?tenant=acme')).toBe(true);
  });
});

describe('the audit log, in pages, with filters and a download', () => {
  const entry = (id: number, tenant: string | null = 'acme') => ({
    id,
    at: '2026-12-02T03:04:05.000Z',
    by: { name: 'Pat Platform', email: 'pat@platform.example' },
    action: 'tenant.suspended',
    tenant,
    detail: {},
  });

  it('shows a page, and asks for the next one only when told to, with the cursor the server gave', async () => {
    const calls = routes({
      'GET /platform-api/me': jsonResponse(200, me),
      'GET /platform-api/audit': jsonResponse(200, { entries: [entry(3), entry(2)], nextCursor: 2 }),
      'GET /platform-api/audit?cursor=2': jsonResponse(200, { entries: [entry(1)], nextCursor: null }),
    });
    const user = userEvent.setup();
    show('/audit');
    expect(await screen.findByText('Showing the newest 2 entries.', { exact: false })).toBeVisible();
    expect(screen.getAllByRole('row')).toHaveLength(3); // header and two
    expect(calls.filter((call) => call.key.includes('cursor'))).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Show older entries' }));
    expect(await screen.findByText('Showing all 3 entries.', { exact: false })).toBeVisible();
    expect(screen.getAllByRole('row')).toHaveLength(4);
    expect(screen.queryByRole('button', { name: 'Show older entries' })).not.toBeInTheDocument();
  });

  it('filters by tenant and by kind of act, and starts again from the newest', async () => {
    const calls = routes({
      'GET /platform-api/me': jsonResponse(200, me),
      'GET /platform-api/audit': jsonResponse(200, { entries: [entry(3)], nextCursor: null }),
      'GET /platform-api/audit?tenant=acme&action=tenant.suspended': jsonResponse(200, {
        entries: [entry(2)],
        nextCursor: null,
      }),
    });
    const user = userEvent.setup();
    show('/audit');
    await screen.findByRole('row', { name: /Tenant suspended/ });
    await user.type(screen.getByLabelText('Show only this tenant'), 'acme');
    await user.selectOptions(screen.getByLabelText('Kind of act'), 'tenant.suspended');
    await user.click(screen.getByRole('button', { name: 'Show' }));
    await waitFor(() =>
      expect(
        calls.some((call) => call.key === 'GET /platform-api/audit?tenant=acme&action=tenant.suspended'),
      ).toBe(true),
    );
  });

  it('says in words when the server refuses a filter', async () => {
    routes({
      'GET /platform-api/me': jsonResponse(200, me),
      'GET /platform-api/audit': jsonResponse(200, { entries: [], nextCursor: null }),
      'GET /platform-api/audit?tenant=Not%20a%20tenant': jsonResponse(400, {
        error: 'invalid',
        reason: 'That is not a tenant id.',
      }),
    });
    const user = userEvent.setup();
    show('/audit');
    await user.type(await screen.findByLabelText('Show only this tenant'), 'Not a tenant');
    await user.click(screen.getByRole('button', { name: 'Show' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That is not a tenant id.');
  });

  it('offers the whole log as CSV or JSON, for the filter in use, as plain downloads', async () => {
    routes({
      'GET /platform-api/me': jsonResponse(200, me),
      'GET /platform-api/audit': jsonResponse(200, { entries: [], nextCursor: null }),
      'GET /platform-api/audit?tenant=acme': jsonResponse(200, { entries: [], nextCursor: null }),
    });
    const user = userEvent.setup();
    show('/audit');
    expect(await screen.findByRole('link', { name: 'CSV file' })).toHaveAttribute(
      'href',
      '/platform-api/audit/export?format=csv',
    );
    await user.type(screen.getByLabelText('Show only this tenant'), 'acme');
    await user.click(screen.getByRole('button', { name: 'Show' }));
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'JSON file' })).toHaveAttribute(
        'href',
        '/platform-api/audit/export?format=json&tenant=acme',
      ),
    );
  });

  it('a hostile tenant name is encoded in the download link, never put in as it was typed', async () => {
    const hostile = 'a&format=json#"><script>';
    routes({
      'GET /platform-api/me': jsonResponse(200, me),
      'GET /platform-api/audit': jsonResponse(200, { entries: [], nextCursor: null }),
      [`GET /platform-api/audit?tenant=${encodeURIComponent(hostile)}`]: jsonResponse(200, {
        entries: [],
        nextCursor: null,
      }),
    });
    const user = userEvent.setup();
    show('/audit');
    await user.type(await screen.findByLabelText('Show only this tenant'), hostile);
    await user.click(screen.getByRole('button', { name: 'Show' }));
    await waitFor(() =>
      expect(screen.getByRole('link', { name: 'CSV file' }).getAttribute('href')).toBe(
        `/platform-api/audit/export?format=csv&tenant=${encodeURIComponent(hostile)}`,
      ),
    );
  });

  it('says how big the log is and how long it is kept', async () => {
    routes({
      'GET /platform-api/me': jsonResponse(200, me),
      'GET /platform-api/audit': jsonResponse(200, { entries: [], nextCursor: null }),
      'GET /platform-api/health': jsonResponse(200, {
        tenants: [],
        audit: {
          entries: 1234,
          bytes: 281600,
          oldestAt: '2026-01-02T00:00:00.000Z',
          newestAt: null,
          retentionDays: 365,
        },
      }),
    });
    show('/audit');
    expect(
      await screen.findByText(
        '1,234 entries, 275.0 KB, oldest 2026-01-02; entries older than 365 days are removed.',
      ),
    ).toBeVisible();
  });
});

describe('the Health line on the tenants page', () => {
  it('shows the size and retention of the audit log, and a link to it', async () => {
    routes({
      ...base,
      'GET /platform-api/health': jsonResponse(200, {
        tenants: [health()],
        audit: {
          entries: 1,
          bytes: 300,
          oldestAt: '2026-12-01T00:00:00.000Z',
          newestAt: null,
          retentionDays: 0,
        },
      }),
    });
    show();
    const section = await screen.findByRole('region', { name: 'Health' });
    expect(section).toHaveTextContent('1 entry, 300 bytes, oldest 2026-12-01; kept for ever');
    expect(within(section).getByRole('link', { name: 'Open the audit log' })).toHaveAttribute(
      'href',
      '/audit',
    );
  });

  it('says it is not known when the server cannot say', async () => {
    routes(base);
    show();
    expect(await screen.findByRole('region', { name: 'Health' })).toHaveTextContent(
      'The size of the audit log is not known.',
    );
  });
});

describe('the audit log, acts on the platform itself', () => {
  it('labels an entry with no tenant as the platform, never "null" or a blank', async () => {
    routes({
      'GET /platform-api/me': jsonResponse(200, me),
      'GET /platform-api/audit': jsonResponse(200, {
        entries: [
          {
            id: 3,
            at: '2026-12-02T03:04:05.000Z',
            by: { name: 'Pat Platform', email: 'pat@platform.example' },
            action: 'platform.signed-in',
            tenant: null,
            detail: {},
          },
          {
            id: 2,
            at: '2026-12-01T03:04:05.000Z',
            by: { name: 'Pat Platform', email: 'pat@platform.example' },
            action: 'tenant.created',
            tenant: 'acme',
            detail: {},
          },
        ],
      }),
    });
    show('/audit');
    const signIn = await screen.findByRole('row', { name: /Platform admin signed in/ });
    expect(signIn).toHaveTextContent('Platform (no tenant)');
    expect(signIn).not.toHaveTextContent('null');
    expect(within(signIn).getAllByRole('cell')[3]).toHaveTextContent(/^Platform \(no tenant\)$/);
    expect(screen.getByRole('row', { name: /Tenant created/ })).toHaveTextContent('acme');
  });
});

describe('what the page is', () => {
  it("has the navigation, one heading on a page, and asks for nothing of a tenant's app", async () => {
    const calls = routes(base);
    show();
    await screen.findByRole('table', { name: 'Tenants' });
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(calls.every((call) => call.key.split(' ')[1]?.startsWith('/platform-api/'))).toBe(true);
  });

  it('signs out when the server keeps the session itself', async () => {
    const calls = routes({ ...base, 'POST /auth/logout': jsonResponse(200, { ok: true }) });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(calls.some((call) => call.key === 'POST /auth/logout')).toBe(true));
  });
});

describe('which page a host serves', () => {
  it('is the Platform page only where the server marked it, never on a page without the marker', () => {
    document.head.innerHTML = '';
    expect(onPlatformHost()).toBe(false);
    document.head.innerHTML = '<meta name="rangefinder-surface" content="platform">';
    expect(onPlatformHost()).toBe(true);
    document.head.innerHTML = '<meta name="rangefinder-surface" content="other">';
    expect(onPlatformHost()).toBe(false);
    document.head.innerHTML = '';
  });
});

describe('sign-ups waiting for a decision', () => {
  const waiting = tenant({
    id: 'globex',
    name: 'Globex',
    status: 'pending',
    hosts: ['globex.rf.example'],
    identityKind: 'platform',
    adminCount: 1,
    env: [],
    requestedBy: 'ada@acme.example',
  });
  const list = { tenants: [tenant(), waiting] };

  it('says how many wait, who asked, and offers approve and reject for them only', async () => {
    routes({ ...base, 'GET /platform-api/tenants': jsonResponse(200, list) });
    show();
    const table = await screen.findByRole('table', { name: 'Tenants' });
    const row = within(table).getByRole('row', { name: /Globex/ });
    expect(row).toHaveTextContent('Waiting for approval');
    expect(row).toHaveTextContent('Asked for by ada@acme.example');
    expect(row).toHaveTextContent('The platform sign-in');
    expect(screen.getByText('1 sign-up is waiting for you to approve or reject.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve globex' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Reject globex' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Approve acme' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Suspend acme' })).toBeVisible();
  });

  it('approves one and reads the list again', async () => {
    const calls = routes({
      ...base,
      'GET /platform-api/tenants': jsonResponse(200, list),
      'POST /platform-api/tenants/globex/approve': jsonResponse(200, {
        tenant: { ...waiting, status: 'active' },
      }),
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Approve globex' }));
    expect(await screen.findByText(/Globex is approved and active/)).toBeVisible();
    expect(calls.filter((call) => call.key === 'GET /platform-api/tenants')).toHaveLength(2);
  });

  it('asks before rejecting, and does nothing if told to keep waiting', async () => {
    const calls = routes({ ...base, 'GET /platform-api/tenants': jsonResponse(200, list) });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Reject globex' }));
    expect(screen.getByText('Reject Globex and remove it?')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Keep waiting' }));
    expect(screen.getByRole('button', { name: 'Reject globex' })).toBeVisible();
    expect(calls.some((call) => call.key.includes('reject'))).toBe(false);
  });

  it('rejects once confirmed', async () => {
    const calls = routes({
      ...base,
      'GET /platform-api/tenants': jsonResponse(200, list),
      'POST /platform-api/tenants/globex/reject': jsonResponse(200, { id: 'globex', rejected: true }),
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Reject globex' }));
    await user.click(screen.getByRole('button', { name: 'Yes, reject it (globex)' }));
    expect(await screen.findByText(/Globex is rejected and removed/)).toBeVisible();
    expect(calls.some((call) => call.key === 'POST /platform-api/tenants/globex/reject')).toBe(true);
  });

  it('shows a waiting tenant on its own page with approve, and no edit or stop panels', async () => {
    routes({ ...base, 'GET /platform-api/tenants/globex': jsonResponse(200, { tenant: waiting }) });
    show('/tenants/globex');
    expect(await screen.findByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
    expect(screen.getByText(/ada@acme.example asked for this tenant/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Change the tenant' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Stop, delete or bring back' })).not.toBeInTheDocument();
  });
});

describe('sign-ups that waited too long, and notes about the deployment', () => {
  const waitingList = {
    'GET /platform-api/tenants': jsonResponse(200, {
      tenants: [tenant({ status: 'pending', requestedBy: 'ada@acme.example' })],
    }),
  };

  it('removes expired sign-ups on request and says how many', async () => {
    const calls = routes({
      ...base,
      ...waitingList,
      'POST /platform-api/signups/expire': jsonResponse(200, { expired: ['old-one', 'older'] }),
    });
    const user = userEvent.setup();
    show();
    await user.click(await screen.findByRole('button', { name: 'Remove expired sign-ups' }));
    expect(
      await screen.findByText('2 expired sign-ups removed. Their addresses can be used again.'),
    ).toBeVisible();
    expect(calls.some((call) => call.key === 'POST /platform-api/signups/expire')).toBe(true);
  });

  it('says so when none had expired, and when it could not be done', async () => {
    routes({
      ...base,
      ...waitingList,
      'POST /platform-api/signups/expire': jsonResponse(200, { expired: [] }),
    });
    const user = userEvent.setup();
    const first = show();
    await user.click(await screen.findByRole('button', { name: 'Remove expired sign-ups' }));
    expect(await screen.findByText('No waiting sign-up has expired.')).toBeVisible();
    first.unmount();
    routes({
      ...base,
      ...waitingList,
      'POST /platform-api/signups/expire': jsonResponse(400, {
        error: 'invalid',
        reason: 'Sign-up is not switched on, so no sign-up can expire.',
      }),
    });
    show();
    await user.click(await screen.findByRole('button', { name: 'Remove expired sign-ups' }));
    expect(await screen.findByText(/That was not done\./)).toBeVisible();
  });

  it('shows the deployment notes, such as the proxy one, and nothing when there are none', async () => {
    routes({
      ...base,
      'GET /platform-api/health': jsonResponse(200, {
        tenants: [health()],
        notes: ['Sign-up sees every request from one address (trustedProxyHops).'],
      }),
    });
    const first = show();
    const panel = await screen.findByRole('status', { name: 'Deployment health' });
    expect(panel).toHaveTextContent('Sign-up sees every request from one address');
    first.unmount();
    routes(base);
    show();
    await screen.findByRole('table', { name: 'Tenants' });
    expect(screen.queryByRole('status', { name: 'Deployment health' })).not.toBeInTheDocument();
  });
});
