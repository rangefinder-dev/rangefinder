import type { User } from '@rangefinder-dev/core';
import { z } from 'zod';
import type { PersonCredential } from './tracker-moves.js';
import { MAX_TASK_TITLE_CHARS } from './tracker-writer.js';

/**
 * `tracker.authoring`: whether signed-in people may create features and create, edit and delete
 * slices from Rangefinder, each with their own account in the tracker. Only ever set in the
 * config file. Left out, or with `enabled` false, nothing can be authored and nothing on any
 * page says otherwise. Authoring also needs `tracker.moves.enabled`: it uses the same per-person
 * connection, and never a shared account.
 */
export const TrackerAuthoringConfigSchema = z.strictObject({
  enabled: z.boolean().default(false),
});
export type TrackerAuthoringConfig = z.infer<typeof TrackerAuthoringConfigSchema>;

/** The signed-in person an act is made for. The same type every other write takes. */
export type Actor = User;

/** A title is cut by nobody: one longer than the tracker's bound is refused. */
export const MAX_AUTHORED_TITLE_CHARS = MAX_TASK_TITLE_CHARS;
/** The outcome is one line; this is its bound. */
export const MAX_OUTCOME_CHARS = 1000;

export const AUTHORING_REFUSALS = [
  'title_empty',
  'title_too_long',
  'title_not_one_line',
  'outcome_empty',
  'outcome_too_long',
  'outcome_not_one_line',
  'nothing_to_change',
  'confirm_mismatch',
  'bad_key',
  'feature_not_found',
  'not_a_feature',
  'not_found',
  'not_a_slice',
  'has_sub_tasks',
  'not_in_feature',
  'not_allowed',
  'missing_field',
  'rejected',
  'reconnect_needed',
  'busy',
] as const;
export type AuthoringRefusal = (typeof AUTHORING_REFUSALS)[number];

const REASONS: Record<AuthoringRefusal, string> = {
  title_empty: 'The title is empty. Give it a few words.',
  title_too_long: `The title is longer than ${MAX_AUTHORED_TITLE_CHARS} characters, which is the most the tracker takes. Shorten it.`,
  title_not_one_line: 'The title must be one line.',
  outcome_empty: 'The outcome is empty. Say in one line what changes for the user.',
  outcome_too_long: `The outcome is longer than ${MAX_OUTCOME_CHARS} characters. Keep it to one line.`,
  outcome_not_one_line: 'The outcome must be one line.',
  nothing_to_change: 'Nothing was given to change: send a new title or a new outcome.',
  confirm_mismatch: 'The key typed to confirm is not the key of the slice, so nothing was deleted.',
  bad_key: 'That is not a ticket key such as CLAIM-12.',
  feature_not_found: 'That feature was not found, or you cannot see it in the tracker.',
  not_a_feature: 'That ticket is not a feature, so a slice cannot be made under it.',
  not_found: 'That ticket was not found, or you cannot see it in the tracker.',
  not_a_slice: 'That ticket is not a slice, so it is left alone.',
  has_sub_tasks: 'The slice has tasks under it. Remove them in the tracker first; nothing was deleted.',
  not_in_feature:
    'That is not a slice of this feature, so the order is left as it is. Only slices of one feature can be put in order here.',
  not_allowed: 'The tracker says your account may not do this. Nothing was changed.',
  missing_field:
    'The tracker needs more than a title for this project (a required field). Nothing was changed: create it in the tracker.',
  rejected: 'The tracker did not accept this. Nothing was changed.',
  reconnect_needed: 'Your tracker connection was not accepted. Connect your account again.',
  busy: 'The tracker is busy. Nothing was changed; try again in a moment.',
};

/**
 * An authoring act that was not made, for a reason a person can act on. `reason` is a sentence
 * of our own in plain words: the tracker's own words and any credential are never carried.
 * Nothing was written when this is thrown.
 */
export class AuthoringRefusedError extends Error {
  readonly code: AuthoringRefusal;
  readonly reason: string;
  /** A few safe words on where it came from, such as "Jira answered 403". */
  readonly why: string | null;
  constructor(code: AuthoringRefusal, why: string | null = null) {
    super(REASONS[code]);
    this.name = 'AuthoringRefusedError';
    this.code = code;
    this.reason = REASONS[code];
    this.why = why;
  }
}

/** The title as it will be stored: trimmed, or a refusal. Checked before any request is made. */
export function checkTitle(title: unknown): string {
  const trimmed = typeof title === 'string' ? title.trim() : '';
  if (trimmed === '') throw new AuthoringRefusedError('title_empty');
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(trimmed)) throw new AuthoringRefusedError('title_not_one_line');
  if ([...trimmed].length > MAX_AUTHORED_TITLE_CHARS) throw new AuthoringRefusedError('title_too_long');
  return trimmed;
}

/** The outcome as it will be stored: trimmed, one line, or a refusal. */
export function checkOutcome(outcome: unknown): string {
  const trimmed = typeof outcome === 'string' ? outcome.trim() : '';
  if (trimmed === '') throw new AuthoringRefusedError('outcome_empty');
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(trimmed)) throw new AuthoringRefusedError('outcome_not_one_line');
  if ([...trimmed].length > MAX_OUTCOME_CHARS) throw new AuthoringRefusedError('outcome_too_long');
  return trimmed;
}

/**
 * Making and changing features and slices in the tracker, as the signed-in person.
 *
 * Every method takes the person (`actor`) and the credential of their own tracker account (`as`,
 * found as a move finds it): a write is never made with a shared account. A method either does
 * what was asked in full or throws, and nothing is then written.
 *
 * Throws AuthoringRefusedError for a refusal the person can act on, and PortUnavailableError('tracker')
 * when the tracker cannot be reached or fails otherwise. A tracker that was set up without
 * `tracker.authoring.enabled` has no such object at all.
 */
export interface TrackerAuthoring {
  createFeature(i: { actor: Actor; as: PersonCredential; title: string }): Promise<{ key: string }>;
  /**
   * A story under the feature, whose description is the one-line outcome. It carries the
   * feature's owning team, so that it does not vanish from a board that shows one team's work.
   */
  createSlice(i: {
    actor: Actor;
    as: PersonCredential;
    featureKey: string;
    title: string;
    outcome: string;
  }): Promise<{ key: string }>;
  updateSlice(i: {
    actor: Actor;
    as: PersonCredential;
    key: string;
    title?: string;
    outcome?: string;
  }): Promise<void>;
  /** Refused unless `confirmKey` is exactly `key`, and for anything that is not a slice. */
  deleteSlice(i: { actor: Actor; as: PersonCredential; key: string; confirmKey: string }): Promise<void>;
}
