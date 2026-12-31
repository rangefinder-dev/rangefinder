import {
  PlatformAuditResponseSchema,
  PlatformDataKeyRotationResponseSchema,
  PlatformHealthResponseSchema,
  PlatformMeSchema,
  PlatformTelemetryResponseSchema,
  PlatformTenantSchema,
  PlatformTenantsResponseSchema,
  PlatformTenantUsageAnswerSchema,
  PlatformUsageResponseSchema,
} from '@rangefinder-dev/core/model';
import { z } from 'zod';

/** A call to the platform API that did not work. `reason` is the server's own plain words, where it gave some. */
export class PlatformError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly reason: string | null = null,
    readonly problems: readonly { path: string; message: string }[] = [],
    /** True when the server signs platform admins in itself, and says that this is what is needed. */
    readonly signIn = false,
  ) {
    super(`Platform request failed: ${status} ${code}`);
    this.name = 'PlatformError';
  }
}

const TenantAnswerSchema = z.object({ tenant: PlatformTenantSchema });
const PurgedSchema = z.object({ id: z.string(), purged: z.literal(true) });
const ExpiredSchema = z.object({ expired: z.array(z.string()) });
const RejectedSchema = z.object({ id: z.string(), rejected: z.literal(true) });

async function call<S extends z.ZodType>(
  path: string,
  schema: S,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'GET',
  body?: unknown,
): Promise<z.infer<S>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: {
        accept: 'application/json',
        ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
      },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
    });
  } catch {
    throw new PlatformError(0, 'network');
  }
  const answer: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const said = (answer ?? {}) as {
      error?: unknown;
      reason?: unknown;
      problems?: unknown;
      signIn?: unknown;
    };
    const problems = z
      .array(z.object({ path: z.string(), message: z.string() }))
      .max(20)
      .safeParse(said.problems);
    throw new PlatformError(
      response.status,
      typeof said.error === 'string' ? said.error : 'unknown',
      typeof said.reason === 'string' ? said.reason.slice(0, 600) : null,
      problems.success ? problems.data : [],
      said.signIn === true,
    );
  }
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw new PlatformError(response.status, 'bad_response');
  return parsed.data;
}

const tenantPath = (id: string) => `/platform-api/tenants/${encodeURIComponent(id)}`;

export const platformApi = {
  me: () => call('/platform-api/me', PlatformMeSchema),
  tenants: async () => (await call('/platform-api/tenants', PlatformTenantsResponseSchema)).tenants,
  health: async () => (await call('/platform-api/health', PlatformHealthResponseSchema)).tenants,
  /** The health of each tenant, the size of the audit log and the notes about the deployment as a whole. */
  healthAll: () => call('/platform-api/health', PlatformHealthResponseSchema),
  /** Removes the sign-ups that waited longer than the deployment allows for approval. */
  expireSignups: () => call('/platform-api/signups/expire', ExpiredSchema, 'POST'),
  audit: async (tenant?: string, action?: string, limit?: number) =>
    (await platformApi.auditPage({ tenant, action, limit })).entries,
  /** One page of the audit log, newest first; `cursor` is the `nextCursor` of the page before. */
  auditPage: async (filter: { tenant?: string; action?: string; limit?: number; cursor?: number } = {}) => {
    const query = [
      filter.tenant ? `tenant=${encodeURIComponent(filter.tenant)}` : '',
      filter.action ? `action=${encodeURIComponent(filter.action)}` : '',
      filter.limit ? `limit=${filter.limit}` : '',
      filter.cursor ? `cursor=${filter.cursor}` : '',
    ].filter(Boolean);
    const page = await call(
      `/platform-api/audit${query.length > 0 ? `?${query.join('&')}` : ''}`,
      PlatformAuditResponseSchema,
    );
    return { entries: page.entries, nextCursor: page.nextCursor ?? null };
  },
  /** Where the whole log (or the part a filter picks) is downloaded from. A link, not a fetch: the browser saves it as it arrives. */
  auditExportUrl: (format: 'csv' | 'json', filter: { tenant?: string; action?: string } = {}) => {
    const query = [
      `format=${format}`,
      filter.tenant ? `tenant=${encodeURIComponent(filter.tenant)}` : '',
      filter.action ? `action=${encodeURIComponent(filter.action)}` : '',
    ].filter(Boolean);
    return `/platform-api/audit/export?${query.join('&')}`;
  },
  tenant: async (id: string) => (await call(tenantPath(id), TenantAnswerSchema)).tenant,
  create: async (body: unknown) =>
    (await call('/platform-api/tenants', TenantAnswerSchema, 'POST', body)).tenant,
  edit: async (id: string, body: unknown) =>
    (await call(tenantPath(id), TenantAnswerSchema, 'PATCH', body)).tenant,
  act: async (id: string, verb: 'suspend' | 'resume' | 'restore') =>
    (await call(`${tenantPath(id)}/${verb}`, TenantAnswerSchema, 'POST')).tenant,
  remove: async (id: string, confirm: string) =>
    (await call(tenantPath(id), TenantAnswerSchema, 'DELETE', { confirm })).tenant,
  approve: async (id: string) => (await call(`${tenantPath(id)}/approve`, TenantAnswerSchema, 'POST')).tenant,
  reject: (id: string) => call(`${tenantPath(id)}/reject`, RejectedSchema, 'POST'),
  purge: (id: string, confirm: string) => call(`${tenantPath(id)}/purge`, PurgedSchema, 'POST', { confirm }),
  /** Changes one tenant's own data key. `confirm` is the tenant's id. With `dryRun`, counts and changes nothing. */
  rotateDataKey: async (id: string, confirm: string, dryRun = false) =>
    (
      await call(
        `${tenantPath(id)}/rotate-key`,
        PlatformDataKeyRotationResponseSchema,
        'POST',
        dryRun ? { confirm, dryRun: true } : { confirm },
      )
    ).rotation,
  /** Where telemetry goes and how sending is going. */
  telemetry: () => call('/platform-api/telemetry', PlatformTelemetryResponseSchema),
  /** The kill switch for one tenant's own exporter: stops it, or lets it go again. */
  setExporterSuspended: (id: string, suspended: boolean) =>
    call(
      `/platform-api/telemetry/exporters/${encodeURIComponent(id)}/suspended`,
      PlatformTelemetryResponseSchema,
      'PUT',
      { suspended },
    ),
  /** What each tenant has used and may use. */
  usage: () => call('/platform-api/usage', PlatformUsageResponseSchema),
  /** Sets a tenant's own limits: a number sets one, null takes it back to the platform's. */
  setLimits: async (
    id: string,
    limits: {
      requestsPerMinute?: number | null;
      outboundPerHour?: number | null;
      modelCallsPerDay?: number | null;
      apiTokens?: number | null;
      scimPeople?: number | null;
    },
  ) => (await call(`${tenantPath(id)}/limits`, PlatformTenantUsageAnswerSchema, 'PUT', limits)).usage,
  signOut: async (): Promise<void> => {
    await fetch('/auth/logout', { method: 'POST', headers: { accept: 'application/json' } });
  },
};

/** Why a call failed, in words a person can act on. */
export function whyFailed(error: unknown): string {
  if (!(error instanceof PlatformError)) return 'That could not be done just now.';
  if (error.reason) return error.reason;
  switch (error.code) {
    case 'network':
      return 'The server could not be reached.';
    case 'unauthenticated':
      return 'You are not signed in.';
    case 'forbidden':
      return 'You are signed in, but you are not a platform admin.';
    case 'rate_limited':
      return 'Too many requests just now. Wait a minute, then try again.';
    case 'cross_site':
      return 'That request came from another site, so it was refused.';
    case 'bad_response':
      return 'The answer could not be read. This page may be older or newer than the server: reload it.';
    default:
      return `The server answered ${error.status} (${error.code}).`;
  }
}

/** Whether this page was served by the platform admin host: only that host's page carries the marker. */
export function onPlatformHost(doc: Document = document): boolean {
  return doc.querySelector('meta[name="rangefinder-surface"]')?.getAttribute('content') === 'platform';
}
