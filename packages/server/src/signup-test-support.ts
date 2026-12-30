import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  enabledSignup,
  InMemoryPlatformAuditLog,
  PlatformAdmin,
  PlatformTenantRegistry,
  SignupConfigSchema,
  type SignupNotices,
  TenantSignup,
} from '@rangefinder-dev/compose';
import { newKey, openPlatformStore, readKey } from '@rangefinder-dev/store';
import { PlatformHandoff, TenantPlatformSignIn } from '../../adapter-identity-proxy/src/platform-sign-in.js';
import { createSignupApp, type SignupAppOptions } from './signup-app.js';

/** Shared by the sign-up app's tests: real store, registry, platform admin and sign-up service, and a header-driven identity. */

export const SIGNUP_HOST = 'join.rf.example';
export const ADMIN_HOST = 'admin.rf.example';
export const SECRET = 'a-long-random-secret-that-is-at-least-32-chars';
export const PAT = { name: 'Pat Platform', email: 'pat@platform.example' };

export interface Harness {
  app: ReturnType<typeof createSignupApp>;
  store: ReturnType<typeof openPlatformStore>;
  registry: PlatformTenantRegistry;
  admin: PlatformAdmin;
  audit: InMemoryPlatformAuditLog;
  signup: TenantSignup;
  handoff: PlatformHandoff;
  dir: string;
  errors: unknown[];
  clock: { now: number };
  /** The sign-in of a tenant, as the deployment builds it. */
  tenantSignIn(id: string): TenantPlatformSignIn;
}

/** Who is signed in on the sign-up host is read from these headers, standing in for the platform's identity. */
export const as = (
  email: string,
  over: { verified?: boolean; id?: string } = {},
): Record<string, string> => ({
  'x-test-email': email,
  ...(over.verified === false ? { 'x-test-unverified': '1' } : {}),
  ...(over.id ? { 'x-test-id': over.id } : {}),
});

export function harness(
  signupOver: Record<string, unknown> = {},
  appOver: Partial<SignupAppOptions> = {},
  env: Record<string, string> = {},
  notices?: SignupNotices,
): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'rf-signup-app-'));
  const store = openPlatformStore({ path: join(dir, 'platform.db'), key: readKey(newKey(), 'K') });
  const registry = new PlatformTenantRegistry({ store, env, reservedHosts: [ADMIN_HOST, SIGNUP_HOST] });
  const audit = new InMemoryPlatformAuditLog();
  const admin = new PlatformAdmin({
    store,
    registry,
    audit,
    tenantsDir: join(dir, 'tenants'),
    adminHost: ADMIN_HOST,
    signupHost: SIGNUP_HOST,
    env,
    platformKeyEnv: 'RF_PLATFORM_KEY',
    ...(notices ? { notices } : {}),
  });
  const config = enabledSignup(
    SignupConfigSchema.parse({
      enabled: true,
      mode: 'open',
      baseDomain: 'rf.example',
      host: SIGNUP_HOST,
      secretEnv: 'SIGNUP_SECRET',
      ...signupOver,
    }),
  );
  if (!config) throw new Error('sign-up not on');
  const errors: unknown[] = [];
  const clock = { now: 1_800_000_000_000 };
  const signup = new TenantSignup({
    config,
    store,
    registry,
    admin,
    audit,
    env,
    platformHosts: [ADMIN_HOST, SIGNUP_HOST],
    ...(notices ? { notices } : {}),
    logError: (line) => errors.push(line),
  });
  const handoff = new PlatformHandoff(SECRET, { now: () => clock.now });
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const email = headers['x-test-email'];
      if (!email) return null;
      return {
        id: headers['x-test-id'] ?? email,
        name: email.split('@')[0] ?? email,
        email,
        ...(headers['x-test-unverified'] ? {} : { emailVerified: true }),
      };
    },
  };
  const signIn = {
    begin: async () => ({ redirectTo: 'https://login.example/', setCookies: [] }),
    finish: async () => ({ redirectTo: '/', setCookies: [] }),
    end: () => [],
  };
  const app = createSignupApp({
    signup,
    registry,
    identity,
    signIn,
    handoff,
    secret: SECRET,
    host: SIGNUP_HOST,
    scheme: 'https',
    logError: (error) => errors.push(error),
    now: () => clock.now,
    ...appOver,
  });
  return {
    app,
    store,
    registry,
    admin,
    audit,
    signup,
    handoff,
    dir,
    errors,
    clock,
    tenantSignIn: (id) =>
      new TenantPlatformSignIn({
        tenant: id,
        secret: SECRET,
        signInUrl: `https://${SIGNUP_HOST}/tenant-signin`,
        secure: true,
        sessionHours: 8,
        admins: () => JSON.parse(store.get(id)?.config ?? '{"admins":[]}').admins,
        members: () => ({ emails: [], domains: [] }),
        now: () => clock.now,
      }),
  };
}

/** A request to the sign-up app on its host. */
export function ask(
  h: Harness,
  method: string,
  path: string,
  options: { who?: Record<string, string>; body?: unknown; headers?: Record<string, string> } = {},
) {
  const sendsBody = method !== 'GET' && method !== 'HEAD';
  return h.app.request(path, {
    method,
    headers: {
      host: SIGNUP_HOST,
      ...(sendsBody ? { 'content-type': 'application/json' } : {}),
      ...options.who,
      ...options.headers,
    },
    ...(sendsBody ? { body: JSON.stringify(options.body ?? {}) } : {}),
  });
}

/** Reads the form's CSRF token the page would be given. */
export async function csrfOf(h: Harness, who: Record<string, string>): Promise<string> {
  const me = (await (await ask(h, 'GET', '/signup-api/me', { who })).json()) as { csrf: string };
  return me.csrf;
}
