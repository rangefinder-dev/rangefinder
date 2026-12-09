import type { ReleaseRecord } from '@rangefinder-dev/core';

export interface ReleaseRecordList {
  /** In key order. Bounded: when there are more, `notes` says so. */
  releases: ReleaseRecord[];
  /**
   * What cannot be read, as plain sentences: the issue type is not set, the link is not set, more
   * were found than are listed. Never guessed around.
   */
  notes: string[];
  /** Where the search leaves some out by design (a window of time), said in a sentence. Not a count: counting costs a request. */
  omitted?: string;
}

/**
 * Releases as their own issues in the tracker: of a configured type, with slices linked to them.
 * Not the fix version: a fix version is a DEPLOYMENT (see `Releases`).
 *
 * Read-only. Nothing here creates, edits, links or moves a release. A person records what is
 * theirs to record (the release flag, the decision) as notes on the release's own issue, through
 * the tracker's writer.
 *
 * Where the issue type is not set, `list` answers with no releases and says so in `notes`, and
 * asks the tracker nothing. Every method rejects with PortUnavailableError('tracker') when the
 * system cannot be reached.
 */
export interface ReleaseRecords {
  /** Open releases, and those finished lately, with the slices linked to each. One reading. */
  list(): Promise<ReleaseRecordList>;
  /** One release by its key. Null when there is no such release, or the key could never be one. */
  get(key: string): Promise<ReleaseRecord | null>;
}

/** Finished releases are listed for this many days after they were last changed. */
export const RELEASE_RECORDS_FINISHED_DAYS = 90;
