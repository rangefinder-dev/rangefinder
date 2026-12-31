import { z } from 'zod';
import { tenantEndpointProblem } from './tenant-exporter.js';

/**
 * What the tenant's audit log needs from the config and from the platform: how long rows are kept,
 * where they may be sent, and the one list of actions across the tenant's own log and the platform's
 * (docs/audit-log.md). The rows themselves, the chain and the catalog of tenant actions are in the
 * store package.
 */

/** The fewest days rows are kept. Anything shorter is not an audit log. */
export const AUDIT_RETENTION_MIN_DAYS = 7;
/** The most days a setting may ask for, whatever the platform allows. */
export const AUDIT_RETENTION_MAX_DAYS = 3650;
/** How long rows are kept when nothing says otherwise. */
export const AUDIT_RETENTION_DEFAULT_DAYS = 365;

/** The key of the one setting that holds the retention. */
export const AUDIT_RETENTION_KEY = 'auditLog.retentionDays';
/** The key of the one setting that holds where the log is sent. */
export const AUDIT_STREAM_KEY = 'auditLog.stream';

/**
 * The name, in a tenant's vault, of the secret that signs what is sent to a webhook. Fixed, so that
 * the setting names no secret and no other secret can stand in: the vault's `audit-stream` purpose is
 * for this alone.
 */
export const AUDIT_STREAM_SECRET = 'AUDIT_STREAM_SECRET';

export const RetentionDaysSchema = z
  .number()
  .int()
  .min(AUDIT_RETENTION_MIN_DAYS)
  .max(AUDIT_RETENTION_MAX_DAYS);

/**
 * Where the audit log is sent besides being kept: a signed webhook, which posts a JSON body of new
 * rows to an https address (a SIEM's collector). `kind` is there so that another kind can be added.
 * The telemetry exporters are not one: they remove addresses and names by design (docs/design/audit-log.md).
 */
export const AuditStreamSchema = z
  .strictObject({
    enabled: z.boolean(),
    kind: z.literal('webhook'),
    /** The webhook's address: https, a host name, no sign-in, query or fragment. */
    url: z.string().min(1).max(500),
  })
  .superRefine((value, ctx) => {
    const problem = tenantEndpointProblem(value.url);
    if (problem) ctx.addIssue({ code: 'custom', path: ['url'], message: problem });
  });
export type AuditStream = z.infer<typeof AuditStreamSchema>;

/** The `auditLog` section of the config. Both parts are tier 2 settings. */
export const AuditLogConfigSchema = z.strictObject({
  /** Days rows are kept. Left out: the platform's default (365 where there is none). */
  retentionDays: RetentionDaysSchema.optional(),
  /** Where rows are sent as well. Left out: nowhere. */
  stream: AuditStreamSchema.nullable().optional(),
});
export type AuditLogConfig = z.infer<typeof AuditLogConfigSchema>;

/**
 * What the platform lets a tenant do with its audit log: the default and the longest retention, and
 * whether a tenant may send its log to a destination of its own, and to which hosts. Set in the
 * platform file's `limits` section. A single config file (one tenant, "default") has no platform and
 * is held to nothing of this beyond the fixed bounds.
 */
export interface AuditLogTerms {
  defaultRetentionDays: number;
  maxRetentionDays: number;
  streamAllowed: boolean;
  /** Lower case host names a destination may be at; empty means any public host. */
  allowedHosts: readonly string[];
}

/** One config file: its operator is the admin, so a destination may be set. */
export const SINGLE_TENANT_AUDIT_TERMS: AuditLogTerms = {
  defaultRetentionDays: AUDIT_RETENTION_DEFAULT_DAYS,
  maxRetentionDays: AUDIT_RETENTION_MAX_DAYS,
  streamAllowed: true,
  allowedHosts: [],
};

/** A shared server whose platform file says nothing: kept a year, and no destination of a tenant's own. */
export const SHARED_AUDIT_TERMS: AuditLogTerms = {
  ...SINGLE_TENANT_AUDIT_TERMS,
  streamAllowed: false,
};

/** What is in force for one tenant: the retention (the setting held to the platform), and where the log goes. */
export interface AuditLogPolicy {
  /** Days rows are kept, as applied now. */
  retentionDays: number;
  /** What the setting says, or null where it says nothing. */
  setDays: number | null;
  defaultDays: number;
  /** The longest the platform allows. */
  maxDays: number;
  /** Set when the setting asks for more than the platform allows: the platform's number is the one applied. */
  cappedByPlatform: boolean;
  stream: AuditStream | null;
  streamAllowed: boolean;
  allowedHosts: readonly string[];
}

export function auditPolicyOf(
  config: { auditLog?: AuditLogConfig | undefined },
  terms: AuditLogTerms,
): AuditLogPolicy {
  const setDays = config.auditLog?.retentionDays ?? null;
  const wanted = setDays ?? terms.defaultRetentionDays;
  const retentionDays = Math.max(AUDIT_RETENTION_MIN_DAYS, Math.min(wanted, terms.maxRetentionDays));
  return {
    retentionDays,
    setDays,
    defaultDays: terms.defaultRetentionDays,
    maxDays: terms.maxRetentionDays,
    cappedByPlatform: wanted > terms.maxRetentionDays,
    stream: config.auditLog?.stream ?? null,
    streamAllowed: terms.streamAllowed,
    allowedHosts: terms.allowedHosts,
  };
}

/** Why a retention is more than the platform allows, as a sentence for a refusal; null when it is allowed. */
export function retentionProblem(days: number, terms: AuditLogTerms): string | null {
  return days > terms.maxRetentionDays
    ? `is more than the platform allows: at most ${terms.maxRetentionDays} days`
    : null;
}

/** Why a destination is not allowed here, as a sentence for a refusal; null when it is. */
export function streamProblem(stream: AuditStream | null, terms: AuditLogTerms): string | null {
  if (stream === null || !stream.enabled) return null;
  if (!terms.streamAllowed)
    return 'is not allowed: the platform does not let a tenant send its audit log elsewhere';
  if (terms.allowedHosts.length > 0) {
    let host = '';
    try {
      host = new URL(stream.url).hostname.toLowerCase();
    } catch {
      return 'is not an address';
    }
    if (!terms.allowedHosts.includes(host)) return 'is not at a host the platform allows';
  }
  return null;
}

/** Why a destination is or is not sending, in fixed words (what the page says). */
export const AUDIT_STREAM_STATES = [
  /** Rows are being sent, or there is nothing new to send. */
  'sending',
  'off',
  'not-allowed',
  'host-not-allowed',
  /** The signing key is not in the vault for its purpose. Nothing is sent. */
  'no-secret',
  /** The last attempt and its retry both failed. The log keeps what was not sent. */
  'failing',
] as const;
export type AuditStreamState = (typeof AUDIT_STREAM_STATES)[number];
