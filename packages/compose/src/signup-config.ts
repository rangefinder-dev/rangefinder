import { z } from 'zod';
import { asciiLower } from './config.js';
import { TENANT_HOST } from './tenant.js';

/*
 * Self-service sign-up for a multi-tenant deployment (docs/multi-tenancy.md): the `signup` section of
 * the platform file, and the rules for the organisation name and the address ("slug") a person picks.
 * Nothing here reads a secret or the store.
 */

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const EnvName = z
  .string()
  .max(100)
  .regex(ENV_NAME, 'must be the NAME of an environment variable, not its value');

/** Words a tenant may never be called, whatever the operator adds: they are the platform's own or a likely trick. */
export const BUILT_IN_RESERVED_SLUGS: readonly string[] = [
  'abuse',
  'admin',
  'administrator',
  'api',
  'app',
  'assets',
  'auth',
  'billing',
  'blog',
  'cdn',
  'console',
  'dashboard',
  'default',
  'dev',
  'dns',
  'docs',
  'ftp',
  'health',
  'healthz',
  'help',
  'hostmaster',
  'internal',
  'join',
  'localhost',
  'login',
  'logout',
  'mail',
  'oauth',
  'platform',
  'postmaster',
  'prod',
  'production',
  'rangefinder',
  'readyz',
  'register',
  'root',
  'security',
  'signin',
  'signup',
  'smtp',
  'sso',
  'staging',
  'static',
  'status',
  'support',
  'system',
  'test',
  'webmaster',
  'www',
]; // prettier-ignore

export const SLUG_MIN = 3;
export const SLUG_MAX = 40;
const SLUG_RULE = `Use ${SLUG_MIN} to ${SLUG_MAX} lower case letters, digits and hyphens. Start with a letter, end with a letter or digit, and do not put two hyphens in a row.`;

/**
 * Why a slug is not well formed, in plain words, or null. Only ASCII lower case letters, digits and
 * hyphens: no other character can be a look-alike of one of them. A letter first, because the slug is
 * also the tenant's id; no double hyphen, which a host name uses for encoded (look-alike) names.
 * Whether it is free or reserved is a different question (`TenantSignup.availability`).
 */
export function slugProblem(slug: unknown): string | null {
  if (typeof slug !== 'string') return SLUG_RULE;
  if (slug.length < SLUG_MIN || slug.length > SLUG_MAX) return SLUG_RULE;
  if (!/^[a-z][a-z0-9-]*[a-z0-9]$/.test(slug) || slug.includes('--')) return SLUG_RULE;
  return null;
}

/** The organisation name: plain text, no control or invisible characters. Null when it is fine. */
export function nameProblem(name: unknown): string | null {
  if (typeof name !== 'string') return 'Give the name of your organisation.';
  const trimmed = name.trim();
  if (trimmed.length < 1 || trimmed.length > 100) return 'The name must be 1 to 100 characters.';
  if (/[\p{C}\p{Zl}\p{Zp}]/u.test(trimmed))
    return 'The name must be plain text, with no control or invisible characters.';
  return null;
}

const Slug = z
  .string()
  .max(SLUG_MAX)
  .refine((slug) => slugProblem(slug) === null, SLUG_RULE);
const DomainName = z
  .string()
  .max(253)
  .transform(asciiLower)
  .pipe(
    z
      .string()
      .regex(
        /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/,
        'must be a domain such as rf.example',
      ),
  );

export const SignupModeSchema = z.enum(['open', 'approval', 'invite']);
export type SignupMode = z.infer<typeof SignupModeSchema>;

/** Keys of the starting config that a person's sign-up decides, and so the template may not set. */
export const TEMPLATE_FORBIDDEN_KEYS = ['identity', 'admins', 'store', 'members'] as const;

/** Providers that ignore dots in the part before the "@" (Google's consumer mail, under both its domain names). */
export const DEFAULT_DOT_DOMAINS: readonly string[] = ['gmail.com', 'googlemail.com'];

export const QuotaNormalisationSchema = z.strictObject({
  /** `ada+one@x` and `ada+two@x` are the mailbox `ada@x`. On by default: it is the common way to make many addresses. */
  plusAddressing: z.boolean().default(true),
  /**
   * Domains where dots in the part before the "@" mean nothing (`a.d.a@gmail.com` is `ada@gmail.com`).
   * Only the domains listed: on any other provider dots do tell mailboxes apart, and folding them
   * would put two real people into one quota. `[]` turns it off.
   */
  ignoreDotsAt: z
    .array(DomainName)
    .max(50)
    .default([...DEFAULT_DOT_DOMAINS]),
});
export type QuotaNormalisation = z.infer<typeof QuotaNormalisationSchema>;

export const SignupConfigSchema = z
  .strictObject({
    /** Off unless set: a platform file with no `signup` section, or `enabled: false`, offers nothing. */
    enabled: z.boolean().default(false),
    /**
     * open: a tenant is made at once. approval: it is made and waits for a platform admin to approve
     * it. invite: the person must give a valid invitation code. Default approval, the cautious one.
     */
    mode: SignupModeSchema.default('approval'),
    /** Tenants are served at `<slug>.<baseDomain>`. The operator makes DNS and the certificate cover them. */
    baseDomain: DomainName.optional(),
    /** The public host the sign-up page answers on. Not the platform admin host, and no tenant's. */
    host: z.string().regex(TENANT_HOST, 'must be a lower case host name with no port').optional(),
    /** The scheme of the hosts above. "http" only for trying it on one machine. */
    scheme: z.enum(['https', 'http']).default('https'),
    /** The NAME of a variable holding a long random secret (32 characters or more) that signs the sign-in hand-off to tenants and the form's CSRF token. */
    secretEnv: EnvName.optional(),
    /** With an OIDC platform sign-in: the callback registered with the provider on the public host. Default `<scheme>://<host>/auth/callback`. */
    redirectUri: z.string().max(500).optional(),
    /** Words that may not be a tenant's address, besides the built-in ones. */
    reservedSlugs: z.array(Slug).max(1000).default([]),
    /** The most tenants sign-up may have made (waiting ones count, unless they have expired). */
    maxTenants: z.number().int().min(1).max(100_000).default(100),
    /** The most tenants one person may have asked for. Addresses that are one mailbox written differently count as one person: see `quotaNormalisation`. */
    maxTenantsPerPerson: z.number().int().min(1).max(1000).default(1),
    /**
     * How long a sign-up waits for approval (mode approval). After this many days it no longer
     * counts toward `maxTenants` or the person's quota, and is removed (audit `signup.expired`) by
     * a platform admin's "remove expired" act, the server's hourly look, or the next sign-up.
     */
    pendingTtlDays: z.number().int().min(1).max(365).default(14),
    /** How addresses are made alike before the per-person quota counts them. The default is described in docs/multi-tenancy.md. */
    quotaNormalisation: QuotaNormalisationSchema.default({
      plusAddressing: true,
      ignoreDotsAt: [...DEFAULT_DOT_DOMAINS],
    }),
    /** When set, only addresses at these domains may sign up. */
    allowedEmailDomains: z.array(DomainName).min(1).max(100).optional(),
    /** With mode invite: the NAME of a variable holding the codes, separated by commas or white space. Never the codes. */
    inviteCodesEnv: EnvName.optional(),
    /** A code works once. Default false: a code may be handed to a group. */
    inviteSingleUse: z.boolean().default(false),
    /**
     * Behind a reverse proxy the address a request comes from is the proxy's. With N here, the
     * client's address is taken as the Nth from the right of X-Forwarded-For (N proxies that you run
     * add one each). 0 (default): the socket's address is used and the header is never read.
     */
    trustedProxyHops: z.number().int().min(0).max(5).default(0),
    /** The starting config of a new tenant. Left out: no tracker, every module off. It may not set identity, admins, store or members. */
    template: z.record(z.string(), z.unknown()).default({}),
  })
  .superRefine((signup, ctx) => {
    const need = (path: keyof typeof signup, ok: boolean, message: string) => {
      if (!ok) ctx.addIssue({ code: 'custom', path: [path], message });
    };
    for (const key of TEMPLATE_FORBIDDEN_KEYS) {
      if (key in signup.template) {
        ctx.addIssue({
          code: 'custom',
          path: ['template', key],
          message: 'is decided by the person who signs up and by the platform: leave it out of the template',
        });
      }
    }
    if (!signup.enabled) return;
    need(
      'baseDomain',
      signup.baseDomain !== undefined,
      'is needed: tenants are served at <slug>.<baseDomain>',
    );
    need('host', signup.host !== undefined, 'is needed: the public host the sign-up page answers on');
    need(
      'secretEnv',
      signup.secretEnv !== undefined,
      'is needed: the variable holding the secret that signs the sign-in hand-off',
    );
    need(
      'inviteCodesEnv',
      signup.mode !== 'invite' || signup.inviteCodesEnv !== undefined,
      'is needed with mode invite',
    );
  });
export type SignupConfig = z.infer<typeof SignupConfigSchema>;

/** The sign-up section once it is known to be on and complete. */
export interface EnabledSignup extends Omit<SignupConfig, 'baseDomain' | 'host' | 'secretEnv'> {
  baseDomain: string;
  host: string;
  secretEnv: string;
}
export function enabledSignup(signup: SignupConfig | undefined): EnabledSignup | null {
  if (!signup?.enabled || !signup.baseDomain || !signup.host || !signup.secretEnv) return null;
  return { ...signup, baseDomain: signup.baseDomain, host: signup.host, secretEnv: signup.secretEnv };
}

/** The slugs that may not be used: the built-in words, the operator's, and the platform's own host names where they sit under the base domain. */
export function reservedSlugsOf(signup: EnabledSignup, hosts: readonly string[]): Set<string> {
  const reserved = new Set<string>([...BUILT_IN_RESERVED_SLUGS, ...signup.reservedSlugs]);
  for (const host of hosts) {
    if (host.endsWith(`.${signup.baseDomain}`)) {
      const label = host.slice(0, host.length - signup.baseDomain.length - 1);
      if (!label.includes('.')) reserved.add(label);
    }
  }
  return reserved;
}

/**
 * The address a person's quota is counted under: lower case, the `+tag` dropped when
 * `plusAddressing` is on, and, at a domain in `ignoreDotsAt`, the dots dropped (and Google's two
 * domain names made one). The real address is still the tenant's admin: this is only for counting.
 * An address with no usable local part is returned lower-cased and unchanged.
 */
export function quotaKey(email: string, rules: QuotaNormalisation): string {
  const lower = asciiLower(email.trim());
  const at = lower.lastIndexOf('@');
  if (at < 1) return lower;
  let local = lower.slice(0, at);
  let domain = lower.slice(at + 1);
  const dots = rules.ignoreDotsAt.map(asciiLower);
  if (rules.plusAddressing) {
    const plus = local.indexOf('+');
    if (plus > 0) local = local.slice(0, plus);
  }
  if (dots.includes(domain)) {
    const bare = local.replaceAll('.', '');
    if (bare !== '') local = bare;
    if (domain === 'googlemail.com') domain = 'gmail.com';
  }
  return `${local}@${domain}`;
}

/** The address a tenant made as `slug` is served at. */
export const hostOfSlug = (slug: string, baseDomain: string): string => `${slug}.${baseDomain}`;
