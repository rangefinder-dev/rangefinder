import type { FlagStep, Rung, User } from '@rangefinder-dev/core';
import type { NoteReader } from './structured-note.js';

/** Where one slice's flag stands, and how it got there, as far as the source knows. */
export interface FlagReading {
  /**
   * What says so, in a word a page can show: `recorded` for a person's record on the slice, or
   * the name of a flag service.
   */
  source: string;
  /** Every step known, oldest first. The last is where the flag stands. Empty: nothing is known. */
  steps: FlagStep[];
  /** How many of the oldest steps were dropped to keep room. Left out, none. */
  dropped?: number;
  /**
   * True when there is a record and it could not be read (a newer version's, or damaged): the
   * state is then not known, and nothing is recorded over it.
   */
  unreadable?: boolean;
  /** The ticket the record that cannot be read is on, where the tracker says. */
  unreadableOn?: string;
  /** Set when that record is not damaged: it is a whole record that names this other slice. */
  ofAnother?: string;
  /** Stories holding a record that could not be read while another story's could: named, never written over. */
  damagedOn?: string[];
}

/** A step a person says they made. Who and when are not theirs to say: the caller adds them. */
export interface FlagStepInput {
  rung: Rung;
  audience: string | null;
  note: string;
  rehearsed: boolean | null;
  rehearsalNote: string;
  /** What was pointed out before they confirmed, and why they went ahead. */
  advice: string[];
  reason: string | null;
  /** The person's comment where the step broke a gate, whole. Left out when none was broken. */
  gateComment?: string;
}

/**
 * The state of a slice's feature flag.
 *
 * The source of truth should be whatever switches the flag: a flag product, a cloud's own
 * configuration, something home-made. Until one is chosen, the one adapter is `recorded`: a person
 * says what they did, and that record is kept on the slice. A flag service is added by writing an
 * adapter with `read` alone: where there is no `record`, nobody is asked to record anything, and
 * nothing else changes.
 *
 * Nothing here switches a flag. There is no method for it, and an adapter must not have one.
 *
 * `read` answers with no steps when nothing is known of the slice's flag (and for a slice that is
 * not there to be seen), and rejects with PortUnavailableError when the source cannot be reached.
 */
export interface Flags {
  /**
   * `notes`, when given, is a reader of the tracker's notes the caller has already filled for
   * this request: an adapter whose record is such a note reads through it, so that a ticket is
   * read once. An adapter that keeps nothing in the tracker ignores it.
   */
  read(sliceKey: string, notes?: NoteReader): Promise<FlagReading>;
  /**
   * Adds a step a person made, in their name, and answers with the ladder as it then stands. Null
   * when the slice is not there. Present only where a person's record is the source of truth.
   * Rejects with FlagRecordFullError when there is no room for another step, except for a step
   * to `off`: turning the flag off is the rollback, so it is always recorded, and the oldest steps
   * are dropped to make room for it. Rejects with NoteUnreadableError when there is a record that
   * cannot be read, and with NoteNotKeptError when the step did not stay written.
   */
  record?(sliceKey: string, step: FlagStepInput, actor: User, at: Date): Promise<FlagReading | null>;
}

/** The record of a slice's flag has no room for another step. */
export class FlagRecordFullError extends Error {
  constructor() {
    super('The record of this flag is full: no further step can be kept on the ticket');
    this.name = 'FlagRecordFullError';
  }
}
