import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { PlatformApp } from './PlatformApp';
import { jsonResponse } from './test/fixtures';

const me = {
  user: { name: 'Pat Platform', email: 'pat@platform.example' },
  adminHost: 'platform.rf.example',
  signOut: true,
};
const tenant = {
  id: 'acme',
  name: 'Acme',
  status: 'active',
  hosts: ['acme.rf.example'],
  source: 'platform store',
  identityKind: 'oidc',
  adminCount: 2,
  env: [],
  deletedAt: null,
};
const usage = (over: Record<string, unknown> = {}) => ({
  id: 'acme',
  name: 'Acme',
  status: 'active',
  requests: { admitted: 1200, refused: 3, sinceMs: 1 },
  outbound: { used: 40, limit: 20000, resetInMs: 1_800_000 },
  models: { used: 7, limit: 2000, resetInMs: null },
  requestsPerMinute: 1200,
  limits: {},
  platform: { requestsPerMinute: 1200, outboundPerHour: 20000, modelCallsPerDay: 2000 },
  ...over,
});

type Handler = (body: unknown) => Response;
function routes(table: Record<string, Handler | Response>) {
  const calls: { key: string; body: unknown }[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ key, body });
    const found = table[key];
    if (!found) throw new Error(`unexpected request: ${key}`);
    return typeof found === 'function' ? found(body) : found.clone();
  }) as unknown as typeof fetch;
  return calls;
}
const show = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <PlatformApp />
    </MemoryRouter>,
  );

describe('the usage page', () => {
  it("shows each tenant's requests and budgets as numbers, and which limits were set for it", async () => {
    routes({
      'GET /platform-api/me': jsonResponse(200, me),
      'GET /platform-api/usage': jsonResponse(200, {
        limitsOn: true,
        tenants: [
          usage({ limits: { modelCallsPerDay: 50 } }),
          usage({ id: 'beta', name: 'Beta', outbound: null, requestsPerMinute: null }),
        ],
      }),
    });
    show('/usage');
    const table = await screen.findByRole('table', { name: "Each tenant's use and limits" });
    const acme = within(table).getByRole('row', { name: /Acme/ });
    expect(acme).toHaveTextContent('1,200 let in, 3 turned away');
    expect(acme).toHaveTextContent('Limit 1,200 a minute');
    expect(acme).toHaveTextContent('40 of 20,000 (window ends in 30 minutes)');
    expect(acme).toHaveTextContent('7 of 2,000');
    expect(acme).toHaveTextContent('Set for this tenant');
    const beta = within(table).getByRole('row', { name: /Beta/ });
    expect(beta).toHaveTextContent('No limit on');
    expect(screen.getByRole('link', { name: 'Usage' })).toHaveAttribute('aria-current', 'page');
  });

  it('says so, in words, when the server applies no limits or cannot be read', async () => {
    routes({
      'GET /platform-api/me': jsonResponse(200, me),
      'GET /platform-api/usage': jsonResponse(200, { limitsOn: false, tenants: [] }),
    });
    show('/usage');
    expect(await screen.findByText(/This server applies no limits/)).toBeVisible();
    expect(screen.getByText('No tenants yet.')).toBeVisible();
  });

  it('says in words when the usage cannot be read', async () => {
    routes({
      'GET /platform-api/me': jsonResponse(200, me),
      'GET /platform-api/usage': jsonResponse(500, { error: 'unavailable' }),
    });
    show('/usage');
    expect(await screen.findByRole('alert')).toHaveTextContent('The usage could not be read.');
  });
});

describe("a tenant's own limits", () => {
  const open = (extra: Record<string, Handler | Response> = {}) =>
    routes({
      'GET /platform-api/me': jsonResponse(200, me),
      'GET /platform-api/tenants/acme': jsonResponse(200, { tenant }),
      'GET /platform-api/usage': jsonResponse(200, {
        limitsOn: true,
        tenants: [usage({ limits: { outboundPerHour: 500 } })],
      }),
      ...extra,
    });

  it('shows the platform numbers and the limit set, and sends numbers, with null for a box left empty', async () => {
    const calls = open({
      'PUT /platform-api/tenants/acme/limits': jsonResponse(200, {
        usage: usage({ limits: { modelCallsPerDay: 30 } }),
      }),
    });
    const user = userEvent.setup();
    show('/tenants/acme');
    const panel = await screen.findByRole('region', { name: 'Limits and use' });
    expect(within(panel).getByLabelText('Outbound calls an hour')).toHaveValue('500');
    expect(within(panel).getByLabelText('Requests a minute')).toHaveAttribute(
      'placeholder',
      "The platform's: 1,200",
    );
    expect(panel).toHaveTextContent('1,200 let in and 3 turned away');
    await user.clear(within(panel).getByLabelText('Outbound calls an hour'));
    await user.type(within(panel).getByLabelText('Model calls a day'), '30');
    await user.click(within(panel).getByRole('button', { name: 'Save the limits' }));
    expect(await screen.findByText('Saved. The limits apply at once.')).toBeVisible();
    expect(calls.find((call) => call.key === 'PUT /platform-api/tenants/acme/limits')?.body).toEqual({
      requestsPerMinute: null,
      outboundPerHour: null,
      modelCallsPerDay: 30,
      apiTokens: null,
      scimPeople: null,
    });
  });

  it("refuses a number that is not one before asking, and shows the server's words when it refuses", async () => {
    const calls = open({
      'PUT /platform-api/tenants/acme/limits': jsonResponse(400, {
        error: 'invalid',
        reason: 'That is not a change of limits.',
      }),
    });
    const user = userEvent.setup();
    show('/tenants/acme');
    const panel = await screen.findByRole('region', { name: 'Limits and use' });
    const box = within(panel).getByLabelText('Requests a minute');
    await user.type(box, 'lots');
    await user.click(within(panel).getByRole('button', { name: 'Save the limits' }));
    expect(await within(panel).findByRole('alert')).toHaveTextContent('whole number of 1 or more');
    expect(calls.some((call) => call.key.startsWith('PUT'))).toBe(false);
    await user.clear(box);
    await user.type(box, '10');
    await user.click(within(panel).getByRole('button', { name: 'Save the limits' }));
    expect(await within(panel).findByRole('alert')).toHaveTextContent('That is not a change of limits.');
  });

  it('cannot fill a box for a limit the platform has off', async () => {
    open({
      'GET /platform-api/usage': jsonResponse(200, {
        limitsOn: true,
        tenants: [
          usage({
            models: null,
            platform: { requestsPerMinute: 10, outboundPerHour: 5, modelCallsPerDay: null },
          }),
        ],
      }),
    });
    show('/tenants/acme');
    const panel = await screen.findByRole('region', { name: 'Limits and use' });
    expect(within(panel).getByLabelText('Model calls a day')).toBeDisabled();
    expect(within(panel).getByLabelText('Requests a minute')).toBeEnabled();
  });
});

describe('making a tenant with secrets', () => {
  it('sends NAME=value lines as secrets, and refuses a line that is not one before asking', async () => {
    const calls = routes({
      'GET /platform-api/me': jsonResponse(200, me),
      'POST /platform-api/tenants': jsonResponse(201, { tenant }),
      'GET /platform-api/tenants/acme': jsonResponse(200, { tenant }),
    });
    const user = userEvent.setup();
    show('/tenants/new');
    await screen.findByRole('button', { name: 'Make the tenant' });
    const fill = async (label: string, value: string) => {
      const box = screen.getByLabelText(label);
      await user.click(box);
      await user.paste(value);
    };
    await fill('Id', 'acme');
    await fill('Host names, one on each line', 'acme.rf.example');
    await fill('First admins, by email address, one on each line', 'boss@acme.example');
    await fill('Sign-in, as JSON', '{"kind":"oidc"}');
    await fill("Secrets for the tenant's vault, as NAME=value, one on each line", 'ACME_TOKEN\n');
    await user.click(screen.getByRole('button', { name: 'Make the tenant' }));
    expect(await screen.findByText('Write each secret as NAME=value, one on each line.')).toBeVisible();
    expect(calls.some((call) => call.key.startsWith('POST'))).toBe(false);

    const box = screen.getByLabelText("Secrets for the tenant's vault, as NAME=value, one on each line");
    await user.clear(box);
    await user.click(box);
    await user.paste('ACME_TOKEN=abc=def\nACME_EMAIL=a@b.example');
    await user.click(screen.getByRole('button', { name: 'Make the tenant' }));
    expect(await screen.findByRole('heading', { name: 'Acme' })).toBeVisible();
    expect(calls.find((call) => call.key === 'POST /platform-api/tenants')?.body).toMatchObject({
      secrets: { ACME_TOKEN: 'abc=def', ACME_EMAIL: 'a@b.example' },
    });
  });
});
