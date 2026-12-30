import type { Mailer, MailRefusal, MailResult, Telemetry } from '@rangefinder-dev/ports';
import { isMailAddress, MAIL_REFUSAL_WORDS, mailMessageProblem } from '@rangefinder-dev/ports';
import type { EmailLimits } from './email-config.js';
import { type QuotaNormalisation, quotaKey } from './signup-config.js';

/*
 * System mail: the few fixed messages the product itself sends to a person about their own sign-up
 * (docs/email.md). This is the only place that decides WHAT is said and to WHOM; the mailer
 * (`Mailer`) only hands the message over.
 *
 * The rules, each kept by the code below and tested:
 *
 *  - The address is the one a person gave this product's sign-up form (their verified sign-in
 *    address, kept as the tenant's `createdBy`). It is never read from a ticket, a document or a
 *    model, and nothing here accepts a free-form recipient except the one test message an admin
 *    asks for by hand.
 *  - The words are fixed. The only values put in them are the tenant's address (a checked slug:
 *    lower case letters, digits, hyphens), and, in the approval message, the tenant's own host.
 *    The organisation's NAME is not used: it is free text.
 *  - The one link is the tenant's own host, in the approval message. No tracking, no pixel, no
 *    other link, no html.
 *  - Limits per address (aliases folded), per tenant and per day, and a repeat of the same message
 *    to the same address is not sent again within a day.
 *  - A failure is a value and a line in the health, never an error: it cannot block what caused it.
 */

export type SystemMailKind =
  | 'signup-received'
  | 'signup-approved'
  | 'signup-rejected'
  | 'signup-expired'
  | 'test';

export interface SystemMailTenant {
  /** The tenant's id (its address slug). */
  id: string;
  /** Its first host name, for the approval message. */
  host: string;
}

/** What the sign-up and platform admin code hand to the mail layer. It never throws and never waits. */
export interface SignupNotices {
  received(to: string, tenant: SystemMailTenant): void;
  approved(to: string, tenant: SystemMailTenant): void;
  rejected(to: string, tenant: SystemMailTenant): void;
  expired(to: string, tenant: SystemMailTenant): void;
}

const DAY = 86_400_000;
const MAX_KEYS = 20_000;

export interface SystemMailOptions {
  /** The sender; null where none is set up (then every send is refused `not_configured`). */
  mailer: Mailer | null;
  limits: EmailLimits;
  /** Folds an address as the sign-up quota does. */
  quota: QuotaNormalisation;
  /** "https" except for a try on one machine. */
  scheme?: 'https' | 'http';
  /** Why no sender could be made (the variable named, never its value), shown in the health. */
  problem?: string;
  now?: () => number;
  /** Told how many messages were taken and refused (counts only: nothing of any message or address). */
  telemetry?: Telemetry;
  /** One line each, in fixed words (never an address or a key). */
  log?: (line: string) => void;
}

export interface MailHealth {
  configured: boolean;
  /** Messages the provider took in the last day, and messages that were attempted and failed. */
  accepted: number;
  failed: number;
  last: { at: string; kind: SystemMailKind; outcome: 'accepted' | MailRefusal } | null;
}

export class SystemMail implements SignupNotices {
  readonly #o: SystemMailOptions;
  readonly #pending = new Set<Promise<unknown>>();
  readonly #byAddress = new Map<string, number[]>();
  readonly #byTenant = new Map<string, number[]>();
  readonly #sent: number[] = [];
  readonly #repeat = new Map<string, number>();
  readonly #accepted: number[] = [];
  readonly #failed: number[] = [];
  #last: MailHealth['last'] = null;

  constructor(options: SystemMailOptions) {
    this.#o = options;
  }

  get configured(): boolean {
    return this.#o.mailer !== null;
  }

  received(to: string, tenant: SystemMailTenant): void {
    this.#later('signup-received', to, tenant);
  }
  approved(to: string, tenant: SystemMailTenant): void {
    this.#later('signup-approved', to, tenant);
  }
  rejected(to: string, tenant: SystemMailTenant): void {
    this.#later('signup-rejected', to, tenant);
  }
  expired(to: string, tenant: SystemMailTenant): void {
    this.#later('signup-expired', to, tenant);
  }

  /** Resolves when every message handed over so far has been settled. For tests and for a command that is about to exit. */
  async idle(): Promise<void> {
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending]);
  }

  /**
   * The one message an admin asks for by hand (`rangefinder email test --to`). The address is the
   * one the admin typed. It counts against the daily and per-address limits, and is not suppressed as a repeat.
   */
  async test(to: string): Promise<MailResult> {
    return this.#send('test', to, null);
  }

  health(): MailHealth {
    const at = this.#now();
    this.#prune(at);
    return {
      configured: this.configured,
      accepted: this.#accepted.length,
      failed: this.#failed.length,
      last: this.#last,
    };
  }

  /** Lines for the platform health panel, in fixed words: only what needs a person's eye. */
  notes(): string[] {
    if (!this.configured) {
      // Email left out, or kind none, is a choice and is not news. A key that cannot be found is.
      return this.#o.problem ? [`${this.#o.problem} Sign-up is not held up by it. See docs/email.md.`] : [];
    }
    const last = this.#last;
    if (last && last.outcome !== 'accepted') {
      return [
        `The last email could not be sent: ${MAIL_REFUSAL_WORDS[last.outcome]}. Sign-up is not held up by it. See docs/email.md.`,
      ];
    }
    return [];
  }

  #now(): number {
    return (this.#o.now ?? Date.now)();
  }

  #later(kind: SystemMailKind, to: string, tenant: SystemMailTenant): void {
    const work = this.#send(kind, to, tenant)
      .catch(() => ({ outcome: 'refused', reason: 'provider_unavailable' }) as MailResult)
      .finally(() => this.#pending.delete(work));
    this.#pending.add(work);
  }

  async #send(kind: SystemMailKind, to: string, tenant: SystemMailTenant | null): Promise<MailResult> {
    const at = this.#now();
    this.#prune(at);
    const refuse = (reason: MailRefusal): MailResult => {
      this.#note(at, kind, reason);
      return { outcome: 'refused', reason };
    };
    const { mailer } = this.#o;
    if (!mailer) return refuse('not_configured');
    if (!isMailAddress(to)) return refuse('bad_message');
    const message = systemMessage(kind, to, tenant, this.#o.scheme ?? 'https');
    if (message === null || mailMessageProblem(message) !== null) return refuse('bad_message');
    const who = quotaKey(to, this.#o.quota);
    const repeatKey = `${kind}|${tenant?.id ?? ''}|${who}`;
    if (kind !== 'test' && this.#repeat.has(repeatKey)) return refuse('suppressed');
    const { limits } = this.#o;
    if (this.#sent.length >= limits.dailyCap) return refuse('limit_reached');
    if ((this.#byAddress.get(who)?.length ?? 0) >= limits.perAddressPerDay) return refuse('limit_reached');
    if (tenant && (this.#byTenant.get(tenant.id)?.length ?? 0) >= limits.perTenantPerDay) {
      return refuse('limit_reached');
    }
    if (this.#byAddress.size >= MAX_KEYS || this.#repeat.size >= MAX_KEYS) return refuse('limit_reached');
    // Counted when attempted, not when taken: a send that timed out may still have gone.
    this.#sent.push(at);
    push(this.#byAddress, who, at);
    if (tenant) push(this.#byTenant, tenant.id, at);
    if (kind !== 'test') this.#repeat.set(repeatKey, at);
    let result: MailResult;
    try {
      result = await mailer.send(message);
    } catch {
      result = { outcome: 'refused', reason: 'provider_unavailable' };
    }
    this.#note(at, kind, result.outcome === 'accepted' ? 'accepted' : result.reason);
    if (result.outcome === 'refused') {
      this.#o.log?.(`An email could not be sent (${kind}): ${MAIL_REFUSAL_WORDS[result.reason]}.`);
    }
    return result;
  }

  #note(at: number, kind: SystemMailKind, outcome: 'accepted' | MailRefusal): void {
    // A repeat that was held back is not a failure and is not news.
    if (outcome === 'suppressed') return;
    (outcome === 'accepted' ? this.#accepted : this.#failed).push(at);
    try {
      this.#o.telemetry?.count('rangefinder.email', 1, {
        'rangefinder.email.result': outcome === 'accepted' ? 'sent' : 'refused',
      });
    } catch {
      // Counting never stops a message.
    }
    this.#last = { at: new Date(at).toISOString(), kind, outcome };
  }

  #prune(at: number): void {
    const cut = at - DAY;
    while (this.#sent.length > 0 && (this.#sent[0] as number) <= cut) this.#sent.shift();
    while (this.#accepted.length > 0 && (this.#accepted[0] as number) <= cut) this.#accepted.shift();
    while (this.#failed.length > 0 && (this.#failed[0] as number) <= cut) this.#failed.shift();
    for (const map of [this.#byAddress, this.#byTenant]) {
      for (const [key, times] of map) {
        const kept = times.filter((time) => time > cut);
        if (kept.length === 0) map.delete(key);
        else if (kept.length !== times.length) map.set(key, kept);
      }
    }
    for (const [key, time] of this.#repeat) if (time <= cut) this.#repeat.delete(key);
  }
}

function push(map: Map<string, number[]>, key: string, at: number): void {
  const list = map.get(key);
  if (list) list.push(at);
  else map.set(key, [at]);
}

const PRODUCT = 'Rangefinder';
const SLUG = /^[a-z][a-z0-9-]{1,39}$/;
const HOST = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

/**
 * The fixed words of each message. Plain text only. The only values in them: the tenant's checked
 * address, and (approval only) its host as the one link. Null when a value is not what it must be.
 */
export function systemMessage(
  kind: SystemMailKind,
  to: string,
  tenant: SystemMailTenant | null,
  scheme: 'https' | 'http',
): { to: string; subject: string; text: string } | null {
  if (kind === 'test') {
    return {
      to,
      subject: `${PRODUCT}: a test message`,
      text: `This is a test message from ${PRODUCT}. An administrator asked for it to check that email is set up. Nothing more is needed.\n`,
    };
  }
  if (!tenant || !SLUG.test(tenant.id) || !HOST.test(tenant.host)) return null;
  const sign = `If you did not ask for this, you can ignore this message: nothing was done in your name beyond the request itself.`;
  switch (kind) {
    case 'signup-received':
      return {
        to,
        subject: `${PRODUCT}: your sign-up "${tenant.id}" was received`,
        text: `Your request for "${tenant.id}" was received. It is waiting for a person who runs ${PRODUCT} to approve it. You will get another message when they do. If nobody does, the request ends on its own after a few days, and you will be told.\n\n${sign}\n`,
      };
    case 'signup-approved':
      return {
        to,
        subject: `${PRODUCT}: your sign-up "${tenant.id}" was approved`,
        text: `Your request for "${tenant.id}" was approved. Sign in here to set it up:\n\n${scheme}://${tenant.host}/\n\n${sign}\n`,
      };
    case 'signup-rejected':
      return {
        to,
        subject: `${PRODUCT}: your sign-up "${tenant.id}" was not approved`,
        text: `Your request for "${tenant.id}" was not approved, and it has been removed. You may ask again on the sign-up page, with the same address or another.\n\n${sign}\n`,
      };
    case 'signup-expired':
      return {
        to,
        subject: `${PRODUCT}: your sign-up "${tenant.id}" expired`,
        text: `Your request for "${tenant.id}" waited too long for approval and has ended. It has been removed. You may ask again on the sign-up page.\n\n${sign}\n`,
      };
  }
}
