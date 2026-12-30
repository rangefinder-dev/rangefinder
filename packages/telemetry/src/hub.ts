import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import {
  type LogSeverity,
  noopTelemetry,
  TELEMETRY_SPANS,
  TENANT_ATTRIBUTE,
  type Telemetry,
  type TelemetryAttrs,
  type TelemetrySpan,
  type TelemetryValue,
  type TraceContext,
} from '@rangefinder-dev/ports';
import type { Attrs } from './encode.js';
import { type ExporterLimits, type ExporterStats, OtlpExporter, type Signal } from './exporter.js';

/** Everything one destination needs to be made. The endpoint and headers have been checked already. */
export interface ExporterSettings {
  endpoint: string;
  headers: Readonly<Record<string, string>>;
  serviceName: string;
  signals: Readonly<Record<Signal, boolean>>;
  sampling: number;
  exportIntervalMs: number;
  limits?: Partial<ExporterLimits>;
}

export interface HubOptions {
  version: string;
  /** Names this process in `service.instance.id`. Default: a random one. */
  instanceId?: string;
  /** The platform's own exporter. Left out: only tenants' own, if any. */
  platform?: ExporterSettings;
  /** The fetch for the platform exporter. Default: the global one. */
  fetch?: typeof fetch;
  /** The fetch for one tenant's exporter: the guarded one. Without it, no tenant exporter can be made. */
  tenantFetch?: (tenantId: string) => typeof fetch;
  /** Called after each export with the counters of the platform exporter ("platform") or a tenant's. */
  onStats?: (id: string, kind: 'platform' | 'tenant', stats: ExporterStats) => void;
  now?: () => number;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const current = new AsyncLocalStorage<TraceContext>();

const hex = (bytes: number): string => randomBytes(bytes).toString('hex');

/** The usual scrub of a log body, beside whatever redaction the caller adds: addresses, mail, tokens. */
function scrub(text: string): string {
  return text
    .replace(/\bhttps?:\/\/[^\s)"'<>]+/gi, '<url>')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<ip>')
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, '[removed]')
    .replace(/\b(?:ghp_|gho_|ghs_|github_pat_|glpat-|xox[abp]-|ATATT|bbat-)[A-Za-z0-9_=-]{6,}/g, '[removed]');
}

interface Target {
  exporter: OtlpExporter;
  /** Whether this destination is the platform's, which gets the tenant id. */
  withTenant: boolean;
}

/**
 * Where telemetry goes. The platform's exporter gets everything, with the tenant id as an attribute
 * where a tenant is known; a tenant's own exporter gets that tenant's telemetry and nothing else, and
 * never the tenant id. Made once for the process.
 */
export class TelemetryHub {
  readonly #o: HubOptions;
  readonly #instanceId: string;
  readonly #platform: OtlpExporter | null;
  readonly #tenants = new Map<string, OtlpExporter>();
  readonly #collectors: (() => void)[] = [];
  readonly #loop = monitorEventLoopDelay({ resolution: 20 });
  readonly #startedAt = Date.now();
  /** The telemetry for what belongs to no tenant: the process, the platform. Goes to the platform exporter only. */
  readonly platform: Telemetry;

  constructor(options: HubOptions) {
    this.#o = options;
    this.#instanceId = options.instanceId ?? hex(8);
    this.#platform = options.platform ? this.#make('platform', options.platform, true) : null;
    this.platform = new Scoped(this, null, scrub);
  }

  /** Whether anything could be sent: the platform's exporter, or one a tenant may set (a tenant fetch was given). */
  get active(): boolean {
    return this.#platform !== null || this.#tenants.size > 0 || this.#o.tenantFetch !== undefined;
  }

  #make(id: string, settings: ExporterSettings, platform: boolean): OtlpExporter {
    const fetchFor = platform ? (this.#o.fetch ?? fetch) : this.#o.tenantFetch?.(id);
    if (!fetchFor) throw new Error('No fetch for a tenant exporter.');
    const exporter = new OtlpExporter({
      endpoint: settings.endpoint,
      headers: settings.headers,
      resource: {
        serviceName: settings.serviceName,
        serviceVersion: this.#o.version,
        instanceId: this.#instanceId,
      },
      signals: settings.signals,
      sampling: settings.sampling,
      exportIntervalMs: settings.exportIntervalMs,
      ...(settings.limits ? { limits: settings.limits } : {}),
      fetch: fetchFor,
      platform,
      ...(this.#o.now ? { now: this.#o.now } : {}),
      ...(this.#o.random ? { random: this.#o.random } : {}),
      ...(this.#o.sleep ? { sleep: this.#o.sleep } : {}),
      ...(platform ? { collect: () => this.#collect() } : {}),
      onStats: (stats) => this.#o.onStats?.(id, platform ? 'platform' : 'tenant', stats),
    });
    return exporter;
  }

  /** Brings the process gauges, and whatever collectors were added, up to date. Called before each platform export. */
  #collect(): void {
    const t = this.platform;
    t.gauge('rangefinder.process.uptime', Math.round((Date.now() - this.#startedAt) / 1000));
    t.gauge('rangefinder.process.heap.used', process.memoryUsage().heapUsed);
    const p99 = this.#loop.count > 0 ? this.#loop.percentile(99) / 1e9 : 0;
    t.gauge('rangefinder.process.event_loop.delay', Number.isFinite(p99) ? p99 : 0);
    this.#loop.reset();
    for (const collector of this.#collectors) {
      try {
        collector();
      } catch {
        // A gauge that cannot be read is left as it was.
      }
    }
  }

  /** Something to run before each platform export, to set gauges (the tenants gauge, say). */
  addCollector(collect: () => void): void {
    this.#collectors.push(collect);
  }

  start(): void {
    try {
      this.#loop.enable();
    } catch {
      // No event loop figures; the rest goes on.
    }
    this.#platform?.start();
    for (const exporter of this.#tenants.values()) exporter.start();
  }

  /**
   * Sets (or, with null, takes away) the exporter of one tenant. The one it replaces sends what it
   * holds and is closed in the background. Throws when there is no `tenantFetch`.
   */
  setTenantExporter(tenantId: string, settings: ExporterSettings | null): void {
    const old = this.#tenants.get(tenantId);
    if (old) {
      this.#tenants.delete(tenantId);
      void old.shutdown();
    }
    if (!settings) return;
    const exporter = this.#make(tenantId, settings, false);
    this.#tenants.set(tenantId, exporter);
    exporter.start();
  }

  hasTenantExporter(tenantId: string): boolean {
    return this.#tenants.has(tenantId);
  }

  /** The counters of every destination: "platform" first, then tenants by id. */
  exporters(): { id: string; kind: 'platform' | 'tenant'; stats: ExporterStats }[] {
    const out: { id: string; kind: 'platform' | 'tenant'; stats: ExporterStats }[] = [];
    if (this.#platform) out.push({ id: 'platform', kind: 'platform', stats: this.#platform.stats() });
    for (const [id, exporter] of [...this.#tenants].sort(([a], [b]) => (a < b ? -1 : 1))) {
      out.push({ id, kind: 'tenant', stats: exporter.stats() });
    }
    return out;
  }

  /** The telemetry of one tenant's work. `redact` is added to the usual scrub of log bodies. */
  forTenant(tenantId: string, redact?: (text: string) => string): Telemetry {
    return new Scoped(this, tenantId, redact ? (text) => scrub(redact(text)) : scrub);
  }

  /** Sends what is held, everywhere. Never throws. */
  async flush(): Promise<void> {
    await Promise.all([this.#platform?.flush(), ...[...this.#tenants.values()].map((e) => e.flush())]);
  }

  /** Sends what is held and closes every destination, within each one's own deadline. Never throws. */
  async shutdown(): Promise<void> {
    try {
      this.#loop.disable();
    } catch {
      // Nothing to stop.
    }
    await Promise.all([this.#platform?.shutdown(), ...[...this.#tenants.values()].map((e) => e.shutdown())]);
  }

  /** @internal The destinations for something that belongs to `tenantId` (or to none). */
  targets(tenantId: string | null): Target[] {
    const out: Target[] = [];
    if (this.#platform) out.push({ exporter: this.#platform, withTenant: true });
    const own = tenantId === null ? undefined : this.#tenants.get(tenantId);
    if (own) out.push({ exporter: own, withTenant: false });
    return out;
  }

  /** @internal Whether any destination samples this trace. */
  samples(traceId: string, tenantId: string | null): boolean {
    return this.targets(tenantId).some((target) => target.exporter.sampled(traceId));
  }
}

function withTenant(
  attrs: TelemetryAttrs | undefined,
  tenantId: string | null,
  add: boolean,
): TelemetryAttrs | undefined {
  if (!add || tenantId === null) return attrs;
  return { ...attrs, [TENANT_ATTRIBUTE]: tenantId };
}

/** Without the tenant id, for a tenant's own exporter: whatever a caller passed under that key is removed. */
function withoutTenant(attrs: TelemetryAttrs | undefined): TelemetryAttrs | undefined {
  if (!attrs || !(TENANT_ATTRIBUTE in attrs)) return attrs;
  const { [TENANT_ATTRIBUTE]: _removed, ...rest } = attrs;
  return rest;
}

class Scoped implements Telemetry {
  readonly enabled = true;
  readonly #hub: TelemetryHub;
  readonly #tenant: string | null;
  readonly #redact: (text: string) => string;

  constructor(hub: TelemetryHub, tenant: string | null, redact: (text: string) => string) {
    this.#hub = hub;
    this.#tenant = tenant;
    this.#redact = redact;
  }

  #each(
    work: (target: Target, attrs: (a: TelemetryAttrs | undefined) => TelemetryAttrs | undefined) => void,
  ): void {
    try {
      for (const target of this.#hub.targets(this.#tenant)) {
        work(target, (a) =>
          target.withTenant ? withTenant(withoutTenant(a), this.#tenant, true) : withoutTenant(a),
        );
      }
    } catch {
      // Telemetry never throws into the caller.
    }
  }

  count(name: string, value = 1, attrs?: TelemetryAttrs): void {
    this.#each((t, a) => t.exporter.count(name, value, a(attrs)));
  }

  gauge(name: string, value: number, attrs?: TelemetryAttrs): void {
    this.#each((t, a) => t.exporter.gauge(name, value, a(attrs)));
  }

  record(name: string, value: number, attrs?: TelemetryAttrs): void {
    this.#each((t, a) => t.exporter.record(name, value, a(attrs)));
  }

  startSpan(name: string, attrs?: TelemetryAttrs, parent?: TraceContext): TelemetrySpan {
    try {
      const from = parent ?? current.getStore();
      const traceId = from?.traceId ?? hex(16);
      const spanId = hex(8);
      const sampled = from?.sampled !== false && this.#hub.samples(traceId, this.#tenant);
      return new Span(this.#hub, this.#tenant, name, attrs, { traceId, spanId, sampled }, from?.spanId);
    } catch {
      return noopTelemetry.startSpan(name);
    }
  }

  within<T>(span: TelemetrySpan, work: () => T): T {
    return current.run(span.context(), work);
  }

  current(): TraceContext | undefined {
    return current.getStore();
  }

  log(severity: LogSeverity, body: string, attrs?: TelemetryAttrs): void {
    try {
      const here = current.getStore();
      const text = this.#redact(String(body));
      const atMs = Date.now();
      this.#each((t, a) => {
        const clean = a(attrs);
        t.exporter.log({
          atMs,
          severity,
          body: text,
          attrs: Object.fromEntries(
            Object.entries(clean ?? {}).filter(
              (pair): pair is [string, TelemetryValue] => pair[1] !== undefined,
            ),
          ),
          ...(here ? { traceId: here.traceId, spanId: here.spanId } : {}),
        });
      });
    } catch {
      // Telemetry never throws into the caller.
    }
  }
}

class Span implements TelemetrySpan {
  readonly #hub: TelemetryHub;
  readonly #tenant: string | null;
  readonly #name: string;
  readonly #attrs: Record<string, TelemetryValue> = {};
  readonly #context: TraceContext;
  readonly #parent: string | undefined;
  readonly #startMs = Date.now();
  #status: 'ok' | 'error' = 'ok';
  #ended = false;

  constructor(
    hub: TelemetryHub,
    tenant: string | null,
    name: string,
    attrs: TelemetryAttrs | undefined,
    context: TraceContext,
    parent: string | undefined,
  ) {
    this.#hub = hub;
    this.#tenant = tenant;
    this.#name = name;
    this.#context = context;
    this.#parent = parent;
    for (const [key, value] of Object.entries(attrs ?? {})) if (value !== undefined) this.#attrs[key] = value;
  }

  setAttribute(key: string, value: TelemetryValue): void {
    if (!this.#ended) this.#attrs[key] = value;
  }

  setStatus(status: 'ok' | 'error'): void {
    this.#status = status;
  }

  context(): TraceContext {
    return this.#context;
  }

  end(): void {
    if (this.#ended) return;
    this.#ended = true;
    try {
      if (!this.#context.sampled) return;
      const kind =
        (TELEMETRY_SPANS as Record<string, { kind: 'server' | 'client' | 'internal' }>)[this.#name]?.kind ??
        'internal';
      const endMs = Date.now();
      for (const target of this.#hub.targets(this.#tenant)) {
        const attrs: Attrs = { ...this.#attrs };
        delete attrs[TENANT_ATTRIBUTE];
        if (target.withTenant && this.#tenant !== null) attrs[TENANT_ATTRIBUTE] = this.#tenant;
        target.exporter.span({
          traceId: this.#context.traceId,
          spanId: this.#context.spanId,
          ...(this.#parent ? { parentSpanId: this.#parent } : {}),
          name: this.#name,
          kind,
          startMs: this.#startMs,
          endMs,
          attrs,
          status: this.#status,
        });
      }
    } catch {
      // Telemetry never throws into the caller.
    }
  }
}
