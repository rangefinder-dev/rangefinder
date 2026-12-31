import { createHash } from 'node:crypto';
import type { Db } from './db.js';
import { type Actor, MAX_ACTOR_EMAIL_CHARS, MAX_ACTOR_NAME_CHARS, MAX_PERSON_ID_CHARS } from './store.js';

/**
 * Server-side sessions and the list of people who have been deactivated (docs/design/identity-sessions-audit.md).
 *
 * A session cookie holds a random id; the id itself is never stored, only a hash of it. A record
 * says who the session is for, when it began, when it was last used, when it ends, and whether and
 * by whom it was ended early. A cookie whose record is missing, ended, past its lifetime or idle
 * for too long is no session at all. The same SQL runs on SQLite and Postgres (store.ts, pg-store.ts).
 */

/** The table, as both databases have it. Version 7 of the tenant store. */
export const SESSIONS_MIGRATION_SQL = `
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    who TEXT NOT NULL,
    email TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    auth_time TEXT,
    mfa INTEGER,
    agent TEXT,
    revoked_at TEXT,
    revoked_by TEXT,
    revoked_reason TEXT
  );
  CREATE INDEX sessions_who ON sessions (who);
  CREATE INDEX sessions_email ON sessions (email);
  CREATE INDEX sessions_expires ON sessions (expires_at);
  CREATE TABLE deactivated (
    email TEXT PRIMARY KEY,
    at TEXT NOT NULL,
    by_name TEXT NOT NULL,
    by_email TEXT NOT NULL
  );
`;

/** Records of sessions that ended (or ran out) are kept this long, then go. Active ones are never removed. */
export const SESSION_ENDED_KEPT_DAYS = 30;
/** The most sessions one list returns. */
export const MAX_SESSIONS_LISTED = 500;
/** A session is written to at most this often for being used: a busy page does not become a write per request. */
export const SESSION_TOUCH_EVERY_MS = 30_000;
/** The most deactivated people kept. */
export const MAX_DEACTIVATED = 5000;
const MAX_AGENT_CHARS = 120;
const DAY_MS = 86_400_000;

/** Why a session was ended early: short fixed words, so that a list and an audit say the same thing. */
export const SESSION_END_REASONS = [
  'signed-out',
  'revoked-by-admin',
  'revoked-by-person',
  'signed-out-everywhere',
  'tenant-sign-out',
  'deactivated',
] as const;
export type SessionEndReason = (typeof SESSION_END_REASONS)[number];

export interface SessionRecord {
  /** Not the cookie's value: a hash of it, safe to show and to name in a request. */
  id: string;
  email: string;
  name: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  /** When the person last proved who they are at the provider, where it said (`auth_time`), else when they signed in. */
  authTime: string | null;
  /** Whether the provider said a second factor was used: null where it was not asked or said nothing. */
  mfa: boolean | null;
  /** A short, cleaned summary of the browser, as the sign-in saw it, or null. */
  agent: string | null;
  revokedAt: string | null;
  /** The email of whoever ended it, or "system" for the person's own sign-out. */
  revokedBy: string | null;
  revokedReason: SessionEndReason | null;
}

export interface NewSession {
  /** The random value that goes in the cookie. Never stored. */
  sid: string;
  /** The person's id exactly as the identity provider gives it. Stored as a hash. */
  who: string;
  email: string;
  name: string;
  /** ISO time the session starts. */
  at: string;
  /** ISO time the session ends whatever else happens. */
  expiresAt: string;
  authTime?: string | null;
  mfa?: boolean | null;
  agent?: string | null;
}

export type SessionVerdict = 'ok' | 'unknown' | 'revoked' | 'expired' | 'idle';

export interface SessionLimits {
  /** How long a session may last from when it began, in milliseconds. 0: only the time it was given. */
  absoluteMs: number;
  /** How long a session may go unused, in milliseconds. 0: no idle limit. */
  idleMs: number;
}

export interface SessionFilter {
  /** Only this person's sessions (their id as the provider gives it). */
  who?: string;
  email?: string;
  /** Sessions that ended or ran out are left out unless this is set. */
  includeEnded?: boolean;
  /** 1 to MAX_SESSIONS_LISTED. Newest first. */
  limit?: number;
}

export interface DeactivatedPerson {
  email: string;
  at: string;
  by: Actor;
}

export interface SessionsStore {
  /** Starts a session and returns its id. Also lets go of records that ended long ago. */
  start(session: NewSession): string;
  /**
   * Whether the cookie's session still stands, and, if so, notes that it was just used. A session
   * is refused when it is unknown, ended early, past its lifetime (the shorter of the record's own
   * end and `limits.absoluteMs` from its start) or unused for longer than `limits.idleMs`.
   */
  check(sid: string, limits: SessionLimits, now: Date): SessionVerdict;
  list(filter: SessionFilter, now: Date, limits?: SessionLimits): SessionRecord[];
  /** Ends one session by its id. False when it was not there or had ended. */
  revoke(id: string, by: Pick<Actor, 'email'>, reason: SessionEndReason, now: Date): boolean;
  /** Ends the sessions of one person (by address), all but `exceptId`. Returns how many. */
  revokeFor(
    email: string,
    by: Pick<Actor, 'email'>,
    reason: SessionEndReason,
    now: Date,
    exceptId?: string,
  ): number;
  /** Ends every session, all but `exceptId`. Returns how many. */
  revokeAll(by: Pick<Actor, 'email'>, reason: SessionEndReason, now: Date, exceptId?: string): number;
  /** Ends the person's own session by its cookie value: signing out. */
  end(sid: string, now: Date): boolean;
}

export interface AccessStore {
  /**
   * Refuses this person from now on and ends their sessions in the same step. Returns how many
   * sessions it ended. Doing it twice changes nothing and says 0.
   */
  deactivate(email: string, by: Actor, now: Date): { sessionsEnded: number; already: boolean };
  /** True when the person was deactivated. `by` is the admin who lets them back in (it is recorded in the audit log). */
  reactivate(email: string, by: Actor): boolean;
  isDeactivated(email: string): boolean;
  list(): DeactivatedPerson[];
}

const text = (value: unknown, max: number): string => String(value ?? '').slice(0, max);
const asciiLower = (value: string): string => value.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
const whoOf = (who: string): string =>
  createHash('sha256')
    .update(`session-who:${who.slice(0, MAX_PERSON_ID_CHARS)}`)
    .digest('hex');
export const sessionIdOf = (sid: string): string =>
  createHash('sha256').update(`session:${sid}`).digest('hex').slice(0, 32);

const flag = (value: unknown): boolean | null =>
  value === null || value === undefined ? null : Number(value) === 1;

function recordOf(row: Record<string, unknown>): SessionRecord {
  const reason = SESSION_END_REASONS.find((one) => one === row.revoked_reason) ?? null;
  return {
    id: text(row.id, 40),
    email: text(row.email, MAX_ACTOR_EMAIL_CHARS),
    name: text(row.name, MAX_ACTOR_NAME_CHARS),
    createdAt: text(row.created_at, 40),
    lastSeenAt: text(row.last_seen_at, 40),
    expiresAt: text(row.expires_at, 40),
    authTime: row.auth_time === null || row.auth_time === undefined ? null : text(row.auth_time, 40),
    mfa: flag(row.mfa),
    agent: row.agent === null || row.agent === undefined ? null : text(row.agent, MAX_AGENT_CHARS),
    revokedAt: row.revoked_at === null || row.revoked_at === undefined ? null : text(row.revoked_at, 40),
    revokedBy: row.revoked_by === null || row.revoked_by === undefined ? null : text(row.revoked_by, 254),
    revokedReason: reason,
  };
}

/** The agent line as kept: one short line of plain characters, no control characters. */
const cleanAgent = (agent: string | null | undefined): string | null => {
  if (!agent) return null;
  const plain = agent.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim();
  return plain === '' ? null : plain.slice(0, MAX_AGENT_CHARS);
};

/** The one place a session's state is read and written, over either database. The caller wraps writes in a transaction. */
export const sessionsOn = {
  start(db: Db, session: NewSession): string {
    const id = sessionIdOf(session.sid);
    const cutoff = new Date(Date.parse(session.at) - SESSION_ENDED_KEPT_DAYS * DAY_MS).toISOString();
    db.prepare(
      'DELETE FROM sessions WHERE (expires_at < ?) OR (revoked_at IS NOT NULL AND revoked_at < ?)',
    ).run(cutoff, cutoff);
    db.prepare(
      `INSERT INTO sessions (id, who, email, name, created_at, last_seen_at, expires_at, auth_time, mfa, agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      whoOf(session.who),
      asciiLower(text(session.email, MAX_ACTOR_EMAIL_CHARS)),
      text(session.name, MAX_ACTOR_NAME_CHARS),
      session.at,
      session.at,
      session.expiresAt,
      session.authTime ?? null,
      session.mfa === undefined || session.mfa === null ? null : session.mfa ? 1 : 0,
      cleanAgent(session.agent),
    );
    return id;
  },

  /** The verdict, and whether the record should be written to (it was used and the last note is old). */
  verdict(
    db: Db,
    sid: string,
    limits: SessionLimits,
    now: Date,
  ): { verdict: SessionVerdict; id: string; touch: boolean } {
    const id = sessionIdOf(sid);
    const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
    if (!row) return { verdict: 'unknown', id, touch: false };
    const at = now.getTime();
    if (row.revoked_at !== null && row.revoked_at !== undefined)
      return { verdict: 'revoked', id, touch: false };
    const expires = Date.parse(String(row.expires_at));
    const created = Date.parse(String(row.created_at));
    const last = Date.parse(String(row.last_seen_at));
    if (!(at < expires)) return { verdict: 'expired', id, touch: false };
    if (limits.absoluteMs > 0 && !(at < created + limits.absoluteMs)) {
      return { verdict: 'expired', id, touch: false };
    }
    if (limits.idleMs > 0 && !(at < last + limits.idleMs)) return { verdict: 'idle', id, touch: false };
    return { verdict: 'ok', id, touch: !(at - last < SESSION_TOUCH_EVERY_MS) };
  },

  touch(db: Db, id: string, now: Date): void {
    db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL').run(
      now.toISOString(),
      id,
    );
  },

  list(db: Db, filter: SessionFilter, now: Date, limits?: SessionLimits): SessionRecord[] {
    const where: string[] = [];
    const values: (string | number)[] = [];
    if (filter.who !== undefined) {
      where.push('who = ?');
      values.push(whoOf(filter.who));
    }
    if (filter.email !== undefined) {
      where.push('email = ?');
      values.push(asciiLower(filter.email));
    }
    if (filter.includeEnded !== true) {
      where.push('revoked_at IS NULL AND expires_at > ?');
      values.push(now.toISOString());
    }
    const limit = Math.min(MAX_SESSIONS_LISTED, Math.max(1, Math.trunc(filter.limit ?? 100)));
    const rows = db
      .prepare(
        `SELECT * FROM sessions ${where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(...values, limit)
      .map(recordOf);
    if (filter.includeEnded === true || !limits) return rows;
    // The limits can only be told here: a session past its absolute or idle limit is not active.
    const at = now.getTime();
    return rows.filter(
      (one) =>
        (limits.absoluteMs <= 0 || at < Date.parse(one.createdAt) + limits.absoluteMs) &&
        (limits.idleMs <= 0 || at < Date.parse(one.lastSeenAt) + limits.idleMs),
    );
  },

  revoke(db: Db, id: string, by: string, reason: SessionEndReason, now: Date): boolean {
    const done = db
      .prepare(
        `UPDATE sessions SET revoked_at = ?, revoked_by = ?, revoked_reason = ?
         WHERE id = ? AND revoked_at IS NULL AND expires_at > ?`,
      )
      .run(now.toISOString(), by, reason, id, now.toISOString());
    return Number(done.changes) === 1;
  },

  revokeFor(
    db: Db,
    email: string,
    by: string,
    reason: SessionEndReason,
    now: Date,
    exceptId?: string,
  ): number {
    const done = db
      .prepare(
        `UPDATE sessions SET revoked_at = ?, revoked_by = ?, revoked_reason = ?
         WHERE email = ? AND revoked_at IS NULL AND expires_at > ? AND id <> ?`,
      )
      .run(now.toISOString(), by, reason, asciiLower(email), now.toISOString(), exceptId ?? '');
    return Number(done.changes);
  },

  revokeAll(db: Db, by: string, reason: SessionEndReason, now: Date, exceptId?: string): number {
    const done = db
      .prepare(
        `UPDATE sessions SET revoked_at = ?, revoked_by = ?, revoked_reason = ?
         WHERE revoked_at IS NULL AND expires_at > ? AND id <> ?`,
      )
      .run(now.toISOString(), by, reason, now.toISOString(), exceptId ?? '');
    return Number(done.changes);
  },
};

export const accessOn = {
  isDeactivated(db: Db, email: string): boolean {
    return (
      db.prepare('SELECT 1 AS one FROM deactivated WHERE email = ?').get(asciiLower(email)) !== undefined
    );
  },
  list(db: Db): DeactivatedPerson[] {
    return db
      .prepare(
        `SELECT email, at, by_name, by_email FROM deactivated ORDER BY at DESC LIMIT ${MAX_DEACTIVATED}`,
      )
      .all()
      .map((row) => ({
        email: text(row.email, MAX_ACTOR_EMAIL_CHARS),
        at: text(row.at, 40),
        by: {
          name: text(row.by_name, MAX_ACTOR_NAME_CHARS),
          email: text(row.by_email, MAX_ACTOR_EMAIL_CHARS),
        },
      }));
  },
};
