import { randomBytes } from 'node:crypto';
import type { Db } from './db.js';
import type { Actor } from './store.js';

/**
 * People and groups as an identity provider provisions them over SCIM (docs/scim.md). The store keeps
 * what the provider sent, so that the page can count it and a role can be worked out from it. A
 * person here is an address (`user_name`, lower case): the identity, and nothing else is. The
 * provider's own `externalId` is kept and shown back, and is never used to find or to trust a
 * person. There is no password column and no way to put one in.
 *
 * Nothing here is deleted for a person: deactivating is a flag, and a deactivated person's row
 * stays, with the sessions ended by the existing deactivation (sessions.ts). The same SQL runs on
 * SQLite and Postgres (store.ts, pg-store.ts).
 */

/** The tables, as both databases have it. Version 10 of the tenant store. */
export const SCIM_MIGRATION_SQL = `
  CREATE TABLE IF NOT EXISTS scim_users (
    id TEXT PRIMARY KEY,
    user_name TEXT NOT NULL UNIQUE,
    external_id TEXT,
    display_name TEXT,
    given_name TEXT,
    family_name TEXT,
    active INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS scim_groups (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL UNIQUE,
    external_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS scim_group_members (
    group_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    PRIMARY KEY (group_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS scim_group_members_user ON scim_group_members (user_id);
`;

/** The most groups, and the most people in one group, that are kept. */
export const MAX_SCIM_GROUPS = 2000;
export const MAX_SCIM_GROUP_MEMBERS = 20_000;
/** The most people ever kept, active or not, whatever any limit says. */
export const MAX_SCIM_PEOPLE_KEPT = 100_000;
export const MAX_SCIM_TEXT_CHARS = 200;
/** The most a list returns at once. */
export const MAX_SCIM_PAGE = 200;

export interface ScimUserState {
  /** The address, lower case. The identity. */
  userName: string;
  /** Kept and shown back; never used to find or trust a person. */
  externalId: string | null;
  displayName: string | null;
  givenName: string | null;
  familyName: string | null;
  active: boolean;
}

export interface ScimUserRecord extends ScimUserState {
  id: string;
  createdAt: string;
  updatedAt: string;
  groups: { id: string; displayName: string }[];
}

export interface ScimGroupState {
  displayName: string;
  externalId: string | null;
  /** The SCIM ids of the people in it. */
  memberIds: string[];
}

export interface ScimGroupRecord {
  id: string;
  displayName: string;
  externalId: string | null;
  createdAt: string;
  updatedAt: string;
  members: { id: string; userName: string }[];
}

/** Who did it, for the audit log: the SCIM token's public id and label. */
export interface ScimActor {
  tokenId: string;
  label: string;
}

export interface ScimSummary {
  people: number;
  active: number;
  groups: number;
  /** When the provider last changed a person or a group, or null when it never has. */
  lastProvisionedAt: string | null;
}

export type ScimFailureReason =
  /** The address (or the group name) is taken by another. */
  | 'uniqueness'
  | 'not-found'
  /** The address of a person cannot be changed once it is made. */
  | 'immutable'
  /** The most people allowed are already active. */
  | 'limit'
  /** A list is full. */
  | 'too-many'
  /** A group names a person who is not here. */
  | 'unknown-member';

export class ScimStoreError extends Error {
  readonly reason: ScimFailureReason;
  constructor(reason: ScimFailureReason) {
    super(reason);
    this.reason = reason;
    this.name = 'ScimStoreError';
  }
}

export interface ScimStore {
  listUsers(query: { userName?: string; startIndex: number; count: number }): {
    total: number;
    rows: ScimUserRecord[];
  };
  getUser(id: string): ScimUserRecord | null;
  /**
   * Makes a person, or says what is in the way (ScimStoreError). `maxPeople` is the most people that
   * may be active at once. Written with its audit row in one step.
   */
  createUser(state: ScimUserState, by: ScimActor, maxPeople: number): ScimUserRecord;
  /**
   * Keeps the whole state of a person. A change of `active` goes through the existing deactivation
   * (sessions end at once) or reactivation. The address cannot change.
   */
  updateUser(id: string, state: ScimUserState, by: ScimActor, maxPeople: number): ScimUserRecord;
  listGroups(query: { displayName?: string; startIndex: number; count: number }): {
    total: number;
    rows: ScimGroupRecord[];
  };
  getGroup(id: string): ScimGroupRecord | null;
  /** `role` is the role the name maps to now ("member", "viewer" or "none"), for the audit row. */
  createGroup(state: ScimGroupState, by: ScimActor, role: string): ScimGroupRecord;
  updateGroup(id: string, state: ScimGroupState, by: ScimActor, role: string): ScimGroupRecord;
  /** Removes the group and who is in it (never a person). */
  deleteGroup(id: string, by: ScimActor, role: string): boolean;
  /** The names of the groups an active provisioned person is in, or null when there is no such person. */
  groupNamesOf(email: string): string[] | null;
  summary(): ScimSummary;
}

const text = (value: unknown, max: number): string => String(value ?? '').slice(0, max);
const orNull = (value: unknown, max: number): string | null =>
  value === null || value === undefined ? null : text(value, max);
const asciiLower = (value: string): string => value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/** A SCIM id: 24 hex characters, random. */
export const newScimId = (): string => randomBytes(12).toString('hex');
export const isScimId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{24}$/.test(value);

function userOf(row: Record<string, unknown>, groups: { id: string; displayName: string }[]): ScimUserRecord {
  return {
    id: text(row.id, 24),
    userName: text(row.user_name, 254),
    externalId: orNull(row.external_id, MAX_SCIM_TEXT_CHARS),
    displayName: orNull(row.display_name, MAX_SCIM_TEXT_CHARS),
    givenName: orNull(row.given_name, MAX_SCIM_TEXT_CHARS),
    familyName: orNull(row.family_name, MAX_SCIM_TEXT_CHARS),
    active: Number(row.active) === 1,
    createdAt: text(row.created_at, 40),
    updatedAt: text(row.updated_at, 40),
    groups,
  };
}

/** The one place SCIM state is read and written, over either database. The caller wraps writes in a transaction. */
export const scimOn = {
  userGroups(db: Db, userId: string): { id: string; displayName: string }[] {
    return db
      .prepare(
        `SELECT g.id AS id, g.display_name AS display_name FROM scim_group_members m
         JOIN scim_groups g ON g.id = m.group_id WHERE m.user_id = ? ORDER BY g.display_name LIMIT 200`,
      )
      .all(userId)
      .map((row) => ({ id: text(row.id, 24), displayName: text(row.display_name, MAX_SCIM_TEXT_CHARS) }));
  },

  getUser(db: Db, id: string): ScimUserRecord | null {
    if (!isScimId(id)) return null;
    const row = db.prepare('SELECT * FROM scim_users WHERE id = ?').get(id);
    return row ? userOf(row, scimOn.userGroups(db, id)) : null;
  },

  getUserByName(db: Db, userName: string): ScimUserRecord | null {
    const row = db.prepare('SELECT * FROM scim_users WHERE user_name = ?').get(asciiLower(userName));
    return row ? userOf(row, scimOn.userGroups(db, text(row.id, 24))) : null;
  },

  listUsers(
    db: Db,
    query: { userName?: string; startIndex: number; count: number },
  ): { total: number; rows: ScimUserRecord[] } {
    const where = query.userName === undefined ? '' : 'WHERE user_name = ?';
    const values = query.userName === undefined ? [] : [asciiLower(query.userName)];
    const total = Number(db.prepare(`SELECT COUNT(*) AS n FROM scim_users ${where}`).get(...values)?.n ?? 0);
    const count = Math.min(MAX_SCIM_PAGE, Math.max(0, Math.trunc(query.count)));
    const offset = Math.max(0, Math.trunc(query.startIndex) - 1);
    const rows =
      count === 0
        ? []
        : db
            .prepare(`SELECT * FROM scim_users ${where} ORDER BY created_at, id LIMIT ? OFFSET ?`)
            .all(...values, count, offset)
            .map((row) => userOf(row, scimOn.userGroups(db, text(row.id, 24))));
    return { total, rows };
  },

  activeCount(db: Db): number {
    return Number(db.prepare('SELECT COUNT(*) AS n FROM scim_users WHERE active = 1').get()?.n ?? 0);
  },

  insertUser(db: Db, id: string, state: ScimUserState, at: string): void {
    db.prepare(
      `INSERT INTO scim_users (id, user_name, external_id, display_name, given_name, family_name, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      asciiLower(state.userName),
      state.externalId,
      state.displayName,
      state.givenName,
      state.familyName,
      state.active ? 1 : 0,
      at,
      at,
    );
  },

  saveUser(db: Db, id: string, state: ScimUserState, at: string): void {
    db.prepare(
      `UPDATE scim_users SET external_id = ?, display_name = ?, given_name = ?, family_name = ?, active = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      state.externalId,
      state.displayName,
      state.givenName,
      state.familyName,
      state.active ? 1 : 0,
      at,
      id,
    );
  },

  groupRecord(db: Db, row: Record<string, unknown>): ScimGroupRecord {
    const id = text(row.id, 24);
    const members = db
      .prepare(
        `SELECT u.id AS id, u.user_name AS user_name FROM scim_group_members m
         JOIN scim_users u ON u.id = m.user_id WHERE m.group_id = ? ORDER BY u.user_name LIMIT ${MAX_SCIM_GROUP_MEMBERS}`,
      )
      .all(id)
      .map((one) => ({ id: text(one.id, 24), userName: text(one.user_name, 254) }));
    return {
      id,
      displayName: text(row.display_name, MAX_SCIM_TEXT_CHARS),
      externalId: orNull(row.external_id, MAX_SCIM_TEXT_CHARS),
      createdAt: text(row.created_at, 40),
      updatedAt: text(row.updated_at, 40),
      members,
    };
  },

  getGroup(db: Db, id: string): ScimGroupRecord | null {
    if (!isScimId(id)) return null;
    const row = db.prepare('SELECT * FROM scim_groups WHERE id = ?').get(id);
    return row ? scimOn.groupRecord(db, row) : null;
  },

  listGroups(
    db: Db,
    query: { displayName?: string; startIndex: number; count: number },
  ): { total: number; rows: ScimGroupRecord[] } {
    const where = query.displayName === undefined ? '' : 'WHERE LOWER(display_name) = ?';
    const values = query.displayName === undefined ? [] : [asciiLower(query.displayName)];
    const total = Number(db.prepare(`SELECT COUNT(*) AS n FROM scim_groups ${where}`).get(...values)?.n ?? 0);
    const count = Math.min(MAX_SCIM_PAGE, Math.max(0, Math.trunc(query.count)));
    const offset = Math.max(0, Math.trunc(query.startIndex) - 1);
    const rows =
      count === 0
        ? []
        : db
            .prepare(`SELECT * FROM scim_groups ${where} ORDER BY created_at, id LIMIT ? OFFSET ?`)
            .all(...values, count, offset)
            .map((row) => scimOn.groupRecord(db, row));
    return { total, rows };
  },

  /** Keeps exactly these people in the group. Throws ScimStoreError for a person who is not here. */
  setMembers(db: Db, groupId: string, memberIds: readonly string[]): void {
    const wanted = [...new Set(memberIds)];
    if (wanted.length > MAX_SCIM_GROUP_MEMBERS) throw new ScimStoreError('too-many');
    for (const id of wanted) {
      if (!isScimId(id) || db.prepare('SELECT 1 AS one FROM scim_users WHERE id = ?').get(id) === undefined) {
        throw new ScimStoreError('unknown-member');
      }
    }
    db.prepare('DELETE FROM scim_group_members WHERE group_id = ?').run(groupId);
    for (const id of wanted) {
      db.prepare('INSERT INTO scim_group_members (group_id, user_id) VALUES (?, ?)').run(groupId, id);
    }
  },

  groupNamesOf(db: Db, email: string): string[] | null {
    const user = db
      .prepare('SELECT id, active FROM scim_users WHERE user_name = ?')
      .get(asciiLower(text(email, 254)));
    if (!user || Number(user.active) !== 1) return null;
    return db
      .prepare(
        `SELECT g.display_name AS display_name FROM scim_group_members m
         JOIN scim_groups g ON g.id = m.group_id WHERE m.user_id = ? LIMIT 200`,
      )
      .all(text(user.id, 24))
      .map((row) => text(row.display_name, MAX_SCIM_TEXT_CHARS));
  },

  summary(db: Db): ScimSummary {
    const people = db
      .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(active), 0) AS a, MAX(updated_at) AS at FROM scim_users')
      .get();
    const groups = db.prepare('SELECT COUNT(*) AS n, MAX(updated_at) AS at FROM scim_groups').get();
    const times = [people?.at, groups?.at].filter((one): one is string => typeof one === 'string').sort();
    return {
      people: Number(people?.n ?? 0),
      active: Number(people?.a ?? 0),
      groups: Number(groups?.n ?? 0),
      lastProvisionedAt: times.length === 0 ? null : (times[times.length - 1] ?? null),
    };
  },
};

/** The Actor the audit log shows for a SCIM token: a name that says what it is, and an address that cannot sign in. */
export const scimActorOf = (by: ScimActor): Actor => ({
  name: text(`SCIM token ${by.label}`, 200),
  email: `scim-${by.tokenId.toLowerCase().replace(/[^a-z0-9]/g, '')}@tokens.invalid`,
});
