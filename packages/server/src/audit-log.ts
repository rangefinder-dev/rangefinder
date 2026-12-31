import {
  AUDIT_STREAM_SECRET,
  type AuditCatalogEntry,
  type AuditLogPolicy,
  type AuditStream,
  type AuditStreamState,
  auditCatalog,
  csvCell,
  isAdmin,
  type Live,
  streamProblem,
} from '@rangefinder-dev/compose';
import type { User } from '@rangefinder-dev/core';
import { currentTenantId } from '@rangefinder-dev/ports';
import {
  AUDIT_ACTION_NAMES,
  type AuditChainStatus,
  type AuditLogQuery,
  type AuditLogRow,
  type AuditLogStats,
  MAX_AUDIT_PAGE,
  type Store,
  StoreError,
} from '@rangefinder-dev/store';
import { SettingsRequestError } from './settings.js';

/**
 * The audit log as the app serves it (docs/audit-log.md): a page at a time, exported, checked, and
 * sent on. Admin only. The rows are written elsewhere (the store writes them in the same step as the
 * change); nothing here changes one, and nothing here can read a setting's value or a secret.
 */

/** A row as the API gives it. The tenant is the one asked, so that an export is self-describing. */
export interface AuditLogEntryView {
  id: number;
  at: string;
  action: string;
  by: { name: string; email: string };
  target: string | null;
  detail: Record<string, string | number | boolean>;
  /** The hash that chains this row to the one before. Null for a row older than the chain. */
  hash: string | null;
  prevHash: string | null;
  tenant: string;
}

export interface AuditLogResponse {
  /** False where the deployment has no store: there is then no log, and the page says so. */
  kept: boolean;
  tenant: string;
  entries: AuditLogEntryView[];
  /** The `cursor` that asks for the page after this one, or null at the end. */
  nextCursor: number | null;
}

export interface AuditStreamView {
  /** The setting as it is, or null. Holds an address; the person who can read it is the one who set it. */
  setting: AuditStream | null;
  state: AuditStreamState;
  /** Whether the platform lets this tenant send its log elsewhere, and the hosts it allows (empty: any public host). */
  allowedByPlatform: boolean;
  allowedHosts: string[];
  /** The vault secret that signs what is sent, and whether it is there for its purpose. */
  secret: { name: string; set: boolean };
  /** The number of the last row sent, and how many rows wait. Null before the first. */
  lastSentId: number | null;
  behind: number;
  lastSentAt: string | null;
  /** The last failure in fixed words, or null. Never the address, the key or what the destination said. */
  lastFailure: string | null;
}

export interface AuditLogStatusResponse {
  kept: boolean;
  tenant: string;
  stats: AuditLogStats;
  retention: {
    days: number;
    setDays: number | null;
    defaultDays: number;
    maxDays: number;
    cappedByPlatform: boolean;
  };
  stream: AuditStreamView;
  /** The actions a row may have, with what each means. The tenant's own log only. */
  actions: Array<Pick<AuditCatalogEntry, 'action' | 'group' | 'summary' | 'who' | 'target' | 'detail'>>;
}

export interface AuditLogVerifyResponse {
  kept: boolean;
  chain: AuditChainStatus;
}

export const AUDIT_CSV_COLUMNS = [
  'id',
  'at',
  'action',
  'by_name',
  'by_email',
  'target',
  'detail',
  'hash',
  'prev_hash',
  'tenant',
] as const;
export const AUDIT_LOG_CSV_HEADER = `${AUDIT_CSV_COLUMNS.join(',')}\r\n`;

const refuse = (status: 400 | 403 | 409 | 503, code: string): SettingsRequestError =>
  new SettingsRequestError(status, code);

function mustBeAdmin(live: Live, user: User): void {
  if (!isAdmin(live.file, user)) throw refuse(403, 'not_admin');
}

/** A failure of the store itself is the deployment's, not the caller's: said as such, and without its cause. */
function guarded<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof StoreError) throw refuse(503, 'store_unavailable');
    throw error;
  }
}

/** The store, or null where there is none. */
const storeOf = (live: Live): Store | null => live.store;

export const viewOf = (row: AuditLogRow, tenant: string): AuditLogEntryView => ({
  id: row.id,
  at: row.at,
  action: row.action,
  by: row.by,
  target: row.target,
  detail: row.detail,
  hash: row.hash,
  prevHash: row.prevHash,
  tenant,
});

/** One CSV row, ending in CRLF. The facts are JSON in one cell; a cell a spreadsheet would run as a formula gets an apostrophe. */
export function auditLogCsvRow(entry: AuditLogEntryView): string {
  return `${[
    csvCell(entry.id),
    csvCell(entry.at),
    csvCell(entry.action),
    csvCell(entry.by.name),
    csvCell(entry.by.email),
    csvCell(entry.target),
    csvCell(JSON.stringify(entry.detail)),
    csvCell(entry.hash),
    csvCell(entry.prevHash),
    csvCell(entry.tenant),
  ].join(',')}\r\n`;
}

// --- filters ---

const MAX_EMAIL = 254;
const INT = /^[0-9]{1,15}$/;
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** A date or a time as the ISO time it means (a day alone is the start of that day, UTC), or null. */
function isoOf(text: string, endOfDay: boolean): string | null {
  const given = DAY_ONLY.test(text) ? `${text}T00:00:00.000Z` : text;
  if (!/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(given)) return null;
  const at = Date.parse(given);
  if (!Number.isFinite(at)) return null;
  // `to` as a day alone means up to the end of that day.
  return new Date(endOfDay && DAY_ONLY.test(text) ? at + 86_400_000 : at).toISOString();
}

export interface AuditLogFilter {
  action?: string | undefined;
  person?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  cursor?: string | undefined;
  limit?: string | undefined;
}

/**
 * The filters as the store takes them. Whatever is given and is not valid is refused: dropping a
 * filter would show more than was asked for.
 */
export function queryOf(filter: AuditLogFilter): AuditLogQuery {
  const query: AuditLogQuery = {};
  if (filter.action !== undefined && filter.action !== '') {
    if (!(AUDIT_ACTION_NAMES as readonly string[]).includes(filter.action)) throw refuse(400, 'bad_filter');
    query.action = filter.action;
  }
  if (filter.person !== undefined && filter.person !== '') {
    if (filter.person.length > MAX_EMAIL) throw refuse(400, 'bad_filter');
    query.person = filter.person;
  }
  if (filter.from !== undefined && filter.from !== '') {
    const at = isoOf(filter.from, false);
    if (at === null) throw refuse(400, 'bad_filter');
    query.from = at;
  }
  if (filter.to !== undefined && filter.to !== '') {
    const at = isoOf(filter.to, true);
    if (at === null) throw refuse(400, 'bad_filter');
    query.to = at;
  }
  if (filter.cursor !== undefined && filter.cursor !== '') {
    if (!INT.test(filter.cursor)) throw refuse(400, 'bad_filter');
    query.before = Number(filter.cursor);
  }
  if (filter.limit !== undefined && filter.limit !== '') {
    if (!INT.test(filter.limit) || Number(filter.limit) < 1) throw refuse(400, 'bad_filter');
    query.limit = Math.min(MAX_AUDIT_PAGE, Number(filter.limit));
  }
  return query;
}

// --- reads ---

export function readAuditLog(live: Live, user: User, filter: AuditLogFilter): AuditLogResponse {
  mustBeAdmin(live, user);
  const tenant = currentTenantId();
  const query = queryOf(filter);
  const store = storeOf(live);
  if (!store) return { kept: false, tenant, entries: [], nextCursor: null };
  const page = guarded(() => store.audit.page(query));
  return {
    kept: true,
    tenant,
    entries: page.rows.map((row) => viewOf(row, tenant)),
    nextCursor: page.nextBefore,
  };
}

export function verifyAuditLog(live: Live, user: User): AuditLogVerifyResponse {
  mustBeAdmin(live, user);
  const store = storeOf(live);
  if (!store) {
    return {
      kept: false,
      chain: {
        ok: true,
        checked: 0,
        unchained: 0,
        headId: null,
        headHash: null,
        anchored: false,
        broken: null,
      },
    };
  }
  return { kept: true, chain: guarded(() => store.audit.verify()) };
}

const EMPTY_STATS: AuditLogStats = {
  rows: 0,
  oldestAt: null,
  newestAt: null,
  headId: null,
  headHash: null,
  anchored: false,
};

export function auditLogStatus(live: Live, user: User, stream: StreamState | null): AuditLogStatusResponse {
  mustBeAdmin(live, user);
  const store = storeOf(live);
  const policy = live.auditLog();
  const stats = store ? guarded(() => store.audit.stats()) : EMPTY_STATS;
  return {
    kept: store !== null,
    tenant: currentTenantId(),
    stats,
    retention: {
      days: policy.retentionDays,
      setDays: policy.setDays,
      defaultDays: policy.defaultDays,
      maxDays: policy.maxDays,
      cappedByPlatform: policy.cappedByPlatform,
    },
    stream: streamView(policy, store, stream),
    actions: auditCatalog()
      .filter((entry) => entry.scope === 'tenant')
      .map(({ action, group, summary, who, target, detail }) => ({
        action,
        group,
        summary,
        who,
        target,
        detail,
      })),
  };
}

/** What a stream has done so far, kept in memory by the service that sends. */
export interface StreamState {
  lastSentAt: string | null;
  lastFailure: string | null;
  /** Set when the platform or the vault stands in the way, so that the page says which. */
  blockedBy: Extract<AuditStreamState, 'not-allowed' | 'host-not-allowed' | 'no-secret'> | null;
  failing: boolean;
}

function streamView(policy: AuditLogPolicy, store: Store | null, state: StreamState | null): AuditStreamView {
  let set = false;
  try {
    set =
      store?.vault.list().some((one) => one.name === AUDIT_STREAM_SECRET && one.purpose === 'audit-stream') ??
      false;
  } catch {
    set = false;
  }
  const stream = policy.stream;
  let lastSentId: number | null = null;
  let behind = 0;
  if (store && stream?.enabled) {
    try {
      lastSentId = store.audit.streamThrough();
      const head = store.audit.stats().headId ?? 0;
      behind = lastSentId === null ? 0 : Math.max(0, head - lastSentId);
    } catch {
      lastSentId = null;
    }
  }
  const problem = streamProblem(stream, {
    defaultRetentionDays: policy.defaultDays,
    maxRetentionDays: policy.maxDays,
    streamAllowed: policy.streamAllowed,
    allowedHosts: policy.allowedHosts,
  });
  let word: AuditStreamState = 'sending';
  if (stream === null || !stream.enabled) word = 'off';
  else if (!policy.streamAllowed) word = 'not-allowed';
  else if (problem !== null) word = 'host-not-allowed';
  else if (!set) word = 'no-secret';
  else if (state?.failing) word = 'failing';
  return {
    setting: stream,
    state: word,
    allowedByPlatform: policy.streamAllowed,
    allowedHosts: [...policy.allowedHosts],
    secret: { name: AUDIT_STREAM_SECRET, set },
    lastSentId,
    behind,
    lastSentAt: state?.lastSentAt ?? null,
    lastFailure: state?.lastFailure ?? null,
  };
}

/**
 * The log as a file, written as it is read: the rows after `after`, oldest first, in pages, so that
 * the server holds one page at a time. `after` is for the next page: the caller loops until it is null.
 */
export function* auditLogRows(
  store: Store,
  query: AuditLogQuery,
  tenant: string,
): Generator<AuditLogEntryView[]> {
  let after = 0;
  for (;;) {
    const rows = guarded(() => store.audit.since({ ...query, after, limit: 500 }));
    if (rows.length === 0) return;
    yield rows.map((row) => viewOf(row, tenant));
    after = (rows[rows.length - 1] as AuditLogRow).id;
    if (rows.length < 500) return;
  }
}

/** Notes that an admin downloaded the log, before the first row is read: the download does not hold its own row. */
export function noteExport(live: Live, user: User, format: 'csv' | 'json'): void {
  mustBeAdmin(live, user);
  const store = storeOf(live);
  if (!store) throw refuse(409, 'no_store');
  guarded(() =>
    store.audit.record({
      action: 'audit-log.exported',
      by: { name: user.name, email: user.email },
      detail: { format },
    }),
  );
}
