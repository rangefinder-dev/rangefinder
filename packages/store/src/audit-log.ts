import { createHash } from 'node:crypto';
import type { Db } from './db.js';
import type { Actor } from './store.js';

/**
 * The audit log: one fixed list of things worth recording (the catalog), one writer (`appendAudit`,
 * the only code that adds a row to the `audit` table), and a hash chain over the rows so that a row
 * changed or taken out afterwards can be found (docs/audit-log.md, docs/design/audit-log.md).
 *
 * What a row may hold is narrow on purpose. It names who, what happened, to which thing (a setting's
 * key, a secret's name, a person's address, a ticket's key) and a few short facts the catalog names.
 * It never holds a secret's value, a setting's value (the settings history keeps those, for admins,
 * apart from this log), or anything a ticket says.
 *
 * To add an action, add one entry to AUDIT_CATALOG and call `store.audit.record` with its name. The
 * catalog is the whole list: a row is refused for an action that is not in it, or for a fact the
 * action does not name.
 */

export type AuditWho = 'person' | 'admin' | 'system';

export interface AuditActionEntry {
  /** `area.what-happened`, lower case. The name a filter, an export and a SIEM rule use. */
  action: string;
  /** Which part of the product it is about, for grouping in the page. */
  group: 'sign-in' | 'people' | 'settings' | 'secrets' | 'work' | 'audit-log' | 'platform';
  /** One plain sentence. */
  summary: string;
  /** Who does it. `system` is Rangefinder itself (a retention prune). */
  who: AuditWho;
  /** What the row's `target` names, or null when it names nothing. */
  target: string | null;
  /** The facts a row of this action may carry: name and meaning. Nothing else is kept. */
  detail: Readonly<Record<string, string>>;
}

export const AUDIT_CATALOG = [
  {
    action: 'session.signed-in',
    group: 'sign-in',
    summary: 'A person signed in and a session began.',
    who: 'person',
    target: null,
    detail: { mfa: 'true when the provider said a second factor was used, false when it said otherwise' },
  },
  {
    action: 'session.signed-out',
    group: 'sign-in',
    summary: 'A person signed out and their session ended.',
    who: 'person',
    target: null,
    detail: {},
  },
  {
    action: 'session.revoked',
    group: 'sign-in',
    summary: 'One or more sessions were ended early, by the person or by an admin.',
    who: 'admin',
    target: 'the address of the person whose sessions ended, where it is one person',
    detail: {
      reason:
        'why: revoked-by-admin, revoked-by-person, signed-out-everywhere, deactivated or tenant-sign-out',
      count: 'how many sessions ended',
    },
  },
  {
    action: 'person.deactivated',
    group: 'people',
    summary: 'An admin refused a person from now on and ended their sessions.',
    who: 'admin',
    target: 'the address of the person',
    detail: { sessionsEnded: 'how many sessions ended with it' },
  },
  {
    action: 'person.reactivated',
    group: 'people',
    summary: 'An admin let a deactivated person sign in again.',
    who: 'admin',
    target: 'the address of the person',
    detail: {},
  },
  {
    action: 'role.changed',
    group: 'people',
    summary: 'A tenant admin saved a change to who the admins are.',
    who: 'admin',
    target: null,
    detail: { admins: 'how many admins there are after the change' },
  },
  {
    action: 'setting.set',
    group: 'settings',
    summary: 'An admin saved a setting. Its value is in the settings history, never in this log.',
    who: 'admin',
    target: "the setting's key",
    detail: {},
  },
  {
    action: 'setting.removed',
    group: 'settings',
    summary: 'An admin put a setting back to the config file value.',
    who: 'admin',
    target: "the setting's key",
    detail: {},
  },
  {
    action: 'tenant-settings.saved',
    group: 'settings',
    summary: "A tenant admin saved the tenant's connections, sign-in, admins or modules.",
    who: 'admin',
    target: null,
    detail: { parts: 'which parts changed, as words' },
  },
  {
    action: 'tenant-settings.reverted',
    group: 'settings',
    summary: 'A tenant admin went back to an earlier saved version of those settings.',
    who: 'admin',
    target: null,
    detail: { parts: 'which parts changed, as words' },
  },
  {
    action: 'secret.set',
    group: 'secrets',
    summary: 'An admin added a secret to the vault. The value is never recorded.',
    who: 'admin',
    target: "the secret's name",
    detail: { purpose: 'what it was said to be for' },
  },
  {
    action: 'secret.replaced',
    group: 'secrets',
    summary: 'An admin replaced a secret in the vault. The value is never recorded.',
    who: 'admin',
    target: "the secret's name",
    detail: { purpose: 'what it was said to be for' },
  },
  {
    action: 'secret.removed',
    group: 'secrets',
    summary: 'An admin deleted a secret from the vault.',
    who: 'admin',
    target: "the secret's name",
    detail: {},
  },
  {
    action: 'connection.set',
    group: 'secrets',
    summary:
      'A person connected an account of their own (their own tracker or GitHub token). The token is never recorded.',
    who: 'person',
    target: 'what the connection is for',
    detail: {},
  },
  {
    action: 'connection.replaced',
    group: 'secrets',
    summary: 'A person replaced an account they had connected.',
    who: 'person',
    target: 'what the connection is for',
    detail: {},
  },
  {
    action: 'connection.removed',
    group: 'secrets',
    summary: 'A person disconnected an account of their own.',
    who: 'person',
    target: 'what the connection is for',
    detail: {},
  },
  {
    action: 'token.created',
    group: 'secrets',
    summary:
      'An admin made an access token (docs/api.md). Its secret is shown once and never recorded; only its public id is.',
    who: 'admin',
    target: "the token's public id",
    detail: {
      label: "the token's label",
      kind: 'api',
      scopes: 'what it may read, as a comma list',
      expiresAt: 'when it stops working',
    },
  },
  {
    action: 'token.first-used',
    group: 'secrets',
    summary: 'An access token was used for the first time.',
    who: 'system',
    target: "the token's public id",
    detail: { label: "the token's label", kind: 'api' },
  },
  {
    action: 'token.revoked',
    group: 'secrets',
    summary: 'An admin revoked an access token.',
    who: 'admin',
    target: "the token's public id",
    detail: { label: "the token's label", kind: 'api' },
  },
  {
    action: 'scim.token-created',
    group: 'secrets',
    summary:
      'An admin made a SCIM token for an identity provider (docs/scim.md). Its secret is shown once and never recorded; only its public id is.',
    who: 'admin',
    target: "the token's public id",
    detail: {
      label: "the token's label",
      kind: 'scim',
      scopes: 'what it may do, as a comma list',
      expiresAt: 'when it stops working',
    },
  },
  {
    action: 'scim.token-revoked',
    group: 'secrets',
    summary: 'An admin revoked a SCIM token.',
    who: 'admin',
    target: "the token's public id",
    detail: { label: "the token's label", kind: 'scim' },
  },
  {
    action: 'scim.user-provisioned',
    group: 'people',
    summary: 'An identity provider added a person over SCIM. The person has no password here.',
    who: 'system',
    target: 'the address of the person',
    detail: {
      token: 'the public id of the SCIM token used',
      active: 'true when the provider sent the person as active',
    },
  },
  {
    action: 'scim.user-deactivated',
    group: 'people',
    summary:
      'An identity provider deactivated a person over SCIM. Their sessions ended at once (person.deactivated is written with it).',
    who: 'system',
    target: 'the address of the person',
    detail: {
      token: 'the public id of the SCIM token used',
      sessionsEnded: 'how many sessions ended with it',
    },
  },
  {
    action: 'scim.user-reactivated',
    group: 'people',
    summary: 'An identity provider let a deactivated person back in over SCIM.',
    who: 'system',
    target: 'the address of the person',
    detail: { token: 'the public id of the SCIM token used' },
  },
  {
    action: 'scim.group-mapped',
    group: 'people',
    summary:
      'An identity provider added, changed or removed a group over SCIM. The role is what the group name maps to now.',
    who: 'system',
    target: "the group's name",
    detail: {
      token: 'the public id of the SCIM token used',
      role: 'member, viewer, or none where the group name maps to no role',
      members: 'how many people are in the group after the change',
    },
  },
  {
    action: 'move.made',
    group: 'work',
    summary:
      "A signed-in person moved a ticket with their own account. Only the ticket's key and the stage are kept, never what it says.",
    who: 'person',
    target: "the ticket's key",
    detail: { to: 'the stage it was moved to' },
  },
  {
    action: 'audit-log.exported',
    group: 'audit-log',
    summary: 'An admin downloaded the audit log.',
    who: 'admin',
    target: null,
    detail: { format: 'csv or json' },
  },
  {
    action: 'audit-log.pruned',
    group: 'audit-log',
    summary: 'Rows older than the retention were removed. The chain still verifies from what is kept.',
    who: 'system',
    target: null,
    detail: { removed: 'how many rows were removed', days: 'the retention in days that was applied' },
  },
] as const satisfies readonly AuditActionEntry[];

export type AuditActionName = (typeof AUDIT_CATALOG)[number]['action'];

const CATALOG: ReadonlyMap<string, AuditActionEntry> = new Map(
  AUDIT_CATALOG.map((entry) => [entry.action, entry]),
);
export const AUDIT_ACTION_NAMES: readonly AuditActionName[] = AUDIT_CATALOG.map((entry) => entry.action);

/** The catalog entry for an action name, or undefined. A Map, so that no inherited name is ever one. */
export const auditActionOf = (action: unknown): AuditActionEntry | undefined =>
  typeof action === 'string' ? CATALOG.get(action) : undefined;

/** Who is shown for a row Rangefinder itself wrote. */
export const AUDIT_SYSTEM_ACTOR: Actor = { name: 'Rangefinder', email: 'system' };

export type AuditDetailValue = string | number | boolean;

export interface AuditEventInput {
  action: AuditActionName;
  /** Who did it, as the identity provider named them. */
  by: Actor;
  /** What it was done to: see the catalog entry. Short plain text. */
  target?: string | null;
  /** The facts the catalog entry names, and no others. */
  detail?: Readonly<Record<string, AuditDetailValue>>;
}

/** One row of the log, as read. Never holds a setting's value or a secret. */
export interface AuditLogRow {
  id: number;
  /** ISO 8601, UTC. */
  at: string;
  /** The action's name; for a row older than the catalog, the name it would have had. */
  action: string;
  by: Actor;
  target: string | null;
  detail: Record<string, AuditDetailValue>;
  /** The hash of this row's content and the one before it. Null for a row older than the chain. */
  hash: string | null;
  /** The previous row's hash. Null at the start of the chain. */
  prevHash: string | null;
}

export const MAX_AUDIT_TARGET_CHARS = 200;
export const MAX_AUDIT_DETAIL_KEYS = 10;
export const MAX_AUDIT_DETAIL_CHARS = 200;
export const MAX_AUDIT_PAGE = 200;
export const DEFAULT_AUDIT_PAGE = 50;

/** Plain, one line, bounded: a new line would break a CSV row and a log line alike. */
const plain = (value: string, max: number): string => {
  const flat = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};

/** What an event may carry is checked against its catalog entry; a refusal says which part, never the value. */
export class AuditEventError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuditEventError';
  }
}

export interface CheckedEvent {
  action: AuditActionName;
  target: string | null;
  detail: Record<string, AuditDetailValue>;
  entry: AuditActionEntry;
}

export function checkEvent(input: AuditEventInput): CheckedEvent {
  const entry = auditActionOf(input.action);
  if (!entry) throw new AuditEventError('That is not an action in the audit catalog.');
  const detail: Record<string, AuditDetailValue> = {};
  const given = Object.entries(input.detail ?? {});
  if (given.length > MAX_AUDIT_DETAIL_KEYS) throw new AuditEventError('Too many facts for one audit row.');
  for (const [key, value] of given.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!Object.hasOwn(entry.detail, key)) {
      throw new AuditEventError(
        `The action ${entry.action} does not name a fact called "${key.slice(0, 40)}".`,
      );
    }
    if (typeof value === 'string') detail[key] = plain(value, MAX_AUDIT_DETAIL_CHARS);
    else if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      detail[key] = value;
    } else throw new AuditEventError('A fact of an audit row must be a short text, a number or a yes or no.');
  }
  const target =
    input.target === undefined || input.target === null ? null : plain(input.target, MAX_AUDIT_TARGET_CHARS);
  return { action: entry.action as AuditActionName, target: target === '' ? null : target, detail, entry };
}

/** What the rows written before the catalog existed (settings, secrets and connections) are called. */
const LEGACY_ACTION: Readonly<Record<string, string>> = {
  'setting:set': 'setting.set',
  'setting:remove': 'setting.removed',
  'secret:set': 'secret.set',
  'secret:replace': 'secret.replaced',
  'secret:delete': 'secret.removed',
  'connection:set': 'connection.set',
  'connection:replace': 'connection.replaced',
  'connection:delete': 'connection.removed',
};
export const legacyActionOf = (kind: string, action: string): string =>
  LEGACY_ACTION[`${kind}:${action}`] ?? 'setting.set';
const LEGACY_PAIRS: ReadonlyMap<string, readonly [string, string]> = new Map(
  Object.entries(LEGACY_ACTION).map(([pair, name]) => [name, pair.split(':') as [string, string]]),
);

const text = (value: unknown, max: number): string => String(value ?? '').slice(0, max);

/** The hash of a row: its content and the one before it. The id is left out on purpose (see the design). */
export function hashOf(
  prevHash: string | null,
  row: {
    at: string;
    name: string;
    email: string;
    kind: string;
    target: string;
    action: string;
    before: string | null;
    after: string | null;
    event: string | null;
    detail: string | null;
  },
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        prevHash ?? '',
        row.at,
        row.name,
        row.email,
        row.kind,
        row.target,
        row.action,
        row.before,
        row.after,
        row.event,
        row.detail,
      ]),
    )
    .digest('hex');
}

const META_ANCHOR = 'anchor_hash';
const META_ANCHOR_ID = 'anchor_id';
const META_PRUNE_THROUGH = 'prune_through';
const META_STREAM_THROUGH = 'stream_through';

function metaGet(db: Db, name: string): string | null {
  const row = db.prepare('SELECT value FROM audit_meta WHERE name = ?').get(name);
  return row === undefined ? null : text(row.value, 200);
}
function metaSet(db: Db, name: string, value: string): void {
  db.prepare(
    'INSERT INTO audit_meta (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value',
  ).run(name, value);
}
function metaDelete(db: Db, name: string): void {
  db.prepare('DELETE FROM audit_meta WHERE name = ?').run(name);
}

export interface AuditRowInput {
  at: string;
  by: Actor;
  kind: 'setting' | 'secret' | 'connection' | 'event';
  target: string;
  action: string;
  before: string | null;
  after: string | null;
  /** The catalog name. */
  event: string;
  detail: Record<string, AuditDetailValue>;
}

/**
 * The one writer: adds a row to the log, chained to the one before it. The caller holds the store's
 * write transaction, so two writers cannot both chain to the same row.
 */
export function appendAudit(db: Db, row: AuditRowInput): AuditLogRow {
  const last = db.prepare('SELECT hash FROM audit WHERE hash IS NOT NULL ORDER BY id DESC LIMIT 1').get();
  const prev = last === undefined ? metaGet(db, META_ANCHOR) : text(last.hash, 100);
  const detail = Object.keys(row.detail).length === 0 ? null : JSON.stringify(row.detail);
  const hash = hashOf(prev, {
    at: row.at,
    name: row.by.name,
    email: row.by.email,
    kind: row.kind,
    target: row.target,
    action: row.action,
    before: row.before,
    after: row.after,
    event: row.event,
    detail,
  });
  db.prepare(
    `INSERT INTO audit (at, who_name, who_email, kind, target, action, before, after, event, detail, prev_hash, hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    row.at,
    row.by.name,
    row.by.email,
    row.kind,
    row.target,
    row.action,
    row.before,
    row.after,
    row.event,
    detail,
    prev,
    hash,
  );
  // Read back inside the same transaction: the row as it was kept, with its number.
  return rowOf(db.prepare(`SELECT ${COLUMNS} FROM audit ORDER BY id DESC LIMIT 1`).get() ?? {});
}

function rowOf(row: Record<string, unknown>): AuditLogRow {
  const kind = text(row.kind, 20);
  const event = row.event === null || row.event === undefined ? null : text(row.event, 60);
  let detail: Record<string, AuditDetailValue> = {};
  if (typeof row.detail === 'string') {
    try {
      const parsed: unknown = JSON.parse(row.detail);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed).slice(0, MAX_AUDIT_DETAIL_KEYS)) {
          if (typeof value === 'string') detail[key] = text(value, MAX_AUDIT_DETAIL_CHARS);
          else if (typeof value === 'number' || typeof value === 'boolean') detail[key] = value;
        }
      }
    } catch {
      detail = {};
    }
  }
  // A secret's row says in "after" what it was for, and that is all of it that is shown: never a value.
  if (kind === 'secret' && detail.purpose === undefined && typeof row.after === 'string') {
    detail = { purpose: text(row.after, 40) };
  }
  const target = text(row.target, MAX_AUDIT_TARGET_CHARS);
  return {
    id: Number(row.id),
    at: text(row.at, 40),
    action: event ?? legacyActionOf(kind, text(row.action, 20)),
    by: { name: text(row.who_name, 200), email: text(row.who_email, 254) },
    target: target === '' ? null : target,
    detail,
    hash: row.hash === null || row.hash === undefined ? null : text(row.hash, 100),
    prevHash: row.prev_hash === null || row.prev_hash === undefined ? null : text(row.prev_hash, 100),
  };
}

export interface AuditLogQuery {
  /** One catalog action. */
  action?: string;
  /** A person's address: rows they did, and rows about them. Letter case is ignored. */
  person?: string;
  /** ISO time, inclusive. */
  from?: string;
  /** ISO time, exclusive. */
  to?: string;
  /** Rows with an id lower than this (newest first). */
  before?: number;
  /** Rows with an id higher than this (oldest first). */
  after?: number;
  /** 1 to MAX_AUDIT_PAGE. */
  limit?: number;
}

export interface AuditLogPage {
  rows: AuditLogRow[];
  /** The `before` that asks for the page after this one, or null at the end. */
  nextBefore: number | null;
}

const COLUMNS = 'id, at, who_name, who_email, kind, target, action, after, event, detail, prev_hash, hash';

function whereOf(query: AuditLogQuery): { sql: string; values: (string | number)[] } {
  const where: string[] = [];
  const values: (string | number)[] = [];
  if (query.action !== undefined) {
    const legacy = LEGACY_PAIRS.get(query.action);
    if (legacy) {
      where.push('(event = ? OR (event IS NULL AND kind = ? AND action = ?))');
      values.push(query.action, legacy[0], legacy[1]);
    } else {
      where.push('event = ?');
      values.push(query.action);
    }
  }
  if (query.person !== undefined) {
    const lower = query.person.toLowerCase();
    where.push('(lower(who_email) = ? OR lower(target) = ?)');
    values.push(lower, lower);
  }
  if (query.from !== undefined) {
    where.push('at >= ?');
    values.push(query.from);
  }
  if (query.to !== undefined) {
    where.push('at < ?');
    values.push(query.to);
  }
  if (query.before !== undefined) {
    where.push('id < ?');
    values.push(query.before);
  }
  if (query.after !== undefined) {
    where.push('id > ?');
    values.push(query.after);
  }
  return { sql: where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`, values };
}

const clamp = (value: number | undefined, fallback: number, max: number): number =>
  Math.min(max, Math.max(1, Math.trunc(Number.isFinite(value) ? (value as number) : fallback)));

export const auditLogOn = {
  /** Newest first. */
  page(db: Db, query: AuditLogQuery): AuditLogPage {
    const limit = clamp(query.limit, DEFAULT_AUDIT_PAGE, MAX_AUDIT_PAGE);
    const { sql, values } = whereOf(query);
    const rows = db
      .prepare(`SELECT ${COLUMNS} FROM audit ${sql} ORDER BY id DESC LIMIT ?`)
      .all(...values, limit + 1)
      .map(rowOf);
    const more = rows.length > limit;
    const kept = more ? rows.slice(0, limit) : rows;
    const last = kept[kept.length - 1];
    return { rows: kept, nextBefore: more && last ? last.id : null };
  },

  /** Oldest first, the rows after `query.after`, at most `limit`: a caller walks the log in pages. */
  since(db: Db, query: AuditLogQuery): AuditLogRow[] {
    const limit = clamp(query.limit, 500, 1000);
    const { sql, values } = whereOf(query);
    return db
      .prepare(`SELECT ${COLUMNS} FROM audit ${sql} ORDER BY id ASC LIMIT ?`)
      .all(...values, limit)
      .map(rowOf);
  },

  stats(db: Db): AuditLogStats {
    const found = db
      .prepare('SELECT COUNT(*) AS n, MIN(at) AS oldest, MAX(at) AS newest, MAX(id) AS head FROM audit')
      .get();
    const last = db.prepare('SELECT hash FROM audit WHERE hash IS NOT NULL ORDER BY id DESC LIMIT 1').get();
    return {
      rows: Number(found?.n ?? 0),
      oldestAt: found?.oldest === null || found?.oldest === undefined ? null : text(found.oldest, 40),
      newestAt: found?.newest === null || found?.newest === undefined ? null : text(found.newest, 40),
      headId: found?.head === null || found?.head === undefined ? null : Number(found.head),
      headHash: last === undefined ? null : text(last.hash, 100),
      anchored: metaGet(db, META_ANCHOR) !== null,
    };
  },

  verify(db: Db): AuditChainStatus {
    const anchor = metaGet(db, META_ANCHOR);
    let expected: string | null = anchor;
    let started = false;
    let checked = 0;
    let unchained = 0;
    let after = 0;
    let headId: number | null = null;
    let headHash: string | null = null;
    for (;;) {
      const rows = db
        .prepare(
          `SELECT id, at, who_name, who_email, kind, target, action, before, after, event, detail, prev_hash, hash
           FROM audit WHERE id > ? ORDER BY id ASC LIMIT 500`,
        )
        .all(after);
      if (rows.length === 0) break;
      for (const row of rows) {
        const id = Number(row.id);
        after = id;
        const fail = (reason: AuditChainBreak['reason']): AuditChainStatus => ({
          ok: false,
          checked,
          unchained,
          headId,
          headHash,
          anchored: anchor !== null,
          broken: { id, reason },
        });
        if (row.hash === null || row.hash === undefined) {
          // A row from before the chain began is expected only before the chain's first row.
          if (started) return fail('hash-missing');
          unchained += 1;
          continue;
        }
        const stored = text(row.hash, 100);
        const prev = row.prev_hash === null || row.prev_hash === undefined ? null : text(row.prev_hash, 100);
        if (!started) {
          started = true;
          if (prev !== expected) return fail('start-mismatch');
        } else if (prev !== expected) return fail('link-broken');
        const again = hashOf(prev, {
          at: text(row.at, 40),
          name: text(row.who_name, 200),
          email: text(row.who_email, 254),
          kind: text(row.kind, 20),
          target: text(row.target, 400),
          action: text(row.action, 20),
          before: row.before === null || row.before === undefined ? null : String(row.before),
          after: row.after === null || row.after === undefined ? null : String(row.after),
          event: row.event === null || row.event === undefined ? null : text(row.event, 60),
          detail: row.detail === null || row.detail === undefined ? null : String(row.detail),
        });
        if (again !== stored) return fail('content-changed');
        expected = stored;
        checked += 1;
        headId = id;
        headHash = stored;
      }
    }
    return { ok: true, checked, unchained, headId, headHash, anchored: anchor !== null, broken: null };
  },

  /**
   * Removes the rows older than `cutoff` (an ISO time), from the oldest, up to the first row that is
   * not older. The last chained row removed becomes the chain's anchor, so verification starts from it.
   */
  prune(db: Db, cutoff: string): { removed: number; throughId: number } {
    const first = db.prepare('SELECT id FROM audit WHERE at >= ? ORDER BY id ASC LIMIT 1').get(cutoff);
    const through =
      first !== undefined
        ? Number(first.id) - 1
        : Number(db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM audit').get()?.id ?? 0);
    if (through <= 0) return { removed: 0, throughId: 0 };
    const last = db
      .prepare('SELECT id, hash FROM audit WHERE id <= ? AND hash IS NOT NULL ORDER BY id DESC LIMIT 1')
      .get(through);
    // The delete trigger lets exactly the rows up to this number go, and only while it is set.
    metaSet(db, META_PRUNE_THROUGH, String(through));
    const done = db.prepare('DELETE FROM audit WHERE id <= ?').run(through);
    metaDelete(db, META_PRUNE_THROUGH);
    if (last !== undefined) {
      metaSet(db, META_ANCHOR, text(last.hash, 100));
      metaSet(db, META_ANCHOR_ID, String(Number(last.id)));
    }
    return { removed: Number(done.changes), throughId: through };
  },

  /** How far a stream has delivered (the id of the last row sent), or null before it began. */
  streamThrough(db: Db): number | null {
    const value = metaGet(db, META_STREAM_THROUGH);
    return value !== null && /^[0-9]{1,15}$/.test(value) ? Number(value) : null;
  },
  setStreamThrough(db: Db, id: number): void {
    metaSet(db, META_STREAM_THROUGH, String(Math.max(0, Math.trunc(id))));
  },
  clearStreamThrough(db: Db): void {
    metaDelete(db, META_STREAM_THROUGH);
  },
};

export interface AuditLogStats {
  rows: number;
  oldestAt: string | null;
  newestAt: string | null;
  /** The id of the newest row, or null when the log is empty. */
  headId: number | null;
  /** The hash of the newest chained row: write it down, or compare it with what a SIEM last received. */
  headHash: string | null;
  /** True when rows were removed by retention and the chain starts from a recorded anchor. */
  anchored: boolean;
}

export type AuditChainBreak = {
  /** The first row that does not fit. */
  id: number;
  /**
   * content-changed: the row no longer matches its hash. link-broken: it does not follow the row
   * before it (a row between was removed or changed). hash-missing: a row with no hash inside the
   * chain. start-mismatch: the first row does not follow the recorded anchor, so earlier rows were removed.
   */
  reason: 'content-changed' | 'link-broken' | 'hash-missing' | 'start-mismatch';
};

export interface AuditChainStatus {
  ok: boolean;
  /** Rows whose hash and link were checked. */
  checked: number;
  /** Rows from before the chain began, which no hash covers. */
  unchained: number;
  headId: number | null;
  headHash: string | null;
  anchored: boolean;
  broken: AuditChainBreak | null;
}

/**
 * What the migration adds (version 8): the columns the catalog and the chain need, and a small table
 * of the log's own bookkeeping (the anchor a prune leaves, the number a prune may delete up to, how
 * far a stream has delivered). The trigger that stopped any row but the oldest being deleted is
 * replaced: a row can now go only while a prune has named the number it goes up to.
 */
export const AUDIT_LOG_COLUMNS_SQL = `
  ALTER TABLE audit ADD COLUMN event TEXT;
  ALTER TABLE audit ADD COLUMN detail TEXT;
  ALTER TABLE audit ADD COLUMN prev_hash TEXT;
  ALTER TABLE audit ADD COLUMN hash TEXT;
  CREATE TABLE audit_meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE INDEX audit_at ON audit (at);
`;
