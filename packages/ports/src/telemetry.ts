/**
 * Telemetry: Rangefinder's own metrics, traces and logs, handed to whatever collects them (an
 * OpenTelemetry collector, say). Rangefinder's reading of Jira, GitHub or Confluence is NOT this: that
 * is the other direction (docs/observability.md). The design is docs/design/telemetry.md.
 *
 * The port is small on purpose and everything it takes is closed: a metric or span name must be in
 * the catalog below, and an attribute key must be in `TELEMETRY_ATTRIBUTES`. The exporter drops
 * (and counts) whatever is not, so a ticket key or a name cannot leave by accident.
 *
 * Nothing here ever blocks, and nothing here ever throws into the caller.
 */

export type TelemetryValue = string | number | boolean;
export type TelemetryAttrs = Readonly<Record<string, TelemetryValue | undefined>>;

/** The ids of one place in a trace: 32 and 16 lower case hex characters (W3C Trace Context). */
export interface TraceContext {
  traceId: string;
  spanId: string;
  /** The W3C "sampled" flag. */
  sampled: boolean;
}

export interface TelemetrySpan {
  setAttribute(key: string, value: TelemetryValue): void;
  /** "error" marks the span failed; the default is "ok". The words of an error are never recorded. */
  setStatus(status: 'ok' | 'error'): void;
  end(): void;
  /** This span's ids, to give a child as its parent or to send as a `traceparent`. */
  context(): TraceContext;
}

export type LogSeverity = 'debug' | 'info' | 'warn' | 'error';

export interface Telemetry {
  /** False for the no-op: callers may skip building attributes. */
  readonly enabled: boolean;
  /** Adds to a counter in the catalog. */
  count(name: string, value?: number, attrs?: TelemetryAttrs): void;
  /** Sets a gauge in the catalog. */
  gauge(name: string, value: number, attrs?: TelemetryAttrs): void;
  /** Records one value of a histogram in the catalog. */
  record(name: string, value: number, attrs?: TelemetryAttrs): void;
  /** Starts a span (its name is in the catalog). A child of `parent`, or of the span the running code is in, or a new trace. */
  startSpan(name: string, attrs?: TelemetryAttrs, parent?: TraceContext): TelemetrySpan;
  /** Runs `work` with `span` as the current span, so that spans started inside are its children. */
  within<T>(span: TelemetrySpan, work: () => T): T;
  /** The span the running code is in, if any. */
  current(): TraceContext | undefined;
  /** One structured log record. The body is redacted and bounded before it leaves. */
  log(severity: LogSeverity, body: string, attrs?: TelemetryAttrs): void;
}

const NO_CONTEXT: TraceContext = { traceId: '0'.repeat(32), spanId: '0'.repeat(16), sampled: false };
const NO_SPAN: TelemetrySpan = {
  setAttribute: () => undefined,
  setStatus: () => undefined,
  end: () => undefined,
  context: () => NO_CONTEXT,
};

/** The default: does nothing, costs nothing. */
export const noopTelemetry: Telemetry = {
  enabled: false,
  count: () => undefined,
  gauge: () => undefined,
  record: () => undefined,
  startSpan: () => NO_SPAN,
  within: (_span, work) => work(),
  current: () => undefined,
  log: () => undefined,
};

// ---------------------------------------------------------------------------------------------
// The catalog. Names are stable: a dashboard may be built on them.
// ---------------------------------------------------------------------------------------------

export type MetricKind = 'counter' | 'gauge' | 'histogram';

export interface MetricSpec {
  kind: MetricKind;
  unit: string;
  description: string;
  /** The attribute keys this metric may carry. */
  attrs: readonly string[];
  /** Only on the platform's own exporter: a tenant's exporter never gets it. */
  platformOnly?: boolean;
}

/** Histogram bucket bounds for durations, in seconds. */
export const DURATION_BOUNDS_SECONDS: readonly number[] = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
];

export const TELEMETRY_METRICS = {
  'rangefinder.http.server.requests': {
    kind: 'counter',
    unit: '{request}',
    description: 'HTTP requests answered, by route template and status class.',
    attrs: ['http.request.method', 'http.route', 'http.response.status_class'],
  },
  'rangefinder.http.server.duration': {
    kind: 'histogram',
    unit: 's',
    description: 'How long HTTP requests took, by route template and status class.',
    attrs: ['http.request.method', 'http.route', 'http.response.status_class'],
  },
  'rangefinder.adapter.calls': {
    kind: 'counter',
    unit: '{call}',
    description: 'Calls to a connected system, by adapter kind, operation and outcome.',
    attrs: ['rangefinder.adapter', 'rangefinder.operation', 'rangefinder.outcome'],
  },
  'rangefinder.adapter.errors': {
    kind: 'counter',
    unit: '{call}',
    description: 'Calls to a connected system that did not succeed.',
    attrs: ['rangefinder.adapter', 'rangefinder.operation', 'rangefinder.outcome'],
  },
  'rangefinder.adapter.duration': {
    kind: 'histogram',
    unit: 's',
    description: 'How long calls to a connected system took.',
    attrs: ['rangefinder.adapter', 'rangefinder.operation', 'rangefinder.outcome'],
  },
  'rangefinder.agent.jobs': {
    kind: 'counter',
    unit: '{job}',
    description: 'Agent jobs by kind and what happened to them.',
    attrs: ['rangefinder.job.kind', 'rangefinder.job.event'],
  },
  'rangefinder.agent.jobs.queue_depth': {
    kind: 'gauge',
    unit: '{job}',
    description: 'Agent jobs waiting for a place to run.',
    attrs: [],
  },
  'rangefinder.schedule.runs': {
    kind: 'counter',
    unit: '{run}',
    description: 'Scheduled runs by what they did and how they ended.',
    attrs: ['rangefinder.schedule', 'rangefinder.outcome'],
  },
  'rangefinder.limit.hits': {
    kind: 'counter',
    unit: '{hit}',
    description: 'Requests or calls refused by a rate limit or a quota.',
    attrs: ['rangefinder.limit'],
  },
  'rangefinder.email': {
    kind: 'counter',
    unit: '{email}',
    description: 'System email sent or refused (counts only).',
    attrs: ['rangefinder.email.result'],
  },
  'rangefinder.store.duration': {
    kind: 'histogram',
    unit: 's',
    description: 'How long an operation on the store took.',
    attrs: ['rangefinder.store', 'rangefinder.store.operation', 'rangefinder.outcome'],
  },
  'rangefinder.store.errors': {
    kind: 'counter',
    unit: '{operation}',
    description: 'Store operations that failed.',
    attrs: ['rangefinder.store', 'rangefinder.store.operation'],
  },
  'rangefinder.cache.requests': {
    kind: 'counter',
    unit: '{request}',
    description: 'Cache lookups, by cache and whether they hit.',
    attrs: ['rangefinder.cache', 'rangefinder.cache.result'],
  },
  'rangefinder.telemetry.test': {
    kind: 'counter',
    unit: '{test}',
    description: 'One test value, sent only when an admin runs `rangefinder telemetry test`.',
    attrs: [],
  },
  'rangefinder.tenants': {
    kind: 'gauge',
    unit: '{tenant}',
    description: 'Tenants on this deployment by status (the platform exporter only).',
    attrs: ['rangefinder.tenant.status'],
    platformOnly: true,
  },
  'rangefinder.process.uptime': {
    kind: 'gauge',
    unit: 's',
    description: 'How long the process has been up.',
    attrs: [],
    platformOnly: true,
  },
  'rangefinder.process.heap.used': {
    kind: 'gauge',
    unit: 'By',
    description: 'Heap in use.',
    attrs: [],
    platformOnly: true,
  },
  'rangefinder.process.event_loop.delay': {
    kind: 'gauge',
    unit: 's',
    description: 'The 99th percentile delay of the event loop since the last export.',
    attrs: [],
    platformOnly: true,
  },
} as const satisfies Record<string, MetricSpec>;

export type MetricName = keyof typeof TELEMETRY_METRICS;

export const TELEMETRY_SPANS = {
  'rangefinder.server.request': {
    kind: 'server',
    attrs: ['http.request.method', 'http.route', 'http.response.status_class'],
  },
  'rangefinder.adapter.call': {
    kind: 'client',
    attrs: ['rangefinder.adapter', 'rangefinder.operation', 'rangefinder.outcome'],
  },
  'rangefinder.store.call': {
    kind: 'internal',
    attrs: ['rangefinder.store', 'rangefinder.store.operation', 'rangefinder.outcome'],
  },
  'rangefinder.job.run': { kind: 'internal', attrs: ['rangefinder.job.kind', 'rangefinder.outcome'] },
  'rangefinder.schedule.run': { kind: 'internal', attrs: ['rangefinder.schedule', 'rangefinder.outcome'] },
} as const satisfies Record<string, { kind: 'server' | 'client' | 'internal'; attrs: readonly string[] }>;

export type SpanName = keyof typeof TELEMETRY_SPANS;

/** The attributes a log record may carry, beside the ones the exporter adds itself. */
export const TELEMETRY_LOG_ATTRIBUTES: readonly string[] = ['rangefinder.code', 'error.type'];

/**
 * How one attribute's value is held to a shape. A value that does not fit is replaced by the
 * fallback (and counted), never sent as it was.
 */
export type AttributeRule =
  | { kind: 'words'; values: readonly string[]; fallback: string }
  | { kind: 'pattern'; pattern: RegExp; fallback: string };

export const ADAPTER_KINDS = [
  'jira',
  'jira-server',
  'azure-boards',
  'github',
  'gitlab',
  'bitbucket',
  'azure-repos',
  'confluence',
  'deployments',
  'observability',
  'flags',
  'mailer',
  'dispatch',
  'agent',
  'notifier',
  'identity',
  'telemetry',
  'other',
] as const;
export type AdapterKind = (typeof ADAPTER_KINDS)[number];

export const JOB_KINDS_FOR_TELEMETRY = ['document-check', 'other'] as const;

/**
 * A route template: slashes, letters, digits and ":-_.*" only, never a run of three digits and never a
 * key such as "AB-12" (a path with a real id in it fails). The server builds one from the matched
 * route, never from the raw path; this is the second lock.
 */
const ROUTE_TEMPLATE = /^(?!.*\d{3})(?!.*[A-Z]{2,}-\d)\/[A-Za-z0-9_.:*/-]{0,200}$/;
const TENANT_ID_SHAPE = /^[a-z][a-z0-9-]{0,39}$/;
const CODE_SHAPE = /^[A-Za-z][A-Za-z0-9_.-]{0,59}$/;

export const TELEMETRY_ATTRIBUTES: Readonly<Record<string, AttributeRule>> = {
  'http.request.method': {
    kind: 'words',
    values: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'],
    fallback: 'OTHER',
  },
  'http.route': { kind: 'pattern', pattern: ROUTE_TEMPLATE, fallback: '/other' },
  'http.response.status_class': {
    kind: 'words',
    values: ['1xx', '2xx', '3xx', '4xx', '5xx'],
    fallback: 'other',
  },
  'rangefinder.adapter': { kind: 'words', values: ADAPTER_KINDS, fallback: 'other' },
  'rangefinder.operation': { kind: 'words', values: ['read', 'write', 'other'], fallback: 'other' },
  'rangefinder.outcome': {
    kind: 'words',
    values: ['ok', 'error', 'timeout', 'refused', 'unavailable', 'cancelled', 'rejected', 'skipped'],
    fallback: 'error',
  },
  'rangefinder.job.kind': { kind: 'words', values: JOB_KINDS_FOR_TELEMETRY, fallback: 'other' },
  'rangefinder.job.event': {
    kind: 'words',
    values: ['started', 'finished', 'failed', 'cancelled'],
    fallback: 'failed',
  },
  'rangefinder.schedule': {
    kind: 'words',
    values: ['document-check', 'summary', 'other'],
    fallback: 'other',
  },
  'rangefinder.limit': {
    kind: 'words',
    values: ['rate', 'quota', 'outbound', 'model', 'host'],
    fallback: 'rate',
  },
  'rangefinder.email.result': { kind: 'words', values: ['sent', 'refused'], fallback: 'refused' },
  'rangefinder.store': { kind: 'words', values: ['tenant', 'platform'], fallback: 'tenant' },
  'rangefinder.store.operation': { kind: 'pattern', pattern: /^[a-z][A-Za-z0-9]{0,39}$/, fallback: 'other' },
  'rangefinder.cache': { kind: 'words', values: ['reporting', 'jira', 'other'], fallback: 'other' },
  'rangefinder.cache.result': { kind: 'words', values: ['hit', 'miss'], fallback: 'miss' },
  'rangefinder.tenant.status': {
    kind: 'words',
    values: ['total', 'active', 'suspended', 'pending'],
    fallback: 'total',
  },
  // Only the platform exporter may carry it; a tenant's own exporter has it stripped.
  'rangefinder.tenant.id': { kind: 'pattern', pattern: TENANT_ID_SHAPE, fallback: 'other' },
  'rangefinder.code': { kind: 'pattern', pattern: CODE_SHAPE, fallback: 'other' },
  'error.type': { kind: 'pattern', pattern: CODE_SHAPE, fallback: 'Error' },
};

export const TENANT_ATTRIBUTE = 'rangefinder.tenant.id';

/** A W3C `traceparent`: version 00, trace id, parent id, flags. Null for anything that is not one. */
export function parseTraceparent(header: string | null | undefined): TraceContext | null {
  if (typeof header !== 'string' || header.length !== 55) return null;
  const match = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/.exec(header);
  if (!match) return null;
  const [, traceId, spanId, flags] = match;
  if (traceId === undefined || spanId === undefined || flags === undefined) return null;
  if (/^0+$/.test(traceId) || /^0+$/.test(spanId)) return null;
  return { traceId, spanId, sampled: (Number.parseInt(flags, 16) & 1) === 1 };
}

export function formatTraceparent(context: TraceContext): string {
  return `00-${context.traceId}-${context.spanId}-${context.sampled ? '01' : '00'}`;
}
