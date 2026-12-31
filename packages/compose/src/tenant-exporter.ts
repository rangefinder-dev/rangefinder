import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import type { PlatformStore, TelemetryExporterRecord, TelemetryStatusWord } from '@rangefinder-dev/store';
import {
  type ExporterSettings,
  endpointHost,
  parseHeaderText,
  TelemetryConfigError,
  type TelemetryHub,
} from '@rangefinder-dev/telemetry';
import { z } from 'zod';
import type { PlatformTelemetryFile } from './telemetry.js';
import { SignalsSchema } from './telemetry.js';

/**
 * The name, in a tenant's vault, of the secret that holds the headers its exporter sends (one
 * "Name: value" a line, or a bare token). Fixed, so that the setting names no secret and a secret
 * cannot be pointed at another one: the vault's `telemetry-headers` purpose is for this alone.
 */
export const TENANT_HEADERS_SECRET = 'TELEMETRY_HEADERS';

/**
 * The address a tenant's exporter sends to, checked for its shape alone: https, a host name (never
 * an address or "localhost"), no sign-in, query or fragment. Whether the host may be reached is
 * decided when it is used, by the platform's allowed hosts and the guarded fetch's deny list.
 */
export function tenantEndpointProblem(endpoint: string): string | null {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return 'must be an address such as https://collector.example.com:4318';
  }
  if (url.protocol !== 'https:') return 'must be an https address';
  if (url.username !== '' || url.password !== '') return 'must not hold a sign-in';
  if (url.search !== '' || url.hash !== '') return 'must not have a query or a fragment';
  const host = url.hostname.toLowerCase();
  if (isIP(host.replace(/^\[|\]$/g, '')) !== 0) return 'must name a host, not an address';
  if (!host.includes('.') || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    return 'must name a public host';
  }
  return null;
}

/**
 * A tenant's own telemetry: where its own metrics, traces and logs go, besides the platform's
 * exporter. A tier 2 setting (docs/settings.md), used only where the platform allows it
 * (`platform.telemetry.tenantExportersAllowed`). The headers are not here: they are the vault
 * secret `TELEMETRY_HEADERS`, which `headers: true` says to use.
 */
export const TenantTelemetrySchema = z
  .strictObject({
    enabled: z.boolean(),
    endpoint: z.string().min(1).max(500),
    /** Send the vault secret TELEMETRY_HEADERS as headers (a collector that needs a key). */
    headers: z.boolean().default(false),
    signals: SignalsSchema,
    /** The share of traces sent, 0 to 1. */
    sampling: z.number().min(0).max(1).default(0.1),
  })
  .superRefine((value, ctx) => {
    const problem = tenantEndpointProblem(value.endpoint);
    if (problem) ctx.addIssue({ code: 'custom', path: ['endpoint'], message: problem });
  });
export type TenantTelemetry = z.infer<typeof TenantTelemetrySchema>;

/** Why a tenant's exporter is not sending, in fixed words (what the panel and the page say). */
export const TENANT_EXPORTER_STATES = [
  'sending',
  'off',
  'not-allowed',
  'host-not-allowed',
  'suspended',
  'no-secret',
  'bad-headers',
] as const;
export type TenantExporterState = (typeof TENANT_EXPORTER_STATES)[number];

export interface TenantExporterInput {
  /** The setting as it is now, or null when none is set. */
  value: TenantTelemetry | null;
  /** The secret's text, or null when it is not in the vault. Never kept, never put in a word. */
  headersText: string | null;
  /** Who set the setting last. */
  by: { name: string; email: string };
  /** When, ISO 8601. */
  at: string;
}

export type TenantExporterAudit = (
  action:
    | 'telemetry.exporter-set'
    | 'telemetry.exporter-changed'
    | 'telemetry.exporter-removed'
    | 'telemetry.exporter-suspended'
    | 'telemetry.exporter-resumed',
  tenantId: string,
  by: { name: string; email: string },
  detail: Record<string, string | number | boolean>,
) => Promise<void>;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * What a platform lets tenants do with their own telemetry, and the one place that does it: puts a
 * tenant's exporter into the hub (or takes it away) from the tenant's setting, keeps the platform
 * store's record of it (the host only, never a path or a header), and writes the audit entries.
 * Everything here is idempotent: asked again with the same input it does nothing. Never throws.
 */
export class TenantExporterPolicy {
  readonly #file: PlatformTelemetryFile;
  readonly #hub: TelemetryHub;
  readonly #store: PlatformStore | null;
  readonly #now: () => Date;
  readonly #built = new Map<string, string>();
  readonly #states = new Map<string, TenantExporterState>();
  readonly #last = new Map<string, string>();
  /** Set by whoever has the audit log (the platform admin). Until then nothing is audited. */
  audit: TenantExporterAudit | null = null;

  constructor(options: {
    file: PlatformTelemetryFile;
    hub: TelemetryHub;
    store: PlatformStore | null;
    now?: () => Date;
  }) {
    this.#file = options.file;
    this.#hub = options.hub;
    this.#store = options.store;
    this.#now = options.now ?? (() => new Date());
  }

  /** Whether tenants may send their own telemetry at all. */
  get allowed(): boolean {
    return this.#file.tenantExportersAllowed;
  }

  /** The hosts tenants may send to; empty means any public host. */
  get allowedHosts(): readonly string[] {
    return this.#file.tenantAllowedHosts;
  }

  /** What this tenant's exporter is doing, in a fixed word. */
  stateOf(tenantId: string): TenantExporterState {
    return this.#states.get(tenantId) ?? (this.allowed ? 'off' : 'not-allowed');
  }

  /** The platform store's record of this tenant's exporter, or null. */
  recordOf(tenantId: string): TelemetryExporterRecord | null {
    try {
      return this.#store?.telemetryExporters().find((row) => row.id === tenantId) ?? null;
    } catch {
      return null;
    }
  }

  #settings(value: TenantTelemetry, headers: Record<string, string>): ExporterSettings {
    const own = this.#file.tenantLimits;
    return {
      endpoint: value.endpoint,
      headers,
      serviceName: this.#file.serviceName,
      signals: value.signals,
      sampling: value.sampling,
      exportIntervalMs: Math.max(this.#file.tenantMinIntervalMs, this.#file.exportIntervalMs),
      limits: Object.fromEntries(Object.entries(own).filter(([, n]) => n !== undefined)),
    };
  }

  /**
   * Brings the tenant's exporter to what its setting says. Returns the state it came to. The
   * audit entry for a change is written when the record in the platform store differs from what
   * the setting now says, so a restart that finds the same setting writes nothing.
   */
  async apply(tenantId: string, input: TenantExporterInput): Promise<TenantExporterState> {
    // The same input as last time (the secret compared by a hash, never kept) changes nothing.
    const key = JSON.stringify([
      input.value,
      input.headersText === null ? null : createHash('sha256').update(input.headersText).digest('hex'),
      input.by.email,
      input.at,
      this.allowed,
    ]);
    if (this.#last.get(tenantId) === key && this.#states.has(tenantId)) return this.stateOf(tenantId);
    this.#last.set(tenantId, key);
    const state = await this.#apply(tenantId, input).catch((): TenantExporterState => 'off');
    this.#states.set(tenantId, state);
    return state;
  }

  async #apply(tenantId: string, input: TenantExporterInput): Promise<TenantExporterState> {
    const { value } = input;
    const row = this.recordOf(tenantId);
    if (!value) {
      this.#off(tenantId);
      if (row && this.#store?.removeTelemetryExporter(tenantId)) {
        await this.#audit('telemetry.exporter-removed', tenantId, input.by, { host: row.endpointHost });
      }
      return 'off';
    }
    const host = endpointHost(value.endpoint);
    let state: TenantExporterState = 'sending';
    let headers: Record<string, string> = {};
    if (!this.allowed) state = 'not-allowed';
    else if (!value.enabled) state = 'off';
    else if (
      this.#file.tenantAllowedHosts.length > 0 &&
      !this.#file.tenantAllowedHosts.includes(host.replace(/:\d+$/, ''))
    ) {
      state = 'host-not-allowed';
    } else if (row?.suspended) state = 'suspended';
    else if (value.headers) {
      if (input.headersText === null) state = 'no-secret';
      else {
        try {
          headers = parseHeaderText(input.headersText);
        } catch (error) {
          if (!(error instanceof TelemetryConfigError)) throw error;
          state = 'bad-headers';
        }
      }
    }
    if (state === 'sending') {
      const settings = this.#settings(value, headers);
      const fingerprint = JSON.stringify(settings);
      if (this.#built.get(tenantId) !== fingerprint) {
        this.#hub.setTenantExporter(tenantId, settings);
        this.#built.set(tenantId, fingerprint);
      }
    } else this.#off(tenantId);

    const setting = {
      id: tenantId,
      kind: 'tenant' as const,
      enabled: value.enabled && state === 'sending',
      endpointHost: host,
      sampling: value.sampling,
      signals: value.signals,
      setBy: input.by.email,
      setAt: input.at,
    };
    const changed =
      !row ||
      row.endpointHost !== setting.endpointHost ||
      row.sampling !== setting.sampling ||
      !same(row.signals, setting.signals) ||
      row.enabled !== setting.enabled;
    if (changed && this.#store?.setTelemetryExporter(setting)) {
      if (state === 'host-not-allowed' || state === 'not-allowed') {
        this.#store.addTelemetryCounters(tenantId, {
          sent: 0,
          dropped: 0,
          failed: 0,
          attributesDropped: 0,
          lastStatus: 'refused' satisfies TelemetryStatusWord,
          lastAt: this.#now().toISOString(),
        });
      }
      await this.#audit(row ? 'telemetry.exporter-changed' : 'telemetry.exporter-set', tenantId, input.by, {
        host,
        enabled: setting.enabled,
        sampling: value.sampling,
        metrics: value.signals.metrics,
        traces: value.signals.traces,
        logs: value.signals.logs,
      });
    }
    return state;
  }

  #off(tenantId: string): void {
    if (this.#built.delete(tenantId) || this.#hub.hasTenantExporter(tenantId)) {
      this.#hub.setTenantExporter(tenantId, null);
    }
  }

  /** The platform admin's switch: stops (or lets go again) one tenant's exporter at once. Returns false for a tenant with no exporter recorded. */
  async setSuspended(
    tenantId: string,
    suspended: boolean,
    by: { name: string; email: string },
  ): Promise<boolean> {
    const row = this.recordOf(tenantId);
    if (!row || !this.#store?.suspendTelemetryExporter(tenantId, suspended, by.email)) return false;
    this.#last.delete(tenantId);
    if (suspended) {
      this.#off(tenantId);
      this.#states.set(tenantId, 'suspended');
    } else this.#states.delete(tenantId);
    await this.#audit(
      suspended ? 'telemetry.exporter-suspended' : 'telemetry.exporter-resumed',
      tenantId,
      by,
      { host: row.endpointHost },
    );
    return true;
  }

  async #audit(
    action: Parameters<TenantExporterAudit>[0],
    tenantId: string,
    by: { name: string; email: string },
    detail: Record<string, string | number | boolean>,
  ): Promise<void> {
    try {
      await this.audit?.(action, tenantId, by, detail);
    } catch {
      // An audit that cannot be written is not a reason to stop an exporter; the platform log says so itself.
    }
  }
}
