import { z } from 'zod';

/**
 * An address: https, no credentials, no query, no fragment. A path is allowed, since a service is
 * often served under one. It is the one address the credential is ever sent to.
 */
const BaseUrlSchema = z.string().transform((value, ctx) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    ctx.addIssue({ code: 'custom', message: 'must be a URL such as https://metrics.example.com' });
    return z.NEVER;
  }
  if (url.protocol !== 'https:') ctx.addIssue({ code: 'custom', message: 'must use https' });
  if (url.username || url.password) ctx.addIssue({ code: 'custom', message: 'must not contain credentials' });
  if (url.search || url.hash) ctx.addIssue({ code: 'custom', message: 'must have no query or fragment' });
  const path = url.pathname.replace(/\/+$/, '');
  if (path !== '' && !/^(?:\/[A-Za-z0-9._~-]+)+$/.test(path)) {
    ctx.addIssue({ code: 'custom', message: 'has a path with characters that are not allowed' });
  }
  return `${url.origin}${path}`;
});

/** A variable NAME. A token does not fit, so a secret pasted here is refused unseen. */
const EnvNameSchema = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be the name of an environment variable, not the secret itself');

/** The most queries an admin may configure, the longest one, and the longest label. */
export const MAX_QUERIES = 12;
export const MAX_QUERY_CHARS = 500;
export const MAX_LABEL_CHARS = 100;

/** A control or format character (one that can reorder or hide what is read), or a line or paragraph separator. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/** Plain text of one line. */
const CONTROL = HIDDEN;
/** Plain text where a line end and a tab are allowed (a query may be written over several lines). */
const hiddenInQuery = (text: string): boolean => HIDDEN.test(text.replace(/[\n\t]/g, ' '));

/**
 * One measure: a name, words for it, and the query the admin wrote. The query is sent as written,
 * as the one parameter of a read-only request. Nothing is ever added to it or taken from a ticket,
 * a page or a model: to look at another service or another time, an admin writes another query.
 */
export const MeasureQuerySchema = z.strictObject({
  /** An identifier for the measure: lowercase letters, digits and hyphens. */
  name: z
    .string()
    .regex(
      /^[a-z][a-z0-9-]{0,39}$/,
      'must be lowercase letters, digits and hyphens, such as checkout-errors',
    ),
  /** What the person reading sees, such as "Checkout error rate". */
  label: z
    .string()
    .trim()
    .min(1)
    .max(MAX_LABEL_CHARS)
    .refine((text) => !CONTROL.test(text), 'must be plain text'),
  /** The query, in the service's own language (PromQL), at most 500 characters. */
  query: z
    .string()
    .trim()
    .min(1)
    .max(MAX_QUERY_CHARS)
    .refine((text) => !hiddenInQuery(text), 'must be plain text with no control characters'),
  /** A unit to show after a value, such as "req/s" or "ms". Left out, none. */
  unit: z
    .string()
    .trim()
    .min(1)
    .max(20)
    .refine((text) => !CONTROL.test(text), 'must be plain text')
    .nullable()
    .default(null),
  /** "range": the span around the moment, as a short series. "instant": one value at the moment. */
  mode: z.enum(['range', 'instant']).default('range'),
});
export type MeasureQuery = z.infer<typeof MeasureQuerySchema>;

export const MeasureQueriesSchema = z
  .array(MeasureQuerySchema)
  .max(MAX_QUERIES, `at most ${MAX_QUERIES} queries`)
  .superRefine((queries, ctx) => {
    const seen = new Set<string>();
    for (const [index, one] of queries.entries()) {
      if (seen.has(one.name)) {
        ctx.addIssue({ code: 'custom', path: [index, 'name'], message: `${one.name} is used twice` });
      }
      seen.add(one.name);
    }
  });

/** Prometheus (or anything that speaks its HTTP API, such as Thanos or Mimir), read with its HTTP API. */
export const PrometheusConfigSchema = z.strictObject({
  kind: z.literal('prometheus'),
  /** The server's address, with its path if it is served under one. */
  baseUrl: BaseUrlSchema,
  /** The NAME of the variable that holds a bearer token. Left out, no credential is sent. */
  tokenEnv: EnvNameSchema.optional(),
  /** The measures. Also a setting of the app (`observability.queries`), which overrides this list. */
  queries: MeasureQueriesSchema.default([]),
  /** How long one request may take. */
  timeoutMs: z.number().int().min(1).max(30_000).default(8_000),
  /** The most series listed for one query. */
  maxSeries: z.number().int().min(1).max(10).default(3),
  /** The most points kept of one series. */
  maxPoints: z.number().int().min(2).max(200).default(30),
  /** The most alerts listed. */
  maxAlerts: z.number().int().min(1).max(50).default(20),
  /** Minutes before and after the moment that a range query covers. */
  windowMinutes: z.number().int().min(5).max(360).default(30),
});
export type PrometheusConfig = z.infer<typeof PrometheusConfigSchema>;

/** Grafana, read with its HTTP API: alert rules and what is firing, and links to dashboards. */
export const GrafanaConfigSchema = z.strictObject({
  kind: z.literal('grafana'),
  baseUrl: BaseUrlSchema,
  /** The NAME of the variable that holds a service account token (Viewer is enough). */
  tokenEnv: EnvNameSchema,
  timeoutMs: z.number().int().min(1).max(30_000).default(8_000),
  maxAlerts: z.number().int().min(1).max(50).default(20),
  /** The most dashboards linked. */
  maxDashboards: z.number().int().min(1).max(20).default(5),
  /** Only dashboards with this tag are linked. Left out, any. */
  dashboardTag: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9 ._:-]{0,49}$/, 'must be a plain tag name')
    .nullable()
    .default(null),
});
export type GrafanaConfig = z.infer<typeof GrafanaConfigSchema>;

/** The setting is wrong, not the service. The message names the variable and never its value. */
export class ObservabilityConfigError extends Error {
  constructor(
    message: string,
    readonly setting: string,
  ) {
    super(message);
    this.name = 'ObservabilityConfigError';
  }
}

/** The token from the variable the config names. A secret store often adds a newline: it is trimmed. */
export function tokenFromEnv(
  name: string,
  env: Record<string, string | undefined>,
  setting = 'tokenEnv',
): string {
  const value = env[name]?.trim();
  if (!value) throw new ObservabilityConfigError(`The environment variable ${name} is not set.`, setting);
  if (!/^[\x21-\x7e]{1,4000}$/.test(value)) {
    throw new ObservabilityConfigError(
      `The environment variable ${name} does not hold a token: it is one line of plain characters with no spaces.`,
      setting,
    );
  }
  return value;
}
