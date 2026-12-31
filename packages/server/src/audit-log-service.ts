import { createHmac } from 'node:crypto';
import { AUDIT_STREAM_SECRET, type Live, streamProblem } from '@rangefinder-dev/compose';
import { currentTenantId } from '@rangefinder-dev/ports';
import { AUDIT_SYSTEM_ACTOR, type AuditLogRow, type Store } from '@rangefinder-dev/store';
import type { StreamState } from './audit-log.js';

/**
 * Keeps one tenant's audit log in order and sends it on (docs/audit-log.md):
 *
 * - Prunes by age, once an hour: rows older than the retention are removed and the hash of the last
 *   one is kept as the anchor, so the chain still checks.
 * - Sends new rows to the tenant's webhook, if it set one and the platform allows it. The log is the
 *   queue: where the destination is down nothing is lost, and the next pass sends from where the last
 *   one stopped. At most `BATCH` rows go in one body, `PASSES` bodies in one pass, one retry after a
 *   moment, then it waits and tries again later, longer each time.
 *
 * It runs when the tenant is used (`maybe`) and on a timer that does not keep the process alive, so a
 * tenant let go leaves nothing behind. Nothing here throws to its caller. The destination's address,
 * the signing key and what the destination answers go into no log, state or answer: only fixed words.
 */

const BATCH = 100;
const PASSES = 20;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
const LOOK_EVERY_MS = 5000;
const SEND_TIMEOUT_MS = 10_000;
const RETRY_AFTER_MS = 1000;
const BACKOFF_FIRST_MS = 60_000;
const BACKOFF_MAX_MS = 15 * 60_000;

export interface SentRow {
  id: number;
  at: string;
  action: string;
  by: { name: string; email: string };
  target: string | null;
  detail: Record<string, string | number | boolean>;
  hash: string | null;
  prevHash: string | null;
}

/** The body that is signed and sent. */
export interface AuditStreamBody {
  tenant: string;
  sentAt: string;
  rows: SentRow[];
}

/** The signature a receiver recomputes: `v1=` and the hex HMAC-SHA256 of `${timestamp}.${body}` under the shared key. */
export function signAuditBody(secret: string, timestamp: string, body: string): string {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

const sentRowOf = (row: AuditLogRow): SentRow => ({
  id: row.id,
  at: row.at,
  action: row.action,
  by: { name: row.by.name, email: row.by.email },
  target: row.target,
  detail: row.detail,
  hash: row.hash,
  prevHash: row.prevHash,
});

export class AuditLogService {
  readonly #live: Live;
  readonly #tenantId: string;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #state: StreamState = { lastSentAt: null, lastFailure: null, blockedBy: null, failing: false };
  #nextLook = 0;
  #nextPrune = 0;
  #backoff = 0;
  #running: Promise<void> | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;

  constructor(options: {
    live: Live;
    tenantId?: string;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  }) {
    this.#live = options.live;
    this.#tenantId = options.tenantId ?? currentTenantId();
    this.#now = options.now ?? Date.now;
    this.#sleep = options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  }

  get state(): StreamState {
    return this.#state;
  }

  /** Looks again, unless it did a moment ago. Never throws, never makes the caller wait. */
  maybe(): void {
    if (this.#now() < this.#nextLook) return;
    void this.run();
  }

  /** Starts the timer that looks while nobody is using the tenant. It does not keep the process alive. */
  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => this.maybe(), LOOK_EVERY_MS);
    this.#timer.unref?.();
    this.maybe();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** One pass: prune if it is time, then send what is new. */
  run(): Promise<void> {
    this.#nextLook = this.#now() + LOOK_EVERY_MS;
    this.#running ??= this.#pass().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  async #pass(): Promise<void> {
    const store = this.#live.store;
    if (!store) return;
    try {
      this.#prune(store);
      await this.#send(store);
    } catch {
      // Whatever went wrong is the next pass's to try again; there is no one to tell.
    }
  }

  #prune(store: Store): void {
    if (this.#now() < this.#nextPrune) return;
    this.#nextPrune = this.#now() + PRUNE_EVERY_MS;
    const days = this.#live.auditLog().retentionDays;
    const { removed } = store.audit.prune(days, new Date(this.#now()));
    if (removed > 0) {
      store.audit.record({
        action: 'audit-log.pruned',
        by: AUDIT_SYSTEM_ACTOR,
        detail: { removed, days },
      });
    }
  }

  async #send(store: Store): Promise<void> {
    const policy = this.#live.auditLog();
    const stream = policy.stream;
    this.#state.blockedBy = null;
    if (stream === null || !stream.enabled) {
      // Switched off: forget where it had got to, so that switching on again starts from now.
      if (store.audit.streamThrough() !== null) store.audit.setStreamThrough(null);
      this.#state.failing = false;
      this.#state.lastFailure = null;
      this.#backoff = 0;
      return;
    }
    if (!policy.streamAllowed) {
      this.#state.blockedBy = 'not-allowed';
      return;
    }
    const problem = streamProblem(stream, {
      defaultRetentionDays: policy.defaultDays,
      maxRetentionDays: policy.maxDays,
      streamAllowed: policy.streamAllowed,
      allowedHosts: policy.allowedHosts,
    });
    if (problem !== null) {
      this.#state.blockedBy = 'host-not-allowed';
      return;
    }
    let secret: string | null = null;
    try {
      secret = store.vault.reveal(AUDIT_STREAM_SECRET, 'audit-stream');
    } catch {
      secret = null;
    }
    if (secret === null || secret === '') {
      this.#state.blockedBy = 'no-secret';
      return;
    }
    // First time on: begin at the newest row. The log kept before was never asked to be sent.
    let through = store.audit.streamThrough();
    if (through === null) {
      through = store.audit.stats().headId ?? 0;
      store.audit.setStreamThrough(through);
    }
    if (this.#state.failing && this.#now() < this.#backoff) return;
    const fetcher = this.#live.outbound?.fetch ?? fetch;
    for (let pass = 0; pass < PASSES; pass += 1) {
      const rows = store.audit.since({ after: through, limit: BATCH });
      if (rows.length === 0) {
        this.#state.failing = false;
        return;
      }
      const delivered = await this.#deliver(fetcher, stream.url, secret, rows);
      if (!delivered) {
        this.#state.failing = true;
        this.#state.lastFailure = 'The destination did not accept the rows.';
        this.#backoff = this.#now() + this.#nextDelay();
        return;
      }
      through = (rows[rows.length - 1] as AuditLogRow).id;
      store.audit.setStreamThrough(through);
      this.#state.failing = false;
      this.#state.lastFailure = null;
      this.#state.lastSentAt = new Date(this.#now()).toISOString();
      this.#delay = 0;
      if (rows.length < BATCH) return;
    }
  }

  #delay = 0;
  #nextDelay(): number {
    this.#delay = this.#delay === 0 ? BACKOFF_FIRST_MS : Math.min(this.#delay * 2, BACKOFF_MAX_MS);
    return this.#delay;
  }

  /** One body, one retry. True only when the destination answered with a success. */
  async #deliver(fetcher: typeof fetch, url: string, secret: string, rows: AuditLogRow[]): Promise<boolean> {
    const body: AuditStreamBody = {
      tenant: this.#tenantId,
      sentAt: new Date(this.#now()).toISOString(),
      rows: rows.map(sentRowOf),
    };
    const text = JSON.stringify(body);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (attempt === 1) await this.#sleep(RETRY_AFTER_MS);
      const timestamp = String(Math.floor(this.#now() / 1000));
      try {
        const response = await fetcher(url, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
          headers: {
            'content-type': 'application/json',
            'x-rangefinder-timestamp': timestamp,
            'x-rangefinder-signature': signAuditBody(secret, timestamp, text),
          },
          body: text,
        });
        // The answer is never read: it could be anything, and nothing here needs it.
        if (response.ok) return true;
      } catch {
        // A refusal, a redirect, a timeout, a network fault: all the same here, and none is quoted.
      }
    }
    return false;
  }
}
