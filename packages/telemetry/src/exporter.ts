import {
  DURATION_BOUNDS_SECONDS,
  type MetricSpec,
  TELEMETRY_ATTRIBUTES,
  TELEMETRY_LOG_ATTRIBUTES,
  TELEMETRY_METRICS,
  TELEMETRY_SPANS,
  TENANT_ATTRIBUTE,
  type TelemetryAttrs,
} from '@rangefinder-dev/ports';
import {
  type Attrs,
  encodeLogs,
  encodeMetrics,
  encodeSpans,
  type HistogramPoint,
  type LogData,
  type MetricData,
  type NumberPoint,
  type OtlpResource,
  type SpanData,
} from './encode.js';

export type Signal = 'metrics' | 'traces' | 'logs';

/** What the last send came to, in fixed words. Never the collector's own words. */
export type SendOutcome =
  | 'ok'
  | 'partial'
  | 'rejected'
  | 'server-error'
  | 'unreachable'
  | 'timeout'
  | 'refused'
  | 'not-sent';

export interface ExporterLimits {
  /** Spans and logs held while waiting to be sent, each. Past it, the oldest is dropped. */
  maxQueue: number;
  /** Spans or log records in one request. */
  maxBatch: number;
  /** Bytes in one request body. A larger batch is sent in halves. */
  maxPayloadBytes: number;
  /** One request, start to end. */
  timeoutMs: number;
  /** Different attribute combinations held for one metric. A new one past it is dropped. */
  maxSeries: number;
  /** How long `shutdown` may take in all. */
  shutdownMs: number;
}

export const DEFAULT_EXPORTER_LIMITS: ExporterLimits = {
  maxQueue: 2048,
  maxBatch: 256,
  maxPayloadBytes: 512 * 1024,
  timeoutMs: 10_000,
  maxSeries: 2000,
  shutdownMs: 5000,
};

export interface SignalStats {
  sent: number;
  dropped: number;
  failed: number;
}

export interface ExporterStats {
  sent: number;
  dropped: number;
  failed: number;
  /** Attributes (or whole metrics, spans) left out because they were not in the allow-list. */
  attributesDropped: number;
  lastStatus: SendOutcome;
  lastSignal: Signal | null;
  /** ISO 8601, or null before the first send. */
  lastAt: string | null;
  bySignal: Record<Signal, SignalStats>;
}

export interface ExporterOptions {
  endpoint: string;
  /** Already checked header names and values. Never logged. */
  headers: Readonly<Record<string, string>>;
  resource: OtlpResource;
  signals: Readonly<Record<Signal, boolean>>;
  /** 0 to 1, the share of traces sent (by trace id). */
  sampling: number;
  exportIntervalMs: number;
  limits?: Partial<ExporterLimits>;
  fetch: typeof fetch;
  /** Whether the tenant id attribute and the platform-only metrics may go to this exporter. True for the platform's own. */
  platform: boolean;
  now?: () => number;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Called before each export, to bring gauges up to date. */
  collect?: () => void;
  /** Called after each export with the counters. */
  onStats?: (stats: ExporterStats) => void;
}

const FORBIDDEN_HEADERS = new Set([
  'host',
  'content-length',
  'content-type',
  'content-encoding',
  'transfer-encoding',
  'connection',
  'traceparent',
]);

/** Header names and values safe to send. Returns what is wrong, in words that hold no value. */
export function checkHeaders(headers: Readonly<Record<string, string>>): string | null {
  for (const [name, value] of Object.entries(headers)) {
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/.test(name)) return 'a header name is not valid';
    if (FORBIDDEN_HEADERS.has(name.toLowerCase())) return `the header "${name}" cannot be set`;
    if (value.length === 0 || value.length > 4000 || /[\r\n\u0000]/.test(value))
      return `the value of the header "${name}" is not valid`;
  }
  return null;
}

interface Series<T> {
  attrs: Attrs;
  data: T;
}

interface HistogramData {
  count: number;
  sum: number;
  buckets: number[];
}

function emptyStats(): ExporterStats {
  const zero = (): SignalStats => ({ sent: 0, dropped: 0, failed: 0 });
  return {
    sent: 0,
    dropped: 0,
    failed: 0,
    attributesDropped: 0,
    lastStatus: 'not-sent',
    lastSignal: null,
    lastAt: null,
    bySignal: { metrics: zero(), traces: zero(), logs: zero() },
  };
}

const keyOf = (attrs: Attrs): string =>
  JSON.stringify(Object.entries(attrs).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

interface Attempt {
  outcome: SendOutcome;
  rejected: number;
  /** Whether a second try could help (a timeout, a refused connection, a busy collector). */
  retry: boolean;
}

/**
 * One destination for telemetry: an OTLP/JSON endpoint. It keeps metrics aggregated in memory,
 * spans and logs in bounded queues, and sends on a timer. Nothing here blocks the caller or throws
 * into it, and nothing here reads or writes anything but its own memory and one HTTP POST at a time.
 */
export class OtlpExporter {
  readonly #o: ExporterOptions;
  readonly #limits: ExporterLimits;
  readonly #now: () => number;
  readonly #random: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #startedAt: number;
  readonly #stats = emptyStats();
  readonly #counters = new Map<string, Map<string, Series<number>>>();
  readonly #gauges = new Map<string, Map<string, Series<number>>>();
  readonly #histograms = new Map<string, Map<string, Series<HistogramData>>>();
  #spans: SpanData[] = [];
  #logs: LogData[] = [];
  #timer: ReturnType<typeof setInterval> | undefined;
  #flushing: Promise<void> | null = null;
  #closed = false;

  constructor(options: ExporterOptions) {
    this.#o = options;
    this.#limits = { ...DEFAULT_EXPORTER_LIMITS, ...options.limits };
    this.#now = options.now ?? Date.now;
    this.#random = options.random ?? Math.random;
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#startedAt = this.#now();
  }

  get signals(): Readonly<Record<Signal, boolean>> {
    return this.#o.signals;
  }

  start(): void {
    if (this.#timer || this.#closed) return;
    this.#timer = setInterval(() => void this.flush(), this.#o.exportIntervalMs);
    this.#timer.unref();
  }

  stats(): ExporterStats {
    return { ...this.#stats, bySignal: structuredClone(this.#stats.bySignal) };
  }

  /** Whether a trace is sampled for this exporter: a fixed share of trace ids, the same for every span of a trace. */
  sampled(traceId: string): boolean {
    const share = this.#o.sampling;
    if (share >= 1) return true;
    if (share <= 0) return false;
    const head = Number.parseInt(traceId.slice(0, 8), 16);
    return Number.isFinite(head) && head / 0x1_0000_0000 < share;
  }

  // ---- what is given to it ----

  /** The attributes that may stay: the metric's own, and the tenant id where this exporter may carry it. */
  #clean(allowed: readonly string[], attrs: TelemetryAttrs | undefined): Attrs {
    const out: Attrs = {};
    if (!attrs) return out;
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined) continue;
      const allowedHere = allowed.includes(key) || (key === TENANT_ATTRIBUTE && this.#o.platform);
      const rule = TELEMETRY_ATTRIBUTES[key];
      if (!allowedHere || !rule) {
        this.#stats.attributesDropped += 1;
        continue;
      }
      const text = typeof value === 'string' ? value : String(value);
      if (rule.kind === 'words') {
        if (rule.values.includes(text)) out[key] = text;
        else {
          this.#stats.attributesDropped += 1;
          out[key] = rule.fallback;
        }
      } else if (rule.pattern.test(text)) out[key] = text;
      else {
        this.#stats.attributesDropped += 1;
        out[key] = rule.fallback;
      }
    }
    return out;
  }

  #spec(name: string, kind: MetricSpec['kind']): MetricSpec | null {
    const spec = (TELEMETRY_METRICS as Record<string, MetricSpec>)[name];
    if (!spec || spec.kind !== kind || (spec.platformOnly && !this.#o.platform)) {
      this.#stats.attributesDropped += 1;
      return null;
    }
    return spec;
  }

  count(name: string, value: number, attrs?: TelemetryAttrs): void {
    try {
      if (this.#closed || !this.#o.signals.metrics || !Number.isFinite(value) || value < 0) return;
      const spec = this.#spec(name, 'counter');
      if (!spec) return;
      const clean = this.#clean(spec.attrs, attrs);
      const series = this.#series(this.#counters, name, clean, () => 0);
      if (series) series.data += value;
    } catch {
      // Telemetry never throws into the caller.
    }
  }

  gauge(name: string, value: number, attrs?: TelemetryAttrs): void {
    try {
      if (this.#closed || !this.#o.signals.metrics || !Number.isFinite(value)) return;
      const spec = this.#spec(name, 'gauge');
      if (!spec) return;
      const clean = this.#clean(spec.attrs, attrs);
      const series = this.#series(this.#gauges, name, clean, () => 0);
      if (series) series.data = value;
    } catch {
      // Telemetry never throws into the caller.
    }
  }

  record(name: string, value: number, attrs?: TelemetryAttrs): void {
    try {
      if (this.#closed || !this.#o.signals.metrics || !Number.isFinite(value) || value < 0) return;
      const spec = this.#spec(name, 'histogram');
      if (!spec) return;
      const clean = this.#clean(spec.attrs, attrs);
      const series = this.#series(this.#histograms, name, clean, () => ({
        count: 0,
        sum: 0,
        buckets: new Array<number>(DURATION_BOUNDS_SECONDS.length + 1).fill(0),
      }));
      if (!series) return;
      series.data.count += 1;
      series.data.sum += value;
      let index = DURATION_BOUNDS_SECONDS.findIndex((bound) => value <= bound);
      if (index < 0) index = DURATION_BOUNDS_SECONDS.length;
      series.data.buckets[index] = (series.data.buckets[index] ?? 0) + 1;
    } catch {
      // Telemetry never throws into the caller.
    }
  }

  #series<T>(
    table: Map<string, Map<string, Series<T>>>,
    name: string,
    attrs: Attrs,
    make: () => T,
  ): Series<T> | null {
    let rows = table.get(name);
    if (!rows) {
      rows = new Map();
      table.set(name, rows);
    }
    const key = keyOf(attrs);
    const found = rows.get(key);
    if (found) return found;
    if (rows.size >= this.#limits.maxSeries) {
      this.#drop('metrics', 1);
      return null;
    }
    const made = { attrs, data: make() };
    rows.set(key, made);
    return made;
  }

  /** An ended span. Left out when traces are off, when the trace is not sampled, or when its name is not in the catalog. */
  span(span: SpanData): void {
    try {
      if (this.#closed || !this.#o.signals.traces || !this.sampled(span.traceId)) return;
      const spec = (TELEMETRY_SPANS as Record<string, { attrs: readonly string[] }>)[span.name];
      if (!spec) {
        this.#stats.attributesDropped += 1;
        return;
      }
      this.#spans.push({ ...span, attrs: this.#clean(spec.attrs, span.attrs) });
      if (this.#spans.length > this.#limits.maxQueue) {
        this.#spans.shift();
        this.#drop('traces', 1);
      }
      if (this.#spans.length >= this.#limits.maxBatch) void this.flush();
    } catch {
      // Telemetry never throws into the caller.
    }
  }

  log(log: LogData): void {
    try {
      if (this.#closed || !this.#o.signals.logs) return;
      this.#logs.push({
        ...log,
        body: log.body.slice(0, 500),
        attrs: this.#clean(TELEMETRY_LOG_ATTRIBUTES, log.attrs),
      });
      if (this.#logs.length > this.#limits.maxQueue) {
        this.#logs.shift();
        this.#drop('logs', 1);
      }
      if (this.#logs.length >= this.#limits.maxBatch) void this.flush();
    } catch {
      // Telemetry never throws into the caller.
    }
  }

  #drop(signal: Signal, n: number): void {
    this.#stats.dropped += n;
    this.#stats.bySignal[signal].dropped += n;
  }

  // ---- sending ----

  /** Sends what is held now. Never rejects. At most one runs at a time: a second call waits for it. */
  flush(deadline?: number): Promise<void> {
    if (this.#flushing) return this.#flushing;
    const run = this.#flushOnce(deadline)
      .catch(() => undefined)
      .finally(() => {
        this.#flushing = null;
      });
    this.#flushing = run;
    return run;
  }

  async #flushOnce(deadline?: number): Promise<void> {
    try {
      this.#o.collect?.();
    } catch {
      // A gauge that could not be read is left as it was.
    }
    if (this.#o.signals.metrics) await this.#sendMetrics(deadline);
    if (this.#o.signals.traces) await this.#drain('traces', deadline);
    if (this.#o.signals.logs) await this.#drain('logs', deadline);
    try {
      this.#o.onStats?.(this.stats());
    } catch {
      // The record of counters failing never stops sending.
    }
  }

  #snapshot(): MetricData[] {
    const out: MetricData[] = [];
    const numbers = (rows: Map<string, Series<number>> | undefined): NumberPoint[] =>
      [...(rows?.values() ?? [])].map((row) => ({ attrs: row.attrs, value: row.data }));
    for (const [name, spec] of Object.entries(TELEMETRY_METRICS) as [string, MetricSpec][]) {
      const head = { name, unit: spec.unit, description: spec.description };
      if (spec.kind === 'counter') {
        const points = numbers(this.#counters.get(name));
        if (points.length > 0) out.push({ ...head, kind: 'counter', points });
      } else if (spec.kind === 'gauge') {
        const points = numbers(this.#gauges.get(name));
        if (points.length > 0) out.push({ ...head, kind: 'gauge', points });
      } else {
        const points: HistogramPoint[] = [...(this.#histograms.get(name)?.values() ?? [])].map((row) => ({
          attrs: row.attrs,
          count: row.data.count,
          sum: row.data.sum,
          bucketCounts: [...row.data.buckets],
        }));
        if (points.length > 0)
          out.push({ ...head, kind: 'histogram', bounds: DURATION_BOUNDS_SECONDS, points });
      }
    }
    return out;
  }

  async #sendMetrics(deadline?: number): Promise<void> {
    const metrics = this.#snapshot();
    if (metrics.length === 0) return;
    const encode = (part: MetricData[]) =>
      encodeMetrics(this.#o.resource, part, this.#startedAt, this.#now());
    await this.#sendParts('metrics', metrics, encode, splitMetrics, pointsOf, deadline);
  }

  async #drain(signal: 'traces' | 'logs', deadline?: number): Promise<void> {
    for (let batches = 0; batches < 20; batches += 1) {
      const queue = signal === 'traces' ? this.#spans : this.#logs;
      if (queue.length === 0) return;
      const take = queue.splice(0, this.#limits.maxBatch);
      const ok =
        signal === 'traces'
          ? await this.#sendParts(
              'traces',
              take as SpanData[],
              (p) => encodeSpans(this.#o.resource, p),
              halves,
              count,
              deadline,
            )
          : await this.#sendParts(
              'logs',
              take as LogData[],
              (p) => encodeLogs(this.#o.resource, p),
              halves,
              count,
              deadline,
            );
      // A collector that is not answering is not asked again at once; what is queued waits (and the oldest goes first when it is full).
      if (!ok) return;
    }
  }

  /** Sends `items` in as many requests as the payload cap needs. True when every one was accepted. */
  async #sendParts<T>(
    signal: Signal,
    items: T[],
    encode: (part: T[]) => unknown,
    split: (part: T[]) => [T[], T[]] | null,
    size: (part: T[]) => number,
    deadline?: number,
  ): Promise<boolean> {
    const body = JSON.stringify(encode(items));
    if (Buffer.byteLength(body) > this.#limits.maxPayloadBytes) {
      const parts = split(items);
      if (!parts) {
        this.#drop(signal, size(items));
        return true;
      }
      const first = await this.#sendParts(signal, parts[0], encode, split, size, deadline);
      const second = await this.#sendParts(signal, parts[1], encode, split, size, deadline);
      return first && second;
    }
    const n = size(items);
    const result = await this.#post(signal, body, deadline);
    this.#stats.lastStatus = result.outcome;
    this.#stats.lastSignal = signal;
    this.#stats.lastAt = new Date(this.#now()).toISOString();
    const bucket = this.#stats.bySignal[signal];
    if (result.outcome === 'ok' || result.outcome === 'partial') {
      const rejected = Math.min(n, result.rejected);
      this.#stats.sent += n - rejected;
      bucket.sent += n - rejected;
      this.#stats.failed += rejected;
      bucket.failed += rejected;
      return true;
    }
    this.#stats.failed += n;
    bucket.failed += n;
    return false;
  }

  async #post(
    signal: Signal,
    body: string,
    deadline: number | undefined,
  ): Promise<{ outcome: SendOutcome; rejected: number }> {
    const url = `${this.#o.endpoint.replace(/\/+$/, '')}/v1/${signal}`;
    let last: Attempt = { outcome: 'unreachable', rejected: 0, retry: false };
    // One try, and one more after a short random wait where a second try could help. Then it is dropped.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const left = deadline === undefined ? Number.POSITIVE_INFINITY : deadline - this.#now();
      if (left <= 0) return { outcome: 'timeout', rejected: 0 };
      last = await this.#once(url, body, Math.min(this.#limits.timeoutMs, left));
      if (!last.retry) break;
      if (attempt === 0) await this.#sleep(100 + Math.floor(this.#random() * 400));
    }
    return last;
  }

  async #once(url: string, body: string, timeoutMs: number): Promise<Attempt> {
    try {
      const response = await this.#o.fetch(url, {
        method: 'POST',
        headers: { ...this.#o.headers, 'content-type': 'application/json' },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      const status = response.status;
      if (status >= 300 && status < 400) {
        await response.body?.cancel().catch(() => undefined);
        return { outcome: 'refused', rejected: 0, retry: false };
      }
      if (status >= 200 && status < 300) {
        const said = await partial(response);
        return { outcome: said.outcome ?? 'ok', rejected: said.rejected ?? 0, retry: false };
      }
      await response.body?.cancel().catch(() => undefined);
      if (status === 429 || status === 502 || status === 503 || status === 504) {
        return { outcome: status === 429 ? 'rejected' : 'server-error', rejected: 0, retry: true };
      }
      return { outcome: status >= 500 ? 'server-error' : 'rejected', rejected: 0, retry: false };
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      if (name === 'TimeoutError' || name === 'AbortError')
        return { outcome: 'timeout', rejected: 0, retry: true };
      if (name === 'OutboundRefused') return { outcome: 'refused', rejected: 0, retry: false };
      return { outcome: 'unreachable', rejected: 0, retry: true };
    }
  }

  /** Stops the timer and sends what is held, within `limits.shutdownMs` in all. Never throws. */
  async shutdown(): Promise<void> {
    if (this.#closed) return;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    const deadline = this.#now() + this.#limits.shutdownMs;
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        this.flush(deadline),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, this.#limits.shutdownMs);
          timer.unref();
        }),
      ]);
      if (timer) clearTimeout(timer);
    } catch {
      // Closing never fails.
    }
    this.#closed = true;
  }
}

const count = <T>(part: T[]): number => part.length;
const pointsOf = (part: MetricData[]): number => part.reduce((sum, metric) => sum + metric.points.length, 0);

function halves<T>(part: T[]): [T[], T[]] | null {
  if (part.length < 2) return null;
  const middle = Math.ceil(part.length / 2);
  return [part.slice(0, middle), part.slice(middle)];
}

function splitMetrics(part: MetricData[]): [MetricData[], MetricData[]] | null {
  if (part.length >= 2) return halves(part);
  const only = part[0];
  if (!only || only.points.length < 2) return null;
  const middle = Math.ceil(only.points.length / 2);
  const cut = (points: unknown[]) => ({ ...only, points }) as MetricData;
  return [[cut(only.points.slice(0, middle))], [cut(only.points.slice(middle))]];
}

/** What a 2xx answer says was not accepted: a count only. The collector's words are never read into anything. */
async function partial(response: Response): Promise<{ outcome?: SendOutcome; rejected?: number }> {
  try {
    const reader = response.body?.getReader();
    if (!reader) return {};
    let text = '';
    const decoder = new TextDecoder();
    while (text.length < 4096) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    await reader.cancel().catch(() => undefined);
    const parsed: unknown = JSON.parse(text);
    const success = (parsed as { partialSuccess?: Record<string, unknown> } | null)?.partialSuccess;
    if (!success || typeof success !== 'object') return {};
    let rejected = 0;
    for (const key of ['rejectedDataPoints', 'rejectedSpans', 'rejectedLogRecords']) {
      const value = Number(success[key]);
      if (Number.isFinite(value) && value > 0) rejected += Math.floor(value);
    }
    return rejected > 0 ? { outcome: 'partial', rejected } : {};
  } catch {
    return {};
  }
}
