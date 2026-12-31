import { ADAPTER_KINDS, type AdapterKind, formatTraceparent, type Telemetry } from '@rangefinder-dev/ports';
import {
  checkEndpoint,
  type ExporterSettings,
  endpointHost,
  parseHeaderText,
  TelemetryConfigError,
  TelemetryHub,
} from '@rangefinder-dev/telemetry';
import { z } from 'zod';
import { guardedFetch, type OutboundControls } from './limits.js';

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const SignalsSchema = z
  .strictObject({
    metrics: z.boolean().default(true),
    traces: z.boolean().default(true),
    logs: z.boolean().default(true),
  })
  .prefault({});

export const LimitsSchema = z
  .strictObject({
    /** Spans and log records held while waiting to be sent, each. Past it the oldest is dropped. */
    maxQueue: z.number().int().min(10).max(100_000).optional(),
    /** Spans or log records in one request. */
    maxBatch: z.number().int().min(1).max(2000).optional(),
    /** Bytes in one request. A larger one is sent in halves. */
    maxPayloadBytes: z.number().int().min(1024).max(4_194_304).optional(),
    /** One request, start to end, in milliseconds. */
    timeoutMs: z.number().int().min(500).max(60_000).optional(),
    /** Different attribute combinations kept for one metric. */
    maxSeries: z.number().int().min(10).max(50_000).optional(),
  })
  .prefault({});

/**
 * Where Rangefinder's own metrics, traces and logs go: an OpenTelemetry collector, over OTLP/HTTP
 * with JSON (docs/telemetry.md). Not the same as `observability`, which READS alerts from Prometheus.
 */
export const TelemetryFileSchema = z
  .strictObject({
    /** Off unless true. */
    enabled: z.boolean().default(false),
    /** The collector's address (https; http only for a loopback host). `/v1/metrics` and so on are added to it. */
    endpoint: z.string().min(1).max(500),
    /** The NAME of an environment variable holding header lines ("Name: value", one a line) or a single bearer token. Never the value. */
    headersEnv: z.string().max(100).regex(ENV_NAME, 'must be the name of an environment variable').optional(),
    /** `service.name` in the resource. */
    serviceName: z
      .string()
      .regex(/^[a-z][a-z0-9._-]{0,63}$/, 'must be lower case letters, digits, dots, dashes and underscores')
      .default('rangefinder'),
    /** The share of traces sent, 0 to 1 (head-based, by trace id). */
    sampling: z.number().min(0).max(1).default(0.1),
    signals: SignalsSchema,
    /** How often metrics, spans and logs are sent, in milliseconds. */
    exportIntervalMs: z.number().int().min(1000).max(300_000).default(30_000),
    limits: LimitsSchema,
    /** Adapter kinds a `traceparent` is sent to (the configured integration only, never another host). Default: dispatch. */
    propagateTo: z
      .array(z.enum(ADAPTER_KINDS))
      .max(20)
      .default(['dispatch'])
      .transform((kinds) => [...new Set(kinds)]),
  })
  .superRefine((telemetry, ctx) => {
    try {
      checkEndpoint(telemetry.endpoint);
    } catch (error) {
      ctx.addIssue({
        code: 'custom',
        path: ['endpoint'],
        message: error instanceof TelemetryConfigError ? error.message : 'is not usable',
      });
    }
  });
export type TelemetryFile = z.infer<typeof TelemetryFileSchema>;

/** `platform.telemetry`: the same, and the switch that lets tenants send their own. */
export const PlatformTelemetryFileSchema = z
  .strictObject({
    ...TelemetryFileSchema.shape,
    /**
     * Whether a tenant's admin may point their own tenant's telemetry at a backend of their own.
     * Off by default: until it is on, no tenant exports anything.
     */
    tenantExportersAllowed: z.boolean().default(false),
    /**
     * Hosts a tenant's exporter may send to (lower case, whole names). Empty: any public host (the deny
     * list refuses private and internal ones either way).
     */
    tenantAllowedHosts: z
      .array(z.string().regex(/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/, 'must be a lower case host name'))
      .max(50)
      .default([]),
    /** The size limits every tenant exporter is held to (a tenant sets none of these). */
    tenantLimits: LimitsSchema,
    /** The shortest time between a tenant exporter's sends. A tenant's exporter is never faster. */
    tenantMinIntervalMs: z.number().int().min(5000).max(300_000).default(30_000),
  })
  .superRefine((telemetry, ctx) => {
    try {
      checkEndpoint(telemetry.endpoint);
    } catch (error) {
      ctx.addIssue({
        code: 'custom',
        path: ['endpoint'],
        message: error instanceof TelemetryConfigError ? error.message : 'is not usable',
      });
    }
  });
export type PlatformTelemetryFile = z.infer<typeof PlatformTelemetryFileSchema>;

type Env = Record<string, string | undefined>;

/** What a configured exporter comes to: ready, or what is wrong, in words that hold no value. */
export type ExporterResolution =
  | { ok: true; settings: ExporterSettings; host: string }
  | { ok: false; reason: string; host: string };

/** Reads the header secret from the environment and makes the exporter's settings. Never throws. */
export function resolveExporter(file: TelemetryFile, env: Env): ExporterResolution {
  const host = endpointHost(file.endpoint);
  try {
    checkEndpoint(file.endpoint);
    let headers: Record<string, string> = {};
    if (file.headersEnv !== undefined) {
      const text = env[file.headersEnv];
      if (text === undefined || text.trim() === '') {
        return { ok: false, reason: `The environment variable ${file.headersEnv} is not set.`, host };
      }
      headers = parseHeaderText(text);
    }
    return {
      ok: true,
      host,
      settings: {
        endpoint: file.endpoint,
        headers,
        serviceName: file.serviceName,
        signals: file.signals,
        sampling: file.sampling,
        exportIntervalMs: file.exportIntervalMs,
        limits: Object.fromEntries(Object.entries(file.limits).filter(([, value]) => value !== undefined)),
      },
    };
  } catch (error) {
    return {
      ok: false,
      host,
      reason:
        error instanceof TelemetryConfigError ? error.message : 'The telemetry settings cannot be used.',
    };
  }
}

export interface TelemetryHubOptions {
  /** `platform.telemetry`, or the single-tenant `telemetry` section. */
  file: TelemetryFile | undefined;
  env: Env;
  version: string;
  /** For the exporter's own HTTP calls. Default: the global fetch (a test gives a fake). */
  fetch?: typeof fetch;
  tenantFetch?: (tenantId: string) => typeof fetch;
  onStats?: ConstructorParameters<typeof TelemetryHub>[0]['onStats'];
}

/** The hub for this process. With no usable platform exporter it still exists, and sends nothing. */
export function makeTelemetryHub(options: TelemetryHubOptions): {
  hub: TelemetryHub;
  platform: ExporterResolution | null;
} {
  const { file } = options;
  const resolved = file?.enabled ? resolveExporter(file, options.env) : null;
  const hub = new TelemetryHub({
    version: options.version,
    ...(resolved?.ok ? { platform: resolved.settings } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.tenantFetch ? { tenantFetch: options.tenantFetch } : {}),
    ...(options.onStats ? { onStats: options.onStats } : {}),
  });
  return { hub, platform: resolved };
}

// ---------------------------------------------------------------------------------------------
// Outbound calls to a connected system: counted, timed, traced; a `traceparent` only where allowed.
// ---------------------------------------------------------------------------------------------

const operationOf = (method: string): 'read' | 'write' | 'other' =>
  method === 'GET' || method === 'HEAD'
    ? 'read'
    : method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE'
      ? 'write'
      : 'other';

function outcomeOfStatus(status: number): 'ok' | 'error' | 'unavailable' {
  if (status < 400) return 'ok';
  return status >= 500 ? 'unavailable' : 'error';
}

/**
 * A fetch that tells `telemetry` how each call went, and that sends a `traceparent` header only when
 * `propagate` is true (the caller says so for a configured integration). It adds nothing else to the
 * request and reads nothing of the response: what it records is the adapter kind, whether the call
 * read or wrote (by method), how long it took and one fixed word for how it ended.
 */
export function instrumentedFetch(
  kind: AdapterKind,
  inner: typeof fetch,
  telemetry: Telemetry,
  propagate: boolean,
): typeof fetch {
  if (!telemetry.enabled) return inner;
  return async (input, init) => {
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const operation = operationOf(method);
    const span = telemetry.startSpan('rangefinder.adapter.call', {
      'rangefinder.adapter': kind,
      'rangefinder.operation': operation,
    });
    const started = performance.now();
    let outcome: 'ok' | 'error' | 'unavailable' | 'timeout' | 'refused' | 'cancelled' = 'ok';
    try {
      let next = init;
      if (propagate) {
        const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
        headers.set('traceparent', formatTraceparent(span.context()));
        next = { ...init, headers };
      }
      const response = await telemetry.within(span, () => inner(input, next));
      outcome = outcomeOfStatus(response.status);
      return response;
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      outcome =
        name === 'TimeoutError'
          ? 'timeout'
          : name === 'AbortError'
            ? 'cancelled'
            : name === 'OutboundRefused'
              ? 'refused'
              : 'unavailable';
      throw error;
    } finally {
      const seconds = (performance.now() - started) / 1000;
      const attrs = {
        'rangefinder.adapter': kind,
        'rangefinder.operation': operation,
        'rangefinder.outcome': outcome,
      };
      span.setAttribute('rangefinder.outcome', outcome);
      span.setStatus(outcome === 'ok' ? 'ok' : 'error');
      span.end();
      telemetry.count('rangefinder.adapter.calls', 1, attrs);
      if (outcome !== 'ok') telemetry.count('rangefinder.adapter.errors', 1, attrs);
      telemetry.record('rangefinder.adapter.duration', seconds, attrs);
    }
  };
}

/** A config's `kind` as one of the fixed adapter words; anything else is "other". */
export function adapterKindOf(kind: string | undefined): AdapterKind {
  return (ADAPTER_KINDS as readonly string[]).includes(kind ?? '') ? (kind as AdapterKind) : 'other';
}

/** Where a `traceparent` goes unless the config says otherwise: the one service Rangefinder hands work to. */
export const DEFAULT_PROPAGATE_TO: readonly AdapterKind[] = ['dispatch'];

/**
 * The outbound controls an adapter of `kind` is given: the tenant's own (budget, deny list) with the
 * measuring fetch on top. With no telemetry it is the controls as they were, unchanged.
 */
export function measuredOutbound(
  kind: AdapterKind,
  outbound: OutboundControls | undefined,
  telemetry: Telemetry,
  propagateTo: readonly AdapterKind[],
): OutboundControls | undefined {
  if (!telemetry.enabled) return outbound;
  return {
    fetch: instrumentedFetch(kind, outbound?.fetch ?? fetch, telemetry, propagateTo.includes(kind)),
    wrapAgent: outbound ? (agent) => outbound.wrapAgent(agent) : (agent) => agent,
  };
}

/**
 * The fetch every tenant exporter uses when the platform has no limits object: the deny list and a
 * connection pinned to the address that was checked, with no budget. With limits, use
 * `PlatformLimits.exporterFetchFor`.
 */
export function plainExporterFetch(tenantId: string): typeof fetch {
  return guardedFetch({ key: tenantId, deny: {}, pin: true });
}
