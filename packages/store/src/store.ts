import type { z } from 'zod';
import type {
  AuditChainStatus,
  AuditEventInput,
  AuditLogPage,
  AuditLogQuery,
  AuditLogRow,
  AuditLogStats,
} from './audit-log.js';
import type { ScimStore } from './scim.js';
import type { AccessStore, SessionsStore } from './sessions.js';

/**
 * What Rangefinder keeps of its own: the settings changed from the app, the secrets in the vault,
 * and the history of both. This file is the port; `openStore` gives the one that keeps it in a
 * SQLite file, and `openMemoryStore` the same thing kept nowhere, for tests.
 */

/** Who made a change, as the identity provider named them. */
export interface Actor {
  name: string;
  email: string;
}

/** The settings that may be kept, each with the schema its value must fit. A Map, so that no key is inherited. */
export type SettingSchemas = ReadonlyMap<string, z.ZodType>;

export interface StoredOverride {
  key: string;
  /** What the setting's schema made of the stored value. */
  value: unknown;
  by: Actor;
  /** ISO 8601, UTC. */
  at: string;
}

/** A stored setting that was left out when read, and why. */
export interface StoreProblem {
  key: string;
  message: string;
}

export type AuditAction = 'set' | 'remove' | 'replace' | 'delete';

/**
 * What a secret is for, said when it is set and fixed until it is set again. A setting that names
 * a secret says which purpose it takes, so a secret kept for one thing (the tracker's token, say)
 * cannot be named as another (a model's key) and sent somewhere it was never meant to go.
 */
export const SECRET_PURPOSES = [
  'model-key',
  'git-token',
  'telemetry-headers',
  'audit-stream',
  'other',
] as const;
export type SecretPurpose = (typeof SECRET_PURPOSES)[number];
export const isSecretPurpose = (value: unknown): value is SecretPurpose =>
  typeof value === 'string' && (SECRET_PURPOSES as readonly string[]).includes(value);

/**
 * What a person's own value is for. Apart from the purposes of the vault's secrets on purpose: no
 * setting can name one of these, and nothing an admin can list or set is ever one.
 */
export const PERSON_PURPOSES = ['person-tracker', 'person-github'] as const;
export type PersonPurpose = (typeof PERSON_PURPOSES)[number];
export const isPersonPurpose = (value: unknown): value is PersonPurpose =>
  typeof value === 'string' && (PERSON_PURPOSES as readonly string[]).includes(value);

export interface AuditEntry {
  id: number;
  at: string;
  by: Actor;
  /**
   * `connection`: a person connected or disconnected an account of their own; the target is what for.
   */
  kind: 'setting' | 'secret' | 'connection';
  /** The setting's key, the secret's name, or the purpose of a person's connection. */
  target: string;
  action: AuditAction;
  /** A setting's value before and after, as JSON text. Always null for a secret. */
  before: string | null;
  after: string | null;
  /** For a secret that was set or replaced: what it was said to be for. Null otherwise. */
  purpose: SecretPurpose | null;
}

/** A secret as it may be listed: never its value. */
export interface SecretSummary {
  name: string;
  purpose: SecretPurpose;
  by: Actor;
  at: string;
}

export interface Store {
  /** Whether the master key was given: without it the vault can list names and nothing more. */
  readonly hasKey: boolean;
  readonly settings: {
    /** Every stored setting that still fits its schema, and the ones that do not. Never throws on a bad row. */
    all(): { overrides: StoredOverride[]; problems: StoreProblem[] };
    /** Throws SettingRejectedError for a key that is not a setting or a value its schema refuses. */
    set(key: string, value: unknown, by: Actor): StoredOverride;
    /** True when there was something to remove. */
    remove(key: string, by: Actor): boolean;
  };
  readonly audit: {
    /** The settings history, newest first: what a setting, a secret or a connection was before and after. `limit` is clamped to 1..MAX_AUDIT_LISTED. */
    list(limit?: number): AuditEntry[];
    /**
     * Writes one row of the audit log (docs/audit-log.md), chained to the one before. The action must
     * be in the catalog and the facts must be ones the catalog names for it; anything else throws
     * AuditEventError and nothing is written. Settings, secrets, sessions and deactivation write
     * their own rows in the same step as the change.
     */
    record(event: AuditEventInput): AuditLogRow;
    /** The audit log a page at a time, newest first, with the filters of AuditLogQuery. Never a setting's value. */
    page(query?: AuditLogQuery): AuditLogPage;
    /** The rows after `query.after`, oldest first, at most `query.limit` (up to 1000): for an export or a stream. */
    since(query?: AuditLogQuery): AuditLogRow[];
    stats(): AuditLogStats;
    /** Walks the chain from the oldest row and says where the first break is, if there is one. */
    verify(): AuditChainStatus;
    /**
     * Removes the rows older than `days` days before `now`, from the oldest. The last chained row
     * removed becomes the chain's anchor, so `verify` still passes. Nothing is removed for fewer than
     * one day. Pruning is by age alone: there is no cap on how many rows are kept.
     */
    prune(days: number, now: Date): { removed: number };
    /** How far a stream has delivered (the id of the last row sent), or null when none has begun. */
    streamThrough(): number | null;
    setStreamThrough(id: number | null): void;
  };
  readonly vault: {
    list(): SecretSummary[];
    /** `purpose` is "other" when left out. Setting a secret again is the only way to change its purpose. */
    set(name: string, value: string, by: Actor, purpose?: SecretPurpose): 'set' | 'replaced';
    /** True when there was something to delete. */
    delete(name: string, by: Actor): boolean;
    /**
     * The secret itself, or null when there is none by that name. For server-side code that is
     * about to use it: what this returns must never reach a response, a log or an error.
     *
     * With `purpose`, the secret must be one kept for exactly that: one kept for anything else
     * throws VaultError("wrong_purpose") and nothing is revealed.
     */
    reveal(name: string, purpose?: SecretPurpose): string | null;
  };
  /**
   * Values that belong to one person each: a person's own token for the tracker. Kept apart from
   * the vault's secrets: nothing here can be listed, no setting can name one, and the only thing
   * anyone but the person can learn is how many people hold one.
   *
   * `who` is the person's id exactly as the identity provider gives it. It is stored only as a
   * hash, and is bound, with the purpose, into the sealing: a row moved under another person or
   * another purpose, or planted among the vault's secrets, does not open.
   */
  readonly people: {
    set(who: string, purpose: PersonPurpose, value: string, by: Actor): 'set' | 'replaced';
    /** The value, or null when the person holds none. For server-side code about to use it, as `vault.reveal`. */
    reveal(who: string, purpose: PersonPurpose): string | null;
    /** True when there was something to delete. */
    delete(who: string, purpose: PersonPurpose, by: Actor): boolean;
    /** How many people hold one. */
    count(purpose: PersonPurpose): number;
    /** Remembers that the outside system has refused the value (or accepts it again). No history: it is no person's act. */
    mark(who: string, purpose: PersonPurpose, refused: boolean): void;
    /** When it was set and whether it has been refused since, or null when the person holds none. */
    status(who: string, purpose: PersonPurpose): { at: string; refused: boolean } | null;
  };
  /**
   * Counts of things done in a day, kept here so that a restart does not start them again. `who`
   * is stored as a hash, never as given.
   */
  readonly usage: {
    /**
     * One more for this person today, provided neither this person nor everyone together is at a
     * limit. Checked and counted in one step, so two at once cannot both take the last place.
     */
    take(use: UsageRequest): { ok: true } | { ok: false; limit: 'person' | 'all' };
    /** Takes one back: for something that was counted and then did not happen. */
    giveBack(use: Pick<UsageRequest, 'what' | 'day' | 'who'>): void;
    /** How many this person, and everyone together, have today. */
    count(use: Pick<UsageRequest, 'what' | 'day' | 'who'>): { person: number; all: number };
  };
  /**
   * The last errors of each backend, for the diagnostics download, kept so that a restart does not
   * lose them. The caller cleans each message of secrets and addresses before it is given here: the
   * store keeps what it is given, shortened, and nothing else about the error.
   */
  readonly journal: {
    /**
     * Keeps one more, then drops what is older than `notBefore` (an ISO time: compared as text),
     * all but the newest `perBackend` of this backend, and every backend but the `backends` most
     * recently heard from.
     */
    add(entry: JournalEntry, keep: { notBefore: string; perBackend: number; backends: number }): void;
    /** Oldest first, only those at or after `notBefore`. */
    list(notBefore: string): JournalEntry[];
  };
  /**
   * Runs of a model or an agent that were started and are collected later (docs/design/agent-jobs.md).
   * A job keeps what was asked (a kind and a subject, never a prompt), who asked, where it stands
   * and, when it is done, the result as text. No secret is ever put here: whoever writes a result
   * has already taken secrets out of it. `who` is stored as a hash, never as given.
   */
  readonly jobs: JobStore;
  /**
   * Sessions kept on the server (docs/design/identity-sessions-audit.md): what lets a session be
   * listed, ended early and held to an idle limit. Only the hash of a session's cookie value is kept.
   */
  readonly sessions: SessionsStore;
  /** Who has been deactivated: refused at once, and their sessions ended. */
  readonly access: AccessStore;
  /** Access tokens for the public API and for provisioning (docs/api.md). Only a hash of each secret is kept. */
  readonly tokens: TokenStore;
  /** People and groups an identity provider provisions over SCIM (docs/scim.md). Never a password. */
  readonly scim: ScimStore;
  close(): void;
}

export const JOB_STATES = ['queued', 'running', 'done', 'failed', 'cancelled'] as const;
export type JobState = (typeof JOB_STATES)[number];
export const JOB_FINISHED_STATES = ['done', 'failed', 'cancelled'] as const;

/** The most text one job's result may hold. The writer keeps to it: the store keeps what it is given. */
export const MAX_JOB_RESULT_CHARS = 1_000_000;
export const MAX_JOB_REASON_CHARS = 300;
export const MAX_JOB_SUBJECT_CHARS = 200;
export const MAX_JOB_NAME_CHARS = 200;
/** The most finished jobs held, whatever the retention says: the oldest go first. */
export const MAX_JOBS_KEPT = 500;

export interface JobRecord {
  id: string;
  /** A short token naming what is run, such as "plan-model-pass". */
  kind: string;
  /** What it is about, as a person reads it: a slice's key, a document's name. */
  subject: string;
  state: JobState;
  /** The name of whoever asked, as it was then; empty for a job the schedule started. */
  name: string;
  /** True for a job the schedule started: nobody asked. */
  scheduled: boolean;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** A cancel was asked for while it ran and has not been acted on yet. */
  cancelRequested: boolean;
  /** One fixed sentence saying why a job failed or was cancelled. */
  reason: string | null;
  /** The result as JSON text, for a job that is done. */
  result: string | null;
}

export interface NewJob {
  kind: string;
  subject: string;
  /** The id of whoever asked exactly as the identity provider gives it, or null for the schedule. */
  who: string | null;
  name: string;
}

export interface JobFilter {
  kind?: string;
  subject?: string;
  /** Only the jobs this person asked for. */
  who?: string;
  state?: JobState;
  /** 1 to 200. Newest first. */
  limit?: number;
}

export interface JobStore {
  /**
   * A new job, queued. Null when `maxActive` jobs are queued or running already: nothing is made.
   * Also lets go of finished jobs beyond MAX_JOBS_KEPT.
   */
  create(job: NewJob, maxActive: number, at: string): JobRecord | null;
  get(id: string): JobRecord | null;
  list(filter?: JobFilter): JobRecord[];
  /** queued -> running, for the process that now runs it. False when it is not queued any more (cancelled, say). */
  start(id: string, owner: string, at: string): boolean;
  /** queued or running -> a finished state. False when it was finished already: a result never replaces another. */
  finish(
    id: string,
    outcome: { state: 'done'; result: string } | { state: 'failed' | 'cancelled'; reason: string },
    at: string,
  ): boolean;
  /**
   * What a cancel does: a queued job is cancelled at once; a running one is marked, and whoever runs
   * it stops it; a finished one is left as it is.
   */
  cancel(id: string, reason: string, at: string): 'cancelled' | 'requested' | 'finished' | 'missing';
  /** Whether a cancel has been asked for a running job. */
  cancelRequested(id: string): boolean;
  /** Whether this person is the one who asked for the job. Never true for a job the schedule started. */
  owns(id: string, who: string): boolean;
  /**
   * Marks every queued or running job that this process does not own as failed, with `reason`: the
   * process that was running it is gone. Never run again. Returns how many.
   */
  failOrphans(owner: string, reason: string, at: string): number;
  /** Removes finished jobs that finished before `notBefore` (an ISO time). Returns how many. */
  purge(notBefore: string): number;
  counts(): { queued: number; running: number };
}

export interface JournalEntry {
  backend: string;
  /** To the second, UTC, as an ISO time. */
  at: string;
  message: string;
}

export interface UsageRequest {
  /** What is being counted, such as "server-draft". */
  what: string;
  /** The day, as YYYY-MM-DD in UTC. Counts of earlier days are dropped. */
  day: string;
  /** Who, exactly as the identity provider names them. */
  who: string;
  perPerson: number;
  perDay: number;
}

export type StoreErrorReason =
  /** A bounded list is full (tokens). */
  | 'too-many'
  /** The file or its directory cannot be opened, or the store has been closed. */
  | 'unreadable'
  /** A reader was asked to open a store that has not been made yet. */
  | 'absent'
  /** The file is not a database, or is one that is cut short or inconsistent. */
  | 'damaged'
  /** A database, but some other program's. */
  | 'not-a-store'
  /** Written by a newer Rangefinder than this one. */
  | 'newer'
  /** The master key is not the one the store was made with. */
  | 'wrong-key'
  /** The file cannot be written to, or a write was asked of a store opened for reading. */
  | 'read-only'
  /** Another process held the store for too long. */
  | 'busy';

/** The store as a whole cannot be used. The message is one plain line and holds no secret. */
export class StoreError extends Error {
  readonly reason: StoreErrorReason;
  constructor(reason: StoreErrorReason, message: string) {
    super(message);
    this.name = 'StoreError';
    this.reason = reason;
  }
}

export interface SettingIssue {
  /** Where in the value, dotted; empty for the value as a whole. */
  path: string;
  message: string;
}

/** A setting was not kept: there is no such setting, or its schema refused the value. */
export class SettingRejectedError extends Error {
  readonly code: 'unknown_setting' | 'invalid' | 'too_large';
  readonly issues: SettingIssue[];
  constructor(code: 'unknown_setting' | 'invalid' | 'too_large', issues: SettingIssue[] = []) {
    super(
      code === 'unknown_setting'
        ? 'There is no such setting.'
        : code === 'too_large'
          ? 'The value is too large to keep.'
          : 'The value does not fit the setting.',
    );
    this.name = 'SettingRejectedError';
    this.code = code;
    this.issues = issues;
  }
}

export type VaultErrorCode =
  | 'bad_name'
  | 'bad_value'
  | 'bad_purpose'
  | 'wrong_purpose'
  | 'too_many'
  | 'no_key'
  | 'unreadable';

/** The vault refused. The message never holds a value, nor a name that was refused for its shape. */
export class VaultError extends Error {
  readonly code: VaultErrorCode;
  constructor(code: VaultErrorCode, message: string) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
  }
}

/**
 * The shape every secret's name has: upper-case letters, digits and underscores, starting with a
 * letter. Narrower than an environment variable's name on purpose: a name is listed to everyone
 * who can see settings and kept in the history for good, and a value pasted into the wrong box
 * almost never looks like this.
 */
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,99}$/;
export const MAX_SECRET_NAME_CHARS = 100;
export const MAX_SECRET_VALUE_BYTES = 8192;
export const MAX_SECRETS = 200;
/** How many people may each hold a value of their own, and how long an identity's id may be. */
export const MAX_PEOPLE = 10_000;
export const MAX_PERSON_ID_CHARS = 1000;
/** A setting's value as JSON. Every setting's own schema is far tighter; this is the last bound. */
export const MAX_SETTING_JSON_CHARS = 16_000;
export const MAX_AUDIT_LISTED = 500;
export const DEFAULT_AUDIT_LISTED = 100;
export const MAX_ACTOR_NAME_CHARS = 200;
export const MAX_ACTOR_EMAIL_CHARS = 254;

export function isSecretName(name: unknown): name is string {
  return typeof name === 'string' && name.length <= MAX_SECRET_NAME_CHARS && SECRET_NAME.test(name);
}

/** What a token is for: the read API, or provisioning people (SCIM). A token has exactly one kind. */
export const TOKEN_KINDS = ['api', 'scim'] as const;
export type TokenKind = (typeof TOKEN_KINDS)[number];

/** The most tokens (active or not) one store holds, and the longest label and list of source ranges. */
export const MAX_TOKENS = 500;
export const MAX_TOKEN_LABEL_CHARS = 80;
export const MAX_TOKEN_CIDRS = 20;

/**
 * A token as it may be listed. It has no secret and no hash: the secret is shown once, when the
 * token is made, and only its SHA-256 is kept (to recognise it again). `id` is public: it is the
 * first part of the token, so a person can tell which token is which.
 */
export interface TokenRecord {
  id: string;
  kind: TokenKind;
  label: string;
  scopes: string[];
  createdAt: string;
  createdBy: Actor;
  expiresAt: string;
  firstUsedAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revokedBy: Actor | null;
  /** Requests a minute this token may make. */
  ratePerMinute: number;
  /** Source ranges (CIDR) the token may be used from; empty means anywhere. */
  cidrs: string[];
}

export interface NewToken {
  id: string;
  kind: TokenKind;
  label: string;
  scopes: readonly string[];
  /** SHA-256 of the whole token, as 64 lower-case hex characters. */
  hash: string;
  expiresAt: string;
  ratePerMinute: number;
  cidrs: readonly string[];
}

export interface TokenStore {
  /** Throws StoreError("too-many") past MAX_TOKENS. Writes a `token` `create` line to the history. */
  create(token: NewToken, by: Actor): TokenRecord;
  /** Newest first. */
  list(): TokenRecord[];
  /** The token whose hash this is, or null. Revoked and expired ones are returned: the caller decides. */
  find(hash: string): TokenRecord | null;
  /**
   * Notes a use. The first use of a token writes a `token` `first-use` line to the history (the
   * only use that is written there), and `first` is then true. Never throws for a token that is gone.
   */
  markUsed(id: string, at: string): { first: boolean };
  /** True when there was an active token to revoke. Writes a `token` `revoke` line. */
  revoke(id: string, by: Actor, at?: string): boolean;
  /** How many tokens of this kind are neither revoked nor expired at `now`. */
  countActive(kind: TokenKind, now: string): number;
}
