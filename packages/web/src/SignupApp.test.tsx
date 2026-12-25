import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignupApp } from './SignupApp';
import { onSignupHost, slugFromName } from './signup-api';
import { jsonResponse } from './test/fixtures';

const info = { mode: 'open', baseDomain: 'rf.example', inviteNeeded: false, signIn: true };
const me = (tenants: unknown[] = []) => ({
  user: { name: 'Ada', email: 'ada@acme.example', emailVerified: true },
  tenants,
  csrf: 'token-1',
  signOut: true,
});

type Handler = (body: unknown, headers: Headers) => Response;
function routes(table: Record<string, Handler | Response>) {
  const calls: { key: string; body: unknown; headers: Headers }[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`;
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const headers = new Headers(init?.headers);
    calls.push({ key, body, headers });
    const found = table[key];
    if (!found) throw new Error(`unexpected request: ${key}`);
    return typeof found === 'function' ? found(body, headers) : found.clone();
  }) as unknown as typeof fetch;
  return calls;
}

beforeEach(() => {
  document.title = '';
});
afterEach(() => {
  vi.useRealTimers();
});

describe('slugFromName', () => {
  it('makes a lower case address of letters, digits and single hyphens', () => {
    expect(slugFromName('Acme Claims, Ltd.')).toBe('acme-claims-ltd');
    expect(slugFromName('  Café 42 ')).toBe('cafe-42');
    expect(slugFromName('123 Numbers')).toBe('numbers');
    expect(slugFromName('x'.repeat(60))).toHaveLength(40);
    expect(slugFromName('!!!')).toBe('');
  });
});

describe('onSignupHost', () => {
  it('is true only where the page carries the sign-up marker', () => {
    const doc = document.implementation.createHTMLDocument('x');
    expect(onSignupHost(doc)).toBe(false);
    doc.head.innerHTML = '<meta name="rangefinder-surface" content="platform">';
    expect(onSignupHost(doc)).toBe(false);
    doc.head.innerHTML = '<meta name="rangefinder-surface" content="signup">';
    expect(onSignupHost(doc)).toBe(true);
  });
});

describe('the sign-up page: before signing in', () => {
  it('offers to sign in, and says how it works', async () => {
    routes({
      'GET /signup-api/info': jsonResponse(200, { ...info, mode: 'approval' }),
      'GET /signup-api/me': jsonResponse(401, { error: 'unauthenticated', signIn: true }),
    });
    render(<SignupApp />);
    expect(await screen.findByRole('link', { name: 'Sign in to begin' })).toHaveAttribute(
      'href',
      '/auth/login?returnTo=%2F',
    );
    expect(screen.getByText(/A platform administrator approves each new place/)).toBeVisible();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('says when the server cannot be reached', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('x')) as unknown as typeof fetch;
    render(<SignupApp />);
    expect(await screen.findByRole('alert')).toHaveTextContent('The server could not be reached.');
  });
});

describe('the sign-up page: making a tenant', () => {
  it('offers an address from the name, checks it, and makes the tenant with the page token', async () => {
    const calls = routes({
      'GET /signup-api/info': jsonResponse(200, info),
      'GET /signup-api/me': jsonResponse(200, me()),
      'GET /signup-api/slug?slug=acme-claims': jsonResponse(200, { available: true }),
      'POST /signup-api/signup': jsonResponse(201, {
        tenant: { id: 'acme-claims', name: 'Acme Claims', host: 'acme-claims.rf.example', status: 'active' },
        url: 'https://acme-claims.rf.example/first-run',
      }),
    });
    const user = userEvent.setup();
    render(<SignupApp />);
    await user.type(await screen.findByLabelText('Name of your organisation'), 'Acme Claims');
    expect(screen.getByLabelText('Address')).toHaveValue('acme-claims');
    await waitFor(() => expect(screen.getByText('That address is free.')).toBeVisible());
    await user.click(screen.getByRole('button', { name: 'Make it' }));
    expect(await screen.findByRole('heading', { name: 'Your organisation is ready' })).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Go to your organisation' })).toHaveAttribute(
      'href',
      'https://acme-claims.rf.example/first-run',
    );
    const posted = calls.find((call) => call.key === 'POST /signup-api/signup');
    expect(posted?.body).toEqual({ name: 'Acme Claims', slug: 'acme-claims' });
    expect(posted?.headers.get('x-csrf-token')).toBe('token-1');
  });

  it('lower-cases what is typed in the address, and says plainly when it is not available', async () => {
    routes({
      'GET /signup-api/info': jsonResponse(200, info),
      'GET /signup-api/me': jsonResponse(200, me()),
      'GET /signup-api/slug?slug=www': jsonResponse(200, { available: false, reason: 'unavailable' }),
    });
    const user = userEvent.setup();
    render(<SignupApp />);
    await user.type(await screen.findByLabelText('Address'), 'WWW');
    expect(screen.getByLabelText('Address')).toHaveValue('www');
    expect(await screen.findByText('That address is not available. Choose another.')).toBeVisible();
    await user.type(screen.getByLabelText('Name of your organisation'), 'Www Ltd');
    await user.click(screen.getByRole('button', { name: 'Make it' }));
    expect(screen.getAllByText('That address is not available. Choose another.').length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Address')).toHaveAttribute('aria-invalid', 'true');
  });

  it('asks for what is missing before sending anything', async () => {
    const calls = routes({
      'GET /signup-api/info': jsonResponse(200, info),
      'GET /signup-api/me': jsonResponse(200, me()),
    });
    const user = userEvent.setup();
    render(<SignupApp />);
    await user.click(await screen.findByRole('button', { name: 'Make it' }));
    expect(screen.getByText('Give the name of your organisation.')).toBeVisible();
    expect(screen.getByText('Choose an address.')).toBeVisible();
    expect(calls.some((call) => call.key.startsWith('POST'))).toBe(false);
  });

  it("asks for the code in invite mode, and shows the server's refusal", async () => {
    routes({
      'GET /signup-api/info': jsonResponse(200, { ...info, mode: 'invite', inviteNeeded: true }),
      'GET /signup-api/me': jsonResponse(200, me()),
      'GET /signup-api/slug?slug=acme': jsonResponse(200, { available: true }),
      'POST /signup-api/signup': jsonResponse(403, {
        error: 'invite_wrong',
        reason: 'That invitation code is not valid.',
      }),
    });
    const user = userEvent.setup();
    render(<SignupApp />);
    await user.type(await screen.findByLabelText('Name of your organisation'), 'Acme');
    await user.click(screen.getByRole('button', { name: 'Make it' }));
    expect(screen.getByText('Enter your invitation code.')).toBeVisible();
    await user.type(screen.getByLabelText('Invitation code'), 'nope');
    await waitFor(() => expect(screen.getByText('That address is free.')).toBeVisible());
    await user.click(screen.getByRole('button', { name: 'Make it' }));
    expect(await screen.findByText('That invitation code is not valid.')).toBeVisible();
  });

  it('says a tenant is waiting for approval, and lists the ones the person has', async () => {
    routes({
      'GET /signup-api/info': jsonResponse(200, { ...info, mode: 'approval' }),
      'GET /signup-api/me': jsonResponse(
        200,
        me([
          {
            id: 'acme',
            name: 'Acme',
            host: 'acme.rf.example',
            status: 'active',
            url: 'https://acme.rf.example/first-run',
          },
          {
            id: 'globex',
            name: 'Globex',
            host: 'globex.rf.example',
            status: 'pending',
            url: 'https://globex.rf.example/first-run',
          },
        ]),
      ),
      'GET /signup-api/slug?slug=initech': jsonResponse(200, { available: true }),
      'POST /signup-api/signup': jsonResponse(201, {
        tenant: { id: 'initech', name: 'Initech', host: 'initech.rf.example', status: 'pending' },
        url: 'https://initech.rf.example/first-run',
      }),
    });
    const user = userEvent.setup();
    render(<SignupApp />);
    expect(await screen.findByRole('link', { name: 'Acme' })).toHaveAttribute(
      'href',
      'https://acme.rf.example/first-run',
    );
    expect(screen.getByText(/Globex/)).toHaveTextContent(
      'waiting for a platform administrator to approve it',
    );
    expect(screen.queryByRole('link', { name: 'Globex' })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Name of your organisation'), 'Initech');
    await waitFor(() => expect(screen.getByText('That address is free.')).toBeVisible());
    await user.click(screen.getByRole('button', { name: 'Ask for it' }));
    expect(await screen.findByRole('heading', { name: 'Asked for, waiting for approval' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Go to your organisation' })).not.toBeInTheDocument();
  });

  it('does not check the address on every key press', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = routes({
      'GET /signup-api/info': jsonResponse(200, info),
      'GET /signup-api/me': jsonResponse(200, me()),
      'GET /signup-api/slug?slug=abc': jsonResponse(200, { available: true }),
    });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<SignupApp />);
    await user.type(await screen.findByLabelText('Address'), 'abc');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(calls.filter((call) => call.key.startsWith('GET /signup-api/slug'))).toHaveLength(1);
  });
});
