/**
 * What is read from a metrics or alerting service, so that "what is it doing now" can sit beside
 * "what changed": the alerts that are firing and a few measures an admin chose, around a moment.
 *
 * Reading only. There is no method here that silences an alert, changes a rule, writes a dashboard
 * or runs anything but a question an admin wrote into the settings. Nothing a ticket or a model says
 * ever becomes a query: the queries are the admin's own words, named, and fixed before anything is
 * read.
 *
 * Everything read is the service's own text and is untrusted: it is shown as data, with its source
 * and the time it was read, and an adapter cleans it of control characters and cuts it before it
 * leaves the adapter. It is never an instruction to anything.
 *
 * Every method rejects with PortUnavailableError('observability') when the service cannot be
 * reached, refuses the credential or answers in a shape not understood. `measures` is gentler: a
 * query the service refuses is a note, and the other queries are still asked.
 */

export type ObservabilitySource = 'prometheus' | 'grafana';

export interface ObservedAlert {
  source: ObservabilitySource;
  /** The alert's name, cleaned and cut. */
  name: string;
  state: 'firing' | 'pending' | 'no-data' | 'error';
  /** The `severity` label where there is one, cleaned and cut. */
  severity: string | null;
  /** When it became active (an ISO time), where the service says. */
  since: string | null;
  /** The `summary` annotation where there is one, cleaned and cut. Text from a service: data only. */
  summary: string | null;
}

export interface AlertReading {
  source: ObservabilitySource;
  /** An ISO time: when this was read. */
  readAt: string;
  /** Firing first, then the others, at most the adapter's cap. */
  alerts: ObservedAlert[];
  /** How many more there were than are listed. */
  notShown: number;
  /** How many alert rules the service has, where it says (Grafana does). Null where it does not. */
  rules: number | null;
  notes: string[];
}

export interface ObservedPoint {
  /** An ISO time. */
  at: string;
  value: number;
}

export interface ObservedSeries {
  /** The labels that tell this series from the others, as `name=value` pairs, cleaned and cut. Empty for a single series. */
  labels: string;
  /** Oldest first, at most the adapter's cap. An instant query gives one. */
  points: ObservedPoint[];
}

export interface ObservedMeasure {
  source: ObservabilitySource;
  /** The admin's own name for the query, as configured. */
  name: string;
  /** The admin's own words for it. */
  label: string;
  unit: string | null;
  mode: 'range' | 'instant';
  /** The span asked for (ISO times). For an instant query both are the one moment. */
  from: string;
  to: string;
  series: ObservedSeries[];
  /** How many more series the query returned than are listed. */
  seriesNotShown: number;
}

export interface MeasureReading {
  source: ObservabilitySource;
  readAt: string;
  measures: ObservedMeasure[];
  /** Why a query gave nothing, in fixed words. Never what the service said. */
  notes: string[];
}

export interface DashboardLink {
  source: ObservabilitySource;
  title: string;
  /** An https link. Shown, never fetched. */
  url: string;
}

export interface DashboardReading {
  source: ObservabilitySource;
  readAt: string;
  links: DashboardLink[];
  notShown: number;
  notes: string[];
}

export interface Observability {
  readonly source: ObservabilitySource;
  /** What this source can read, so that a page can say what it did not look for. */
  readonly reads: { readonly alerts: boolean; readonly measures: boolean; readonly dashboards: boolean };
  /** The alerts that are firing or pending now. */
  alerts(): Promise<AlertReading>;
  /**
   * Each configured query, over the span around `around` (instant queries at `around`). `now` caps
   * the span: nothing after it is asked for.
   */
  measures(around: Date, now: Date): Promise<MeasureReading>;
  /** Links to dashboards, as the service lists them. */
  dashboards(): Promise<DashboardReading>;
}
