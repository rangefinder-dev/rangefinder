import {
  type LogSeverity,
  type MetricSpec,
  TELEMETRY_ATTRIBUTES,
  TELEMETRY_LOG_ATTRIBUTES,
  TELEMETRY_METRICS,
  TELEMETRY_SPANS,
  TENANT_ATTRIBUTE,
  type Telemetry,
  type TelemetryAttrs,
  type TelemetrySpan,
  type TraceContext,
} from '@rangefinder-dev/ports';

export interface FakeEmission {
  signal: 'metric' | 'span' | 'log';
  name: string;
  attrs: Record<string, string | number | boolean>;
  value?: number;
  severity?: LogSeverity;
}

/**
 * A Telemetry that remembers what it was given, and says what the real exporter would have dropped:
 * a name that is not in the catalog, an attribute key that is not allowed for it, a value that does
 * not fit its rule. A test that drives code and finds `violations()` not empty has found a leak.
 */
export class FakeTelemetry implements Telemetry {
  readonly enabled = true;
  readonly emissions: FakeEmission[] = [];
  readonly #problems: string[] = [];
  #n = 0;
  #current: TraceContext | undefined;

  #check(
    kind: 'metric' | 'span' | 'log',
    name: string,
    attrs: TelemetryAttrs | undefined,
    allowed: readonly string[],
  ): void {
    for (const [key, value] of Object.entries(attrs ?? {})) {
      if (value === undefined) continue;
      const rule = TELEMETRY_ATTRIBUTES[key];
      if (!allowed.includes(key) && key !== TENANT_ATTRIBUTE)
        this.#problems.push(`${kind} ${name}: attribute "${key}" is not allowed`);
      else if (!rule) this.#problems.push(`${kind} ${name}: attribute "${key}" has no rule`);
      else if (
        rule.kind === 'words' &&
        !rule.values.includes(String(value)) &&
        String(value) !== rule.fallback
      )
        this.#problems.push(`${kind} ${name}: "${key}" has a value outside its words`);
      else if (rule.kind === 'pattern' && !rule.pattern.test(String(value)))
        this.#problems.push(`${kind} ${name}: "${key}" has a value that does not fit its shape`);
    }
  }

  #metric(kind: MetricSpec['kind'], name: string, value: number, attrs?: TelemetryAttrs): void {
    const spec = (TELEMETRY_METRICS as Record<string, MetricSpec>)[name];
    if (!spec || spec.kind !== kind) {
      this.#problems.push(`metric ${name}: not in the catalog as a ${kind}`);
      return;
    }
    this.#check('metric', name, attrs, spec.attrs);
    this.emissions.push({ signal: 'metric', name, value, attrs: clean(attrs) });
  }

  count(name: string, value = 1, attrs?: TelemetryAttrs): void {
    this.#metric('counter', name, value, attrs);
  }
  gauge(name: string, value: number, attrs?: TelemetryAttrs): void {
    this.#metric('gauge', name, value, attrs);
  }
  record(name: string, value: number, attrs?: TelemetryAttrs): void {
    this.#metric('histogram', name, value, attrs);
  }

  startSpan(name: string, attrs?: TelemetryAttrs, parent?: TraceContext): TelemetrySpan {
    const spec = (TELEMETRY_SPANS as Record<string, { attrs: readonly string[] }>)[name];
    if (!spec) this.#problems.push(`span ${name}: not in the catalog`);
    const base = { ...clean(attrs) };
    this.#n += 1;
    const from = parent ?? this.#current;
    const context: TraceContext = {
      traceId: from?.traceId ?? this.#n.toString(16).padStart(32, '0'),
      spanId: (this.#n + 1000).toString(16).padStart(16, '0'),
      sampled: true,
    };
    const allowed = spec?.attrs ?? [];
    let ended = false;
    return {
      setAttribute: (key, value) => {
        base[key] = value;
      },
      setStatus: () => undefined,
      end: () => {
        if (ended) return;
        ended = true;
        this.#check('span', name, base, allowed);
        this.emissions.push({ signal: 'span', name, attrs: base });
      },
      context: () => context,
    };
  }

  within<T>(span: TelemetrySpan, work: () => T): T {
    const before = this.#current;
    this.#current = span.context();
    try {
      return work();
    } finally {
      this.#current = before;
    }
  }

  current(): TraceContext | undefined {
    return this.#current;
  }

  log(severity: LogSeverity, body: string, attrs?: TelemetryAttrs): void {
    this.#check('log', 'log', attrs, TELEMETRY_LOG_ATTRIBUTES);
    this.emissions.push({ signal: 'log', name: body, severity, attrs: clean(attrs) });
  }

  /** What the real exporter would have dropped or replaced. Empty means every name, key and value was allowed. */
  violations(): string[] {
    return [...this.#problems];
  }

  named(name: string): FakeEmission[] {
    return this.emissions.filter((one) => one.name === name);
  }
}

function clean(attrs: TelemetryAttrs | undefined): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(attrs ?? {})) if (value !== undefined) out[key] = value;
  return out;
}
