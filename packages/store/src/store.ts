import type { z } from 'zod';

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

export interface AuditEntry {
  id: number;
  at: string;
  by: Actor;
  kind: 'setting' | 'secret';
  /** The setting's key or the secret's name. */
  target: string;
  action: AuditAction;
  /** A setting's value before and after, as JSON text. Always null for a secret. */
  before: string | null;
  after: string | null;
}

/** A secret as it may be listed: never its value. */
export interface SecretSummary {
  name: string;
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
    /** Newest first. `limit` is clamped to 1..MAX_AUDIT_LISTED. */
    list(limit?: number): AuditEntry[];
  };
  readonly vault: {
    list(): SecretSummary[];
    set(name: string, value: string, by: Actor): 'set' | 'replaced';
    /** True when there was something to delete. */
    delete(name: string, by: Actor): boolean;
    /**
     * The secret itself, or null when there is none by that name. For server-side code that is
     * about to use it: what this returns must never reach a response, a log or an error.
     */
    reveal(name: string): string | null;
  };
  close(): void;
}

export type StoreErrorReason =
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

/** How many rows of history are kept: the newest. Older ones go as new ones are added. */
export const MAX_AUDIT_KEPT = 5000;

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

export type VaultErrorCode = 'bad_name' | 'bad_value' | 'too_many' | 'no_key' | 'unreadable';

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
/** A setting's value as JSON. Every setting's own schema is far tighter; this is the last bound. */
export const MAX_SETTING_JSON_CHARS = 16_000;
export const MAX_AUDIT_LISTED = 500;
export const DEFAULT_AUDIT_LISTED = 100;
export const MAX_ACTOR_NAME_CHARS = 200;
export const MAX_ACTOR_EMAIL_CHARS = 254;

export function isSecretName(name: unknown): name is string {
  return typeof name === 'string' && name.length <= MAX_SECRET_NAME_CHARS && SECRET_NAME.test(name);
}
