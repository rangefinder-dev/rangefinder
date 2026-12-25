import { z } from 'zod';

/** The sign-up host's API: what the public sign-up page asks, and nothing of any tenant's work. */

const InfoSchema = z.object({
  mode: z.enum(['open', 'approval', 'invite']),
  baseDomain: z.string(),
  inviteNeeded: z.boolean(),
  signIn: z.boolean(),
});
const MySchema = z.object({
  user: z.object({ name: z.string().nullable().optional(), email: z.string(), emailVerified: z.boolean() }),
  tenants: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      host: z.string(),
      status: z.enum(['active', 'pending']),
      url: z.string(),
    }),
  ),
  csrf: z.string(),
  signOut: z.boolean().optional(),
});
const SlugSchema = z.union([
  z.object({ available: z.literal(true) }),
  z.object({
    available: z.literal(false),
    reason: z.enum(['invalid', 'unavailable']),
    message: z.string().optional(),
  }),
]);
const MadeSchema = z.object({
  tenant: z.object({
    id: z.string(),
    name: z.string(),
    host: z.string(),
    status: z.enum(['active', 'pending']),
  }),
  url: z.string(),
});

export type SignupInfo = z.infer<typeof InfoSchema>;
export type SignupMe = z.infer<typeof MySchema>;
export type SlugAnswer = z.infer<typeof SlugSchema>;
export type SignupMade = z.infer<typeof MadeSchema>;

/** A call that did not work. `reason` is the server's own plain words, where it gave some. */
export class SignupError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly reason: string | null = null,
  ) {
    super(`Sign-up request failed: ${status} ${code}`);
    this.name = 'SignupError';
  }
}

async function call<S extends z.ZodType>(
  path: string,
  schema: S,
  init: { method?: 'GET' | 'POST'; body?: unknown; csrf?: string } = {},
): Promise<z.infer<S>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: init.method ?? 'GET',
      headers: {
        accept: 'application/json',
        ...(init.method === 'POST'
          ? { 'content-type': 'application/json', ...(init.csrf ? { 'x-csrf-token': init.csrf } : {}) }
          : {}),
      },
      ...(init.method === 'POST' ? { body: JSON.stringify(init.body ?? {}) } : {}),
    });
  } catch {
    throw new SignupError(0, 'network');
  }
  const answer: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const said = (answer ?? {}) as { error?: unknown; reason?: unknown };
    throw new SignupError(
      response.status,
      typeof said.error === 'string' ? said.error : 'unknown',
      typeof said.reason === 'string' ? said.reason.slice(0, 400) : null,
    );
  }
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw new SignupError(response.status, 'bad_response');
  return parsed.data;
}

export const signupApi = {
  info: () => call('/signup-api/info', InfoSchema),
  me: () => call('/signup-api/me', MySchema),
  slug: (slug: string) => call(`/signup-api/slug?slug=${encodeURIComponent(slug)}`, SlugSchema),
  signUp: (csrf: string, body: { name: string; slug: string; inviteCode?: string }) =>
    call('/signup-api/signup', MadeSchema, { method: 'POST', body, csrf }),
  signOut: async (): Promise<void> => {
    await fetch('/auth/logout', { method: 'POST', headers: { accept: 'application/json' } });
  },
};

/** Why a call failed, in words a person can act on. */
export function whySignupFailed(error: unknown): string {
  if (!(error instanceof SignupError)) return 'That could not be done just now.';
  if (error.reason) return error.reason;
  switch (error.code) {
    case 'network':
      return 'The server could not be reached.';
    case 'rate_limited':
      return 'Too many tries. Wait a minute and try again.';
    case 'bad_response':
      return 'The answer could not be read. This page may be older or newer than the server: reload it.';
    default:
      return `The server answered ${error.status} (${error.code}).`;
  }
}

/** Whether this page was served by the sign-up host: only that host's page carries the marker. */
export function onSignupHost(doc: Document = document): boolean {
  return doc.querySelector('meta[name="rangefinder-surface"]')?.getAttribute('content') === 'signup';
}

/** A first guess at an address from an organisation's name: lower case letters, digits and single hyphens. */
export function slugFromName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+/, '')
    .replace(/-+$/, '')
    .slice(0, 40);
}
