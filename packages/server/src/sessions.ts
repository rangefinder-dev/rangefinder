import { isAdmin, type Live } from '@rangefinder-dev/compose';
import type { User } from '@rangefinder-dev/core';
import { type SessionEndReason, type SessionRecord, StoreError, sessionIdOf } from '@rangefinder-dev/store';
import { z } from 'zod';
import { SettingsRequestError } from './settings.js';

/**
 * Sessions and deactivation, as the app offers them (docs/sign-in.md, docs/design/identity-sessions-audit.md).
 *
 * A person may see and end their own sessions. An admin may see every session of this deployment
 * (or tenant), end one, end one person's, end all, and deactivate a person, which refuses them from
 * then on and ends their sessions in the same step. Nothing here shows a cookie's value: a session
 * goes by a hash of it.
 */

export interface SessionView {
  id: string;
  /** The person, for an admin's list; left out of a person's own. */
  email?: string;
  name?: string;
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  authTime: string | null;
  /** True: the provider said a second factor was used. False: it said something else. Null: it did not say. */
  mfa: boolean | null;
  agent: string | null;
  /** True for the session this request is made with. */
  current: boolean;
}

export interface SessionsResponse {
  /** False where no session is kept on the server (no store, or a sign-in by a proxy): the list is then empty. */
  kept: boolean;
  sessions: SessionView[];
}

export interface DeactivatedResponse {
  people: { email: string; at: string; by: { name: string; email: string } }[];
}

const EmailBody = z.strictObject({ email: z.email().max(254) });
const IdBody = z.strictObject({ id: z.string().min(1).max(64) });
const RevokeAllBody = z.strictObject({ includeMine: z.boolean().default(false) });
export const SessionBodies = { EmailBody, RevokeAllBody, IdBody };

export function mustBeAdmin(live: Live, user: User): void {
  if (!isAdmin(live.file, user)) throw new SettingsRequestError(403, 'not_admin');
}

function guarded<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof StoreError) throw new SettingsRequestError(503, 'store_unavailable');
    throw error;
  }
}

/** The store's sessions, or null where none are kept: no store, or a sign-in that keeps them elsewhere. */
function kept(live: Live) {
  return live.sessions && live.store ? live.store : null;
}

/** What a session is shown as: the cookie's value is never in it, and the person only in an admin's list. */
function view(record: SessionRecord, currentId: string | null, withPerson: boolean): SessionView {
  return {
    id: record.id,
    ...(withPerson ? { email: record.email, name: record.name } : {}),
    createdAt: record.createdAt,
    lastSeenAt: record.lastSeenAt,
    expiresAt: record.expiresAt,
    authTime: record.authTime,
    mfa: record.mfa,
    agent: record.agent,
    current: record.id === currentId,
  };
}

/** The id of the session this request is made with, from the cookie the sign-in recognises. */
export const currentSessionId = (sid: string | null): string | null =>
  sid === null ? null : sessionIdOf(sid);

export function listMine(
  live: Live,
  user: User,
  currentId: string | null,
  now: Date,
  keeps: boolean,
): SessionsResponse {
  const store = keeps ? kept(live) : null;
  if (!store) return { kept: false, sessions: [] };
  const policy = live.sessions?.policy();
  const sessions = guarded(() =>
    store.sessions.list(
      { who: user.id },
      now,
      policy ? { absoluteMs: policy.hours * 3_600_000, idleMs: policy.idleMinutes * 60_000 } : undefined,
    ),
  );
  return { kept: true, sessions: sessions.map((one) => view(one, currentId, false)) };
}

/** Ends one of the person's own sessions. 404 for anyone else's: its existence is not confirmed. */
export function endMine(live: Live, user: User, id: string, now: Date): { ended: true } {
  const store = kept(live);
  if (!store || !/^[0-9a-f]{32}$/.test(id)) throw new SettingsRequestError(404, 'session_not_found');
  const own = guarded(() => store.sessions.list({ who: user.id, limit: 500 }, now));
  if (!own.some((one) => one.id === id)) throw new SettingsRequestError(404, 'session_not_found');
  const reason: SessionEndReason = 'revoked-by-person';
  guarded(() => store.sessions.revoke(id, { email: user.email }, reason, now));
  return { ended: true };
}

/** Signs the person out everywhere, this browser included (unless `exceptId`). Returns how many it ended. */
export function endAllMine(
  live: Live,
  user: User,
  exceptId: string | undefined,
  now: Date,
): { ended: number } {
  const store = kept(live);
  if (!store) return { ended: 0 };
  const ended = guarded(() =>
    store.sessions.revokeFor(user.email, { email: user.email }, 'signed-out-everywhere', now, exceptId),
  );
  return { ended };
}

export function listAll(
  live: Live,
  user: User,
  currentId: string | null,
  email: string | undefined,
  now: Date,
  keeps: boolean,
): SessionsResponse {
  mustBeAdmin(live, user);
  const store = keeps ? kept(live) : null;
  if (!store) return { kept: false, sessions: [] };
  const policy = live.sessions?.policy();
  const sessions = guarded(() =>
    store.sessions.list(
      { ...(email ? { email } : {}), limit: 500 },
      now,
      policy ? { absoluteMs: policy.hours * 3_600_000, idleMs: policy.idleMinutes * 60_000 } : undefined,
    ),
  );
  return { kept: true, sessions: sessions.map((one) => view(one, currentId, true)) };
}

export function revokeOne(live: Live, user: User, id: string, now: Date): { revoked: boolean } {
  mustBeAdmin(live, user);
  const store = kept(live);
  if (!store || !/^[0-9a-f]{32}$/.test(id)) throw new SettingsRequestError(404, 'session_not_found');
  const revoked = guarded(() => store.sessions.revoke(id, { email: user.email }, 'revoked-by-admin', now));
  if (!revoked) throw new SettingsRequestError(404, 'session_not_found');
  return { revoked };
}

export function revokePerson(
  live: Live,
  user: User,
  email: string,
  currentId: string | null,
  now: Date,
): { ended: number } {
  mustBeAdmin(live, user);
  const store = kept(live);
  if (!store) throw new SettingsRequestError(409, 'sessions_not_kept');
  // An admin who ends their own sessions by this route keeps the one they are using: signing out is the menu's.
  const own = email.toLowerCase() === user.email.toLowerCase();
  const ended = guarded(() =>
    store.sessions.revokeFor(
      email,
      { email: user.email },
      'revoked-by-admin',
      now,
      own && currentId ? currentId : undefined,
    ),
  );
  return { ended };
}

export function revokeEveryone(
  live: Live,
  user: User,
  includeMine: boolean,
  currentId: string | null,
  now: Date,
): { ended: number } {
  mustBeAdmin(live, user);
  const store = kept(live);
  if (!store) throw new SettingsRequestError(409, 'sessions_not_kept');
  const ended = guarded(() =>
    store.sessions.revokeAll(
      { email: user.email },
      'revoked-by-admin',
      now,
      includeMine ? undefined : (currentId ?? undefined),
    ),
  );
  return { ended };
}

export function listDeactivated(live: Live, user: User): DeactivatedResponse {
  mustBeAdmin(live, user);
  if (!live.store) return { people: [] };
  const store = live.store;
  return { people: guarded(() => store.access.list()) };
}

export function deactivate(
  live: Live,
  user: User,
  email: string,
  now: Date,
): { sessionsEnded: number; already: boolean } {
  mustBeAdmin(live, user);
  if (!live.store) throw new SettingsRequestError(409, 'no_store');
  // An admin cannot lock themselves out from the app: that is the config file's to do.
  if (email.toLowerCase() === user.email.toLowerCase()) throw new SettingsRequestError(409, 'not_yourself');
  const store = live.store;
  return guarded(() => store.access.deactivate(email, { name: user.name, email: user.email }, now));
}

export function reactivate(live: Live, user: User, email: string): { reactivated: boolean } {
  mustBeAdmin(live, user);
  if (!live.store) throw new SettingsRequestError(409, 'no_store');
  const store = live.store;
  const reactivated = guarded(() => store.access.reactivate(email, { name: user.name, email: user.email }));
  if (!reactivated) throw new SettingsRequestError(404, 'not_deactivated');
  return { reactivated };
}
