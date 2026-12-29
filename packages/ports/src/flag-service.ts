import type { FlagExistence, Rung } from '@rangefinder-dev/core';

/** One environment of a flag, as the flag service says it stands. */
export interface FlagServiceEnvironment {
  /** The service's key for the environment ("production"). */
  key: string;
  on: boolean;
  /**
   * Where the flag stands here, as the ladder says it. Worked out from the service's targeting
   * (the adapter says how): `off` when the flag is off, `everyone` when it is on for all, and
   * `testers` or `group` for what lies between. It is a reading, not a record.
   */
  rung: Rung;
  /** For `group`: what the service says of it, such as "25% of users". Null otherwise. */
  audience: string | null;
  /** When the service says this environment was last changed. Null when it does not say. */
  changedAt: string | null;
}

/** What a flag service says of one flag. */
export interface FlagServiceFlag {
  existence: FlagExistence;
  /** Every environment, in the order the service gives. Empty where the flag is not there. */
  environments: FlagServiceEnvironment[];
  /** For a flag that was removed: when, where the service's history says. Null otherwise. */
  removedAt: string | null;
}

/** One change to a flag, from the service's own history. */
export interface FlagServiceChange {
  /** An ISO date-time. */
  at: string;
  /** The environment it was in, or null for a change to the flag itself. */
  environment: string | null;
  kind: 'created' | 'switched' | 'targeting' | 'archived' | 'removed' | 'other';
  /** For `switched`: which way, where the service says. Null where it does not. */
  direction: 'on' | 'off' | null;
}

/**
 * Where a flag is switched: a flag product. It is READ, never written. There is no method that
 * switches a flag, and an adapter must not have one: a person switches a flag in the flag
 * service, and Rangefinder shows what it finds beside what people recorded on the slice.
 *
 * The one flag asked about is the slice's one name (the approved plan's, or the one a person
 * recorded), used as the service's key as it stands. Both methods reject with
 * PortUnavailableError('flag-service') when the service cannot be reached or answers in a form
 * not understood, saying why in words that hold no secret and no address.
 */
export interface FlagService {
  /** The service's name, in a word a page can show ("LaunchDarkly"). */
  readonly name: string;
  /** The environment the ladder is held against (the service's key for it). */
  readonly environment: string;
  /** Whether the service has the flag, and where it stands in each environment. */
  read(flagKey: string): Promise<FlagServiceFlag>;
  /** The changes to the flag since a moment, newest first, at most `limit`. */
  history(flagKey: string, since: Date, limit?: number): Promise<FlagServiceChange[]>;
}
