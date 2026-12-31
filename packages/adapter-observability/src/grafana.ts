import type {
  AlertReading,
  DashboardLink,
  DashboardReading,
  MeasureReading,
  Observability,
  ObservedAlert,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { type GrafanaConfig, tokenFromEnv } from './config.js';
import { clean, isoOrNull, type Reader, reader } from './http.js';

/**
 * Grafana behind the Observability port: two GET requests, its Prometheus-compatible rules
 * listing (`/api/prometheus/grafana/api/v1/rules`: each alert rule, with its instances and their
 * state) and its dashboard search (`/api/search`), to the one configured address and nowhere else,
 * with a service account token as a bearer. It reads no measure: a dashboard is linked, never
 * fetched or drawn.
 *
 * The request and answer shapes are from memory of Grafana's HTTP API and have been tried only
 * against stand-ins, never a real Grafana.
 */

const SYSTEM = 'Grafana';

const RulesSchema = z.object({
  status: z.literal('success'),
  data: z.object({
    groups: z.array(
      z.object({
        rules: z
          .array(
            z.object({
              name: z.string().optional(),
              type: z.string().optional(),
              alerts: z
                .array(
                  z.object({
                    labels: z.record(z.string(), z.string()).default({}),
                    annotations: z.record(z.string(), z.string()).default({}),
                    state: z.string(),
                    activeAt: z.string().optional(),
                  }),
                )
                .optional(),
              annotations: z.record(z.string(), z.string()).default({}),
            }),
          )
          .default([]),
      }),
    ),
  }),
});

const SearchSchema = z.array(
  z.object({
    uid: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
    title: z.string(),
    type: z.string().optional(),
  }),
);

export interface GrafanaOptions {
  fetch?: typeof fetch;
}

/** What Grafana's own state words come to here, or null for a state that is not one to point out (Normal). */
function stateOf(text: string): ObservedAlert['state'] | null {
  const word = text.toLowerCase().replace(/[^a-z]/g, '');
  if (word === 'alerting' || word === 'firing') return 'firing';
  if (word === 'pending') return 'pending';
  if (word === 'nodata') return 'no-data';
  if (word === 'error') return 'error';
  return null;
}

const ORDER: Record<ObservedAlert['state'], number> = { firing: 0, error: 1, 'no-data': 2, pending: 3 };

export class GrafanaObservability implements Observability {
  readonly source = 'grafana' as const;
  readonly reads = { alerts: true, measures: false, dashboards: true } as const;
  readonly #config: GrafanaConfig;
  readonly #token: string;
  readonly #read: Reader;

  constructor(config: GrafanaConfig, token: string, options: GrafanaOptions = {}) {
    this.#config = config;
    this.#token = token;
    this.#read = reader({
      system: SYSTEM,
      baseUrl: config.baseUrl,
      token,
      timeoutMs: config.timeoutMs,
      fetch: options.fetch ?? fetch,
    });
  }

  static fromEnv(
    config: GrafanaConfig,
    env: Record<string, string | undefined>,
    options: GrafanaOptions = {},
  ): GrafanaObservability {
    return new GrafanaObservability(config, tokenFromEnv(config.tokenEnv, env), options);
  }

  async alerts(): Promise<AlertReading> {
    const { data } = await this.#read.get('/api/prometheus/grafana/api/v1/rules', {}, RulesSchema);
    const secrets = [this.#token];
    const found: ObservedAlert[] = [];
    let rules = 0;
    for (const group of data.groups) {
      for (const rule of group.rules) {
        // Recording rules are not alerts. A rule with no type is read as one, since only alert rules carry instances.
        if (rule.type !== undefined && rule.type !== 'alerting') continue;
        rules += 1;
        for (const instance of rule.alerts ?? []) {
          const state = stateOf(instance.state);
          if (state === null) continue;
          found.push({
            source: 'grafana',
            name: clean(instance.labels.alertname ?? rule.name, 120, secrets) ?? 'an alert with no name',
            state,
            severity: clean(instance.labels.severity, 40, secrets),
            since: isoOrNull(instance.activeAt),
            summary: clean(instance.annotations.summary ?? rule.annotations.summary, 300, secrets),
          });
        }
      }
    }
    found.sort(
      (a, b) => ORDER[a.state] - ORDER[b.state] || (a.since ?? '9999').localeCompare(b.since ?? '9999'),
    );
    const alerts = found.slice(0, this.#config.maxAlerts);
    return {
      source: 'grafana',
      readAt: new Date().toISOString(),
      alerts,
      notShown: found.length - alerts.length,
      rules,
      notes: [],
    };
  }

  async measures(): Promise<MeasureReading> {
    return {
      source: 'grafana',
      readAt: new Date().toISOString(),
      measures: [],
      notes: ['Grafana is read for alerts and dashboard links only: it gives no measures here.'],
    };
  }

  async dashboards(): Promise<DashboardReading> {
    const found = await this.#read.get(
      '/api/search',
      {
        type: 'dash-db',
        // One more than is shown, so that "there are more" can be said.
        limit: String(this.#config.maxDashboards + 1),
        ...(this.#config.dashboardTag === null ? {} : { tag: this.#config.dashboardTag }),
      },
      SearchSchema,
    );
    const links: DashboardLink[] = [];
    for (const one of found) {
      if (one.type !== undefined && one.type !== 'dash-db') continue;
      // Built from the address in the config and the dashboard's id, never from a link the service gives.
      links.push({
        source: 'grafana',
        title: clean(one.title, 120, [this.#token]) ?? 'a dashboard',
        url: `${this.#config.baseUrl}/d/${one.uid}`,
      });
    }
    const shown = links.slice(0, this.#config.maxDashboards);
    return {
      source: 'grafana',
      readAt: new Date().toISOString(),
      links: shown,
      notShown: links.length - shown.length,
      notes: [],
    };
  }
}
