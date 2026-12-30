import { createHash, timingSafeEqual } from 'node:crypto';
import type { PlatformStore } from '@rangefinder-dev/store';
import { PlatformConflictError } from '@rangefinder-dev/store';
import type { Env } from './compose.js';
import { asciiLower } from './config.js';
import { type PlatformAdmin, PlatformAdminError } from './platform-admin.js';
import type { PlatformAuditLog } from './platform-audit.js';
import {
  type EnabledSignup,
  hostOfSlug,
  nameProblem,
  quotaKey,
  reservedSlugsOf,
  slugProblem,
} from './signup-config.js';
import type { SignupNotices } from './system-mail.js';
import type { PlatformTenantRegistry } from './tenant-registry.js';

/**
 * Self-service sign-up: a person the platform's identity has vouched for asks for a tenant, and gets
 * it at once (open, invite) or when a platform admin approves it (approval). It checks the rules
 * (name, address, quotas, invitation) and hands the making to `PlatformAdmin`, so that a tenant made
 * here is checked exactly as one a platform admin makes, and is never given more.
 *
 * Nothing here knows who is asking beyond what it is given: the person is signed in by the caller.
 */

/** The person asking, as the platform's identity vouched for them. */
export interface SignupPerson {
  id: string;
  email: string;
  name: string;
  emailVerified?: boolean | undefined;
}

export type SignupRefusalCode =
  | 'email_not_verified'
  | 'email_domain'
  | 'invalid'
  | 'unavailable'
  | 'quota_total'
  | 'quota_person'
  | 'invite_needed'
  | 'invite_wrong'
  | 'audit_failed';

/** A refusal in plain words that is safe to show: it names no other tenant and no secret. */
export class SignupError extends Error {
  readonly code: SignupRefusalCode;
  constructor(code: SignupRefusalCode, message: string) {
    super(message);
    this.name = 'SignupError';
    this.code = code;
  }
}

export type Availability =
  | { available: true }
  | { available: false; reason: 'invalid'; message: string }
  | { available: false; reason: 'unavailable' };

export interface SignupResult {
  id: string;
  name: string;
  host: string;
  status: 'active' | 'pending';
}

export interface SignupOptions {
  config: EnabledSignup;
  store: PlatformStore;
  registry: PlatformTenantRegistry;
  admin: PlatformAdmin;
  audit: PlatformAuditLog;
  /** Where the invitation codes are read from, by the name `config.inviteCodesEnv`. Values are never logged. */
  env?: Env;
  /** Host names that are the platform's own (the admin host, the sign-up host): their labels are reserved. */
  platformHosts: readonly string[];
  /** Tells the person their request was received (docs/email.md). Left out: nobody is told. It never waits and never fails. */
  notices?: SignupNotices;
  logError?: (line: string) => void;
}

const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

/** A short, one-way tag of an address, for the audit log: it says "the same person" and nothing more. */
export const personTag = (email: string): string => digest(asciiLower(email)).toString('hex').slice(0, 16);

export class TenantSignup {
  readonly #o: SignupOptions;
  readonly #reserved: Set<string>;

  constructor(options: SignupOptions) {
    this.#o = options;
    this.#reserved = reservedSlugsOf(options.config, options.platformHosts);
  }

  get config(): EnabledSignup {
    return this.#o.config;
  }

  /** The address a tenant called `slug` would answer at. */
  hostOf(slug: string): string {
    return hostOfSlug(slug, this.#o.config.baseDomain);
  }

  /**
   * Whether `slug` may be asked for. A well-formed address says only yes or no: it does not say
   * whether "no" is because it is taken, reserved, waiting for approval or deleted, so that the
   * answer cannot be used to list the tenants this deployment serves.
   */
  availability(slug: unknown): Availability {
    const problem = slugProblem(slug);
    if (problem !== null) return { available: false, reason: 'invalid', message: problem };
    const wanted = slug as string;
    if (this.#reserved.has(wanted)) return { available: false, reason: 'unavailable' };
    const host = this.hostOf(wanted);
    for (const one of this.#o.registry.summaries()) {
      if (this.#expired(one)) continue;
      if (one.id === wanted || one.hosts.includes(host)) return { available: false, reason: 'unavailable' };
    }
    return { available: true };
  }

  /** The tenants this person asked for through sign-up, with where each stands. */
  mine(person: SignupPerson): SignupResult[] {
    const email = asciiLower(person.email);
    return this.#o.registry
      .summaries()
      .filter(
        (one) =>
          one.source === 'platform store' &&
          one.requestedBy === email &&
          one.status !== 'deleted' &&
          !this.#expired(one),
      )
      .map((one) => ({
        id: one.id,
        name: one.name,
        host: one.hosts[0] ?? this.hostOf(one.id),
        status: one.status === 'pending' ? 'pending' : 'active',
      }));
  }

  /**
   * Makes the tenant a person asked for. Throws `SignupError` (a refusal to show) or
   * `PlatformAdminError`. The checks and the insert are one step with no await between them, so two
   * requests cannot both pass a quota.
   */
  async signUp(
    person: SignupPerson,
    input: { name: unknown; slug: unknown; inviteCode?: unknown },
  ): Promise<SignupResult> {
    const { config } = this.#o;
    if (person.emailVerified !== true) {
      throw new SignupError(
        'email_not_verified',
        'Your sign-in provider has not confirmed your email address, so a tenant cannot be made for it.',
      );
    }
    const email = asciiLower(person.email);
    const domain = email.slice(email.lastIndexOf('@') + 1);
    if (config.allowedEmailDomains && !config.allowedEmailDomains.includes(domain)) {
      throw new SignupError('email_domain', 'Sign-up is not open to email addresses at that domain.');
    }
    const nameWrong = nameProblem(input.name);
    if (nameWrong !== null) throw new SignupError('invalid', nameWrong);
    const slugWrong = slugProblem(input.slug);
    if (slugWrong !== null) throw new SignupError('invalid', slugWrong);
    const name = (input.name as string).trim();
    const slug = input.slug as string;
    const inviteHash = this.#checkInvite(input.inviteCode);
    await this.#clearExpired();
    const pending = config.mode === 'approval';
    // The request is written down before anything is made: if the log cannot be written, nothing is.
    const tag = personTag(email);
    await this.#record('signup.requested', slug, tag, { mode: config.mode });
    // From here to the insert there is no await: what was checked is still true when the tenant is made.
    if (!this.availability(slug).available) {
      throw new SignupError('unavailable', 'That address is not available: choose another.');
    }
    // A sign-up that waited too long no longer counts, whether or not it has been removed yet.
    const made = this.#o.store
      .list()
      .filter(
        (record) =>
          record.createdBy !== null && record.deletedAt === null && !this.#o.admin.isExpiredPending(record),
      );
    if (made.length >= config.maxTenants) {
      throw new SignupError('quota_total', 'Sign-up is full for now. Ask the people who run this service.');
    }
    // One person is one mailbox, however its address is written (`ada+x@`, dots at Gmail): see `quotaNormalisation`.
    const mine = quotaKey(email, config.quotaNormalisation);
    if (
      made.filter(
        (record) =>
          record.createdBy !== null && quotaKey(record.createdBy, config.quotaNormalisation) === mine,
      ).length >= config.maxTenantsPerPerson
    ) {
      throw new SignupError(
        'quota_person',
        config.maxTenantsPerPerson === 1
          ? 'You have asked for a tenant already, and one person may have one.'
          : `One person may have ${config.maxTenantsPerPerson} tenants, and you have that many.`,
      );
    }
    let view: Awaited<ReturnType<PlatformAdmin['createForSignup']>>;
    try {
      view = await this.#o.admin.createForSignup({
        id: slug,
        name,
        host: this.hostOf(slug),
        admin: email,
        config: config.template,
        pending,
        ...(inviteHash !== null && config.inviteSingleUse ? { inviteHash } : {}),
      });
    } catch (error) {
      if (error instanceof PlatformAdminError && (error.code === 'conflict' || error.code === 'invalid')) {
        // Whatever the clash was, the person is told only that the address is not available.
        throw new SignupError('unavailable', 'That address is not available: choose another.');
      }
      if (error instanceof PlatformConflictError && error.what === 'invite') {
        throw new SignupError('invite_wrong', 'That invitation code has been used.');
      }
      throw error;
    }
    if (pending) {
      try {
        this.#o.notices?.received(email, { id: view.id, host: view.hosts[0] ?? this.hostOf(slug) });
      } catch {
        // A message that cannot be handed over never undoes a sign-up.
      }
    }
    if (!pending) {
      try {
        await this.#record('signup.created', slug, tag, { mode: config.mode });
      } catch {
        // The tenant exists and the request was written down: the second entry is lost, said in the log.
        this.#o.logError?.('A sign-up was done, but "signup.created" could not be written to the audit log.');
      }
    }
    return {
      id: view.id,
      name: view.name,
      host: view.hosts[0] ?? this.hostOf(slug),
      status: pending ? 'pending' : 'active',
    };
  }

  #expired(one: { status: string; source: string; pendingSince: string | null }): boolean {
    return (
      one.source === 'platform store' &&
      this.#o.admin.isExpiredPending({ status: one.status, deletedAt: null, pendingSince: one.pendingSince })
    );
  }

  /** Removes sign-ups that waited too long, so that their addresses are free. A failure is logged and never stops the person signing up. */
  async #clearExpired(): Promise<void> {
    if (!this.#o.admin.expiresPending) return;
    try {
      await this.#o.admin.expirePending(null);
    } catch {
      this.#o.logError?.('Expired sign-ups could not all be removed or written to the audit log.');
    }
  }

  /** The invitation code's hash when one was needed and is right, null when none is needed. Throws when it is missing or wrong. */
  #checkInvite(given: unknown): string | null {
    const { config } = this.#o;
    if (config.mode !== 'invite') return null;
    if (typeof given !== 'string' || given.trim() === '') {
      throw new SignupError('invite_needed', 'Sign-up here needs an invitation code.');
    }
    const wanted = digest(given.trim());
    const raw =
      config.inviteCodesEnv === undefined ? undefined : (this.#o.env ?? process.env)[config.inviteCodesEnv];
    const codes = (raw ?? '').split(/[\s,]+/).filter((code) => code !== '');
    // Every code is compared, whatever the first said: the time taken does not say which one it was.
    let right = false;
    for (const code of codes) {
      if (timingSafeEqual(digest(code), wanted)) right = true;
    }
    if (!right) throw new SignupError('invite_wrong', 'That invitation code is not right.');
    const hash = wanted.toString('hex');
    if (config.inviteSingleUse && this.#o.store.inviteUsed(hash)) {
      throw new SignupError('invite_wrong', 'That invitation code has been used.');
    }
    return hash;
  }

  async #record(
    action: 'signup.requested' | 'signup.created',
    tenant: string,
    tag: string,
    detail: Record<string, string>,
  ): Promise<void> {
    try {
      await this.#o.audit.record({
        by: { name: 'Sign-up', email: `person-${tag}` },
        action,
        tenant,
        detail: { ...detail, person: tag },
      });
    } catch {
      throw new SignupError(
        'audit_failed',
        'Sign-up could not be written to the audit log, so nothing was made. Try again later.',
      );
    }
  }
}
