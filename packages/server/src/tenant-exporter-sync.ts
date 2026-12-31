import {
  type Live,
  TENANT_HEADERS_SECRET,
  type TenantExporterPolicy,
  type TenantExporterState,
} from '@rangefinder-dev/compose';

/** What the settings page says of this tenant's own exporter. Fixed words, a host and numbers: never a path, a header or a secret. */
export interface TenantTelemetryStatus {
  /** Whether the platform lets tenants send their own telemetry at all. */
  allowedByPlatform: boolean;
  /** The hosts the platform allows (empty: any public host). */
  allowedHosts: string[];
  state: TenantExporterState;
  /** The vault secret the setting's `headers` uses, and whether it is in the vault for that purpose now. */
  headersSecret: { name: string; set: boolean };
  /** The platform store's record, or null when none is kept. */
  record: {
    host: string;
    enabled: boolean;
    sampling: number;
    signals: { metrics: boolean; traces: boolean; logs: boolean };
    setBy: string;
    setAt: string;
    suspended: boolean;
    suspendedBy: string | null;
    sent: number;
    dropped: number;
    failed: number;
    attributesDropped: number;
    lastStatus: string;
    lastAt: string | null;
  } | null;
}

/**
 * Keeps one tenant's own telemetry exporter in step with its settings (docs/telemetry.md): the
 * `tenantTelemetry` setting, the vault secret TELEMETRY_HEADERS, and the platform's say (allowed
 * hosts, the kill switch). Called when the tenant is built and from its requests, and never more
 * than once in `everyMs`, so no timer is needed and a tenant let go leaves nothing running. It
 * reads the secret only to hand it to the exporter: the text goes into no log, state or answer.
 */
export class TenantExporterSync {
  readonly #tenantId: string;
  readonly #live: Live;
  readonly #policy: TenantExporterPolicy;
  readonly #everyMs: number;
  readonly #now: () => number;
  #next = 0;
  #running: Promise<TenantExporterState> | null = null;

  constructor(options: {
    tenantId: string;
    live: Live;
    policy: TenantExporterPolicy;
    everyMs?: number;
    now?: () => number;
  }) {
    this.#tenantId = options.tenantId;
    this.#live = options.live;
    this.#policy = options.policy;
    this.#everyMs = options.everyMs ?? 2000;
    this.#now = options.now ?? Date.now;
  }

  /** Looks again, unless it did a moment ago. Never throws, never waits for the caller. */
  maybe(): void {
    if (this.#now() < this.#next) return;
    void this.sync();
  }

  /** Looks now. */
  sync(): Promise<TenantExporterState> {
    this.#next = this.#now() + this.#everyMs;
    this.#running ??= this.#once().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }

  /** The state and the record, after looking again. */
  async status(): Promise<TenantTelemetryStatus> {
    const state = await this.sync();
    const row = this.#policy.recordOf(this.#tenantId);
    let set = false;
    try {
      set =
        this.#live.store?.vault
          .list()
          .some((one) => one.name === TENANT_HEADERS_SECRET && one.purpose === 'telemetry-headers') ?? false;
    } catch {
      set = false;
    }
    return {
      allowedByPlatform: this.#policy.allowed,
      allowedHosts: [...this.#policy.allowedHosts],
      state,
      headersSecret: { name: TENANT_HEADERS_SECRET, set },
      record: row && {
        host: row.endpointHost,
        enabled: row.enabled,
        sampling: row.sampling,
        signals: row.signals,
        setBy: row.setBy,
        setAt: row.setAt,
        suspended: row.suspended,
        suspendedBy: row.suspendedBy,
        sent: row.sent,
        dropped: row.dropped,
        failed: row.failed,
        attributesDropped: row.attributesDropped,
        lastStatus: row.lastStatus,
        lastAt: row.lastAt,
      },
    };
  }

  async #once(): Promise<TenantExporterState> {
    try {
      const value = this.#live.settings().config.tenantTelemetry ?? null;
      const store = this.#live.store;
      const stored = store?.settings.all().overrides.find((one) => one.key === 'tenantTelemetry');
      let headersText: string | null = null;
      if (value?.headers && store?.hasKey) {
        try {
          headersText = store.vault.reveal(TENANT_HEADERS_SECRET, 'telemetry-headers');
        } catch {
          headersText = null;
        }
      }
      return await this.#policy.apply(this.#tenantId, {
        value,
        headersText,
        by: stored
          ? { name: stored.by.name, email: stored.by.email }
          : { name: 'config file', email: 'config file' },
        at: stored?.at ?? new Date(0).toISOString(),
      });
    } catch {
      return 'off';
    }
  }
}
