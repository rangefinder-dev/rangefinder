import type { LogSeverity, TelemetryValue } from '@rangefinder-dev/ports';

/**
 * OTLP over HTTP with JSON bodies, written by hand from the OpenTelemetry protocol's JSON mapping
 * (docs/design/telemetry.md). It has never been run against a real collector: the shapes are tested
 * against this file's own expectations and against a fake collector, nothing more.
 *
 * The mapping's rules, as followed here: field names are lowerCamelCase; 64-bit integers and times
 * are decimal strings; trace and span ids are lower case hex (not base64); enums are numbers.
 */

export interface OtlpResource {
  serviceName: string;
  serviceVersion: string;
  instanceId: string;
}

export type Attrs = Record<string, TelemetryValue>;

interface KeyValue {
  key: string;
  value: { stringValue: string } | { intValue: string } | { doubleValue: number } | { boolValue: boolean };
}

export function encodeAttributes(attrs: Attrs): KeyValue[] {
  const out: KeyValue[] = [];
  for (const [key, value] of Object.entries(attrs)) {
    if (typeof value === 'string') out.push({ key, value: { stringValue: value } });
    else if (typeof value === 'boolean') out.push({ key, value: { boolValue: value } });
    else if (Number.isInteger(value)) out.push({ key, value: { intValue: String(value) } });
    else if (Number.isFinite(value)) out.push({ key, value: { doubleValue: value } });
  }
  return out;
}

const SCOPE_NAME = 'rangefinder';

function resourceOf(resource: OtlpResource) {
  return {
    attributes: encodeAttributes({
      'service.name': resource.serviceName,
      'service.version': resource.serviceVersion,
      'service.instance.id': resource.instanceId,
    }),
  };
}

const scopeOf = (resource: OtlpResource) => ({ name: SCOPE_NAME, version: resource.serviceVersion });

/** Unix time in nanoseconds, as the decimal string the JSON mapping wants. */
export function unixNano(ms: number): string {
  return (BigInt(Math.max(0, Math.round(ms * 1000))) * 1000n).toString();
}

// ---- metrics ----

export interface NumberPoint {
  attrs: Attrs;
  value: number;
}
export interface HistogramPoint {
  attrs: Attrs;
  count: number;
  sum: number;
  bucketCounts: number[];
}

export type MetricData =
  | { name: string; unit: string; description: string; kind: 'counter'; points: NumberPoint[] }
  | { name: string; unit: string; description: string; kind: 'gauge'; points: NumberPoint[] }
  | {
      name: string;
      unit: string;
      description: string;
      kind: 'histogram';
      bounds: readonly number[];
      points: HistogramPoint[];
    };

const CUMULATIVE = 2;

export function encodeMetrics(
  resource: OtlpResource,
  metrics: readonly MetricData[],
  startMs: number,
  nowMs: number,
): unknown {
  const start = unixNano(startMs);
  const time = unixNano(nowMs);
  const encoded = metrics.map((metric) => {
    const base = { name: metric.name, description: metric.description, unit: metric.unit };
    if (metric.kind === 'counter') {
      return {
        ...base,
        sum: {
          dataPoints: metric.points.map((point) => ({
            attributes: encodeAttributes(point.attrs),
            startTimeUnixNano: start,
            timeUnixNano: time,
            asInt: String(Math.round(point.value)),
          })),
          aggregationTemporality: CUMULATIVE,
          isMonotonic: true,
        },
      };
    }
    if (metric.kind === 'gauge') {
      return {
        ...base,
        gauge: {
          dataPoints: metric.points.map((point) => ({
            attributes: encodeAttributes(point.attrs),
            timeUnixNano: time,
            asDouble: point.value,
          })),
        },
      };
    }
    return {
      ...base,
      histogram: {
        dataPoints: metric.points.map((point) => ({
          attributes: encodeAttributes(point.attrs),
          startTimeUnixNano: start,
          timeUnixNano: time,
          count: String(point.count),
          sum: point.sum,
          bucketCounts: point.bucketCounts.map(String),
          explicitBounds: [...metric.bounds],
        })),
        aggregationTemporality: CUMULATIVE,
      },
    };
  });
  return {
    resourceMetrics: [
      {
        resource: resourceOf(resource),
        scopeMetrics: [{ scope: scopeOf(resource), metrics: encoded }],
      },
    ],
  };
}

// ---- traces ----

export interface SpanData {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: 'server' | 'client' | 'internal';
  startMs: number;
  endMs: number;
  attrs: Attrs;
  status: 'ok' | 'error';
}

const SPAN_KIND = { internal: 1, server: 2, client: 3 } as const;

export function encodeSpans(resource: OtlpResource, spans: readonly SpanData[]): unknown {
  return {
    resourceSpans: [
      {
        resource: resourceOf(resource),
        scopeSpans: [
          {
            scope: scopeOf(resource),
            spans: spans.map((span) => ({
              traceId: span.traceId,
              spanId: span.spanId,
              ...(span.parentSpanId ? { parentSpanId: span.parentSpanId } : {}),
              name: span.name,
              kind: SPAN_KIND[span.kind],
              startTimeUnixNano: unixNano(span.startMs),
              endTimeUnixNano: unixNano(span.endMs),
              attributes: encodeAttributes(span.attrs),
              status: { code: span.status === 'error' ? 2 : 1 },
            })),
          },
        ],
      },
    ],
  };
}

// ---- logs ----

export interface LogData {
  atMs: number;
  severity: LogSeverity;
  body: string;
  attrs: Attrs;
  traceId?: string;
  spanId?: string;
}

const SEVERITY_NUMBER: Record<LogSeverity, number> = { debug: 5, info: 9, warn: 13, error: 17 };
const SEVERITY_TEXT: Record<LogSeverity, string> = {
  debug: 'DEBUG',
  info: 'INFO',
  warn: 'WARN',
  error: 'ERROR',
};

export function encodeLogs(resource: OtlpResource, logs: readonly LogData[]): unknown {
  return {
    resourceLogs: [
      {
        resource: resourceOf(resource),
        scopeLogs: [
          {
            scope: scopeOf(resource),
            logRecords: logs.map((log) => ({
              timeUnixNano: unixNano(log.atMs),
              observedTimeUnixNano: unixNano(log.atMs),
              severityNumber: SEVERITY_NUMBER[log.severity],
              severityText: SEVERITY_TEXT[log.severity],
              body: { stringValue: log.body },
              attributes: encodeAttributes(log.attrs),
              ...(log.traceId ? { traceId: log.traceId } : {}),
              ...(log.spanId ? { spanId: log.spanId } : {}),
            })),
          },
        ],
      },
    ],
  };
}
