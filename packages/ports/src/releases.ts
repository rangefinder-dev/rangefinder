import type { ReleaseTicket, ReleaseVersion } from '@rangefinder-dev/core';

export interface ReleaseVersionList {
  /**
   * The releases not yet released, and those released lately, the unreleased first and each by
   * name. Bounded: when there are more, `notes` says so.
   */
  versions: ReleaseVersion[];
  /** What was left out, as plain sentences. Never guessed around. */
  notes: string[];
}

export interface ReleaseTicketList {
  version: ReleaseVersion;
  /** In key order, numbers compared as numbers. */
  tickets: ReleaseTicket[];
  /** True when the release holds more tickets than are read: the rest are missing. */
  cut: boolean;
}

/**
 * Releases as the tracker names them (in Jira, the fix versions of the configured project), the
 * tickets carrying one, and which tickets carry the dark label.
 *
 * Read-only. There is no way here to mark a release released, to create or rename one, or to
 * change which tickets it holds or which carry a label, and an adapter must not be able to either.
 *
 * Every method rejects with PortUnavailableError('tracker') when the system cannot be reached.
 */
export interface Releases {
  /** The label that says "merged, and inactive", as configured. */
  readonly darkLabel: string;
  listVersions(): Promise<ReleaseVersionList>;
  /** Null when there is no such release, or the id could never be one. */
  listTickets(versionId: string): Promise<ReleaseTicketList | null>;
  /**
   * Which of these tickets carry the dark label, in the caller's spelling. Keys that are not
   * tickets of the tracker are passed over. At most 500 keys are asked about; the rest are not.
   */
  darkAmong(keys: readonly string[]): Promise<string[]>;
}

/** A release counts as released lately for this many days after the day the tracker says it was released. */
export const RELEASED_VERSION_DAYS = 90;

/** The most keys `darkAmong` asks about in one call. */
export const MAX_DARK_KEYS = 500;
