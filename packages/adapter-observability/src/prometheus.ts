import {
  type AlertReading,
  type DashboardReading,
  type MeasureReading,
  type Observability,
  type ObservedAlert,
  type ObservedMeasure,
  type ObservedPoint,
  type ObservedSeries,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { MeasureQueriesSchema, type MeasureQuery, type PrometheusConfig, tokenFromEnv } from './config.js';
import { clean, isoOrNull, QueryRefusedError, type Reader, reader } from './http.js';

/**
 * Prometheus (or a service with its HTTP API) behind the Observability port: three GET requests,
 * `/api/v1/alerts`, `/api/v1/query` and `/api/v1/query_range`, to the one configured address and
 * nowhere else. The only text sent that is not fixed here is a configured query, as a parameter.
 *
 * The request and answer shapes are from memory of the Prometheus HTTP API and have been tried
 * only against stand-ins, never a real Prometheus.
 */

const SYSTEM = 'Prometheus';

const AlertsSchema = z.object({
  status: z.literal('success'),
  data: z.object({
    alerts: z.array(
      z.object({
        labels: z.record(z.string(), z.string()).default({}),
        annotations: z.record(z.string(), z.string()).default({}),
        state: z.string(),
        activeAt: z.string().optional(),
      }),
    ),
  }),
});

const QueryAnswerSchema = z.object({
  status: z.literal('success'),
  data: z.object({ resultType: z.string(), result: z.unknown() }),
});

const SampleSchema = z.tuple([z.number(), z.string()]);
const VectorSchema = z.array(
  z.object({ metric: z.record(z.string(), z.string()).default({}), value: SampleSchema }),
);
const MatrixSchema = z.array(
  z.object({ metric: z.record(z.string(), z.string()).default({}), values: z.array(SampleSchema) }),
);

export interface PrometheusOptions {
  /** The HTTP client. Left out, the platform's. Tests pass a stand-in: no test reaches a network. */
  fetch?: typeof fetch;
  /** The queries in use, where the app's settings override the config's. Left out, the config's. */
  queries?: readonly MeasureQuery[];
}

export class PrometheusObservability implements Observability {
  readonly source = 'prometheus' as const;
  readonly reads = { alerts: true, measures: true, dashboards: false } as const;
  readonly #config: PrometheusConfig;
  readonly #read: Reader;
  readonly #token: string | null;
  readonly #queries: readonly MeasureQuery[];

  constructor(config: PrometheusConfig, token: string | null, options: PrometheusOptions = {}) {
    this.#config = config;
    this.#token = token;
    this.#queries = MeasureQueriesSchema.parse(options.queries ?? config.queries);
    this.#read = reader({
      system: SYSTEM,
      baseUrl: config.baseUrl,
      token,
      timeoutMs: config.timeoutMs,
      fetch: options.fetch ?? fetch,
    });
  }

  static fromEnv(
    config: PrometheusConfig,
    env: Record<string, string | undefined>,
    options: PrometheusOptions = {},
  ): PrometheusObservability {
    const token = config.tokenEnv === undefined ? null : tokenFromEnv(config.tokenEnv, env);
    return new PrometheusObservability(config, token, options);
  }

  async alerts(): Promise<AlertReading> {
    const { data } = await this.#read.get('/api/v1/alerts', {}, AlertsSchema);
    const secrets = this.#token === null ? [] : [this.#token];
    const found: ObservedAlert[] = [];
    for (const one of data.alerts) {
      if (one.state !== 'firing' && one.state !== 'pending') continue;
      found.push({
        source: 'prometheus',
        name: clean(one.labels.alertname, 120, secrets) ?? 'an alert with no name',
        state: one.state,
        severity: clean(one.labels.severity, 40, secrets),
        since: isoOrNull(one.activeAt),
        summary: clean(one.annotations.summary ?? one.annotations.description, 300, secrets),
      });
    }
    // Firing before pending, then the longest active first. The sort is stable, so ties keep the service's order.
    found.sort(
      (a, b) =>
        Number(b.state === 'firing') - Number(a.state === 'firing') ||
        (a.since ?? '9999').localeCompare(b.since ?? '9999'),
    );
    const alerts = found.slice(0, this.#config.maxAlerts);
    return {
      source: 'prometheus',
      readAt: new Date().toISOString(),
      alerts,
      notShown: found.length - alerts.length,
      rules: null,
      notes: [],
    };
  }

  async measures(around: Date, now: Date): Promise<MeasureReading> {
    const notes: string[] = [];
    const measures: ObservedMeasure[] = [];
    const windowMs = this.#config.windowMinutes * 60_000;
    const end = new Date(Math.min(around.getTime() + windowMs, now.getTime()));
    // The span never runs backwards, and a moment in the future is read as now.
    const centre = Math.min(around.getTime(), now.getTime());
    const start = new Date(Math.min(centre - windowMs, end.getTime() - 60_000));
    for (const [index, query] of this.#queries.entries()) {
      try {
        measures.push(
          query.mode === 'instant'
            ? await this.#instant(query, new Date(centre))
            : await this.#range(query, start, end),
        );
      } catch (error) {
        if (error instanceof QueryRefusedError) {
          notes.push(
            `The measure "${query.name}" was refused by Prometheus: its query is wrong or too heavy. Check its text in the settings.`,
          );
          continue;
        }
        if (!(error instanceof PortUnavailableError)) throw error;
        const cause = error.cause instanceof Error ? error.cause.message : 'it could not be read';
        const left = this.#queries.length - index - 1;
        notes.push(
          `The measure "${query.name}" could not be read: ${cause}.${left > 0 ? ` ${left} more were not asked.` : ''}`,
        );
        break;
      }
    }
    return { source: 'prometheus', readAt: new Date().toISOString(), measures, notes };
  }

  async dashboards(): Promise<DashboardReading> {
    return {
      source: 'prometheus',
      readAt: new Date().toISOString(),
      links: [],
      notShown: 0,
      notes: ['Prometheus has no dashboards to link to.'],
    };
  }

  async #range(query: MeasureQuery, start: Date, end: Date): Promise<ObservedMeasure> {
    const seconds = Math.max(1, (end.getTime() - start.getTime()) / 1000);
    // At most about maxPoints points, and never finer than 15 seconds.
    const step = Math.max(15, Math.ceil(seconds / this.#config.maxPoints));
    const answer = await this.#read.get(
      '/api/v1/query_range',
      {
        query: query.query,
        start: String(Math.floor(start.getTime() / 1000)),
        end: String(Math.floor(end.getTime() / 1000)),
        step: `${step}s`,
      },
      QueryAnswerSchema,
      { isQuery: true },
    );
    return this.#measure(query, answer.data, start, end);
  }

  async #instant(query: MeasureQuery, at: Date): Promise<ObservedMeasure> {
    const answer = await this.#read.get(
      '/api/v1/query',
      { query: query.query, time: (at.getTime() / 1000).toFixed(3) },
      QueryAnswerSchema,
      { isQuery: true },
    );
    return this.#measure(query, answer.data, at, at);
  }

  #measure(
    query: MeasureQuery,
    data: { resultType: string; result: unknown },
    from: Date,
    to: Date,
  ): ObservedMeasure {
    const all = this.#series(data);
    const series = all.slice(0, this.#config.maxSeries);
    return {
      source: 'prometheus',
      name: query.name,
      label: query.label,
      unit: query.unit,
      mode: query.mode,
      from: from.toISOString(),
      to: to.toISOString(),
      series,
      seriesNotShown: all.length - series.length,
    };
  }

  #series(data: { resultType: string; result: unknown }): ObservedSeries[] {
    const secrets = this.#token === null ? [] : [this.#token];
    const labelsOf = (metric: Record<string, string>): string =>
      Object.entries(metric)
        .filter(([key]) => key !== '__name__')
        .slice(0, 6)
        .map(([key, value]) => `${clean(key, 40, secrets) ?? '?'}=${clean(value, 60, secrets) ?? ''}`)
        .join(', ')
        .slice(0, 200);
    const points = (samples: Array<[number, string]>): ObservedPoint[] =>
      thin(
        samples.flatMap(([at, text]) => {
          const value = Number(text);
          return Number.isFinite(at) && Number.isFinite(value)
            ? [{ at: new Date(at * 1000).toISOString(), value }]
            : [];
        }),
        this.#config.maxPoints,
      );
    if (data.resultType === 'matrix') {
      const parsed = MatrixSchema.safeParse(data.result);
      if (!parsed.success) throw shapeProblem();
      return parsed.data.map((one) => ({ labels: labelsOf(one.metric), points: points(one.values) }));
    }
    if (data.resultType === 'vector') {
      const parsed = VectorSchema.safeParse(data.result);
      if (!parsed.success) throw shapeProblem();
      return parsed.data.map((one) => ({ labels: labelsOf(one.metric), points: points([one.value]) }));
    }
    if (data.resultType === 'scalar') {
      const parsed = SampleSchema.safeParse(data.result);
      if (!parsed.success) throw shapeProblem();
      return [{ labels: '', points: points([parsed.data]) }];
    }
    throw new PortUnavailableError(
      'observability',
      new Error(`${SYSTEM} answered with a kind of result this adapter does not read`),
    );
  }
}

const shapeProblem = (): PortUnavailableError =>
  new PortUnavailableError(
    'observability',
    new Error(
      `${SYSTEM} answered in a shape this adapter does not understand: the result was not as its type says`,
    ),
  );

/** At most `max` of the points, evenly spread, always keeping the first and the last. */
function thin<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(items[Math.round((i * (items.length - 1)) / (max - 1))] as T);
  return out;
}
